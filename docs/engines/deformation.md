# Deformation engine (Stage III Parts III–VI, opt-in)

**Purpose.** FAE's own character deformation layer for generated bodies: linear and dual quaternion skinning on CPU, a
hybrid of the two, a TypeScript mirror of the C10 deformation measures, a versioned corrective stack (tension
relaxation, joint volume, skin contact, and experimental pose-space correctives interpolated by RBF), corrections that
stay inside a budget of the motion of the skin near them on a track, per-corrective diagnostics, out-of-range
detection, deformation fingerprints, a result store and the deformation output contract. Part VI (0.6.0) made a new
default of it: hips, shoulder, thumb and contacts, never moving the head; a blend of the corrections over time missed
the rule set for it and was removed in 0.7.0 ([ADR-051](../deformation/adr/ADR-051-default-stack-and-opt-in-blend.md),
[TEMPORAL.md §11](../deformation/TEMPORAL.md)). 0.7.0 passes that rule with a path envelope, the default on a track:
H1 passes on the three measured tracks
([ADR-052](../deformation/adr/ADR-052-correction-within-a-budget-of-the-motion.md), §12). What follows is the history
before it. Part IV removed the yes-or-no decisions from the default correctives (`tension-relax` 2.0.0, `skin-contact`
2.0.0; on the motion engine's tracks the correction changes far faster than the skin, H1 FAIL for animation,
[TEMPORAL.md §8.9](../deformation/TEMPORAL.md); Part V measured the cause, §9.1), added an opt-in joint-volume
corrective and checks that refuse a body the engine was not measured on. Part V measured the cause (the default
`skin-contact` is continuous, but its iterated pair search amplifies the skin's motion up to 35×), added an
experimental volumetric `skin-contact` 3.0.0 without iteration (not the default: C10 337 of 384) and pure temporal
probes, and set the boundary that keeps corrected positions out of the `character-detail` engine's input (it reads
none; `skin-contact` 2.0.0 can move head vertices, 2.1.0 pins them, [TEMPORAL.md §10.13](../deformation/TEMPORAL.md))
([TEMPORAL.md §9](../deformation/TEMPORAL.md),
[ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)). Full documentation:
[docs/deformation/README.md](../deformation/README.md).

**Status.** Opt-in. No production stage calls it; it is registered in `src/pipeline/engines.ts` with `required: false`.
Its run modes default to `disabled`; `production-opt-in` is refused on every path while
`PRODUCTION_STAGES_USE_DEFORMATION` is false (renderer integration is Stage III Part VI, global stage 4). No production
render, approved project, ARCHIVE 001–003 or character-generation workflow uses it, and production skinning is unchanged
(Blender generator: preserve-volume DQS; Three.js: LBS by default). C10 remains an internal Stage 2 (global stage 3)
technical failure: the generator's own output is unchanged and still fails it; the engine's corrected positions are new
data measured against it ([C10_DIAGNOSIS.md](../deformation/C10_DIAGNOSIS.md)).

**How it is switched** ([ADR-048](../production/adr/ADR-048-engine-activation.md)). The manifest's `activation` is
`run-mode`: the mode is the `--mode` flag of `npm run deformation -- run`, else `FAE_DEFORMATION`, else `disabled`
(`resolveRunMode` in `src/core/run-mode.ts`; an unknown mode is an error, never a fallback). Its `production: false` is
the value `PRODUCTION_STAGES_USE_DEFORMATION` reads, so `production-opt-in` stays refused until a production stage
consumes the engine; [FEATURE_FLAGS.md](../deformation/FEATURE_FLAGS.md) is what opens it. `npm run fae -- engines`
prints the switch, the state now, whether a production consumes the engine and that document.

## Public interface (`src/engines/deformation/index.ts`)

