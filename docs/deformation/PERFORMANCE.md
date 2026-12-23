# Deformation engine performance (Stage III Part III; Part IV in the last section)

Stage III Parts III and IV are work inside global stage 4.

How long the opt-in deformation engine takes per pose, per stage and per corrective, how much memory it uses, and how
its cost grows with mesh density. The decision this supports is in [ADR-025](adr/ADR-025-performance.md). Nothing here
is a real-time or production budget: the engine is a CPU reference implementation, used offline.

- Command: `npm run deformation -- perf e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite --repeats 3 --write docs/deformation/benchmarks/performance.json`.
- Code: `perfScaling()` and `subdivideBody()` in `src/engines/deformation/experiments.ts`.
- Data: `docs/deformation/benchmarks/performance.json` (every number below).

## Machine and conditions

| item | value |
| --- | --- |
| CPU | cloud container, 4 vCPU, "Intel(R) Xeon(R) Processor @ 2.10GHz", one thread per core |
| memory | 16 GB |
| runtime | Node.js 22.23.5 through `tsx`; the engine is single-threaded |
| repeats | 3 for skinning and the stacks; the median is reported. Preparation times, memory figures, the per-corrective diagnostics and the level-1 stack are from one run |
| other load | none of this session's measurement jobs ran at the same time; two short `tsc` runs and one image job overlapped part of the run |

One machine, one run of the command. The spread between repeats is not stored; one inconsistency below (e2e-01
`overhead`) shows that differences under about 15 % between two stacks are not meaningful. Different hardware will
give different absolute numbers.

## Bodies

The three e2e bodies of the Part II gate, all on the generator's mesh: 13,380 vertices, 13,378 polygons, 163 bones,
at most 9 influences per vertex (all are kept: `weightSet` `all`).

| body | prepare (ms) | heap after prepare (MB) | process RSS after the poses (MB) |
| --- | --- | --- | --- |
| e2e-01-standard | 452 | 83.0 | 521.2 |
| e2e-02-tall-heavy | 344 | 66.1 | 538.3 |
| e2e-03-senior-petite | 301 | 87.3 | 586.2 |

"Prepare" (`prepareBody()`) builds the adjacency, rest edge lengths, labels and influence tables once per body. The
heap figure is the change in `heapUsed` across `prepareBody()`; the RSS is the whole process after all poses, and
includes Node.js itself and the rig export with every pose's bone matrices. The change in `arrayBuffers` is also in
the JSON but is negative on two bodies (garbage collection during the measurement), so memory figures are coarse.

## Per pose: skinning and the stacks

Three poses per body: `P0` (the reference pose), `sit` (the largest correction on every body) and `overhead`.
"Skinning only" is the engine's default skinning (DQS) with an empty stack; the other stacks include skinning.

Skinning, milliseconds for the whole body:

| body | pose | linear | dual quaternion |
| --- | --- | --- | --- |
| e2e-01 | P0 | 9.30 | 4.33 |
| e2e-01 | sit | 9.50 | 5.03 |
| e2e-01 | overhead | 5.00 | 3.19 |
| e2e-02 | P0 | 5.93 | 7.64 |
| e2e-02 | sit | 3.75 | 4.33 |
| e2e-02 | overhead | 5.00 | 5.24 |
| e2e-03 | P0 | 3.67 | 3.08 |
| e2e-03 | sit | 3.22 | 3.02 |
| e2e-03 | overhead | 3.44 | 4.20 |

Stacks, milliseconds per pose:

| body | pose | skinning only | `tension-relax` | `skin-contact` | default (`tension-relax` + `skin-contact`) |
| --- | --- | --- | --- | --- | --- |
| e2e-01 | P0 | 13.05 | 77.64 | 2,592.50 | 2,457.97 |
| e2e-01 | sit | 3.49 | 48.36 | 7,295.56 | 7,116.76 |
| e2e-01 | overhead | 3.48 | 18.49 | 4,924.61 | 5,560.97 |
| e2e-02 | P0 | 5.39 | 96.04 | 2,547.69 | 2,560.44 |
| e2e-02 | sit | 4.19 | 21.14 | 6,691.65 | 6,990.24 |
| e2e-02 | overhead | 6.56 | 27.11 | 2,367.23 | 2,209.74 |
| e2e-03 | P0 | 3.46 | 49.38 | 2,100.81 | 2,113.88 |
| e2e-03 | sit | 3.54 | 45.53 | 3,829.65 | 3,904.44 |
| e2e-03 | overhead | 4.36 | 17.74 | 2,817.31 | 2,837.20 |

