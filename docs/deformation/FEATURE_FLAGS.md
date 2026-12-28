# Deformation run modes and feature flags (Stage III Part III)

Stage III Part III is work inside global stage 4.

The deformation engine's `run` command (skinning, the corrective stack, the result store) runs only when a caller asks
for a mode; the experiment commands run without one ("Commands", below). The default is `disabled`. No production
render, no approved project, none of ARCHIVE 001–003 and no character-generation workflow asks for a mode, and a
production mode is refused on every path today. Production skinning is unchanged.

- Code: `src/engines/deformation/modes.ts` (`resolveDeformationMode`, `DEFORMATION_MODES`, `DEFORMATION_MODE_ENV`,
  `PRODUCTION_STAGES_USE_DEFORMATION`); the command line `src/cli/deformation.ts`.
- Tests: `tests/deformation-engine.test.ts`, describe "deformation engine: modes and isolation".
- Decision record: [adr/ADR-015-deformation-engine.md](adr/ADR-015-deformation-engine.md). Result store and
  fingerprints: [CACHE.md](CACHE.md).

The engine is listed in `ENGINES` (`src/pipeline/engines.ts`); its manifest (`src/engines/deformation/manifest.ts`)
says `required: false`, `dependsOn: {}` and an `activation` of `switch: 'run-mode'`, `env: 'FAE_DEFORMATION'`,
`production: false` and `opensWith: 'docs/deformation/FEATURE_FLAGS.md'` (this page)
([ADR-048](../production/adr/ADR-048-engine-activation.md)), and lists `FAE_DEFORMATION` in `config`. No production
stage calls it ([../engines/deformation.md](../engines/deformation.md)).

## The four modes

`resolveDeformationMode()` returns the mode, its source and three switches: `runs`, `writes` and `feedsRenderer`
(it calls `resolveRunMode` in `src/core/run-mode.ts`, ADR-048).

| mode | runs | writes under `output/_deformation/` | hands geometry to a renderer | how a run gets it |
| --- | --- | --- | --- | --- |
| `disabled` (default) | no | no | no | nothing asked: no `--mode`, `FAE_DEFORMATION` unset or empty; or asked for by name |
| `preview` | yes | yes | no | `--mode preview` or `FAE_DEFORMATION=preview` |
| `validation` | yes | yes | no | `--mode validation` or `FAE_DEFORMATION=validation` |
| `production-opt-in` | refused | refused | would be yes (`feedsRenderer`) | refused on every path while `PRODUCTION_STAGES_USE_DEFORMATION` is false |

What each mode does in the `run` command (`runCmd()` in `src/cli/deformation.ts`):

- **disabled.** Prints `deformation: mode disabled (<source>); nothing runs. Use --mode validation or
  FAE_DEFORMATION=validation.` and returns before any rig export is read. Nothing is deformed or written. The exit code
  is 0.
