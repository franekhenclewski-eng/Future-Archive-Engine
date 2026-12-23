# ADR-048. Engine activation: one run-mode resolver, and every manifest says how its engine is switched

**Status.** Accepted (draft). Stage III Part VI (global stage 4), package X7. Behaviour-neutral for the shipped
configuration: every production value stays `false`, no engine version, contract, configuration file, quality tier or QC
limit changes, and the runtime bundle and every shot key are byte-identical (gates below). One new refusal: a
`config/engines.json` that lists an engine that file cannot switch.

## Problem

Three weaknesses found in the Part VI cross-stage review (W1, W2 and W8 of its weakness register), re-read at the base
of this package (`204d120`):

- **W1. Run-mode gating was written four times.** The motion, deformation and character-detail engines each had a
  `modes.ts` of 54 to 60 lines that were the same code with the engine's name changed; the garment engine's
  (`src/engines/physics/garment/modes.ts`, 64 lines) ordered its checks differently and called its switch `solves`.
  Each file re-implemented the refusal for ARCHIVE 001–003 with its own copy of the `PROTECTED_PRODUCTIONS` test.
- **W2. `disabled` in `config/engines.json` switched one engine of six.** `isEnabled` in `src/pipeline/engines.ts` had
  no caller; the only reader of the list besides the compatibility report was `offline()` in `src/core/config.ts`
  (for `models`). `checkCompatibility` answered "compatibility: OK" for `"disabled": ["cycles"]` or `["motion"]`
  although nothing read the entry: a silently ignored configuration. The repository has five switching mechanisms
  (table below) and no place listed them.
- **W8. The four run-mode variables were not registered.** `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL` and
  `FAE_GARMENT_PHYSICS` are read by code but absent from `ENV_VARS` in `src/core/config.ts`. That file is owned by the
  documentation close-out (WP11); this package names the four in one place (the manifests' `activation`) and hands
  the registry edit over as a delta.

The owner's direction (CLAUDE.md, "Direction") asks for each feature's path from validation-only to production to be
planned with flags, defaults and QC gates. Before this change that path was written in prose in five engine documents
and in four constants, with nothing that tied them together.

## Alternatives

1. **Keep the four copies.** No change; every later rule (a new protected production, a new mode) has to be made four
   times, and a fifth validation-only engine copies the file again.
2. **Make `config/engines.json` switch every optional engine.** It would become a third switch for Cycles (after
   `config/render.json` and `FAE_CYCLES`) and a second one for the four run-mode engines, whose `disabled` default
   already means "nothing runs"; and "enabled" would still not say whether a production consumes the engine.
3. **One resolver in core, one `activation` entry per manifest, and a configuration that uses the wrong switch is
   refused.** Chosen.

## Decision

- **One resolver.** `src/core/run-mode.ts` holds `RUN_MODES` and `resolveRunMode(def, request)`. A definition is the
  engine's label, the subject of the protected-production message, its environment variable, its modes, whether a
  production consumes it and the not-consumed message. The rules, in order: a request wins over the environment
  (trimmed), else `disabled`; an unknown mode is an error; every mode but `disabled` is refused for a protected
  production; `production-opt-in` is refused from the environment, without a project and its opt-in, and while no
  production stage consumes the engine. Each engine keeps its `modes.ts` with its exported names, request and result
  types and messages: a definition and a call (the garment engine maps `runs` to `solves`). The four definitions are
  frozen (`Object.freeze`): the constants they replace could not be assigned by an importer, and an assignment to a
  definition's `productionConsumer` must not open `production-opt-in` in process either (`tests/run-mode.test.ts`).
- **Each manifest says how its engine is switched.** `EngineManifest.activation` (`src/core/engine.ts`) is one of
  `{ switch: 'always' }`, `{ switch: 'engines-config'; off }`, `{ switch: 'render-config'; key; env? }` and
  `{ switch: 'run-mode'; env; production; opensWith }`. A flag inside an engine is a `features[]` entry
  `{ id; flag; production; opensWith }`. Every manifest has one activation; `required` is true exactly for `always`.
- **One place per production value.** `PRODUCTION_STAGES_USE_MOTION`, `…_DEFORMATION`, `…_CHARACTER_DETAIL` and
  `…_GARMENT_PHYSICS` read their manifest's `activation.production`; `PRODUCTION_RENDERERS_DRAW_APPEARANCE` reads the
  character manifest's feature `production-appearance`. All five are `false`, and a test says so.
- **The wrong switch is refused.** `checkCompatibility` reports an id in `disabled` whose activation is not
  `engines-config`, naming the right switch and the remedy, for example: `cycles: "disabled" in config/engines.json does
  not switch this engine: it is switched by config/render.json backends.cycles.enabled or, for a session, FAE_CYCLES=1;
  remove "cycles" from "disabled"`. It also reports a manifest without an activation, or whose `required` disagrees with
  it. The runner's prepare stage and preflight's `engines.compat` check already refuse an incompatible set.
- **One report.** `activationReport()` in `src/pipeline/engines.ts` lists, per engine and per feature, the switch, how
  it is switched, its state for the current configuration and environment, whether a production consumes it and the
  gate document. It reads the manifests, the two configuration files and the environment, and loads no engine (the
  pipeline still imports no `modes.ts`). `npm run fae -- engines` prints it under each engine. `isEnabled` (no caller)
  is removed.

## The five mechanisms

| Mechanism | `activation` | Engines | Where the value is | Who reads it | Production consumer |
|---|---|---|---|---|---|
| Always on | `always` | story, render, character, audio, editing, qc | nothing to switch (`required: true`) | — | yes |
| Engine list | `engines-config` | models | `disabled` in `config/engines.json`; listed = no model is downloaded (as with `FAE_OFFLINE=1`), cached models are still used | `offline()` in `src/core/config.ts` | yes (narration, ASR in QC) |
| Render configuration | `render-config`, key `backends.cycles.enabled`, env `FAE_CYCLES` | cycles | `config/render.json`, or `FAE_CYCLES=1` for a session | `cyclesEnabled()` in `src/core/config.ts` | yes, when on |
| Run mode | `run-mode`, `production: false` | physics (garment physics), deformation, motion, character-detail | a command's `--mode` or the engine's variable (`FAE_GARMENT_PHYSICS`, `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`); the production value in the manifest | `resolveRunMode` through each engine's `modes.ts` | no |
| Feature constant | `features[]` of character: `production-appearance` | character | the manifest feature, exported as `PRODUCTION_RENDERERS_DRAW_APPEARANCE` | `castAppearanceIssues` (`src/engines/character/look-approval.ts`) and preflight's production-flags check | no |

Not listed as an activation: renderer options inside an always-on engine (Three.js cinematic identities,
`threejs.cinematicIdentities` with `FAE_CINEMATIC_IDENTITIES`); they choose how a shot is drawn, not whether an engine
runs. The physics engine's run mode covers garment physics (Stage III Part II); its Part I commands (world runs,
character proxies, benchmarks) are validation tools of the physics command line that no production stage calls, as
before. The character-detail command line's read-only commands run without a mode, as `modes.ts` there documents.

