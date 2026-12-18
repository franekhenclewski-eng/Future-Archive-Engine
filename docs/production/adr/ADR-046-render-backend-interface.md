# ADR-046. Render-backend interface: one registry for the render stage, the job planner, the shot renderer and backend QC

**Status.** Accepted (draft). Stage III Part VI, package X16. Behaviour-neutral: the backend plans, the shot keys, the
job slots, memory and attempts, the recorded shot state and the Three.js intermediate are the same before and after
(gates E1–E4 below). The differences that exist are listed under "Behaviour differences": five are not reachable
with a valid spec and configuration, the two backends of today and the stage's default dependencies; the other is a
provenance text of the production plan.

## Problem

Part VI wrote the render path as a job graph (docs/production/adr/ADR-036-job-model.md) with kept frames
(docs/production/adr/ADR-037-frame-persistence.md) and resource admission
(docs/production/adr/ADR-043-resources-retention.md). Every one of those modules chose what to do for a shot by the
name of its backend. A third backend needed edits in six orchestration files besides the two schema enums. At the base
of this change (`part6-integration` a776401) the backend detail sat in shared code here:

| # | Where (a776401) | What leaked | Now |
|---|---|---|---|
| L1 | `shot-render.ts:206-284` | dispatch `if (plan.backend === 'cycles')`; the Cycles report mapped field by field into `ShotState.cycles`; the Three.js frame paths | each backend's `render` (`render-backends/threejs.ts`, `render-backends/cycles.ts`); `renderOneShot` keeps the common part |
| L2 | `stages/render.ts:183-190, 208, 233` | the key salt chosen by name; `needModels` and the models of a shot by name; kept frames by name | `keySalt`, `models` and `frames` of the shot's backend |
| L3 | `jobs.ts:168-174, 180, 260, 269` | slots, Blender memory and attempts chosen by name | each backend's `job`; `planJobs` takes `needsOf` |
| L4 | `backends.ts:22-23, 67-93` | the plan type carried `BlenderInstall`, device and profile; Blender was probed inline in `planBackends` | `prepare` of the Cycles backend; `planBackends` asks every registered backend |
| L5 | `backends.ts:96-151` | `backendChecks` was Cycles code in shared QC | `checks` of each backend; `backendChecks` keeps the shared check and concatenates |
| L6 | `shot-render.ts:85` | the frame policy by name (`frameModeOf`) | `frames: 'always' \| 'configurable'`; `frameModeOf` stays as a by-name wrapper for the production plan |

## Alternatives

- **Leave the names in place and document them.** Criterion C of the Part VI brief ("shared renderer interface",
  "backend-specific details do not unnecessarily leak", "future backend extensibility") would stay partial, and the
  names had just been copied into a new place (`planJobs`).
- **An interface in the engines** (`src/engines/render`, `src/engines/cycles`). The engines are activated and versioned
  on their own (docs/production/adr/ADR-048-engine-activation.md); the render job, the frame policy, the key and the
  state record are pipeline concepts. An engine-level interface would move pipeline policy into two engines.
- **A plug-in loader** (backends found at run time). Nothing needs it: a backend is code in this repository, reviewed
  and tested with it.
- **Chosen: a small interface and a registry in the pipeline layer** (`src/pipeline/render-backends/`), wrapping the
  two existing render functions. The code moved; it was not rewritten.

## Decision

`src/pipeline/render-backends/types.ts` defines `RenderBackend`; `src/pipeline/render-backends/index.ts` holds
`RENDER_BACKENDS` (Three.js first: the fallback) and `backendOf(name, registry)`. A backend has:

| Member | What it is | Asked by |
|---|---|---|
| `name`, `label` | the registered name (a `RenderBackendName`) and how people call it | QC detail, logs |
| `capabilities` | `native \| approximate \| none` for each feature below (the look library's vocabulary) | the capability table, future planning |
| `frames` | `'always'` (Cycles: frames are always kept, a shot resumes) or `'configurable'` (Three.js: `--frames`, the tier) | `frameModeFor` in the shot renderer and the stage |
| `job` | slots, memory and retry of one render job | `planJobs` through `needsOf` |
| `models` | draws the shared identity models (its keys then carry them) | the stage |
| `fallback`, `switch` | the one backend every shot falls back to; an opt-in backend's switch and its reason when off | `planBackends`, `backendIssues` |
| `settings(quality)` | a flat, labelled record of the tier's settings and its profile hash | tests today; the run's configuration record later |
| `blockers(spec, shot)` | what in a shot it cannot draw (pure) | `backendCandidates`, `backendIssues` |
| `prepare(input)` | once per run: its part of the plan for the shots that asked for it, or why it cannot draw them | `planBackends` |
| `keySalt(plan, { models })` | what it adds to `visualShotKey`; `undefined` adds nothing | the stage |
| `render(request, plan)` | draws one shot from a `ShotRenderRequest`: the common result, the kept-frame record, its own state record | `renderOneShot` |
| `checks(spec, shots)` | its QC checks over a film | `backendChecks` |

`renderOneShot` builds the `ShotRenderRequest` (run, shot, timing, browser session, output file, frame mode, frame
range, policy, run tag, key, models, logger, Blender slot, and the callbacks for frames, verification and journal
events), calls `backend.render`, refuses a result that names another file than the shot file (`request.outFile`: the
file the stage hands on and the next run verifies), verifies the shot file when the backend never called
`request.verify`, and writes the `ShotState` with the same fields in the same order as before
(`tests/render-stage-parity.test.ts` compares the field list). The render stage plans with the registry it is given
(`RenderStageDeps.backends`, handed to its `planBackends`), so a plan names only backends the stage can look up.

### Capabilities

On the production path of each backend today. `approximate` means a documented difference, `none` that the backend
does not reproduce the feature. `tests/render-backends.test.ts` parses this table and compares it with the registry.

| Feature | Three.js | Cycles | Evidence |
|---|---|---|---|
| `motionBlur` | none | native | Three.js has no motion blur (`src/core/look/camera.ts` header, docs/CAMERA.md); Cycles `use_motion_blur` from the profile or the shutter (`render_contract.py:497`) |
| `depthOfField` | approximate | native | `BokehPass` (`post.ts:187`); Cycles camera depth of field (`render_contract.py:260`) |
| `volumetrics` | approximate | native | `FogExp2` and the opt-in in-scattering pass (`inscatter.ts`); a Cycles volume when the profile allows it (`render_contract.py:217, 489`). The look library's atmosphere profiles say the same |
| `denoising` | none | native | no denoiser in the Three.js post stack; OpenImageDenoise per profile (`render_contract.py:483`) |
| `ambientOcclusion` | approximate | native | `GTAOPass` on the tiers that enable it (`post.ts:178`) and the rig's occlusion factor (`src/core/look/lighting.ts`); traced in Cycles |
| `bounceLight` | approximate | native | the environment probe as ambient (`probe.ts`); `max_bounces` per profile (`render_contract.py:485`) |
| `refraction` | approximate | native | `transmission` of the PBR presets (`pbr.ts:101`); Cycles transmission (`render_contract.py:488`, `materials.py:79`) |
| `hair` | none | none | the hair work of Stage II is not in the scene contract; neither production path draws hair |

### Settings

`settings(quality)` returns `{ backend, quality, profile: { name, version?, hash }, values }`. Three.js: the tier's
`QUALITY` profile, its published version and its `profileHash`. Cycles: the profile `config/render.json` maps the tier
to, its `profileHash`, and the render size Cycles draws at (`renderSize`). Both hashes equal the newest entry of
`src/engines/render/quality-snapshots.json` (tested). Nothing in the run reads `settings()` yet: the run's resolved
configuration record is WP9's, written in a parallel package, and does not read it in this change; it may later.

## What stays outside, and why

| # | Where (head) | What | Why it stays |
|---|---|---|---|
| L7 | `config.ts:41`, `schema.ts:320` | the closed enums `'threejs' \| 'cycles'` | a spec and a configuration must be validated against a closed list; a new backend adds one name to each. The test ties the registry to `RenderBackendName.options` |
| L8 | `scene-contract.ts:31, 169` | `CinematicCharacter`, `RenderProfileSpec`: Cycles settings and Blender-builder inputs in core | `RenderConfig` in core needs the type; moving it is an engine change outside this package |
| L9 | `scene-contract.ts:88, 96, 126` | light units and decay "as Three.js uses them" | a documented convention of the contract; a physical-unit contract is its own change |
| L10 | `cycles/render-shot.ts:116`, `cycles/contract.ts:6-7` | Cycles needs a browser session | the Three.js runtime resolves the scene (see "Limit") |
| L11 | `estimate.ts`, `resources.ts`, `preflight.ts`, `production-plan.ts` | Cycles estimates, Blender checks, kept-frame folders and disk figures by name; the preflight's own `needModels` | checks and estimates about one tool, and they say so; `resources.ts` and `src/lib/media/frames.ts` (`FrameBackend`, `FRAME_RESUME_CAPABLE`) name the backend of a kept-frame folder on disk |
| L12 | 10 pipeline files besides the Cycles backend | `findBlender` / `runBlender` from the cycles engine, for character generation | Blender process management lives in the cycles engine; character generation is not rendering |
| L13 | 8 CLIs (`baseline`, `build-cache-bench`, `character-sequence`, `cycles-sampling`, `cycles-temporal`, `lookdev-cycles`, `lookref`, `parity`) | `buildSceneContract` + `runBlender` instead of `renderShotCycles` | measurement tools with their own call path; not the production path |
| L14 | `stages/register.ts:97` | the register stage reads the Blender version of a Cycles shot by name | the file belongs to a parallel package (GC) in this change; a later package can ask the registry |
| L15 | `jobs.ts` (`RENDER_RETRY`, `SLOT_KINDS`), `scheduler.ts`, `stages/render.ts` (slot table), `ShotRenderRequest.blender` | the retry table keeps one entry per backend name; the scheduler's slot kinds (`chromium`, `blender`, `ffmpeg`) and the serial Blender slot every request carries | `RENDER_RETRY` stays exported (the backends' `job.retry` are its entries; `planJobs` reads `needsOf`); slots are the scheduler's resources, not backends: a backend asks for them in `job.slots`, and a new tool slot (a GPU, see the adapters below) is a scheduler change |