Per corrective in one run of the default stack (its own diagnostics: time inside the corrective, vertices moved):

| body | pose | `tension-relax` ms / moved | `skin-contact` ms / moved |
| --- | --- | --- | --- |
| e2e-01 | P0 | 79.0 / 86 | 2,533.3 / 336 |
| e2e-01 | sit | 62.7 / 418 | 6,345.3 / 722 |
| e2e-01 | overhead | 18.8 / 0 | 5,932.5 / 355 |
| e2e-02 | P0 | 46.3 / 128 | 2,441.8 / 372 |
| e2e-02 | sit | 20.8 / 424 | 7,068.5 / 626 |
| e2e-02 | overhead | 19.2 / 0 | 2,000.3 / 243 |
| e2e-03 | P0 | 50.6 / 87 | 2,135.5 / 460 |
| e2e-03 | sit | 49.5 / 408 | 3,905.6 / 822 |
| e2e-03 | overhead | 17.6 / 0 | 2,933.5 / 380 |

What the numbers show:

- **Skinning is 3–10 ms per pose** for the whole body, linear or dual quaternion. On this mesh neither is
  consistently faster: the differences are within the noise of a 3-repeat median.
- **`tension-relax` costs 18–96 ms per pose including skinning.** In `overhead` it moves nothing (none of its bones
  bends there) and still costs 18–27 ms, about 4–5 times skinning alone.
- **`skin-contact` is almost all of the cost: 2.1–7.3 s per pose on its own** (2.0–7.1 s inside one run of the
  default stack), and 96–99 % of the default stack. Its time is the
  triangle–triangle intersection tests of its candidate pairs, repeated at each accepted step. It is largest in `sit`,
  where the thigh, belly and pelvis press into each other.
- **The default stack takes 2.1–7.1 s per pose** on these bodies. The default stack on e2e-01 `overhead` (5,561 ms)
  is slower than `skin-contact` alone (4,925 ms) although `tension-relax` moves nothing there: that gap is run-to-run
  variation, and sets the precision of this table.
- These match the earlier, shared-machine figures (SKINNING_BENCHMARK "Time", MORPHOLOGY §3: means of 2.8–7.8 s per
  pose over the six C10 poses of sixteen bodies) in order of magnitude; those were taken with other jobs running and
  are indicative only.

## Pose-space evaluation

From the PSD experiment ([POSE_SPACE.md](POSE_SPACE.md), `pose-space.json`, `pose-space-e2e-01.json`): evaluating
the trained model takes 4–21 ms per C10 pose for its three regions, on the same machine. Training takes one run of the
teacher (the default stack) per training pose: 1,072 ms per pose on e2e-02 and 1,360 ms on e2e-01, for 58 poses, so
about 62–79 s per body, plus the RBF solve (not timed; one 20–21-sample system per region, so expected to be small). The model file is about 2 MB per body.

## Mesh density

`subdivideBody()` splits every polygon once (a new vertex on every edge and at every face centre; weights and labels
interpolated from the corners; positions not smoothed), giving about 4 times the vertices. The default stack then runs
on `sit` with unchanged options. Level 0 is the `sit` row above. The level-1 "prepare" column times `subdivideBody()`
and `prepareBody()` together, in one run, so it is not comparable with level 0's preparation alone.

| body | level | vertices | prepare (ms) | skinning (ms) | default stack (ms) | `tension-relax` ms / moved | `skin-contact` ms / moved | contact pairs before → after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 | 0 | 13,380 | 452 | 5.03 | 7,116.8 | 62.7 / 418 | 6,345.3 / 722 | — |
| e2e-01 | 1 | 53,514 | 3,047 | 13.23 | 48,836.5 (one run) | 282.7 / 1,323 | 48,539.3 / 955 | 635 → 462 |
| e2e-02 | 0 | 13,380 | 344 | 4.33 | 6,990.2 | 20.8 / 424 | 7,068.5 / 626 | — |
| e2e-02 | 1 | 53,514 | 3,277 | 16.28 | 38,476.0 (one run) | 143.8 / 1,399 | 38,313.9 / 978 | 713 → 620 |
| e2e-03 | 0 | 13,380 | 301 | 3.02 | 3,904.4 | 49.5 / 408 | 3,905.6 / 822 | — |
| e2e-03 | 1 | 53,514 | 2,480 | 13.34 | 33,903.3 (one run) | 185.1 / 1,271 | 33,700.1 / 1,123 | 797 → 545 |