*Amendment (2026-12-22, locomotion 2.0.0, [ADR-050](ADR-050-locomotion-plan.md)): a sixth mechanism, the production pin
list.* A code constant names the productions that keep an older behaviour of an engine; every other production uses the
new one. Rules: one accessor module reads the list, no environment variable or configuration key can change it, and a
production leaves it only with a new render and a new approval. The first list is `LEGACY_LOCOMOTION_PRODUCTIONS`
(in `locomotion-pin.ts` of `src/core`, removed since). `activationReport` lists it as the row `character/locomotion`, switch `production-pin`.
It is not an `activation` kind of a manifest: the character engine itself stays `always`.

*Amendment (2026-12-23): the sixth mechanism is removed.* ARCHIVE 001–003, the only productions on the list, are drawn with
locomotion 2.0.0, and the list, its module, the row `character/locomotion` and the switch `production-pin` are gone with the legacy
walk ([ADR-050](ADR-050-locomotion-plan.md), decision 26). The five mechanisms of the table are all there are. The rule that a
production left the list only "with a new render and a new approval" was not kept to the letter: no spec changed, so what was
approved stands, and the films are rendered again when they are next produced. The session decided this under the owner's
instruction of 2026-12-22 to close every item of the stage with full autonomy; it is not an answer of the owner. A later need to
keep an older behaviour for a named production needs a decision of its own.

## The activation path, and the gate document of each engine

Every validation-only engine and feature reaches production the same way. Nothing on this path is taken in Part VI.

1. **A consumer.** A production stage that consumes the engine's results is written and wired, with its own tests; for
   a run-mode engine its results are recorded in the run's artefact record (today each keeps its own store under
   `output/_physics`, `output/_deformation`, `output/_motion` or `output/_detail`), and a production spec field sets the
   project's opt-in (`projectOptIn`; no spec field sets it yet).
2. **Evidence.** The gate document's conditions are met on testbed copies, never on ARCHIVE 001–003; the QC checks the
   consumer adds pass or fail on an invariant and add no new warning to a film that passes today.