Also by name, and kept: the `cycles` field of `ShotState` (a recorded field name; renaming it would change every
recorded state), the per-renderer `renderers` of look components (`src/core/look/manifest.ts`), and the keys of
`quality-snapshots.json`.

## What a new backend adds

1. A module in `src/pipeline/render-backends/` implementing `RenderBackend`, and one entry in `RENDER_BACKENDS`.
2. Its name in `RenderBackendName` (`src/core/config.ts`) and in the shot's `render.backend` enum
   (`src/core/schema.ts`).
3. Its configuration block in `config/render.json` (switch, profiles) and the matching type in `src/core/config.ts`.
4. A row for it in `FRAME_RESUME_CAPABLE` and `FrameBackend` (`src/lib/media/frames.ts`), and its kept-frame folder and
   disk figure in `src/pipeline/resources.ts`, if it keeps frames.
5. Its estimate (`src/pipeline/estimate.ts`) and its preflight check (`src/pipeline/preflight.ts`), if it needs a tool.
6. Its own state record field in `ShotState`, if it records one (as `cycles` does).
7. A capability column in the table above, and its profiles in `quality-snapshots.json`.

The render stage, the job planner, the shot renderer, the scheduler and the backend QC need no edit: the conformance
test registers a third backend in a test file only and runs it through them.

## Limit: every backend receives its scene from the Three.js runtime

The scene is resolved in the browser: the Three.js runtime loads the shot, samples cameras, lights, exposure and fog per
frame, and exports the static set (`src/engines/cycles/contract.ts`). Cycles renders from that scene contract. So every
render job holds a chromium slot (tested), and the stage opens a browser session for every backend. A backend that
resolves the scene itself would need a second scene resolver kept in parity with the runtime; nothing asks for that
now.

## Unreal Engine and NVIDIA Omniverse adapters (paper evaluation)

Neither can run here: both need a GPU this machine does not have (docs/engine-evaluation/README.md, §2.4, §2.5, §3).
Nothing was installed or downloaded. Against the interface:

| | Unreal Engine 5 (Movie Render Queue) | NVIDIA Omniverse (RTX renderer) |
|---|---|---|
| Input | the scene contract and the set GLB through a glTF or USD importer (not tested here) | OpenUSD only: a USD exporter of the scene contract (set objects as prims, UsdLux lights, UsdPreviewSurface from the PBR presets, UsdSkel for the identity models), which does not exist (docs/HYBRID_ARCHITECTURE.md, OpenUSD evaluation: not adopted) |
| `prepare` | find the editor, check the GPU and the project; refuse with the reason (like Cycles without Blender) | find Kit, check the RTX GPU; refuse with the reason |
| `job` | chromium 1 (scene resolution), a GPU slot the scheduler does not have yet, several GB of memory | the same |
| `render` | a C++/Blueprint or Python job per shot writing frames; the shared encoder turns them into the intermediate | a Kit Python script writing frames; the same encode |
| `frames` | `always` (frames come from the engine as files) | `always` |
| `keySalt` | engine version, project and asset hashes, profile | Kit version, USD exporter version, profile |
| Capabilities | not measured: UE5 has a path tracer, so most features of the table would be expected `native` there; a prototype on a GPU would fill the column | not measured: the same reasoning for the RTX path tracer |
| Licence | reported (Part 3): free under USD 1 M annual revenue, USD 1,850 per seat per year above; not an open licence | verified in Part 3 against NVIDIA's licensing page (updated 3 Dec 2026): freely available for development and production |
| Hardware | a GPU workstation or cloud GPU: paid infrastructure, needs the owner's approval | an NVIDIA RTX GPU: the same |
| Cost beyond the adapter | a second animation and material system with no reuse of the TypeScript runtime | the USD exporter and its parity tests |

The interface fits both: each would be one module with a GPU slot added to the scheduler's slot table. What blocks them
is the hardware, the approval for paid infrastructure and, for Omniverse, the USD exporter; not the orchestration.

## Behaviour differences

1. A shot that asks for a backend no registered backend has falls back to Three.js with the reason
   `no render backend named "<name>" is registered`. Unreachable today: the spec and configuration enums allow only the
   registered names.
2. `renderOneShot` verifies the shot file when the backend did not call `request.verify` before returning. Both
   backends verify before their file replaces the shot's, so for them nothing changes; a backend that forgets fails its
   shot instead of recording an unverified one (tested). A backend that verifies one file and then puts another in
   place is not caught: the verification is not repeated, since it would decode every shot twice.
3. `planJobs` fails a shot without a planned backend with the old message, and a name the registry lacks with the
   registry's message (`no render backend named …`). Unreachable from the render stage.
4. The production plan (`src/pipeline/production-plan.ts`, printed by `fae production-plan`) names the source of a
   Cycles shot's kept-frame folder as the Cycles backend (`src/pipeline/render-backends/cycles.ts`) instead of
   `renderOneShot`, because the work folder is now set there. For a shot that Cycles would draw, that text and so the
   printed `planKey` change; nothing stores `planKey`, and it already follows `FAE_OUTPUT_DIR`
   (docs/production/SCENES_AND_SHOTS.md).
5. `renderOneShot` fails a shot (a `PermanentError`) when the backend's result names another file than `request.outFile`.
   Both backends return the shot file (tested through the stage with a third backend).
6. The render stage hands its registry (`RenderStageDeps.backends`) to `planBackends`. With the default dependencies
   the registry is `RENDER_BACKENDS`, as before; a caller that replaces `backends` alone now gets a plan from that
   registry instead of the default one (tested).

## Change-impact analysis

1. **Affected components, Parts and Stages.** Stage III Part VI's render path: `src/pipeline/shot-render.ts`,
   `src/pipeline/stages/render.ts`, `src/pipeline/jobs.ts`, `src/pipeline/backends.ts`, the type of `backend` in
   `src/pipeline/state.ts` and `src/pipeline/run-context.ts`, and one provenance string in
   `src/pipeline/production-plan.ts`. No engine, no core module, no configuration file, no recorded field name.
2. **Dependencies and public interfaces.** New: the exports of `src/pipeline/render-backends/`. Kept with their
   signatures: `renderOneShot` (the plan parameter is now `ShotPlan`), `planBackends` and `backendChecks` and
   `backendIssues` (an optional registry parameter added last), `cyclesCandidates`, `RENDER_RETRY`,
   `BLENDER_MEMORY_MB`, `frameModeOf`, `threeFrameSet`, `threeFramesDir`, `CONTACT_PASS_MM`, `CONTACT_WARN_MM`,
   `ShotBackend`. Changed: `planJobs` requires `needsOf`; `RenderStageDeps` gains `backends`, and its `planBackends`
   receives that registry as a fourth argument (existing replacements with three parameters still fit).
3. **Consumers that rely on current behaviour.** The shot keys of every film (cache reuse), the `ShotState` records
   and their field order, `jobs.json`, the QC detail text of `render-backends`, the warnings of `fae validate`, and the
   callers of the kept helpers: `stages/qc.ts`, `preflight.ts`, `estimate.ts`, `character-production.ts`,
   `production-plan.ts`, the `validate` command.
