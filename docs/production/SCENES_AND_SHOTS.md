# Scenes and shots: the production plan

Stage III Part VI (global stage 4), package X5. Decision record:
[ADR-047](adr/ADR-047-derived-scenes-explicit-shots.md). Code: `src/pipeline/production-plan.ts`; command:
`src/cli/production-plan.ts`; tests: `tests/production-plan.test.ts`.

The production spec (`projects/<id>/project.json`) stays the single source of truth. It has no `scenes` field and this
package adds none: a shot names its environment, and the plan derives the scenes from it. The plan states, for every
shot, each item the brief asks a shot to define (§5.2) and each item it asks a scene to define (§5.1), with the value
and where the value comes from. It renders nothing and writes nothing.

```bash
npx tsx src/cli/production-plan.ts testbed-hybrid-control --quality draft          # summary
npx tsx src/cli/production-plan.ts archive-001-the-last-signal --quality final --json   # the whole plan
npx tsx src/cli/production-plan.ts testbed-hybrid-control --quality draft --shot S02,S03 --json
```

The quality defaults to `final`, as `fae produce` does. The Cycles switch is the one a run in the same session would
see (`config/render.json` `backends.cycles.enabled`, or `FAE_CYCLES=1`). The command reads only, so it may be run on
the protected ARCHIVE films (the test runs it on ARCHIVE 001 and checks that nothing was written). With `--shot`, only
the named shots are printed; `scenes`, `sequences` and `planKey` stay those of the whole film, and a selection that
names no shot is refused.

## The model

| Thing | How it is defined | Identity |
|---|---|---|
| Scene | **Derived.** The shots whose `environment` has the same `template` and equal `params`, in order of first appearance. Shots of one scene need not be adjacent. | `<template>#<n>`, where n counts the distinct param sets of one template (`lab-interior#1`, `lab-interior#2`) |
| Sequence | **Derived.** Two or more consecutive shots of one scene, each joined to the next by a cut. A dissolve, a dip or a change of scene ends a sequence; a shot that no cut joins to a neighbour of its scene is in no sequence (`sequence: null`, with the reason). | `<first shot>-<last shot>` (`S03-S10`) |
| Shot | **Explicit.** The spec's shot, every value resolved and labelled with its source. | the spec's `S01`… |

Examples at this commit: ARCHIVE 001 has two scenes, `lab-interior#1` (ten shots) and `station-exterior#1` (S02), and one
sequence, `S03-S10` (the dissolves out of S02 and S10 end it). `testbed-temporal-reference` has two scenes and no
sequence (the scene changes at every cut).

Every scene states `simulation: { required: false, reason }`. The reason is the preflight's own entry for "simulation
data" (`BRIEF_COVERAGE` in `src/pipeline/preflight.ts`): no production stage simulates and a production run does not load
the validation-only engines that would (the job model has no simulation kind, `JobKind` in `src/pipeline/jobs.ts`).

## The plan object

`productionPlan(spec, { quality, cyclesEnabled?, renderConfig? })` returns, deep-frozen:

| Field | What it is |
|---|---|
| `schema` | `fae.production.plan/1` |
| `project`, `specHash` | the spec id and its content hash (`scriptHash`, the hash the run history records) |
| `quality` | the tier and its version (`QUALITY_VERSIONS`) |
| `backends` | `config/render.json` `backends.default` and whether Cycles is switched on for the plan |
| `output` | the film's path (`finalFileOf`), the delivery format and the delivery colour pipeline |
| `checks` | the run's and the film's check lists: `PREFLIGHT_CHECKS`, `VIDEO_CHECKS`, `NOT_AUTOMATED` |
| `scenes` | per scene: environment (with the set version), shots, cast, props, lighting presets, look references, simulation, `sceneKey` |
| `sequences` | per sequence: id, scene, shots |
| `shots` | per shot: the items below |
| `planKey` | the content hash of everything above |