3. **The switch.** `activation.production` (or the feature's `production`) becomes `true` in the manifest, in one
   reviewed change with a version bump of the engine for the behaviour change. `fae engines` then shows "production
   consumer: yes".
4. **Still refused.** The protected productions, the environment and a project without its opt-in stay refused by
   `resolveRunMode`; only the "no production stage consumes it" refusal goes away.

| Engine or feature | `production` now | Gate document (`opensWith`) | What its document says must come first |
|---|---|---|---|
| physics (garment physics) | `false` | `docs/physics/FEATURE_FLAGS.md` | a production stage that consumes corrected garment geometry, in the Part VI production integration (`docs/physics/ROADMAP.md`) |
| deformation | `false` | `docs/deformation/FEATURE_FLAGS.md` | a production stage that consumes corrected skin (renderer integration) |
| motion | `false` | `docs/motion/README.md` | renderer integration of motion tracks |
| character-detail | `false` | `docs/character-detail/README.md` | a production stage that consumes character detail (visibility, LOD and hair plans) |
| character: `production-appearance` | `false` | `docs/character-system/PRODUCTION_APPEARANCE.md` | the four drawing steps of S3-9 (dressed objects in Cycles, the identity asset for Three.js, material conversion, shot acting that assumes the suit) |

## Change-impact analysis (brief §17.4)

1. **Affected.** `src/core` (engine contract, new run-mode resolver); the four Stage III engines' `modes.ts`; all twelve
   manifests; the character engine's look approval; the registry; the `engines` command. Internal Stage 1 and Stage III
   (global stages 1, 2 and 4); internal Stage 2 (global stage 3) through the character manifest's appearance feature.
2. **Interfaces.** Kept by name, shape and message: `resolveGarmentMode`, `resolveDeformationMode`, `resolveMotionMode`,
   `resolveDetailMode`, their request and result types (`solves` stays on the garment result), `*_MODES`, `*_MODE_ENV`,
   `PRODUCTION_STAGES_USE_*`, `PRODUCTION_RENDERERS_DRAW_APPEARANCE`. New: `RUN_MODES`, `resolveRunMode`,
   `RunModeDefinition`, the four `*_RUN_MODE` definitions, `EngineActivation`, `EngineFeature`, `runModeActivation`,
   `featureFlag`, `activationSummary`, `activationReport`. Removed: `isEnabled` (no caller).
3. **Consumers.** The four command lines, `runDressed`, the physics and deformation entries, preflight (reads the
   appearance flag, unchanged), the boundary tests. `tests/run-mode.test.ts` was written first on the old code: every
   combination of requested mode, environment value, project id (none, empty, ordinary, each protected production) and
   opt-in, for each of the four resolvers, with the exact result or message and a digest of the whole table. It passes
   unchanged on the new code, so no caller sees a difference. The garment resolver's other order of checks gives the
   same answer for every input: a protected id with any mode but `disabled` is refused with the same sentence on both
   paths.
4. **Compatibility.** The shipped `config/engines.json` has `"disabled": []`; `["models"]` is still accepted. A local
   configuration that lists cycles or a run-mode engine is now refused with the remedy (it had no effect before). The
   `PRODUCTION_STAGES_USE_*` and `PRODUCTION_RENDERERS_DRAW_APPEARANCE` constants are typed `boolean` instead of the
   literal `false` (the value is data now); no caller depends on the literal. A manifest outside the twelve must add an
   `activation` (none exists).
5. **Baselines.** At the base: the characterisation table and its digest; `npm run fae -- engines` (compatibility OK);
   the runtime bundle hash; `visualShotKey` of every shot of every project and testbed spec.
6. **Acceptance.** The table passes unchanged; the five production values are `false`; `fae engines` prints one
   activation line per engine and one per feature with the same compatibility verdict; a `disabled` list naming
   `cycles` or `motion` is refused naming the right switch; the bundle hash and every shot key are unchanged.
7. **Traceable.** The characterisation table was committed on the old code before the change, in its own commit.
8. **Dependent documents.** The shared documents (`docs/ARCHITECTURE.md` "Disabling an engine", `docs/CONFIGURATION.md`,
   `ENV_VARS`, `.env.example`, the ADR register) are edited by the documentation close-out from this package's record.
9. **Regression.** `tests/run-mode.test.ts`, `tests/engine-contracts.test.ts`, `tests/physics-garment-pipeline.test.ts`,
   `tests/deformation-engine.test.ts`, `tests/character-detail-boundary.test.ts`, `tests/look-approval.test.ts`,
   `tests/architecture.test.ts`, `tests/preflight.test.ts`, then `npm run check`.
10. **Final state.** Re-checked by the stage reviews and the cross-stage acceptance record of Part VI on the final head.

## Where this differs from the plan

- **No "dependency on a disabled engine" problem for optional engines.** The plan asked `checkCompatibility` to report a
  dependency on a disabled engine whatever its `required` value. With the wrong-switch refusal in place, the only engine
  `disabled` may name is `models`, and listing it turns downloads off while the integration stays loaded: audio and qc,
  which depend on it, keep using cached models. Reporting their dependency as broken would make the one valid use of
  `config/engines.json` refuse every production. The existing rule (a dependency on a disabled required engine) is kept.
- **Two fields more than the plan's type.** `engines-config` carries `off` (what being listed does), because "off" means
  "no downloads" for `models`, not "not loaded"; `render-config` carries the optional `env` (`FAE_CYCLES`), because the
  session override is a real second way in.
- **`required` and `activation` must agree.** Not in the plan; it keeps the two fields from contradicting each other.

## Consequences

- A fifth validation-only engine writes a manifest `activation` and a four-line definition; the rules are not copied.
- Turning a feature on for production is one reviewed line in one manifest, and `fae engines` shows the result.
- The run-mode variables and the gate documents are data the architecture guards of the close-out can read (the
  production closure, the registry of environment variables), instead of four lists kept by hand.
