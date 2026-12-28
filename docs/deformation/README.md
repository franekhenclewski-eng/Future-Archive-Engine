# Deformation engine documentation (Stage III Parts III–V)

Stage III Part III (global stage 4) added an opt-in character deformation engine (`src/engines/deformation/`):
linear and dual quaternion skinning on CPU, a versioned corrective stack with diagnostics, a TypeScript mirror of the C10
measures, fingerprints, a result store and an output contract. Its primary target was C10, the generator's deformation
gate.

**Status in one paragraph.** The engine is disabled by default and no production stage, approved project, ARCHIVE
001–003 or character-generation workflow calls it. Production skinning is unchanged (Blender generator:
preserve-volume DQS; Three.js: LBS by default; DQS was not enabled anywhere). C10 is unchanged (measure, rule,
thresholds, poses, references). With the engine's positions, C10 passes on the three e2e bodies in Blender's own
measure (18, 20, 18 → 24 of 24) and on 14 of 16 bodies in the mirror (326 → 382 of 384 checks; nothing that passed
before fails). The generator's own C10 verdict is unchanged, because no production path uses those positions yet
(Part VI). The Part II gate with the corrected body kept C5 at 89 of 91 with garment fit 1.0.0, with the same two
failures; one of them (e2e-02 `sit` layer) got worse in degree. The correction is repeatable but not continuous in the
pose: it can jump by up to 22 mm between nearby poses ([TEMPORAL.md](TEMPORAL.md)). Part III is not complete by its own
acceptance criteria. Internal Stage 2 (global stage 3), C5, C7, C10, C11 and C15 are not accepted.

**Part IV in one paragraph.** Engine 0.2.0, still disabled by default. The default correctives were rewritten without
yes-or-no decisions (`tension-relax` and `skin-contact` 2.0.0, [ADR-026](adr/ADR-026-continuous-correctives.md)): the
largest change per frame falls from 21.98 to 9.95 mm on the same 12 sequences and no sub-step carries a frame's change
([TEMPORAL.md §8](TEMPORAL.md)); **but on the motion engine's tracks the correction changes far faster than the
skin** (up to 25.9 mm per frame while walking, far above the skin's motion at 1/256 of a frame; H1 remains FAIL for
animation, [TEMPORAL.md §8.9](TEMPORAL.md); Part V found it continuous there, with a gain up to 35 × the skin's motion
from the iterated pair search, §9.1), at a cost of 3 C10 checks (379 of 384 in the mirror; 1.0.0 382) and, in Blender's
authoritative measure, one: e2e-03 `P0` by one finger pair (71 of 72; Part III 72). Pairs inside one hand are no
longer corrected. Part II gate with garment fit 1.0.0: C5 90 of 91, e2e-02 `sit` layer 2.42 % still failing, e2e-03
`reach` now passing ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)). A joint-volume corrective is opt-in, not default,
because it breaks C10 checks in `overhead` ([ADR-027](adr/ADR-027-joint-volume-and-support.md)). Rigs and bodies the correctives
cannot run on are refused with the reason ([MORPHOLOGY.md](MORPHOLOGY.md) §5). The motion engine of Part IV is
documented in [../motion/README.md](../motion/README.md).

**Since Stage III Part VI (global stage 4).** The numbers above are kept as they were recorded. Package X4 measured
C10 in Blender (5.0.1, the authoritative measure) on all sixteen bodies with the default stack: 326 → 378 of 384, the
three e2e bodies 71 of 72 as before; and the stacks measured only in the mirror until then (`skin-contact` 3.0.0,
S4n1, S4n2, `skin-contact` 2.1.0) on the three e2e bodies. Those rows are in `benchmarks/c10.json` (`blender`),
written by `npx tsx scripts/blender-validation.mjs --write-c10`
([../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md)). The engine stays validation-only: how
it would be switched on for productions is [ADR-048](../production/adr/ADR-048-engine-activation.md).

**Skinning 2.0.0 (Part VI, engine 0.5.0).** The skinning functions are written again from the published method,
independent of any other implementation. Positions move by at most 0.023 mm. In the mirror no C10 check changes (DQS alone
326, default stack 379 of 384); the Part II gate is, with garment fit 1.0.0, at C5 89 of 91, because e2e-03 `reach` collar is on its limit and
turns on differences of a micrometre ([ADR-016](adr/ADR-016-skinning.md), amendment;
[PART2_INTEGRATION.md](PART2_INTEGRATION.md), "Skinning 2.0.0"). Four H1 steps measured again keep their verdicts
(ADR-016). Every other figure in these documents was measured with skinning 1.0.0.