`planJson(plan)` is the plan as JSON (two-space indent, trailing newline). It is byte-identical for one spec: the values
copied from the spec are written with sorted keys, so the key order of the spec file does not matter. Paths are relative
to the project's output folder (`<output>/<id>`), never absolute, so the JSON holds no machine path. No key follows
`FAE_OUTPUT_DIR`. The `identity` of a cast member with a generated body (`cast[].body`), and with it the scene keys and
the `planKey`, follows the generator's sources and asset files: a body made from other files is another body.

Every value is a `Planned` record: `{ value, source, from, reason?, note? }`.

| `source` | Meaning |
|---|---|
| `spec` | the parsed spec (schema defaults included) |
| `tier` | the quality profile (`QUALITY`, `QUALITY_VERSIONS` in `src/engines/render/profiles.ts`) |
| `config` | `config/render.json` |
| `derived` | computed by the function `from` names, from the other three |

`from` names the spec field, profile, configuration key or function. A value that does not apply is `null` with a
`reason` (a track camera has no fixed end point to test against the floor; a shot without characters has no grip).
Inside a `spec` value, a field that is not written in the spec carries its own source (a character's `identity` is
`derived`; an omitted `framing` is `derived` with the note "omitted in the spec: required").

## What a shot defines, and where each value comes from

| Brief item | Plan field | Source | Single source of the value |
|---|---|---|---|
| shot identity (§5.2) | `id`, `index` | spec | `shots[].id` |
| scene reference (§5.2) | `scene`, `sequence` | derived | `deriveScenes`, `deriveSequences` |
| environment (§5.1) | `environment` | spec | `shots[].environment`; the set version from the catalog |
| characters (§5.1) | `characters` | spec | `shots[].characters`, `cast`; `identity` from `identityHash(castCharacter(…))` |
| visibility requirements (§5.2) | `visibility` | derived | `characters[].framing` (omitted = `required`) |
| objects and props (§5.1) | `props` | spec | `shots[].props` |
| equipment (§5.1) | `equipment` | spec | worn: the character library's outfit (headgear, visor, gear); held: `holding`, `grip` |
| materials (§5.1) | `materials` | derived | the set template and each prop asset carry their own; the look library's PBR presets draw them (the spec chooses no material) |
| camera (§5.1, §5.2) | `camera` | spec | `shots[].camera`; profile from `resolveLook`; lens grammar from `lensGrammar` in `src/core/style.ts`; floor fact from `floorAt` |
| lighting (§5.1, §5.2) | `lighting` | spec | `shots[].lighting`; preset description from the catalog; look references from `resolveLook` |
| animation references (§5.1, §5.2) | `animation` | spec | actions per character, tracks (control, keys, first and last key time), the locomotion version (`LOCOMOTION_LABEL` in `src/engines/character/gait/types.ts`: `locomotion 2.0.0 (plan)`) |
| frame range (§5.1, §5.2) | `frameRange` | derived | `buildTimeline` (`src/core/timeline.ts`): start frame, frames, rendered frames, handle, start and end seconds |
| FPS (§5.2) | `fps` | spec | `format.fps` |
| resolution (§5.2) | `resolution` | derived | render size: `QUALITY[q]` for Three.js, `renderSize` of the Cycles profile for Cycles; intermediate: `QUALITY[q]`; delivery: `format` |
| renderer settings (§5.1) | `renderer` | derived | asked backend (`render.backend`, else `backends.default`); the backend the shot can get (`cyclesCandidates`, with the refusal as a note); the Cycles profile (`profileFor`) |
| render quality (§5.2) | `renderQuality` | tier | `QUALITY[q]` and its version |
| output destination (§5.2), output configuration (§5.1) | `output` (shot), `output` (plan) | derived | `shotFile`; kept frames at `threeFramesDir` when `frames.persist[q]` is `png` (Cycles always keeps its frames in its work folder); the film from `finalFileOf` |
| validation requirements (§5.2) | `validation` | derived | the shot's `qc.intentional` declarations; `QC_DECLARABLE_CHECKS`; the shot-QC detectors that run on it; the backend checks (`backendChecks`) |
| simulation requirements (§5.1) | scene `simulation` | derived | `BRIEF_COVERAGE` "simulation data" |

