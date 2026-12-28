# Performance, caching and determinism (Stage III Part V, §11)

Stage III Part V is work inside global stage 4.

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

## Hair

Node 22, one thread, e2e-01 (`output/_detail/head/e2e-01.json`), torso radial surface from the dressed body, style
presets with 400 guides × 64 children (26 000 strands; buzz 39 000), times of one run (`msGroom` includes the guide
collision pass; a level includes building its children and resolving their collisions). *Measured with the modules of
commit 5db5f42 (character-detail 0.2.0: groom 1.1.0, representations 1.2.0, before Part V round C1); not re-measured
for groom 1.4.0, representations 1.5.0 or collision 1.3.0–1.4.1.* *Corrected in the final review:* at cbfff51 the
modules are groom 1.4.0, representations 1.5.0, collision 1.5.0 and hair dynamics 1.7.0; the times in this table are
still those of 5db5f42 and were not re-measured for any of them.

| style | groom ms | L0 ms | L1 ms | L2 ms | L3 ms | hybrid ms | child points moved out of colliders | L3 triangles |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| buzz | 288 | 266 | 265 | 259 | 282 | 239 | 8 | 3594 |
| short | 205 | 398 | 376 | 407 | 459 | 360 | 187 | 4608 |
| bob | 245 | 722 | 720 | 769 | 896 | 792 | 6 209 | 4274 |
| ponytail | 273 | 1183 | 1122 | 1142 | 1346 | 1106 | 12 134 | 3850 |
| long | 308 | 1067 | 1141 | 1168 | 1356 | 1162 | 36 297 | 4570 |
| afro | 344 | 1443 | 1495 | 1526 | 1731 | 1599 | 4 | 3872 |
| braid | 341 | 1143 | 1153 | 1117 | 1378 | 1134 | 10 538 | 3899 |
| long in a hood | 627 | 1217 | — | — | — | — | 115 107 | — |
| long in the helmet | 743 | 1171 | — | — | — | — | 39 523 | — |
| afro in the helmet | 761 | 1478 | — | — | — | — | 74 788 | — |

L3 triangle counts are those of envelope 1.2.0 (budget `ENVELOPE_MAX_TRIANGLES` = 6840); representations 1.3.0 was not
re-counted here. Every level rebuilds L0
from the guides; a caller that draws several levels of one groom can pass the L0 it has (`buildEnvelope(inp, l0)`,
`buildHybrid(inp, l0)`).

**Dynamics** (`tests/character-detail-dynamics.test.ts`, rig fixture walk): 400 guides × 12 points, 2 substeps, 3
iterations: 16 ms per frame; checkpoints every 12 frames, 230 400 bytes each (positions and previous positions,
float64). 100 guides × 24 points with the measures of the test: 6.9–7.7 ms per frame. *These are hair dynamics 1.2.0
measurements.* For 1.3.0 (one interleaved pass, 12 alternations) the round C2 implementer measured 4.1–6.5 ms per frame
for the same 400-guide walk (1.2.0 behaviour in the same run: 12.5–15.5 ms) on a shared 4-vCPU machine at load 4–13,
and the settled-start pre-roll, once per sequence: 9–40 frames, 0.05–4.4 s per case at 400 guides (36 still-head
cases with no item, a helmet or a hood: 32.5 s in total). Not re-measured for this document, and not for hair dynamics
1.4.0–1.6.0 (the current default is 1.6.0; with `ftlVelocity` 0 it runs the 1.5.0 code). Offline numbers, not a
real-time claim. *Corrected in the final review:* the current version at cbfff51 is hair dynamics 1.7.0 with the
defaults `frictionDepth: 'normal'` and `gravityInBody: 'full'` (round T), on collision 1.5.0, groom 1.4.0 and
representations 1.5.0; the times above are 1.2.0 and 1.3.0 measurements and were not re-measured for 1.4.0–1.7.0. The
test's own 400-guide walk (`HAIR-MEASURE` line `performance` of `tests/character-detail-dynamics.test.ts`, bob,
12 points, 2 substeps, one interleaved pass) printed 7.7–9.1 ms per frame in five runs at cbfff51 on the 4-vCPU
session machine (load average below 1), with 8 checkpoints of 230 400 bytes each; test runs, not a benchmark. All these
walks are those of motion engine 0.3.0 and earlier; engine 0.4.0 makes another walk. Hair dynamics 1.8.0 keeps a rest
anchor per point, a count per strand and where the wall of an item that goes on stands: 346 016 bytes a checkpoint.
The solver itself costs about what 1.7.0 did, the whole body as a collider makes a frame about three times as long:
long hair, 400 guides, the head turned 70° on e2e-01 (86 frames, no item, processor time, the median of three runs taken
in turns on a busy machine) takes 23 ms a frame with 1.7.0, 20 with 1.8.0 on the shoulder capsules alone and 57 on the
whole body, as the commands run it (75 with the torso alone before the distance to a radial surface was computed without
a loop over its grid points; same results).

**Determinism.** The same spec gives bit-identical guides and children; frame evaluation on the checkpointed
timeline is bit-identical forward, backward, in random order, repeated, after a reset and in a second instance
(tests above). The scalp fixtures regenerate byte-identical from the full exports (`npm run detail -- scalp-fixture`).

**Hair renders.** Cycles CPU, 4 threads, 480 × 480 px, 24 samples, `cycles_curves` thick: 27 LOD shots (short, long,
afro at L0, L2, L3 and hybrid, near and far) in about 3 minutes, 2–16 s a shot (file times; the strand levels are
the slow ones). Loading 26 000 strands into `hair_curves` is a numpy `foreach_set`, not a per-point Python loop.
