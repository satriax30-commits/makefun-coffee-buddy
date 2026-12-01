// Tiny Robot Coffee Buddy — procedural PNG generator (Node 22 stdlib only).
// Draws one 1024x1024 cozy illustration of a tiny copper robot hugging an
// oversized cup of coffee, entirely from code: no downloaded images, no
// network, no wall-clock, no unseeded randomness. Fully deterministic — two
// runs produce byte-identical output.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32, fixed seed). Used only for bokeh placement.
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0xc0ffee);

// ---------------------------------------------------------------------------
// PNG encoder (RGB, 8-bit, non-interlaced). Per-row filter chosen from
// None / Sub / Up / Paeth by smallest absolute-byte sum.
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePNG(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const stride = width * 3;
  const raw = new Uint8Array(height * (stride + 1));
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    const base = y * (stride + 1);
    let bestType = 0;
    let bestScore = Infinity;
    let bestRow = new Uint8Array(stride);
    for (let type = 0; type <= 4; type++) {
      if (type === 3) continue; // skip Average; Paeth covers it
      const cand = new Uint8Array(stride);
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const left = x >= 3 ? row[x - 3] : 0;
        const up = prev[x];
        const upLeft = x >= 3 ? prev[x - 3] : 0;
        let pred = 0;
        if (type === 1) pred = left;
        else if (type === 2) pred = up;
        else if (type === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        const v = (row[x] - pred) & 0xff;
        cand[x] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = type;
        bestRow = cand;
      }
    }
    raw[base] = bestType;
    raw.set(bestRow, base + 1);
    prev.set(row);
  }
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Raster core: supersampled float RGB buffer (SSx), source-over blending.
// All scene coordinates are in 1024-space; the buffer is SS times denser.
// ---------------------------------------------------------------------------
const W = 1024;
const H = 1024;
const SS = 2;
const SW = W * SS;
const SH = H * SS;
const buf = new Float32Array(SW * SH * 3);

type RGB = [number, number, number];
type Paint = (x: number, y: number) => [number, number, number, number];

function solid(c: RGB, a = 1): Paint {
  return () => [c[0], c[1], c[2], a];
}
function vgrad(y0: number, y1: number, c0: RGB, c1: RGB, a = 1): Paint {
  return (_x, y) => {
    const t = Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));
    return [
      c0[0] + (c1[0] - c0[0]) * t,
      c0[1] + (c1[1] - c0[1]) * t,
      c0[2] + (c1[2] - c0[2]) * t,
      a,
    ];
  };
}
function radial(cx: number, cy: number, r: number, c: RGB, a0: number): Paint {
  return (x, y) => {
    const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / r;
    const t = Math.max(0, 1 - d);
    return [c[0], c[1], c[2], a0 * t * t];
  };
}

function blendAt(sx: number, sy: number, r: number, g: number, b: number, a: number): void {
  if (a <= 0) return;
  const i = (sy * SW + sx) * 3;
  const ia = 1 - a;
  buf[i] = r * a + buf[i] * ia;
  buf[i + 1] = g * a + buf[i + 1] * ia;
  buf[i + 2] = b * a + buf[i + 2] * ia;
}

// Fill every supersampled pixel in [x0,x1) x [y0,y1) (1024-space) whose
// centre passes `inside(u, v)`, painting with `paint(u, v)`.
function fillRegion(
  x0: number, y0: number, x1: number, y1: number,
  inside: (u: number, v: number) => boolean,
  paint: Paint,
): void {
  const sx0 = Math.max(0, Math.floor(x0 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS));
  const sx1 = Math.min(SW, Math.ceil(x1 * SS));
  const sy1 = Math.min(SH, Math.ceil(y1 * SS));
  for (let sy = sy0; sy < sy1; sy++) {
    const v = (sy + 0.5) / SS;
    for (let sx = sx0; sx < sx1; sx++) {
      const u = (sx + 0.5) / SS;
      if (!inside(u, v)) continue;
      const [r, g, b, a] = paint(u, v);
      blendAt(sx, sy, r, g, b, a);
    }
  }
}

