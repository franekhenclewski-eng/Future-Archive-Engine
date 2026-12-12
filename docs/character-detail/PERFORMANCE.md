# Performance, caching and determinism (Stage III Part V, §11)

Measured on the session machine: 4 vCPU, Node 22, Blender 5.0.1 Cycles CPU. Times vary between runs and machines;
the hashes below must not. Offline numbers only: nothing here is a real-time claim (§0.9).

## Shot planning

`npm run detail -- bench --repeat 5` (`src/cli/detail-bench.ts`): seven §3 shots on the CC0 MakeHuman rig of
`tests/fixtures/motion`, median of five runs. Cost columns are the plan's relative cost against full detail (every
component at L0, every simulation on) and against screen-size LOD only (no occlusion awareness), in the weights of
`RENDER_COST`/`SIMULATION_COST`: relative units, not measured render time.

| shot | frames | components | cold ms | warm ms | ms / frame | plan / full | plan / LOD only | L0 component-frames avoided | simulation frames skipped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| helmet, opaque visor | 96 | 14 | 29.0 | 29.6 | 0.30 | 0.133 | 0.162 | 1152 | 96 |
| visor lowered mid-shot | 96 | 14 | 39.8 | 34.1 | 0.41 | 0.245 | 0.298 | 1008 | 96 |
| dolly from 40 m to a close-up | 120 | 13 | 65.3 | 50.1 | 0.54 | 0.153 | 0.809 | 1543 | 0 |
| turn reveal, 4-frame occluder | 120 | 13 | 114.5 | 106.0 | 0.95 | 0.446 | 0.628 | 983 | 0 |
| helmet removed mid-shot | 96 | 14 | 29.6 | 28.4 | 0.31 | 0.576 | 0.705 | 624 | 0 |
| talking close-up | 120 | 13 | 50.8 | 44.7 | 0.42 | 0.739 | 0.863 | 438 | 0 |
| 300-frame turntable, every component | 300 | 16 | 335.7 | 246.5 | 1.12 | 0.371 | 0.678 | 3812 | 0 |

A first run on the same machine gave 0.30–1.51 ms per frame (turntable 452.6 ms cold).

**Caching.** The warm run hits the visibility cache on every frame (96/0 … 300/0) but is not much faster: computing
the content key (stable JSON of the frame's inputs + sha256) costs about as much as the evaluation it replaces. CPU
profile of six plans of the turntable shot: key building (`stableJson`) about 585 ms, visibility evaluation about
470 ms. The cache guarantees that a stored result is the result of the same inputs (the key includes the engine
version and the contract), not speed. Within one static shot (helmet, opaque visor) identical frames share one
evaluation. The `msAvoided` statistic adds the first evaluation's time per hit and overstates savings when that
first evaluation includes JIT warm-up.

## Determinism

| check | result |
| --- | --- |
| plan digest (sha256 of the stable plan without timings) over 5 cold and 5 warm runs, each shot | identical |
| shots planned in reverse order on one shared cache | identical to the forward hashes |
| the same shots planned in a worker thread (separate V8 isolate) | identical |
| `lodAt(frame)` for every frame in a shuffled order vs the whole-shot schedule, every component of every shot | identical |
| reduced head fixtures regenerated from the full exports (`npm run detail -- fixture`) | byte-identical to the committed files |

Tests: `tests/character-detail-lod.test.ts` (random access, order independence, no hidden state in `lodAt`, input
edits after a call), `tests/character-detail-visibility.test.ts`.

## Head geometry

| step | time | size |
| --- | --- | --- |
| Blender head export, 9 states × 5 views (`head-export`) | 1.4–1.6 s per character; 3.5 s with the helmet | 3.4–7.0 MB JSON (not committed) |
| eye, face, rig and oral checks (`check`) | about 3 s per export (7.7 s for two, including start-up) | — |
| reduced fixtures | — | 232 KB (mouth), 270 KB (face) |

## Renders for visual validation

Cycles CPU, 3 threads, 480 × 480 px: 101 face/helmet shots at 24 samples in 1854 s (8–35 s a shot, mean 18 s); 10
clear-visor shots at 32 samples in 360 s (16–45 s). See [VISUAL_VALIDATION.md](VISUAL_VALIDATION.md).
