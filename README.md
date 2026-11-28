[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Aethervanguard/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Aethervanguard/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# png-squeeze

A lossless PNG re-encoder for the make.fun bounty [Squeeze screenshots into the smallest PNG](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127): one Node 22 program (`main.ts`) that reads each stored RGBA screenshot from `/input/<id>/image.png` and writes the smallest lossless PNG it can to `/output/<id>/image.png`.

How it wins bytes:

1. **Colour reduction** — each image is re-expressed in the cheapest colour type that holds it exactly: palette (≤256 distinct colours), grey, grey+alpha, RGB, or RGBA. Fully transparent pixels keep their colour.
2. **Filter search** — six candidate filterings are tried (one fixed filter type for the whole image, plus per-row best by sum of |signed byte|) and the one whose zlib stream is actually smallest wins.
3. **Deflate variants** — the winning stream is also tried at memLevel 8 and with Z_FILTERED; only the smallest stream is kept.
4. **Palette order** — palette images are tried in luminance order and in frequency order.

Practice-set score (kit `grade-local`): **700,587** (house baseline fixed-paeth: 420,399). All 8 instances answered, deterministic, ~16 s for the whole set (limit 60 s).

Built for the make.fun bounty [png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127).