- **4.0 times the vertices costs 2.6–4.4 times the skinning time and 5.5–8.7 times the stack time.** Skinning grows
  roughly linearly; the level-0 times (3–5 ms) are small enough that the fixed per-pose cost of the bone transforms
  and timer noise make the ratio imprecise. The stack grows faster
  than linearly because `skin-contact`'s candidate pairs and its intersection tests grow with the triangle count, and
  it takes several steps.
- `tension-relax` still holds its guard at level 1 (`guardViolations` 0, 3–6 guard rounds used).
- `skin-contact` stops on `no-improving-step` at level 1 too. Before correction most of its pairs are between fingers
  of the same hand (416–418 of 635–797 pairs on the left hand, 81–85 on the right), as at level 0; the remaining pairs
  after correction (462–620) are not broken down by body part.
- Whether the correction at level 1 passes C10 was **not measured**: C10 is Blender's measure on the generator's mesh,
  and the subdivided body has no Blender counterpart. Level 1 is a cost measurement only.

## Against a frame budget

At 24 frames per second a frame has 41.7 ms.

| part | measured | fits 41.7 ms per frame on this machine |
| --- | --- | --- |
| skinning (either kind) | 3–16 ms (level 0 and 1) | yes |
| `tension-relax` | 18–96 ms with skinning | only in 4 of 9 poses (`overhead` on all three bodies, where it moves nothing, and e2e-02 `sit`); not in `P0`, nor in `sit` on e2e-01 and e2e-03 |
| pose-space evaluation | 4–21 ms | yes |
| `skin-contact` | 2.1–7.3 s | no: 50–175 times over |
| default stack | 2.1–7.1 s | no |

The solver stack is an offline step: about 7 s per frame at most on this machine, 3 minutes for a 24-frame second.
No real-time claim is made, and none should be made from these numbers.

## Brief §14 coverage

| item | status | where |
| --- | --- | --- |
| per-character evaluation time | measured, 3 bodies × 3 poses | tables above |
| per-vertex cost | derived: skinning 0.2–0.7 µs per vertex per pose; the default stack 0.16–0.53 ms per vertex per pose, but the stack is not linear in vertices (contact pairs dominate) | tables above |
| memory overhead | measured coarsely (heap change across preparation, process RSS) | "Bodies" |
| scaling with mesh density | measured, one subdivision level (4.0× vertices) | "Mesh density" |
| scaling with corrective count | measured: stacks of 0, 1 and 2 correctives per pose | "Per pose" |
| scaling with character count | not measured as an experiment: bodies are independent and run one after another, so N bodies cost the sum of their per-body times; nothing is shared between them except the process | — |
| impact on downstream garment fitting | not timed: the Part II gate runs the garment engine on corrected bodies ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)) and records results, not times; the correction changes only the body positions the garment engine reads, not its work per particle | — |
| CPU evaluation | the reference implementation | — |
| GPU acceleration, parallel processing | investigated only: not built ([ADR-025](adr/ADR-025-performance.md)) | — |
| reuse of intermediate computations | `prepareBody()` once per body; results cached by fingerprint ([CACHE.md](CACHE.md)) | — |
| preview versus final-quality profiles | not built: one quality only. A preview profile could be skinning plus `tension-relax` (under 0.1 s per pose), or a pose-space model | — |
| no GPU-only dependency | holds: plain TypeScript, runs in CI | — |

## Part IV

The Part IV default stack (`tension-relax` 2.0.0, `skin-contact` 2.0.0) and a faster broad phase in the triangle pair
search. Command as above with `--write docs/deformation/benchmarks/performance-part4.json`; the same three bodies and
three poses, 3 repeats, on the same kind of container, with other benchmark jobs running at the same time (indicative).