**A new default stack; a blend over time, opt-in (Part VI, engine 0.6.0).** The default stack now corrects the hip, the
shoulder, the thumb and contacts, and never moves the head ([CORRECTIVES.md](CORRECTIVES.md), "The default stack of
engine 0.6.0"; [ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md)). C10: 381 of 384
in Blender and in the mirror on sixteen bodies, 72 of 72 on the three e2e bodies, no check lost. The raised shoulder loses 13.7
to 24.5 % of its volume instead of 27.9 to 42.6 %. **H1 stays FAIL:** a blend of the corrections over time was built and measured on whole motion tracks, missed the
rule committed before the runs, and was opt-in until engine 0.7.0 removed it ([TEMPORAL.md](TEMPORAL.md) §11). Statements in the other documents about
"the default stack" that name no version mean the stack of their part.

**The correction stays inside a budget of the skin's motion (Part VI, engine 0.7.0).** On a track every frame keeps
the correction solved for its pose unless it would change by more than 0.8 of what the skin within 50 mm of that
vertex moves in that step (0.25 mm where that is less, and nothing at all while the whole body stands still), or by
more than 8 mm; only there it is led in and out ([ADR-052](adr/ADR-052-correction-within-a-budget-of-the-motion.md)).
The largest change from frame to frame falls from 12.96, 25.85 and 17.48 mm to 8.00 mm on the three e2e bodies, with
no more contact pairs, depth or folds than the stack of 0.5.0. **H1 passes for the default** on these three tracks, by
the rule that the blend of 0.6.0 had missed ([TEMPORAL.md](TEMPORAL.md) §12). The thumb stage works on stretched skin
only, which takes the additional pairs out of the held grip of e2e-02. The jumps are spread over several frames, so
large steps are smaller but hardly fewer (§12.9), and contact between two frames is not solved (§12.6). On one motion
outside the rule the mean contact depth is 0.006 % above the stack of 0.5.0, the other clauses hold (§12.10). The
engine stays disabled by default.

## Documents

| document | what it holds |
| --- | --- |
| [AUDIT.md](AUDIT.md) | audit before code: rig, weights, how each renderer skins, how C10 is measured, what Part II reads, conventions, findings left unchanged |
| [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md) | every C10 failure traced to a cause, the result in Blender and in the mirror, what the result is and is not |
| [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md) | LBS, DQS, hybrid and per-part hybrid against Blender, with and without correctives; renders of corrected bodies |
| [CORRECTIVES.md](CORRECTIVES.md) | the corrective stack: `tension-relax`, `skin-contact` (1.0.0 and 2.0.0), `joint-volume`, `pose-space`; the default stack of engines 0.6.0 and 0.7.0; guards, diagnostics, determinism, limitations, authoring |
| [POSE_SPACE.md](POSE_SPACE.md) | the pose-space (RBF) experiment: training grid, results on poses it did not see, why it is not selected |
| [MORPHOLOGY.md](MORPHOLOGY.md) | skin surface (geometry vs shader), the sixteen bodies, per-body results, supported range, what is detected, limitations |
| [TEMPORAL.md](TEMPORAL.md) | frame-to-frame continuity of the corrections on interpolated and random sequences, sub-step jump probes, repeatability; Part III (H1 fails), the Part IV fix (§8), Part V's cause and `skin-contact` 3.0.0 (§9), Round A's H1 criterion, `skin-contact` 4.0.0 and `tension-relax` 3.0.0 (§10), Rounds C, F and G (§10.11–10.13: 4.1.0, 2.1.0, the head); Part VI's rule and result for the blend over time (§11) and for the path envelope, the default on a track (§12) |
| [PART2_INTEGRATION.md](PART2_INTEGRATION.md) | the Part II regression gate with the corrected body: C5, G04–G13, the two C5 failures of garment fit 1.0.0 one by one, both passing with 1.1.0 |
| [PERFORMANCE.md](PERFORMANCE.md) | timing and memory per stage, per corrective and per mesh density |
| [CACHE.md](CACHE.md) | fingerprints, the result store, when a stored run is reused, determinism and its limits |
| [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md) | `fae.deformation.output/1`, the rig export, and the renderer interoperability investigation |
| [FEATURE_FLAGS.md](FEATURE_FLAGS.md) | run modes (`disabled` default, `preview`, `validation`, refused `production-opt-in`), flags, refusals, isolation |
| [PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md) | the brief's acceptance groups A–L, each PASS, PARTIAL, FAIL, NOT VERIFIED or DEFERRED with evidence |
| [adr/README.md](adr/README.md) | decision records ADR-015 to ADR-028, ADR-051 and ADR-052 |
| [../engines/deformation.md](../engines/deformation.md) | engine page: public interface, dependencies, configuration, tests, versioning and rollback |

Measured data are in `docs/deformation/benchmarks/` (`c10.json`, `c10-diagnosis.json`, `skinning.json`,
`part2-gate.json`, `part2-identity.json`, `temporal.json`, `temporal-jumps.json`, `temporal-pose-space.json`,
`pose-space.json`, `pose-space-e2e-01.json`, `performance.json`; Part IV: `temporal-part4.json`,
`temporal-jumps-part4.json`, `temporal-jumps-sub64-part4.json`, `c10-part4.json`, `part2-gate-part4.json`,
`performance-part4.json`, `joint-volume-part4.json`, `feet-part4.json`, `motion-track-part4.json`; Part V:
`motion-track-part5.json`, `motion-track-h1.json`; Part VI: `joint-volume-part6.json`, `c10-part6.json`,
`part2-gate-part6.json`, `motion-track-part6.json`, and for engine 0.7.0 `joint-volume-part6b.json`, `c10-part6b.json`,
`part2-gate-part6b.json`, `motion-track-part6b.json`, and with garment fit 1.1.0 `part2-gate-part6-fit11.json`). Each,
except `c10.json`, was written by the command named in the document that quotes it, in one container (4 vCPU); none was
edited by hand (`pose-space-e2e-01.json` and `part2-gate-part6-fit11.json` were written to a scratch path and copied
unchanged); `c10.json` was put together from the results of `measure` and `run` outside the
CLI (its three rows of corrective stack 1.0.0; since Stage III Part VI (global stage 4) the Blender rows are written
by `scripts/blender-validation.mjs --write-c10`,
[../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md)).
Of the Part IV files, `c10-part4.json` was put together by a session script from the mirror (its `note` says how),
`joint-volume-part4.json` is the `joints` output with per-pose finger patches dropped for size, and `feet-part4.json`
was written by `npm run physics -- feet` ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)); `motion-track-part4.json` was put
together by a session script from per-body runs of the motion engine's reference track (its `note` says how;
[TEMPORAL.md](TEMPORAL.md) §8.9). The contact sheet `corrected-bodies.jpg` illustrates the correction on five
poses ([SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md) "Renders"); `corrected-bodies-part4.jpg` compares before, 1.0.0 and
2.0.0 on six poses, and `motion-track-part4.jpg` shows the correction and its change per frame on six walking
frames of e2e-02 (TEMPORAL §8.9, "Visual check"). Of the Part VI files, `c10-part6.json` (the
results of `run` and `measure`), `joint-volume-part6.json` (the `joints` output, compacted) and `motion-track-part6.json`
(the judged frames of the three tracks) were put together by session scripts; their `note` says how. The same holds for the
three files of the same names with `part6b`.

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