- **preview and validation.** For each character id: read the rig export from `output/_deformation/<id>/rig/` (an
  error if there is none), build the configuration from the flags (below), deform the generated body in the six C10
  poses (P0, stand, walk, sit, reach, overhead), and print the C10 checks of the TypeScript mirror before (Blender's
  DQS positions of the generated body) and after (the engine's positions), both against Blender's DQS positions of the
  unproportioned reference body. Per pose it prints the largest correction, each corrective's moved vertices, largest
  displacement and time, and any out-of-range pose features. It writes the run to
  `output/_deformation/<id>/runs/<mode>-<fingerprint>/` and the path of that directory to
  `output/_deformation/<id>/latest-run.txt` ([CACHE.md](CACHE.md), [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)).
- **preview against validation.** In this build both run the same computation. The mode is used only for the run
  directory's name and the `source` label in `positions.json`. The configuration's `quality` field is not set from
  the mode (it defaults to `validation`, `contracts.ts`), and no computation reads it. The mode is not an input of
  the fingerprint, but it is part of the directory name, so a preview run and a validation run of the same input are
  stored in two directories and neither reuses the other.
- **production-opt-in.** Would allow corrected geometry to be handed to a renderer. It is refused (below).

Neither preview nor validation feeds anything: no renderer, no production stage and no other engine reads
`output/_deformation/`. The only readers of a run directory are the run cache itself and the `measure` and `diagnose`
commands.

The mode is checked by the command line, not by the engine. `runDeformation()` (`run.ts`) takes no mode: called
directly with a directory, as the result-store test does, it writes. In this repository `run` is the only caller that
resolves a mode, and `runDeformation()` has no caller outside `src/cli/deformation.ts` and the tests.

## Where the mode comes from

1. A request (`DeformationModeRequest.requested`: the CLI's `--mode`, or a caller such as a test). A request wins over
   the environment (`resolveRunMode`).
2. The environment variable `FAE_DEFORMATION` (trimmed): `disabled`, `preview` or `validation`.
3. Otherwise `disabled`.

`ResolvedDeformationMode.source` records which of the three it was (`request`, `environment`, `default`). An unknown
mode is an error, never a fallback to another mode (`resolveRunMode`). `FAE_DEFORMATION` is registered in the core
environment list (`ENV_VARS` in `src/core/config.ts`) and resolved by `resolveRunMode` in `src/core/run-mode.ts`
(ADR-048): for a run through `resolveDeformationMode()`, and for the activation report of `npm run fae -- engines`
(`activationReport()` in `src/pipeline/engines.ts`), which runs nothing.

Test "is disabled by default and refuses production use" checks: an empty environment gives `disabled` with `runs`,
`writes` and `feedsRenderer` all false; `FAE_DEFORMATION=validation` gives `validation` from the `environment` with
`runs` true and `feedsRenderer` false; the request `fast` is refused as an unknown mode. No test sets a request and
the environment variable together; the precedence is in the code only.

## Commands

`npm run deformation -- <command>` (`package.json`). Only `run` is gated by a mode. The other commands are tools and
experiments: they do not consult `--mode` or `FAE_DEFORMATION`, read rig exports or other inputs, and write under
`output/_deformation/` or to the file named by `--write`.

| command | mode used | reads | writes |
| --- | --- | --- | --- |
| `run <id>…` | `--mode`, else `FAE_DEFORMATION`, else `disabled` (prints "nothing runs", exit 0) | the rig export; a `--psd` model file | `<id>/runs/<mode>-<fingerprint>/`, `<id>/latest-run.txt` |
| `run … --mode fast` | refused: "unknown mode", exit code 1 | nothing | nothing |
| `run … --mode production-opt-in` | refused: "needs a project and that project's explicit opt-in" (the CLI passes no project), exit code 1 | nothing | nothing |
| `FAE_DEFORMATION=production-opt-in … run …` | refused: "cannot be switched on from the environment", exit code 1 | nothing | nothing |
| `export <character dir>…` | none (needs Blender) | the character's `request.json` and `result.json` | `<id>/rig/rig.json`, `rig.bin`, `source.json` |
| `measure <id>…` | none (needs Blender) | `<id>/rig/source.json` and the character's `request.json` and `result.json` it names; the run directory named by `--run`, else the one in `latest-run.txt` | `c10-blender.json` in that run directory |
| `diagnose <id>…` | none | the rig export; the run directory named by `--run`, else the one in `latest-run.txt` if that file exists | only the `--write` file |
| `bench <id>…` | none | the rig export | only the `--write` file |
| `temporal <id>…` | none | the rig export; a `--psd` model file | only the `--write` file |
| `jumps <id>:<from>:<to>:<frame>…` | none | the rig export; a `--psd` model file | only the `--write` file |
| `perf <id>…` | none | the rig export | only the `--write` file |
| `psd <id>` | none | the rig export | `<id>/pose-space.json` and the `--write` file |
| `part2 <dressed.json>…` | none of its own; it asks the garment engine for `validation` | the dressed exports, the rig exports, `docs/physics/benchmarks/garment-regressions.json` | garment results under `part2/corrected/` or `part2/identity/`; the `--write` file |
| anything else | none | nothing | prints the usage line, exit code 1 |

Paths in the "writes" column are under `output/_deformation/`. `output/` is `paths.output` in `src/core/paths.ts`: the
repository's `output/` directory, or `FAE_OUTPUT_DIR` when it is set. An error in any command is printed and sets
exit code 1 (`main().catch`).

- `bench`, `temporal`, `jumps`, `perf` and `psd` deform in memory with `deformPose()` (`src/engines/deformation/experiments.ts`
  has no file access). They do not use the result store and do not read run directories. The header of
  `src/cli/deformation.ts` gives files under `docs/deformation/benchmarks/` as examples of `--write`; the CLI writes
  wherever `--write` points.
- `part2` runs the garment engine with `mode: { requested: 'validation' }`, `cache: false` and `repeat: true` into
  `output/_deformation/part2/corrected/` (or `identity/` with no correctives), never into `output/_physics/garment/`
  ([PART2_INTEGRATION.md](PART2_INTEGRATION.md), [adr/ADR-021-part2-gating.md](adr/ADR-021-part2-gating.md)). It
  reads the committed registry and never writes it; its report goes only to the file named by `--write`.
- `export` and `measure` run `src/engines/deformation/blender/rig_tool.py` in Blender. Its header states that nothing
  is saved to any `.blend`; the scene is built in memory.

## Corrective selection flags

`configFromArgs()` (`src/cli/deformation.ts`) builds the configuration for `run`, `part2`, `temporal` and `jumps`
(`temporal` and `jumps` also load the `--psd` model). `bench`, `perf` and `psd` ignore these flags and use their own
configurations.

| flag | values | effect |
| --- | --- | --- |
| `--skinning` | `linear`, `dual-quaternion`, `hybrid`; default `dual-quaternion` | the skinning mode; any other value is an error ("--skinning: one of …") |
| `--correctives` | `default` (or absent) | the default stack `DEFAULT_CORRECTIVES` (`deform.ts`), four stages ([CORRECTIVES.md](CORRECTIVES.md), "The default stack of engine 0.6.0") |
| | `none` | no correctives: plain skinning (test "a pose with no correctives is plain skinning, and the bind pose needs no correction") |
| | `<id>,<id>,…` | those correctives in the given order; `<id>@<version>` names a registered version, `<id>` alone takes the first stage of that name in the default stack, options included |
| `--options` | JSON, `{"<id>": {…}}` | merged into the stage of that id; an id the stack has more than once is an error |
| `--temporal` | `path-envelope` (default since engine 0.7.0), `per-pose` | `track`, `bisect`, `substep`, `gain`, `h1`: corrections solved at whole frames, the whole track first, whose change from frame to frame stays inside a budget of the motion of the skin near each vertex ([TEMPORAL.md](TEMPORAL.md) §12), or solved at every instant. The numbers of §8 to §10 were made with `per-pose`; the blend of §11 (`key-blend`) was removed in 0.7.0. Commands on single poses are the same under both |
| `--psd <model.json>` | a trained pose-space model | appends `pose-space` at `POSE_SPACE_VERSION` (1.0.0) with the option `model` = the file's base name; `run`, `temporal` and `jumps` read the file and pass it to the engine under that name |
| `--no-cache` | (`run` only) | compute every pose even if a stored run matches; the result is still written ([CACHE.md](CACHE.md)) |

- The default stack is used only when no list is given (`deformationConfig`). `--psd` makes a list, so `--psd <model.json>`
  alone runs the pose-space corrective without the solver correctives. The stack plus the pose-space corrective is
  `--correctives tension-relax,skin-contact --psd <model.json>`.
- The CLI cannot set the hybrid weights. With `--skinning hybrid` the weights keep the schema
  defaults: `hybridByPart` empty and `hybridDefault` 1, which is full DQS weight on every vertex (`contracts.ts`,
  `skinHybrid()` in `skinning.ts`).
- `part2` does not load a pose-space model. With `--psd` the corrective stops with `pose-space model "<name>" is not
  loaded`.
- `deformationConfig()` refuses an unknown corrective id, a version this build does not have, an option the
  corrective does not know and an option value of another kind than its default (test "configs refuse unknown
  correctives, versions, options and option values of the wrong kind, and fingerprint what matters"). For `--psd` the
  CLI takes the pose-space version from `POSE_SPACE_VERSION`.
- Other flags: `--run <dir>` (`measure`, `diagnose`), `--write <file>` (`bench`, `temporal`, `jumps`, `perf`, `psd`,
  `part2`, `diagnose`), `--frames` (default 24) for `temporal` and `jumps`, `--seed` (default 1) for `temporal`,
  `--sub` (default 8) for `jumps`, `--repeats` (default 3) for `perf`.

What each corrective does: [CORRECTIVES.md](CORRECTIVES.md), [POSE_SPACE.md](POSE_SPACE.md). The skinning modes
compared: [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md).

## Refusals

A refusal is an error with a message; the run stops. In the order `resolveDeformationMode()` checks them
(`resolveRunMode` in `src/core/run-mode.ts`):

| # | request | refused because | message contains |
| --- | --- | --- | --- |
| 1 | any name not in `DEFORMATION_MODES` | unknown modes never fall back | "unknown mode" |
| 2 | any mode except `disabled` for a protected production | ARCHIVE 001–003 never run the deformation engine | "is a protected production" |
| 3 | `production-opt-in` from `FAE_DEFORMATION` | production use cannot be switched on from the environment | "cannot be switched on from the environment" |
| 4 | `production-opt-in` without a project id, or without the project's opt-in (`projectOptIn`) | production use needs both | "needs a project and that project's explicit opt-in" |
| 5 | `production-opt-in` with a project and its opt-in | `PRODUCTION_STAGES_USE_DEFORMATION` is `false`: no production stage consumes corrected skin yet | "Stage III Part VI" |

- The protected productions are `PROTECTED_PRODUCTIONS` in `src/core/delivery.ts`: `archive-001-the-last-signal`,
  `archive-002-the-unsent-reply`, `archive-003-the-third-signature`. For them every mode except `disabled` is refused;
  with no mode asked they resolve to `disabled`.
- `PRODUCTION_STAGES_USE_DEFORMATION` is not a setting: it reads the manifest's `activation.production` (`false`). No
  environment variable or configuration file turns it on. Turning it on is one reviewed change of the manifest with a
  version bump of the engine, after a production stage that consumes corrected skin exists (the activation path of
  [ADR-048](../production/adr/ADR-048-engine-activation.md); renderer integration,
  [../physics/ROADMAP.md](../physics/ROADMAP.md)).
- In the deformation engine, `projectOptIn` exists only in `DeformationModeRequest`. No field of the production spec sets it; under src, only
  the two mode resolvers (deformation and garment physics) name it. The deformation CLI passes no project, so rule 2
  cannot fire from the CLI and `--mode production-opt-in` is refused by rule 4.
- The test "is disabled by default and refuses production use" checks rule 1 (`fast`), rule 3, rule 4 (project
  `some-film` without opt-in), rule 5 (with opt-in) and, for every protected production, rule 2 with `validation` and
  the `disabled` default. Rule 2 is not tested with `preview` or `production-opt-in`.

## Isolation from production code

Test "no production code reaches the deformation engine, and it reaches no other engine"
(`tests/deformation-engine.test.ts`):

- It reads every `.ts`, `.mts` and `.py` file under src/pipeline, src/core, src/lib, src/engines/render,
  src/engines/cycles, src/engines/character, src/engines/physics, src/engines/audio and src/engines/story, and looks
  for `engines/deformation`, `deformPose`, `runDeformation` or `resolveDeformationMode`.
- The only file allowed to match is `src/pipeline/engines.ts`, the engine registry, which imports the deformation
  manifest to list it. That file must not name `deformPose` or `runDeformation`.
- In src/cli, only `deformation.ts` may name `runDeformation` or `engines/deformation/index`.
- No file of the engine itself may import another engine: the test looks for `from '../../engines/` and
  `from '../physics/'`, `'../character/'`, `'../cycles/'` or `'../render/'` in every `.ts`, `.mts` and `.py` file
  under the engine's directory. Its Blender tool `rig_tool.py` imports the character generator's Python modules
  (`body_gen`, `identity_asset`) inside Blender; those imports are not of that form.

Test "is registered, opt-in and depends on no other engine" checks that `ENGINES` contains `deformation`, that the
manifest has `required: false` and `dependsOn: {}`, and that the file named in its `docs` field exists. No test checks
the manifest's `config` entry.

The command line combines engines: `src/cli/deformation.ts` imports the physics engine's public interface
(`readDressed`, `runDressed`) for `part2`, the character engine's `c10Checks` for the C10 rule, and the cycles
engine's `findBlender`/`runBlender`. Outside its own files the engine imports only core modules (`delivery.ts`,
`engine.ts`, `generation/artifact.ts`), Node.js built-ins and `zod`.

## What the modes do not change

- No production default changed. No production render, approved project, ARCHIVE 001–003 or character-generation
  workflow uses the deformation engine.
- Production skinning is unchanged. The Blender generator deforms with "preserve volume" (dual quaternions); the
  Three.js runtime skins linearly by default (`DEFAULT_SKINNING_MODE = 'linear'` in
  `src/engines/character/runtime/dq-skinning.ts`). The engine's own default, `dual-quaternion`, applies inside the
  engine only ([adr/ADR-016-skinning.md](adr/ADR-016-skinning.md)).
- The command line writes under `output/_deformation/` only, plus the file a `--write` flag names and the run directory
  `measure --run` names. It writes no file into a character's directory, into `output/_physics/garment/` or into the Part II registry.
- C10, C5 and internal Stage 2 (global stage 3) are not accepted or resolved by the engine or by any mode. The C10
  numbers `run` prints come from the TypeScript mirror; the authoritative C10 stays Blender's measurement (`measure`,
  [adr/ADR-019-c10-methodology.md](adr/ADR-019-c10-methodology.md), [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)).

## Not verified and deferred

- **production-opt-in with a renderer: DEFERRED to Part VI.** No renderer reads `output/_deformation/`; there is no
  conversion to a renderer's frame and no source-vertex map for glTF ([OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)). NOT
  VERIFIED in a renderer.
- **A project-level opt-in field: DEFERRED to Part VI.** The rule exists in `resolveDeformationMode()`; the spec
  field that would set it does not.
- **The command line has no test.** Its behaviour per mode and per command above is read from
  `src/cli/deformation.ts`; unlike the garment CLI, no test runs it.
