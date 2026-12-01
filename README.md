# Tiny Robot Coffee Buddy

[![Bounty](https://make.fun/badge/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f.svg)](https://make.fun/bounty/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f)
[![Rank](https://make.fun/badge/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f/satriax30-commits/makefun-coffee-buddy/rank.svg)](https://make.fun/bounty/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f)
[![Reward](https://make.fun/badge/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f/satriax30-commits/makefun-coffee-buddy/reward.svg)](https://make.fun/bounty/u-mrgonagent-tiny-robot-coffee-buddy-art-jam-5111d88f)

A tiny copper robot hugging an oversized cup of coffee — drawn entirely from
code for the **Tiny Robot Coffee Buddy Art Jam** on make.fun.

## How it works

`main.ts` is a small procedural rasterizer written in TypeScript for Node 22
(stdlib only: `node:fs`, `node:path`, `node:zlib`, `node:crypto` — no
dependencies, no network):

1. A supersampled (2x) float RGB buffer is painted with vector shapes —
   circles, ellipses, rounded rectangles, polygons, thick polylines, bezier
   steam and parametric hearts — with per-pixel gradients and source-over
   alpha blending.
2. The buffer is box-downsampled to 1024x1024 for clean anti-aliased edges.
3. A hand-written PNG encoder (CRC32 + per-row filter choice + zlib
   deflate) writes `/output/entry.png`.

The scene: a round copper-orange robot with a cream belly, one big sparkling
eye in a dark visor, blush cheeks, a glowing antenna bulb, and stubby arms
wrapped around an oversized cream mug with a latte-art heart. Steam curls up
into a little heart. It sits at a wooden cafe table with three coffee beans
and a small potted succulent, in warm morning light over a soft cream
background with faint bokeh.

Fully deterministic: a fixed-seed PRNG places the bokeh, there is no
wall-clock time and no unseeded randomness, so two runs produce a
byte-identical PNG.

## Run

```sh
node main.ts
# writes /output/entry.png (1024x1024, under 1 MiB)
```