The brief's six classes, plus "Measured and failing", with what Part VI (engines 0.6.0 and 0.7.0) changed in them;
details and evidence in [PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md).

- **Implemented and tested:** CPU skinning (LBS, DQS, hybrid), with DQS matching Blender's to
  float32 rounding (≤ 0.001 mm on the three e2e bodies, with skinning 1.0.0; 2.0.0 per body in [ADR-016](adr/ADR-016-skinning.md); LBS and the hybrids are not compared with a Blender counterpart); the C10 mirror; `tension-relax` and
  `skin-contact` 1.0.0 with guards and diagnostics; run modes; fingerprints and result store; the output contract;
  the C10 diagnosis command; the Part II injection gate.
- **Implemented but experimental:** the default corrective stack itself (opt-in, not used by production); the
  `pose-space` corrective (`--psd`).
- **Benchmarked but not selected:** LBS, hybrid and per-part hybrid as the corrective base; pose-space correctives as
  a replacement for the solvers. (Extending the relaxation to the shoulder was in this class; it is part of the
  default stack since engine 0.6.0.)
- **Prepared but not integrated:** the output contract for renderers (no renderer reads it); `production-opt-in`
  mode (refused while `PRODUCTION_STAGES_USE_DEFORMATION` is false).
- **Deferred:** renderer integration and delivery format (Part VI); muscle and soft-tissue simulation; facial
  deformation; the brief's S3-6 to S3-9.
- **Not verified:** determinism on another CPU architecture, and of the real bodies on a second machine (the default
  stack on a small body is pinned and CI repeats it, [CACHE.md](CACHE.md)); GPU or real-time cost; morphologies
  outside the sixteen bodies; rigs with other bone names; foot anchoring re-run on the corrected body.
- **Measured and failing:** three of the 384 C10 checks, all on bench bodies ([CORRECTIVES.md](CORRECTIVES.md), "What
  still fails"). The two C5 checks of the Part II gate that failed with garment fit 1.0.0 pass with 1.1.0
  ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)).
- **Failing at the end of Part III, passing now:** temporal continuity of the default stack (H1). It passes since
  engine 0.7.0 on the three measured tracks ([TEMPORAL.md](TEMPORAL.md) §12); solved for every pose on its own
  (`--temporal per-pose`) it still fails.

*Part V benchmark files.* `motion-track-part5.json` and `motion-track-h1.json` were measured on the motion engine's
tracks of their time; their e2e-02 and e2e-03 tracks (`5d8dcaa8…`, `4ca140fb…`) stopped at `grasp-choice`. Each file
ends with a `currentCliTracks` record, appended by a session script in the Part V docs consolidation (its `note` says
how), that names the track hashes the CLI produces at e5c6074 (e2e-01 unchanged; e2e-02 and e2e-03 now complete the
cup scenario). Deformation results on those e2e-02 and e2e-03 tracks are in the Part VI files.