// ---------------------------------------------------------------------------
// Shape helpers (all in 1024-space; paint may be a gradient).
// ---------------------------------------------------------------------------
function circle(cx: number, cy: number, r: number, paint: Paint): void {
  fillRegion(cx - r, cy - r, cx + r, cy + r, (u, v) => {
    const dx = u - cx;
    const dy = v - cy;
    return dx * dx + dy * dy <= r * r;
  }, paint);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, paint: Paint): void {
  fillRegion(cx - rx, cy - ry, cx + rx, cy + ry, (u, v) => {
    const dx = (u - cx) / rx;
    const dy = (v - cy) / ry;
    return dx * dx + dy * dy <= 1;
  }, paint);
}

function roundedRect(x: number, y: number, w: number, h: number, r: number, paint: Paint): void {
  fillRegion(x, y, x + w, y + h, (u, v) => {
    const cx = Math.min(Math.max(u, x + r), x + w - r);
    const cy = Math.min(Math.max(v, y + r), y + h - r);
    const dx = u - cx;
    const dy = v - cy;
    return dx * dx + dy * dy <= r * r;
  }, paint);
}

function rect(x: number, y: number, w: number, h: number, paint: Paint): void {
  fillRegion(x, y, x + w, y + h, () => true, paint);
}

// Even-odd polygon fill.
function polygon(pts: Array<[number, number]>, paint: Paint): void {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  fillRegion(minX, minY, maxX, maxY, (u, v) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }, paint);
}

// Thick line segment with round caps.
function thickLine(x1: number, y1: number, x2: number, y2: number, w: number, paint: Paint): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const hw = w / 2;
  polygon(
    [
      [x1 + nx * hw, y1 + ny * hw],
      [x2 + nx * hw, y2 + ny * hw],
      [x2 - nx * hw, y2 - ny * hw],
      [x1 - nx * hw, y1 - ny * hw],
    ],
    paint,
  );
  circle(x1, y1, hw, paint);
  circle(x2, y2, hw, paint);
}

// Polyline through points with round joints/caps.
function polyline(pts: Array<[number, number]>, w: number, paint: Paint): void {
  for (let i = 0; i < pts.length - 1; i++) {
    thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, paint);
  }
}

// Sampled arc stroke (angles in radians, 0 = east, positive = clockwise/down).
function arcStroke(cx: number, cy: number, r: number, a0: number, a1: number, w: number, paint: Paint): void {
  const pts: Array<[number, number]> = [];
  const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) * r / 6));
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  polyline(pts, w, paint);
}

// Heart shape centred at (cx, cy) with overall size s (width ~ s).
function heart(cx: number, cy: number, s: number, paint: Paint): void {
  const pts: Array<[number, number]> = [];
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
    pts.push([cx + (x / 16) * (s / 2), cy + (y / 16) * (s / 2) - s * 0.08]);
  }
  polygon(pts, paint);
}

// Cubic bezier point.
function bezier(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], t: number): [number, number] {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

// A soft, wavy steam column drawn as a tapering series of circles along a
// bezier path (fading toward the top), ending in a tiny heart.
function steam(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], w0: number, paint: Paint): void {
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [x, y] = bezier(p0, p1, p2, p3, t);
    const w = w0 * (1 - t * 0.55);
    // Fade the paint's alpha along the path by wrapping it.
    const base = paint;
    const faded: Paint = (u, v) => {
      const [r, g, b, a] = base(u, v);
      return [r, g, b, a * (0.95 - t * 0.55)];
    };
    circle(x, y, w / 2, faded);
  }
}

// ---------------------------------------------------------------------------
// Scene: a tiny copper robot hugging an oversized coffee cup.
// Layout (1024-space): background cream + bokeh, wooden cafe table at the
// bottom, robot centred at x=512 filling ~60% of the frame, succulent pot
// at right, coffee beans on the table, steam curling into a little heart.
// ---------------------------------------------------------------------------
const CREAM_TOP: RGB = [249, 238, 220];
const CREAM_BOTTOM: RGB = [242, 220, 187];
const COPPER_TOP: RGB = [240, 138, 60];
const COPPER_BOTTOM: RGB = [198, 94, 27];
const COPPER_DARK: RGB = [163, 77, 20];
const COPPER_DEEP: RGB = [138, 74, 28];
const BELLY: RGB = [255, 243, 220];
const VISOR: RGB = [58, 42, 32];
const EYE_GLOW: RGB = [255, 233, 168];
const PUPIL: RGB = [43, 27, 18];
const BLUSH: RGB = [242, 165, 148];
const WOOD_TOP: RGB = [178, 124, 70];
const WOOD_BOTTOM: RGB = [138, 90, 46];
const WOOD_LINE: RGB = [124, 79, 39];
const CUP_CREAM: RGB = [255, 246, 227];
const CUP_SHADE: RGB = [243, 223, 192];
const COFFEE: RGB = [107, 58, 31];
const BEAN: RGB = [74, 44, 20];
const SAGE: RGB = [122, 155, 109];
const SAGE_LIGHT: RGB = [143, 174, 127];
const SAGE_DARK: RGB = [107, 138, 94];
const TERRA: RGB = [201, 111, 63];
const TERRA_DARK: RGB = [184, 90, 48];
const WHITE: RGB = [255, 255, 255];

