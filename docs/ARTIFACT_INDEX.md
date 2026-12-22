# Persistent artefact index

Internal Stage 2 Part IV (global stage 3). Code: `src/core/generation/artifact-index.ts` (pure),
`src/pipeline/artifact-index.ts` (file), `src/core/look/index.ts` (`lookArtifact`),
`src/engines/character/system/artifacts.ts` (character adapters). Tests:
`tests/artifact-index.test.ts`, `tests/character-artifacts.test.ts`. Architecture: docs/UNIVERSAL_GENERATION_ARCHITECTURE.md.

## Why

Every generator report already carries an `artifact` record: what made it, from which inputs, on top of which other
artefacts, with which gates. Until Part IV those records lived only in the reports under `output/`, which do not
survive a cloud container. A later session could not tell which body a dressed character was built on, or that the
body had since been regenerated. The index keeps the records in one committed JSON file per project, the same way
`production.json` keeps a film's history.

## File

| Project | File | Written by |
| --- | --- | --- |
| character development set (benchmark, controls, e2e, testbed) | `config/characters/artifacts.json` | `character generate`, `character dress`, `character e2e` (each records unless `--no-index`) |

```json
{ "schema": "0.1.0",
  "entries": [ { "key": "character-body/e2e-03-senior-petite@<requestHash>", "record": { … }, "recordedAt": "…", "report": "output/_characters/…/report.json" } ],
  "events":  [ { "at": "…", "key": "…", "event": "recorded|replaced|unchanged|retired", "fingerprint": "…" } ] }
```

- **One entry per key** (`domain/id@version`). Recording the same key again with the same fingerprint and gates is
  `unchanged`. With anything else it is `replaced`.
- **A new version of the same `domain/id` retires the earlier ones.** For a body, the version is its request hash.
  The old entries are kept with lifecycle `retired`, for history.
- **The event log is append-only and bounded** (2000 events).
- **Writes are atomic** (temporary file, then rename). A file that does not parse as an index is refused and never
  overwritten.
- **The `report` path points into `output/`**, so it may not exist in a later container. The record is a copy and
  stands on its own.

## Status

`character artifacts` lists every entry with one of these states:

| State | Meaning |
| --- | --- |
| `current` | Nothing below applies. |
| `retired` | A newer version of the same artefact is recorded. |
| `superseded-dependency` | Built on a version that is now retired, e.g. an appearance fitted to a body that was regenerated from a changed spec. |
| `stale` | Its fingerprint no longer matches its inputs and dependencies. Something it was built on was regenerated under the same key with different results (ArtifactGraph). |
| `missing-dependency` | It names a dependency the index does not hold. |
| `generator-changed` | The generator that would make it now has another version. The generators judged are the body providers, the appearance stage and the grasp engine. |

`character artifacts plan <key>…` prints what a change to those keys makes stale, dependencies first, and how many
artefacts are reused (`ArtifactGraph.regenerationPlan`).

## Records that are not characters

`lookArtifact(ref)` turns a published look-library component into a record:

| Field | Value |
| --- | --- |
| domain | from the component kind: material → `material`, lighting rig and falloff → `lighting`, camera → `camera`, grade/bloom/look preset → `post`, atmosphere → `effect` |
| origin | `authored` |
| input | its content hash (the same hash as the snapshot test) |
| dependencies | the components it names (a look preset depends on its rig, atmosphere, camera and grade) |
| lifecycle | `approved` if stable, else `registered` |

A dressed character (appearance 0.3.0) depends on the material presets of its items and body surfaces as well as on
its body. A new preset version is therefore a new key. A record built with the old one reads
`superseded-dependency` once the new one is recorded, instead of changing silently. Published versions are
immutable (tests/look.test.ts), so a preset's record never goes `stale`.

The appearance record's inputs also carry the two fingerprint layers (`layer:geometry`, `layer:look`;
docs/character-system/MATERIAL_ARCHITECTURE.md). The index can then tell a recolour, which changes only the look
layer, from a refit. Since appearance 0.5.1 the shape, socket and size of an equipment part are in the geometry layer
(before, they were in neither) and its material presets in the look layer. A record of a dressing with equipment made
before 0.5.1 therefore has another geometry layer than the same dressing recorded today.

## What it does not do yet

- **The runners do not consult the index to skip work.** Each runner keeps its request-hash cache in `output/`,
  which is what saves time inside one container. The index says what is stale. Rebuilding is still a command the
  operator runs.
- **Only the character development set has an index file.** Productions keep `production.json`. Wiring render
  shots into an index is global stage 8 work (docs/CROSS_STAGE_GENERATION_ROADMAP.md).
- **Grip records are not written by a runner.** The grasp solver is a library call without a report directory, so
  only tests and the e2e evidence produce grip records.
