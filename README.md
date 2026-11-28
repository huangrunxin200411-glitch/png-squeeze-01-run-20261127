# png-squeeze-01-run-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/huangrunxin200411-glitch/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/huangrunxin200411-glitch/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG squeezer for 1280×720 RGBA screenshots. It reads each `/input/<id>/image.png`, and writes the same image again as the smallest PNG it can: colour-type reduction (grey, palette, RGB, grey+alpha, RGBA, plus a tRNS key when one transparent value can stand for the alpha channel), per-row filter choice (minimum-sum, and fixed Paeth / Up / Sub, keeping the smallest by actual deflate size), and zlib level 9. Deterministic, no clock, no network, Node 22 standard library only.

Practice set (the kit's 8 images): **662,185 / 1,000,000** (scale is 666,667), all 8 outputs decode pixel-identical to their inputs, 7.1 s for the set of 8 (limit 60 s).

## Run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

This reads `/input/<id>/image.png` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/image.png` (or `$MAKEFUN_OUTPUT_DIR`).

## Referral

Referral code: `5djcravp`