function drawScene(): void {
  // --- Background: warm cream gradient ---
  rect(0, 0, W, H, vgrad(0, H, CREAM_TOP, CREAM_BOTTOM));

  // --- Morning light from the left ---
  circle(120, 110, 560, radial(120, 110, 560, [255, 217, 143], 0.5));
  circle(120, 110, 300, radial(120, 110, 300, [255, 226, 170], 0.35));

  // --- Soft bokeh circles (seeded, deterministic) ---
  for (let i = 0; i < 16; i++) {
    const x = 40 + rand() * (W - 80);
    const y = 30 + rand() * 620;
    const r = 14 + rand() * 50;
    const warm = rand() > 0.5;
    const col: RGB = warm ? [255, 217, 160] : [255, 255, 255];
    circle(x, y, r, solid(col, 0.08 + rand() * 0.1));
  }

  // --- Wooden cafe table ---
  rect(0, 762, W, H - 762, vgrad(762, H, WOOD_TOP, WOOD_BOTTOM));
  rect(0, 762, W, 10, solid([217, 168, 108], 0.9)); // top edge highlight
  rect(0, 770, W, 3, solid(WOOD_LINE, 0.55));
  for (const px of [190, 512, 834]) {
    rect(px, 776, 4, H - 776, solid(WOOD_LINE, 0.35)); // plank seams
  }
  // Wood grain: a few soft wavy lines.
  for (let i = 0; i < 5; i++) {
    const gy = 830 + i * 38 + (i % 2) * 12;
    const pts: Array<[number, number]> = [];
    for (let x = 0; x <= W; x += 64) {
      pts.push([x, gy + Math.sin(x / 180 + i * 1.7) * 5]);
    }
    polyline(pts, 3, solid(WOOD_LINE, 0.18));
  }

  // --- Soft shadow under the robot ---
  ellipse(512, 816, 252, 30, solid([90, 50, 20], 0.28));
  ellipse(830, 892, 62, 12, solid([90, 50, 20], 0.22)); // succulent shadow

  // --- Robot outline + body (dome-headed, ~60% of frame) ---
  roundedRect(326, 294, 372, 512, 156, solid(COPPER_DARK));
  roundedRect(332, 300, 360, 500, 150, vgrad(300, 800, COPPER_TOP, COPPER_BOTTOM));

  // --- Antenna with glowing bulb ---
  thickLine(512, 258, 512, 172, 10, solid(COPPER_DEEP));
  circle(512, 152, 46, radial(512, 152, 46, [255, 215, 106], 0.55));
  circle(512, 152, 24, solid([255, 215, 106]));
  circle(504, 144, 8, solid(WHITE, 0.9));

  // --- Cream belly panel ---
  roundedRect(416, 536, 192, 238, 58, solid([232, 207, 168]));
  roundedRect(420, 540, 184, 230, 56, solid(BELLY));

  // --- Face visor + one big sparkling eye ---
  circle(512, 398, 78, radial(512, 398, 78, [255, 214, 120], 0.28));
  roundedRect(392, 326, 240, 148, 56, solid(VISOR));
  circle(512, 398, 54, solid(EYE_GLOW));
  circle(518, 402, 26, solid(PUPIL));
  circle(494, 378, 13, solid(WHITE, 0.95));
  circle(530, 420, 6, solid(WHITE, 0.85));

  // --- Blush cheeks + smile ---
  ellipse(418, 490, 26, 15, solid(BLUSH, 0.9));
  ellipse(606, 490, 26, 15, solid(BLUSH, 0.9));
  arcStroke(512, 466, 24, Math.PI * 0.15, Math.PI * 0.85, 7, solid(VISOR));

  // --- Body rivets ---
  circle(368, 566, 8, solid(COPPER_DEEP));
  circle(656, 566, 8, solid(COPPER_DEEP));
  circle(365, 563, 3, solid(WHITE, 0.5));
  circle(653, 563, 3, solid(WHITE, 0.5));

  // --- Stubby arms reaching for the cup ---
  thickLine(356, 606, 444, 688, 34, solid([184, 90, 30]));
  thickLine(668, 606, 580, 688, 34, solid([184, 90, 30]));
  circle(444, 688, 17, solid([184, 90, 30]));
  circle(580, 688, 17, solid([184, 90, 30]));

  // --- Little feet peeking under the body ---
  ellipse(428, 806, 42, 20, solid([122, 62, 20]));
  ellipse(596, 806, 42, 20, solid([122, 62, 20]));

  // --- Oversized coffee cup (held in front) ---
  // Handle first so its ends tuck behind the cup body.
  arcStroke(640, 712, 40, -1.35, 1.35, 18, solid([217, 185, 138]));
  arcStroke(640, 712, 40, -1.35, 1.35, 12, solid(CUP_CREAM));
  // Cup body with a soft outline.
  roundedRect(402, 612, 220, 192, 32, solid([217, 185, 138]));
  roundedRect(408, 618, 208, 182, 28, vgrad(618, 800, CUP_CREAM, CUP_SHADE));
  // Coffee surface + latte-art heart.
  ellipse(512, 622, 96, 24, solid(COFFEE));
  heart(512, 620, 46, solid([255, 243, 220]));
  // Little copper heart emblem on the cup front.
  heart(512, 732, 34, solid([210, 105, 30], 0.92));

  // --- Steam curling up into a little heart (beside the head, clear of the face) ---
  steam([570, 598], [645, 530], [618, 482], [682, 418], 15, solid(WHITE, 0.85));
  steam([458, 598], [408, 548], [430, 515], [414, 490], 9, solid(WHITE, 0.5));
  heart(706, 392, 38, solid(WHITE, 0.9));

  // --- Three coffee beans on the table ---
  const beans: Array<[number, number, number]> = [
    [292, 878, 1],
    [716, 902, -1],
    [772, 856, 1],
  ];
  for (const [bx, by, dir] of beans) {
    ellipse(bx, by, 22, 15, solid(BEAN));
    arcStroke(bx + dir * 2, by, 12, Math.PI * 0.7, Math.PI * 1.3, 3, solid([168, 120, 80]));
  }

  // --- Small succulent in a terracotta pot (right side) ---
  ellipse(800, 768, 12, 36, solid(SAGE_DARK));
  ellipse(860, 768, 12, 36, solid(SAGE));
  ellipse(782, 786, 10, 30, solid(SAGE_LIGHT));
  ellipse(878, 786, 10, 30, solid(SAGE_DARK));
  ellipse(830, 752, 14, 44, solid(SAGE));
  ellipse(816, 772, 11, 32, solid(SAGE_LIGHT));
  ellipse(844, 772, 11, 32, solid(SAGE_DARK));
  polygon([[786, 806], [874, 806], [862, 884], [798, 884]], solid(TERRA));
  roundedRect(780, 796, 100, 18, 6, solid(TERRA_DARK));

  // --- Tiny sparkles near the bulb and the steam heart ---
  thickLine(660, 348, 660, 372, 4, solid(WHITE, 0.7));
  thickLine(648, 360, 672, 360, 4, solid(WHITE, 0.7));
  thickLine(384, 300, 384, 322, 4, solid(WHITE, 0.6));
  thickLine(373, 311, 395, 311, 4, solid(WHITE, 0.6));
}

// ---------------------------------------------------------------------------
// Downsample SSx buffer -> 1024 RGB, encode, write.
// ---------------------------------------------------------------------------
function render(outPath: string): { sha256: string; bytes: number } {
  drawScene();
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = (((y * SS + dy) * SW + (x * SS + dx)) * 3);
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
        }
      }
      const o = (y * W + x) * 3;
      const n = SS * SS;
      rgb[o] = Math.round(r / n);
      rgb[o + 1] = Math.round(g / n);
      rgb[o + 2] = Math.round(b / n);
    }
  }
  const png = encodePNG(W, H, rgb);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  return { sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length };
}

const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
const result = render(outPath);
console.log(`wrote ${outPath} (${W}x${H}, ${result.bytes} bytes, sha256 ${result.sha256})`);