`tests/production-plan.test.ts` ties the numbers to those sources: frame ranges equal `buildTimeline`, sizes and
settings equal `QUALITY`, the Cycles render size equals `renderSize(profileFor(…))`, the paths equal `shotFile` and
`threeFramesDir`, the check lists equal the lists the code uses. A number with a second source would fail it.

### Validation requirements per shot

- `declared`: the shot's `qc.intentional` declarations, or `null` with "no declared intentional effect".
- `declarable`: the checks a declaration may name (`QC_DECLARABLE_CHECKS`).
- `shotQc`: the shot-QC detectors production QC runs on the shot's frames. No list of them is exported by the QC engine,
  so `SHOT_QC_DETECTORS` in the plan module is tied to the detector source by a test that reads `analyseShot`: a detector
  added there fails that test until the list follows.
- `shotQcNotRun`: `silhouette` (it needs an object-ID matte, and production QC passes none; `NOT_AUTOMATED` lists it for
  a person).
- `backend`: the ids `backendChecks` reports for the backend the shot can get: `render-backends` for every shot; with
  Cycles also `cycles-identity`, `cycles-contact` (only when the adapter measured a fingertip contact) and
  `cycles-adapter`.
- The run's checks (`PREFLIGHT_CHECKS`) and the film's (`VIDEO_CHECKS`) are listed once, in the plan's `checks`: every
  shot is part of both. A coverage map from each §10 item to its detector is not part of this plan (it runs in parallel
  as its own package and can be referenced once it exists).

### Camera facts