| Export | Meaning |
|---|---|
| `manifest` | id `deformation`, version, contract |
| `resolveDeformationMode`, `DEFORMATION_MODES`, `PRODUCTION_STAGES_USE_DEFORMATION` | run modes (`modes.ts`) |
| `DeformationConfigSchema`, `CorrectiveSpecSchema`, `DeformationOutputSchema`, `DEFORMATION_FRAME` and types | the contract (`contracts.ts`) |
| `skin`, `skinLinear`, `skinDualQuaternion`, `skinHybrid`, `boneDualQuaternions`, `deformMatrices`, `vertexRotations` | skinning (`skinning.ts`) |
| `readRigExport`, `RIG_EXPORT_SCHEMA` | rig exports written by `blender/rig_tool.py export` |
| `c10Topology`, `measureC10Pose`, `regionOf`, `C10_REGIONS` | the C10 mirror (`c10-mirror.ts`) |
| `diagnoseC10Pose`, `contactKind`, `CONTACT_KINDS` | where a pose's C10 measures come from: new pairs by bone pair and kind of contact, folds by bone, extreme edges |
| `meshTopology`, `partOfBone`, `selfIntersectingPairs`, `trianglesIntersect` | mesh topology, body parts, exact triangle intersection |
| `localBases`, `poseFromBases`, `restBases`, `basisRotation`, `quatLog`, `quatExp`, `setBasisRotation` | forward kinematics in Blender's convention (`fk.ts`) |
| `fitRbf`, `evalRbf`, `rbfActivations`, `nearestCenterDistance`, `cholesky` | Gaussian RBF (`rbf.ts`) |
| `tensionRelax2`, `DEFAULT_TENSION_RELAX2`, `neighbourhoodLimits` | corrective `tension-relax` 2.0.0 (default, first and second stage): fixed neighbourhood limits and a mask-weighted projection, no guard rounds |
| `resolveContacts2`, `DEFAULT_CONTACT2`, `trianglePenetrationDepth`, `CONTACT2_VERSION`, `CONTACT21_VERSION` | corrective `skin-contact` 2.0.0 (the default until 0.5.0): one guard, Gauss-Seidel projection, post-guard; hands ignored; no head rule. `skin-contact` 2.1.0 (default, fourth stage): the same code with head vertices pinned |
| `resolveContacts3`, `prepareContact3`, `DEFAULT_CONTACT3`, `CONTACT3_SEGMENTS`, `CONTACT3_VERSION` and types | corrective `skin-contact` 3.0.0, experimental, selected by version only: volumetric segment profiles, a fixed two passes, no find–push iteration |
| `resolveContacts4`, `prepareContact4`, `surfaceField`, `closestPointOnTriangle`, `contact4Segment`, `DEFAULT_CONTACT4`, `CONTACT4_VERSION`, `DEFAULT_CONTACT41`, `CONTACT41_VERSION`, `CONTACT41_MAX_NORMAL_SWEEPS`, `contact4NormalSweeps` and types | correctives `skin-contact` 4.0.0 and 4.1.0, experimental, selected by version only: depth behind the partner segment's skinned surface, a fixed three passes; 4.1.0 adds `normalSweeps` (smoothed partner normals; 0 gives 4.0.0's bits) ([TEMPORAL.md](../deformation/TEMPORAL.md) §10) |
| `tensionRelax3`, `DEFAULT_TENSION_RELAX3`, `TENSION_RELAX3_VERSION`, `tensionRelaxCore` | corrective `tension-relax` 3.0.0, experimental: 2.0.0 with a continuous projection count; the shared core 2.0.0 also runs through |
| `correctiveSpecFromArg` | `id` or `id@version` from a command line to a corrective spec; unknown ids and versions refused |
| `correctionAt`, `deformTrack`, `bisectStep`, `subStepPath`, `correctionGain`, `vertexDistance`, `maxVertexDelta`, `regionCorrection`, `partMask`, `summariseSteps`, `TEMPORAL_PROBE_VERSION`, `H1_CRITERION`, `h1Step`, `h1StepVerdict` | temporal probes (`temporal-probe.ts`): pure functions of the poses they are given, no state |
| `tensionRelax`, `DEFAULT_TENSION_RELAX`, `resolveContacts`, `DEFAULT_CONTACT` | the 1.0.0 correctives, kept selectable by version for comparison ([TEMPORAL.md](../deformation/TEMPORAL.md)) |
| `jointVolume`, `DEFAULT_JOINT_VOLUME`, `JOINT_REGIONS`, `volumeAbout`, `jointPatchData`, `fadeFromHead`, `vertexNormals` | corrective `joint-volume` 1.1.0 (default, third stage, at the shoulder) and 1.0.0 (opt-in): restores the volume lost about a joint centre (shoulder, elbow, wrist, fingers, knee) |
| `trackDeformer`, `PATH_ENVELOPE`, `TEMPORAL_MODES`, `TEMPORAL_BLEND_VERSION` and types | a body along a track: skin posed at the time asked for, corrections solved at whole frames and kept inside a budget of the motion of the skin near each vertex (default; `src/core/path-envelope.ts`, `near-motion.ts`; the first result solves the whole track), or solved per instant; every result has arrays of its own; `temporal-blend.ts`; `fingerprintAt` covers every pose used |
| `contactDepth`, `windingAt` | how deep the skin lies inside itself (`contact-depth.ts`) |
| `bodySupport`, `unsupportedReason`, `bodyMeasures`, `hierarchyProblems`, `MEASURED_BODY_RANGE`, `assertSupported` | support checks (`support.ts`): rig identity, hierarchy and the measured body range; an unsupported body is refused, never silently corrected |
| `trainPoseSpace`, `evaluatePoseSpace`, `poseFeatures` | corrective `pose-space` 1.0.0 (experimental) |
| `poseSpaceModelToJson`, `poseSpaceModelFromJson` | the model file: plain arrays out, a checked model back (wrong schema, version, shape or a plain `JSON.stringify` file is refused) |
| `prepareBody`, `deformationConfig`, `deformPose`, `skinPose`, `faceRotations`, `CORRECTIVES`, `DEFAULT_CORRECTIVES` | a deformation of one pose with its diagnostics (`deform.ts`) |
| `bodyFromExport`, `runDeformation`, `runFingerprint`, `modelFingerprints` | a run over poses with its result store (`run.ts`); the run fingerprint includes the content hash of each pose-space model in use |
| `bodyIdentity`, `configFingerprint`, `poseFingerprint`, `SKINNING_VERSION` | fingerprints (`fingerprint.ts`) |

