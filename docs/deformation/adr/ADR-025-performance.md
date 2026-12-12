# ADR-025. Performance: a single-threaded CPU reference implementation, cost measured, no real-time claim

**Status.** Accepted as the reference implementation of the opt-in deformation engine. No production change and no
production budget.

## Problem

The brief (§14) asks for the cost of each deformation stage and corrective, how it scales with mesh density and
corrective count, and the trade-offs between quality and cost. Part IV (animation) and Part VI (renderer interop) will
need to know which parts of the engine can run per frame and which cannot. The engine had to be measured before any
of that is planned, without claiming a speed it does not have.

## Alternatives

1. **Optimise first**: spatial hashing on the GPU, WebAssembly or native code for the intersection tests, worker
   threads per region.
2. **Choose correctives by a time budget**: drop or cap `skin-contact` so that a pose fits a frame budget.
3. **A plain single-threaded TypeScript reference**, measured per stage, per corrective and per density, with the
   numbers stored and the expensive parts named.

## Decision

Alternative 3:

- The engine stays single-threaded TypeScript with deterministic order (a precondition of the repeatability results in
  [CACHE.md](../CACHE.md) and [TEMPORAL.md](../TEMPORAL.md)).
- `perf` measures preparation, skinning per mode, four stacks of growing size per pose, per-corrective time and moved
  vertices, memory, and one subdivision level, and writes `performance.json`.
- The default stack is not changed for speed. Results are cached by fingerprint, so a body and pose already computed
  costs a file read ([ADR-020](ADR-020-output-contract-and-cache.md)).

## Reasons

- Optimising before the correctives are accepted would optimise code that may change: `pose-space` is experimental,
  and `skin-contact` fails temporal continuity (criterion H, [TEMPORAL.md](../TEMPORAL.md)), so its algorithm may be
  replaced in Part IV.
- Choosing correctives by budget would trade the C10 result for speed without anyone asking for speed. No current
  consumer runs the engine per frame: it is opt-in and offline.
- A reference implementation gives the numbers an optimised version must reproduce, and the cache already removes
  repeated cost (e2e-01: 29.2 s to compute against 0.4 s to read the stored result, [ADR-020](ADR-020-output-contract-and-cache.md)).

## Evidence

[PERFORMANCE.md](../PERFORMANCE.md) and `docs/deformation/benchmarks/performance.json`, three e2e bodies, three poses,
median of three, on a 4-vCPU container:

- Skinning: 3–10 ms per pose for 13,380 vertices, linear or dual quaternion.
- `tension-relax`: 18–96 ms per pose including skinning.
- `skin-contact`: 2.1–7.3 s per pose on its own (2.0–7.1 s inside the default stack), 96–99 % of the default stack's
  time.
- Default stack: 2.1–7.1 s per pose.
- Four times the vertices (53,514): skinning 2.6–4.4 times, the default stack 5.5–8.7 times slower.
- Pose-space evaluation: 4–21 ms per pose ([POSE_SPACE.md](../POSE_SPACE.md)).

## Limitations

- One machine and one run of the command; no other hardware, no variance beyond the 3-repeat median. Differences under
  about 15 % between two stacks are within run-to-run variation (e2e-01 `overhead`).
- Memory figures are coarse (heap change across preparation and process RSS); peak memory inside `skin-contact` was not
  recorded.
- Multi-threaded, WebAssembly and GPU variants were not built or measured.
- C10 at the higher mesh density was not measured: level 1 is a cost measurement only.
- The earlier timings in [SKINNING_BENCHMARK.md](../SKINNING_BENCHMARK.md) and [MORPHOLOGY.md](../MORPHOLOGY.md)
  were taken on a shared machine and are indicative only.

## Consequences

- The solver stack is an offline step: about 7 s per pose at most, so it cannot run per frame in a renderer. A
  per-frame path in Part IV or Part VI must use skinning plus something cheap (a pose-space model, baked per-frame
  positions from the cache, or a faster contact solver), and must measure its own continuity.
- Any optimisation must reproduce the reference positions (the fingerprints and stored results are the comparison) and
  is a version bump of the corrective it changes.
- `skin-contact` is the only part worth optimising: the other stages together are under 0.1 s per pose.