- `lensGrammar`: the allowed focal range of the shot size and whether the lens is inside it (the validator warns outside).
- `belowFloor`: the fixed end points of the camera (static position; dolly and crane from and to; orbit at both angles,
  with the runtime's orbit formula), and every 5 cm of the way between two of them, against the floor under them
  (`floorAt`; the dunes of the station exterior are those of the scene's seed). Report only: never a QC verdict. `points`
  lists the end points and, when the way goes deeper under a floor than they do, its deepest place ("14 % of the way").
  `below` covers the tested places only; `untested` names what has no floor to compare with: an end point on a runtime
  target (`@cast…`, an orbit around a character), and an end point or a share of the way outside the set's walkable
  area. With nothing tested (no end point, and no place of the way under a floor) the fact is `null` with that reason, never
  "above the floor". A track or POV camera follows a character, so its position is known only per frame in the runtime
  (`null`, with that reason).

## Keys

| Key | Covers | Changes when |
|---|---|---|
| `sceneKey` | the scene's environment (template, params, set version); per shot, its visual fields (the shot without `NON_VISUAL_SHOT_FIELDS`: beat, description, narration, audio, overlays, story, transition), its index in the film (the runtime seed follows it) and the frames it renders (`renderFrames`: a dissolve or dip adds a rendered handle); each cast member it shows as drawn (character id, the drawn character, body and appearance files); the production's look, locomotion version, size, fps and seed | a visual edit of one of its shots (a transition only through the handle it renders), of a cast member it shows, or of a production-wide visual setting; a shot's move to another place in the film; never a narration, caption, overlay, audio, description, beat or cast-role edit, and never the output folder |
| `planKey` | the whole plan: spec hash, quality, backends, every scene, sequence and shot entry | any of those |
| `specHash` | the whole spec (`scriptHash`) | any edit |

The scene key is a configuration record, not a render-cache key: shot caching stays `visualShotKey`
(`src/pipeline/cache.ts`), which also covers the runtime bundle and the tier. Both keys are 16 hex of SHA-256 over the
strict canonical encoding ([ADR-049](adr/ADR-049-canonical-hashing.md)): a number that is not finite throws.

## Limitations, stated

| Limitation | Why | Extension path |
|---|---|---|
| **No HDRI lighting.** Brief §5.4 "HDRI where compatible" is not built. | No HDRI file with a licence file next to it is in the repository (CLAUDE.md: licences must be verifiable). Poly Haven's CC0 HDRIs are downloaded and verified outside git (`docs/resources/RESOURCE_REGISTRY.md`), but nothing in the scene contract or either adapter reads an environment map, and no production asks for one. | Commit one HDRI with its licence file beside it (as `assets/fonts` does), add a versioned look component for an environment map, carry it in the scene contract, and implement it in both adapters with a parity reference. It re-keys every shot that uses it, never the others. |
| **No light linking.** Brief §5.4 "light linking or equivalent" is not built per object. | Neither backend links lights to objects. The equivalent in use is the light group: every look rig light has a `group` (key, fill, rim, ambient; the scene contract's light `group`), and `npx tsx src/cli/lookref.ts <id> preview --lights=S01` renders each group alone in both renderers. | Per-object linking would need a contract field and both adapters (Blender light linking, Three.js layers). |
| Scenes by exact params equality | A one-character change in an environment param makes a second scene (`#2`), as it would build a different set. | An explicit `scenes[]` (below). |
| Sequences only by cuts | A dissolve joins two shots editorially, but the plan does not treat it as continuous action. | Continuity across a dissolve, if wanted, is a separate rule of the continuity package. |
| Camera floor fact for fixed cameras only | Track and POV cameras, a way from or to a runtime target and places outside the set's walkable area are not tested (named as untested); the drift of a handheld camera is not in the fact. | The per-frame camera continuity check samples the runtime camera. |
| Materials are not per shot | The spec chooses no material; the set and the prop assets do. | A material override would be a spec field and a look component. |

## Extension path to an explicit `scenes[]`

The schema has no `scenes` field (`src/core/schema.ts` is not changed here), and the derived model covers every film at
this commit. If a production ever needs a scene that two environment entries cannot express (one location at two times
of day with the same params, say), an explicit field can be added without breaking a spec:

1. An optional `scenes: [{ id, environment, … }]` at production level and an optional `shot.scene` reference, both
   without a default, so every existing spec parses, hashes and is approved exactly as before.
2. The validator requires a referenced scene to exist and a shot's own `environment` to equal its scene's (or be
   omitted and inherited).
3. `deriveScenes` then takes the explicit scenes first and derives the rest as today; derived ids (`<template>#<n>`)
   are the migration path, so a plan's scene ids need not change when a film adopts the field.
4. A shot's visual fields do not change, so no `visualShotKey` changes and no shot re-renders. The scene key changes
   only if the explicit scene's content differs from the derived one.

That change needs the owner of the schema and the validator; this package does not make it.

## Evidence

- `tests/production-plan.test.ts`: every item for every shot of every testbed and of ARCHIVE 001–003 at every quality
  and both Cycles switches; scene and sequence derivation; scene keys under non-visual, cast and lighting edits;
  byte-identical JSON over two calls and with the spec's keys reversed; deep freeze; every number against its single
  source (the Cycles kept-frames folder against the render code that writes it); the shot-QC detector list against
  `analyseShot`; scene keys under a transition edit and under another output folder; untested camera end points; a camera's way under a raised floor;
  failure paths (an unknown quality, shot, environment, anchor, lighting preset, cast member, look reference, an
  unreadable generated body, a built-in property name such as `toString`, a duplicate shot id, an empty shot selection
  throws, naming the shot and the field); the command in a child process prints the same bytes as the function in the
  test process and writes nothing.
- The plans of ARCHIVE 001–003 are printed by the command, read-only; they show the derived model fits the real films.