Experiments (`experiments.ts`, exported from `index.ts` so that the CLI reaches them through the public entry; used by
the CLI only): `benchSkinning`, `temporalSequence`, `interpolatePose`, `seededRandom`, `psdExperiment`,
`trainingGrid`, `perfScaling`, `subdivideBody`, `jumpProbe`, `jointBench`, `jointBenchStacks`.

## Dependencies

`core` only; no other engine. No npm dependency. Blender (5.0.1) is used only by the CLI commands `export` and
`measure` (`src/engines/deformation/blender/rig_tool.py`), which read a generated character's `request.json` and
`result.json` and never write a character's files. The CLI command `part2` imports the physics engine's
`readDressed` and `runDressed` to run the Part II regression gate; the engine itself does not.

## Configuration

- `FAE_DEFORMATION`: `disabled` (default), `preview` or `validation`. A `--mode` flag wins. Production use cannot be
  set from the environment ([FEATURE_FLAGS.md](../deformation/FEATURE_FLAGS.md)).
- Config (`DeformationConfigSchema`): `skinning` (`dual-quaternion` default, `linear`, `hybrid`), `hybridDefault` and
  `hybridByPart`, `correctives` (id, version, enabled, options; default: the four stages of `DEFAULT_CORRECTIVES`),
  `temporal` (`path-envelope` default, `per-pose`), `quality`. Unknown correctives, versions and options are refused,
  and so is an option value of another kind than the corrective's default (a string for a number, a non-finite
  number); ranges are not checked.
- Results: `output/_deformation/<character>/runs/<mode>-<fingerprint>/` (`deformation.json`, `positions.bin`,
  `positions.json`), `latest-run.txt`; rig exports in `output/_deformation/<character>/rig/`
  ([CACHE.md](../deformation/CACHE.md)).
- Commands: `npm run deformation -- export | run | measure | bench | temporal | jumps | perf | psd | part2 | diagnose |
  joints | track | bisect | substep | gain | h1` (`src/cli/deformation.ts`).

## Tests

- `tests/deformation-engine.test.ts` (25): modes and isolation (no production code reaches the engine), LBS/DQS on
  a two-bone rig, weight normalisation, vertex rotations, quaternion conversions, joint-patch volume, subdivision for
  the density benchmark, reproducible random temporal sequences, the jump probe (sub-steps, each corrective alone,
  refusals), forward kinematics, RBF, triangle intersection, the
  C10 diagnosis (pairs by bone and kind of contact, extreme edges), tension relaxation at rest and on a strained
  sheet, skin contact on a local press (pairs decrease, deterministic, ignored parts), the stretch, edge-range and
  polygon-fold guards, config refusals (unknown ids, versions, options, option values of the wrong kind) and
  fingerprints, body identity, the result store (read back with its diagnostics, stale or broken files ignored),
  plain skinning without correctives and zero correction in the bind pose, and the pose-space model (reproduces its
  training correction, survives a file round trip bit-equal, bad files refused, model content in the fingerprint);
  synthetic geometry, no output needed.