**Profile.** A V8 CPU profile of the 2.0.0 stack on e2e-02 `sit` put 80.3 % of the self time in
`selfIntersectingPairs()` (`src/engines/deformation/tri-intersect.ts`): `skin-contact` calls it every iteration, and its
broad phase built string keys per grid cell and a set of candidate pairs. It now uses numeric cell keys and keeps a
pair only in its "home" cell (the cell where both triangles' grid ranges start), so no set is needed. The output is the
same, pair for pair: brute force agrees on random meshes (`tests/deformation-broadphase.test.ts`), and on 18 real poses
(3 bodies × 6, with and without a vertex filter) old and new returned identical lists. A call takes about 55 ms
instead of 300 ms.

| per pose (median of 3) | Part III, 1.0.0 | Part IV, 2.0.0 |
| --- | --- | --- |
| skinning, DQS | 3–13 ms | 3–5 ms |
| `tension-relax` | 18–96 ms | 27–110 ms |
| `skin-contact` | 2.1–7.3 s | 0.54–0.72 s |
| default stack | 2.1–7.1 s | 0.58–0.72 s |
| default stack, one subdivision level (53,514 vertices, `sit`) | 34–49 s | 2.3–2.4 s |

- 2.0.0 with the old broad phase took 3.0–4.0 s per pose, about the same as 1.0.0. The speed-up is the broad phase,
  which 1.0.0 uses too; 2.0.0 itself costs about what 1.0.0 cost.
- 2.0.0's `skin-contact` time hardly varies with the pose (0.54–0.72 s) because it runs a fixed 8 iterations; 1.0.0
  stopped when no step improved, so its time followed the pose (2.1–7.3 s).
- Against 41.7 ms per frame the stack is still 14–17 times over: an offline step, about 0.7 s per frame and 17 s per
  second of 24 frames on this machine. No real-time or GPU claim.
- `joint-volume` (opt-in) takes 26–41 ms per pose (median of 3, e2e-01/-02/-03 × `P0`, `sit`, `overhead`, timed
  inside the stack with a session script; not stored in a benchmark file).

## Part VI: the default stack of engine 0.6.0

Four stages instead of two ([CORRECTIVES.md](CORRECTIVES.md), "The default stack of engine 0.6.0"). Both stacks were timed
in one run of `joints` over 16 bodies × 6 poses while other jobs kept the machine at a load of about 25 on 4 vCPU, so only
the comparison means anything, not the seconds: on average 3.52 s per pose before (engine 0.5.0) and 3.63 s now, and the
order turns round in the median (3.19 and 3.14 s), so the difference is within the noise. Measured again in CPU time
instead of clock time, the two stacks in turn on the three e2e bodies × 6 poses, least of five runs each (a session script,
not stored in a benchmark file): 689 ms per pose before and 696 ms now on average, with a ratio per pose between 0.73 and
1.15, median 1.04. That is no measurable cost either. In the runs of the three e2e bodies the contact solve takes 71 to
94 % of the corrective time.

The opt-in blend over time (`--temporal key-blend`) solves every whole frame of a track once, as `per-pose` does. A frame
asked for on its own needs five solves (its own, two on each side), or up to six between two frames.

### The path envelope (engine 0.7.0, the default on a track)

A track made in order costs no more solves than `per-pose`, and fewer where a pose is held, because a hold is solved once:
379 solves for the 434 frames of e2e-03, 411 for 466 on e2e-02 and 391 for 446 on e2e-01. The envelope itself takes 2 to 3 ms of
processor time a frame on average, at most 46 ms, beside 0.5 to 0.9 s for a solve.

A frame made alone is dear: it has to know the corrections of all frames that could reach it, which are those within the
length of its own correction and 50 mm of path. On the three tracks that is 18 to 20 solves in the median and at most 45, so about
10 to 40 seconds for one frame. A renderer that splits a shot should therefore solve the shot's corrections once and share them; each
is one function of one pose, so they can be solved in parallel. In memory a frame read costs 0.3 MB.

## Not measured

- Multi-threaded or GPU execution: the engine is single-threaded TypeScript; nothing was parallelised.
- Run-to-run variance beyond the 3-repeat median, and any other machine.
- Peak memory during `skin-contact` (only the figures above were recorded).
- The Blender round trip time is in [ADR-019](adr/ADR-019-c10-methodology.md) (15–20 s per body); the Part II gate
  timing is dominated by the garment engine, measured in the physics documentation.