4. **Compatibility and migration.** None needed: keys, records, plans and texts are unchanged (gates below). Tests
   that build a `planJobs` input add `needsOf`.
5. **Baselines.** Taken at a776401 before any edit: a key and characterization gate over every tracked spec (13 specs,
   912 shot keys: Three.js without and with models, Cycles with a fixed salt; job needs; the frame-mode table; candidates,
   validator issues, QC checks and real `planBackends` plans with Cycles switched on); a scratch render of one shot
   (E1); the existing tests.
6. **Expected improvement and acceptance.** The four orchestration modules name no backend outside the
   `RENDER_RETRY` table (L15); a third backend runs through them unedited. Accepted when E1–E4 hold, the new test passes and the existing tests pass unchanged except for
   the inputs named above.
7. **Controlled implementation.** One package branch; the code moved function by function into the backend modules;
   work-in-progress commits; the gate run at the base and at the head.
8. **Contracts and documentation.** This ADR and the module headers. The shared documents (the ADR register, the
   module map, the changelog, the test list, the known limitations) are updated by the documentation package.
9. **Regression tests across affected systems.** `tests/render-backends.test.ts` (new); unchanged and green
   `tests/render-stage.test.ts`, `tests/render-retry.test.ts`, `tests/shot-render-frames.test.ts`,
   `tests/cycles.test.ts`, `tests/cycles-diagnostics.test.ts`, `tests/cycles-stop.test.ts`,
   `tests/architecture.test.ts`, `tests/pipeline-seams.test.ts`, `tests/preflight.test.ts`, `tests/estimate-disk.test.ts`,
   `tests/scheduler.test.ts`, `tests/render-workers.test.ts`; `tests/jobs.test.ts` and `tests/production-plan.test.ts` with the edits named; then the
   full `npm run check`.
10. **Validation on the final state.** The key gate, E1 and E2 again on the integration head after merge; the Cycles
    production run of the renderer package (R2) on the head that contains this change.

## Evidence

- **E3, key and characterization gate.** Identical output at a776401 (formulas of the base) and at the head (through
  the registry): 518 lines, 13 specs, 912 shot keys, the same SHA-256 of the whole output.
- **E1, one shot rendered at the base and at the head** (`render testbed-temporal-reference --shot S01 --quality
  draft` on a scratch copy): the same key and the same SHA-256 of the intermediate; the runtime bundle unchanged. The
  values are in the package's merge record.
- **E2, `tests/render-stage-parity.test.ts`** with Chromium: byte-identical intermediates across 1 worker, 3 workers and
  shot by shot (result in the merge record).
- **E4.** `git grep "'cycles'"` over `src/pipeline/stages`, `src/pipeline/jobs.ts`, `src/pipeline/shot-render.ts` and
  `src/pipeline/scheduler.ts` finds one line: `stages/register.ts:97` (L14, a file of a parallel package), so the gate
  as written is partial. The test checks the render stage, the job planner, the shot renderer and the scheduler for
  either backend name, quoted or not, outside comments and module paths; the one exception is the `RENDER_RETRY` table
  of `jobs.ts` (L15).
- **Conformance.** `tests/render-backends.test.ts` registers a third backend in the test only; the real `planBackends`,
  render stage, shot renderer, job planner and scheduler plan it, give its jobs one ffmpeg slot, 64 MB and one attempt,
  render a synthetic MP4 per shot with ffmpeg, verify it, record it under the backend's key and reuse it on the next
  run; QC lists its shots under its label and runs its own check. No file under `src/` names it. The stage plans it when
  the registry is its only replaced dependency; a backend that skips verification, or returns another file than the
  shot file, fails its shot and nothing is recorded.
- **Not covered here.** A real Cycles render through the moved code: the Cycles path is exercised by the existing
  Cycles tests with a stand-in Blender; the production run on Blender 5.0.1 is the renderer package's (R2), after this
  change.

## Consequences

- A backend is one module and one registry entry plus the closed lists above; the orchestration does not change.
- The capability table is code and documentation at once; a change to either fails the test until both agree.
- `renderOneShot` records only the shot file, and verifies it when the backend did not; a backend that verifies one
  file and then puts another in its place is not caught (behaviour difference 2).
- Still by name: the closed enums, the kept-frame folders on disk, the estimates and preflight checks about Blender,
  the register stage (L14), and the `cycles` record field. Each is listed above with its reason.