- `tests/deformation-skinning.test.ts` (35; helpers in `tests/deformation-skinning-fixture.ts`): what the header of
  `skinning.ts` promises, item by item, on random rigs with rotation, scale, shear and float32 noise, against slow
  reference versions of the published formulas; the nearest rotation against an independent iteration; determinism,
  no NaN, unused slots, opposite signs, half turns; less than 50 ms of processor time for a whole body. One of the 35 compares every stored
  rig export with Blender's positions (LBS within 0.001 mm, DQS within 0.05 mm and within 0.003 mm of what Blender's own
  two results differ by); it is SKIPPED where no rig export exists (CI).
- `tests/deformation-temporal.test.ts` (7): the default stack ids, versions and options, and a pin of its bits (a pose, and
  frames of a track with the path envelope) on a small body where every stage works; on a pressed-sheet fixture
  the largest per-step change of `skin-contact` 2.0.0 falls as the sampling gets finer while 1.0.0 keeps a jump, and
  the same for `tension-relax` on a hinge fixture; v2 correctives are bit-for-bit repeatable and pinned to recorded
  hashes; `skin-contact` 2.1.0's pinned code path gives 2.0.0's recorded hash and sweep on the pressed sheets.
- `tests/deformation-contact3.test.ts` (9) and `tests/deformation-contact4.test.ts` (20) (shared thigh fixture
  `tests/deformation-thigh-fixture.ts`): the experimental `skin-contact` 3.0.0, 4.0.0 and 4.1.0 and `tension-relax`
  3.0.0 — registration (not in the default stack), continuity under halving steps, bounded gain, no hidden state;
  4.1.0's defaults, its refusals of bad `normalSweeps` values, its output with `normalSweeps` 0 pinned to 4.0.0's bits;
  `tension-relax` 2.0.0's output pinned to the bits before the `tensionRelaxCore` refactor; the H1 criterion helpers.
- `tests/deformation-track.test.ts` (16): a forearm that slides along the trunk. H1 passes where the same corrections
  solved for every pose fail it, the change stays inside the budget of each vertex and no contact comes in, no bit
  changes in a hold, a contact that stands still is not let go when another part of the body starts to move, a caller
  that writes into a result changes no later one, any order, a cold start and a frame alone give the same bits, the
  ends, the fingerprint. `motionNear` against a search over all pairs. The contact depth measure.
- `tests/path-envelope.test.ts` (9): `src/core/path-envelope.ts` on random corrections with a budget for each point:
  the step limit for any input, no change where the budget is 0, the definition written down again without shortcuts
  gives the same bits, a frame inside the budget keeps its own value, the smallest envelope where the corrections have
  one direction, any order, the ends of a track, and the refusals.
- `tests/deformation-head-boundary.test.ts` (12; fixtures in `tests/deformation-head-fixture.ts`: a forearm tube
  pressed into a head tube, and a connected neck tube with torso and head rings): `skin-contact` 2.1.0, 3.0.0, 4.0.0 and 4.1.0, alone and after `tension-relax` (2.0.0 for 2.1.0,
  3.0.0 for 4.x), move no head vertex while the forearm is within reach, nor does the default stack; `skin-contact` 2.0.0 does move
  head vertices there (shown to fail the 2.1.0 assertion); 2.1.0 still pushes the forearm, and gives 2.0.0's bits on the thigh fixture alone and after `tension-relax`;
  on the connected neck it keeps the head at 0 where 2.0.0 moves it by spread alone, and lets no need spread from the
  head into the torso (one test per half of the pin, each failing when that half is deleted).
- `tests/deformation-joint-volume.test.ts` (9): its place in the default stack, 1.1.0's fade at the head (and a neck that
  1.0.0 moves and 1.1.0 does not), patches and refusals, no
  change at bind pose or under rigid motion, collapse restored toward the target, `loss` leaves gains alone, no
  jump at the deadband, the per-vertex offset bound.
- `tests/deformation-support.test.ts` (7): renamed, missing and extra bones, an invalid hierarchy, proportions
  outside the measured range, and a run refused rather than reported as corrected.
