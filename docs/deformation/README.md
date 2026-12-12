# Deformation engine documentation (Stage III Part III)

Stage III Part III added an opt-in character deformation engine (`src/engines/deformation/`): Blender-compatible
skinning on CPU, a versioned corrective stack with diagnostics, a TypeScript mirror of the C10 measures, fingerprints,
a result store and an output contract. Its primary target was C10, the generator's deformation gate.

**Status in one paragraph.** The engine is disabled by default and no production stage, approved project, ARCHIVE
001–003 or character-generation workflow calls it. Production skinning is unchanged (Blender generator:
preserve-volume DQS; Three.js: LBS by default; DQS was not enabled anywhere). C10 is unchanged (measure, rule,
thresholds, poses, references). With the engine's positions, C10 passes on the three e2e bodies in Blender's own
measure (18, 20, 18 → 24 of 24) and on 14 of 16 bodies in the mirror (326 → 382 of 384 checks; nothing that passed
before fails). The generator's own C10 verdict is unchanged, because no production path uses those positions yet
(Part VI). The Part II gate with the corrected body keeps C5 at 89 of 91 with the same two failures, both unresolved;
one of them (e2e-02 `sit` layer) got worse in degree. The correction is repeatable but not continuous in the pose: it
can jump by up to 22 mm between nearby poses ([TEMPORAL.md](TEMPORAL.md)). Part III is not complete by its own
acceptance criteria. Stage 2, C5, C7, C10, C11 and C15 are not accepted.

## Documents

| document | what it holds |
| --- | --- |
| [AUDIT.md](AUDIT.md) | audit before code: rig, weights, how each renderer skins, how C10 is measured, what Part II reads, conventions, findings left unchanged |
| [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md) | every C10 failure traced to a cause, the result in Blender and in the mirror, what the result is and is not |
| [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md) | LBS, DQS, hybrid and per-part hybrid against Blender, with and without correctives; renders of corrected bodies |
| [CORRECTIVES.md](CORRECTIVES.md) | the corrective stack: `tension-relax`, `skin-contact`, `pose-space`; guards, diagnostics, determinism, limitations, authoring |
| [POSE_SPACE.md](POSE_SPACE.md) | the pose-space (RBF) experiment: training grid, results on poses it did not see, why it is not selected |
| [MORPHOLOGY.md](MORPHOLOGY.md) | skin surface (geometry vs shader), the sixteen bodies, per-body results, supported range, what is detected, limitations |
| [TEMPORAL.md](TEMPORAL.md) | frame-to-frame continuity of the corrections on interpolated and random sequences, sub-step jump probes, repeatability, hand-over to Part IV (criterion H1 fails) |
| [PART2_INTEGRATION.md](PART2_INTEGRATION.md) | the Part II regression gate with the corrected body: C5, G04–G13, the two remaining C5 failures one by one |
| [PERFORMANCE.md](PERFORMANCE.md) | timing and memory per stage, per corrective and per mesh density |
| [CACHE.md](CACHE.md) | fingerprints, the result store, when a stored run is reused, determinism and its limits |
| [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md) | `fae.deformation.output/1`, the rig export, and the renderer interoperability investigation |
| [FEATURE_FLAGS.md](FEATURE_FLAGS.md) | run modes (`disabled` default, `preview`, `validation`, refused `production-opt-in`), flags, refusals, isolation |
| [PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md) | the brief's acceptance groups A–L, each PASS, PARTIAL, FAIL, NOT VERIFIED or DEFERRED with evidence |
| [adr/README.md](adr/README.md) | decision records ADR-015 to ADR-025 |
| [../engines/deformation.md](../engines/deformation.md) | engine page: public interface, dependencies, configuration, tests, versioning and rollback |

Measured data are in `docs/deformation/benchmarks/` (`c10.json`, `c10-diagnosis.json`, `skinning.json`,
`part2-gate.json`, `part2-identity.json`, `temporal.json`, `temporal-jumps.json`, `temporal-pose-space.json`,
`pose-space.json`, `pose-space-e2e-01.json`, `performance.json`). Each, except `c10.json`, was written by the command
named in the document that quotes it, in one container (4 vCPU); none was edited by hand (`pose-space-e2e-01.json` was written to a
scratch path and copied unchanged); `c10.json` was put together from the results of `measure` and `run` outside the
CLI. The contact sheet `corrected-bodies.jpg` illustrates the correction on five
poses ([SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md) "Renders").

## Commands

```bash
npm run deformation -- export output/_characters/e2e-01-standard/9acf6acdc1760cbe
```

```bash
npm run deformation -- run e2e-01-standard --mode validation
```

```bash
npm run deformation -- measure e2e-01-standard
```

`export` and `measure` need Blender 5.0.1 (`scripts/setup-blender.sh`). The other commands (`bench`, `temporal`,
`jumps`, `perf`, `psd`, `part2`, `diagnose`) are listed in [FEATURE_FLAGS.md](FEATURE_FLAGS.md) and in the header of
`src/cli/deformation.ts`. Without `--mode` a run takes its mode from `FAE_DEFORMATION`, which is `disabled` by default:
then nothing runs. `output/` does not survive the container, so a new container has to generate the characters and
export their rigs again before any of these commands has input.

## Where Part III stopped

The brief's six classes, plus "Measured and failing"; details and evidence in [PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md).

- **Implemented and tested:** CPU skinning (LBS, DQS, hybrid), with DQS matching Blender's to
  float32 rounding (≤ 0.001 mm; LBS and the hybrids are not compared with a Blender counterpart); the C10 mirror; `tension-relax` and
  `skin-contact` 1.0.0 with guards and diagnostics; run modes; fingerprints and result store; the output contract;
  the C10 diagnosis command; the Part II injection gate.
- **Implemented but experimental:** the default corrective stack itself (opt-in, not used by production); the
  `pose-space` corrective (`--psd`).
- **Benchmarked but not selected:** LBS, hybrid and per-part hybrid as the corrective base; pose-space correctives as
  a replacement for the solvers; extending the relaxation to the shoulder.
- **Prepared but not integrated:** the output contract for renderers (no renderer reads it); `production-opt-in`
  mode (refused while `PRODUCTION_STAGES_USE_DEFORMATION` is false).
- **Deferred:** renderer integration and delivery format (Part VI); muscle and soft-tissue simulation; facial
  deformation; the brief's S3-6 to S3-9.
- **Not verified:** cross-machine determinism; GPU or real-time cost; morphologies outside the sixteen bodies; rigs
  with other bone names; foot anchoring re-run on the corrected body.
- **Measured and failing:** temporal continuity of the default stack (H1, [TEMPORAL.md](TEMPORAL.md)); the fix is
  handed to Part IV.