- `tests/deformation-broadphase.test.ts`: the grid broad phase of `selfIntersectingPairs` returns exactly the
  brute-force pairs, with and without a vertex filter.
- `tests/deformation-c10.test.ts` (4): on the real rig export of one named body, bench-01-athletic-tall, DQS within
  0.01 mm of Blender (per body in [ADR-016](../deformation/adr/ADR-016-skinning.md)), the C10 mirror against Blender's
  measures, and the corrected `sit` pose passing C10 with the production rule; on e2e-03-senior-petite, the default stack against
  0.5.0's (fewer pairs in the hand, a smaller loss at the raised shoulder, no head vertex moved, no check lost). SKIPPED
  where those rig exports do not exist in `output/_deformation/` (CI).

## Changelog

- 0.7.0, contract 2.2.0 — Stage III Part VI,
  [ADR-052](../deformation/adr/ADR-052-correction-within-a-budget-of-the-motion.md): `config.temporal` has the value
  `path-envelope` and it is the default: on a track a vertex's correction changes from frame to frame by at most 0.8
  of the largest motion of the skin within 50 mm of it (0.25 mm where that is less), at most 8 mm, and not at all in a
  hold; every frame that keeps this on its own keeps its correction bit for bit. H1 passes on the three tracks of its
  rule; on one other motion one clause misses by 0.006 % (TEMPORAL.md §12.10). The value `key-blend` and `blendFrames`
  of 0.6.0 are gone; no released version had them. The thumb stage of the default stack works on stretched skin only
  (`strain: 'stretch'`). A single pose is solved as before but for the thumb stage. The behaviour of 0.6.0 stays
  selectable: `--temporal per-pose`, and `strain: 'both'` for the thumb stage in the configuration.
- 0.6.0, contract 2.1.0 (additive) — Stage III Part VI, [ADR-051](../deformation/adr/ADR-051-default-stack-and-opt-in-blend.md):
  a new default stack (`tension-relax` 2.0.0 at hips and shoulders and again at the thumb, `joint-volume` 1.1.0 at the
  shoulder, `skin-contact` 2.1.0) that never moves the head; `joint-volume` 1.1.0, whose weights fade to zero at the head;
  `config.temporal` and `trackDeformer`: on a track the corrections are solved per pose (default) or, opt-in, at whole
  frames and blended over time;
  track probes with contact depth and folded faces of the output. The default of 0.5.0 stays selectable:
  `--correctives tension-relax@2.0.0,skin-contact@2.0.0`.
- 0.5.0, contract 2.0.0 — Stage III Part VI: the skinning functions (`skinLinear`, `boneDualQuaternions`,
  `skinDualQuaternion`, `vertexRotations` and the rotation helpers behind them) written again from the published method,
  independent of any other implementation; `SKINNING_VERSION` 2.0.0. The bone's rotation is the one nearest to its deform
  matrix, everything else in the matrix acts first, about the bone's own joint, and signs are taken against the influence
  with the largest weight. A vertex with one influence lands where its bone's matrix puts it. DQS positions move by at
  most 0.023 mm; the distance from Blender's is 0.0007 to 0.0078 mm on 14 of 16 rig exports, 0.0121 and 0.0227 mm on
  the other two, almost all of it between Blender's own two results
  ([ADR-016](../deformation/adr/ADR-016-skinning.md), amendment). No C10 check of the mirror changes; C5 in the Part II gate
  was 89 of 91 with garment fit 1.0.0 (91 of 91 with 1.1.0 and the default stack of 0.7.0,
  [PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md)). Contract 2.0.0 because the exported type
  `BoneDualQuaternions` has other fields (`count`, `rigid`, `stretch`); no other engine reads it, and `motion` and
  `character-detail` now depend on `^2.0.0`. Every stored run gets a new fingerprint.
- 0.4.0, contract 1.4.0 — Stage III Rounds F and G (additive; the engine version stays 0.4.0 because it is hashed into
  every configuration fingerprint, and no existing configuration changes: a test pins the default's fingerprint). Round G:
  experimental corrective `skin-contact` 2.1.0, by version only and never the default: 2.0.0 with head vertices
  pinned (never test, never move), 2.0.0's bits wherever 2.0.0 moves no head vertex (95 of 96 C10 poses). It answers
  the measured finding that the default 2.0.0 moves head vertices when a limb or the torso reaches the head (1.85 mm
  on one of 96 C10 poses, 7.7–21.3 mm on the head fixture); Part V is unaffected (it reads no corrected positions);
  making 2.1.0 the default is an owner decision ([TEMPORAL.md §10.13](../deformation/TEMPORAL.md)). Round F:
  experimental corrective `skin-contact` 4.1.0, by version only
  and never the default: 4.0.0 plus `normalSweeps` (smoothed partner normals; 0 gives 4.0.0's bits), Round C's
  measurement committed as code. With `tension-relax` 3.0.0 in front it passes the H1 criterion at every probed step
  and is less effective than the default; one bounded attempt found no stack that passes H1 and is as effective as the
  default. `DEFAULT_CORRECTIVES`, its output and 4.0.0's and `tension-relax` 3.0.0's outputs unchanged. The head rule
  is now tested on a fixture that can fail (`skin-contact` 2.0.0 has none). Corrections to §10 of TEMPORAL.md (test
  counts, what the bit-identity comparison covered, cost ratios)
  ([TEMPORAL.md §10.12](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)
  Round F amendment).
- 0.4.0 — Stage III Round A (contract 1.3.0, additive): experimental correctives `skin-contact` 4.0.0 (depth behind
  the partner segment's skinned surface, three fixed passes) and `tension-relax` 3.0.0 (continuous projection count),
  by version only; `DEFAULT_CORRECTIVES` unchanged and its output bit-identical (`tension-relax2.ts` now shares
  `tensionRelaxCore`). Temporal probes 1.1.0: the written H1 criterion (`H1_CRITERION`, `h1StepVerdict`, `h1Step`),
  pairs counted on the corrected output (`track --output-pairs`), CLI `h1`. No measured stack passes H1
  ([TEMPORAL.md §10](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)
  amendment).
- 0.3.0 — Stage III Part V (contract 1.2.0, additive): corrective `skin-contact` 3.0.0 (experimental, by version only;
  `DEFAULT_CORRECTIVES` unchanged), the temporal probes (`temporal-probe.ts`) and the CLI commands `track`, `bisect`,
  `substep`, `gain` with `--correctives id@version` and `--options <json>`; `correctiveSpecFromArg`. Root cause of H1 on
  animation measured; the default stack is still FAIL there ([TEMPORAL.md §9](../deformation/TEMPORAL.md),
  [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)).
- 0.2.0 — Stage III Part IV (contract 1.1.0): `tension-relax` 2.0.0 and `skin-contact` 2.0.0 become the default
  stack, with no discrete decision left that can switch between neighbouring poses (H1;
  [TEMPORAL.md §8](../deformation/TEMPORAL.md)); the 1.0.0 versions remain selectable. Opt-in corrective
  `joint-volume` 1.0.0 and the `joints` benchmark command. Support checks (rig identity, hierarchy, measured body
  range): an unsupported body is refused with its reason, and a run output gains the optional `body` field (contract
  1.1.0, additive). The broad phase of `selfIntersectingPairs` uses numeric grid keys and a home-cell rule instead of
  a pair set: about 5.5× faster with identical output (`skin-contact` 0.5–0.7 s per pose instead of 3–4 s).
- 0.1.0 — first version (Stage III Part III, contract 1.0.0): skinning (LBS, DQS with Blender's scale path,
  hybrid), rig export and Blender measure tool, C10 mirror, correctives `tension-relax` 1.0.0, `skin-contact` 1.0.0
  and `pose-space` 1.0.0 (experimental), run modes (default disabled), fingerprints and result store, output
  contract `fae.deformation.output/1`, CLI `npm run deformation`, benchmarks in `docs/deformation/benchmarks/`.
  Fixed before the first commit: the pose-space model file lost its Float64Arrays in `JSON.stringify` (a loaded
  model corrected nothing); the run fingerprint did not include the model content (a retrained model under the same
  file name could hit a stale run); option values were not checked for kind.

## Versioning and rollback

- Engine version and contract live in `src/engines/deformation/manifest.ts`; each corrective has its own version, and
  `SKINNING_VERSION` versions the skinning. All are in every fingerprint, so a change invalidates stored runs.
- Roll back this engine alone: `git checkout <commit> -- src/engines/deformation src/cli/deformation.ts` and remove
  the manifest from `src/pipeline/engines.ts`, then `npm run check`.
