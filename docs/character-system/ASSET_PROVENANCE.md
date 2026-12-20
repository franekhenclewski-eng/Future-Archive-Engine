# Asset provenance and reproducibility

Internal Stage 2 Part III (global stage 3). Every integrated asset can be traced to its source and version, and every
result names the exact files it was made from.

## What is recorded, and where

| Field (brief §7.3) | Where |
|---|---|
| original source | manifest `source`; registry `source.url` |
| original file or package identifier | manifest `files[].remote` (path in the source) and the package version, e.g. `makehuman_system_assets_cc0.zip@sha256:b542127a…` |
| licence | manifest `licence`, `licenceEvidence`, `commercialUse`; registry `licence` |
| acquisition version | manifest `version` (a pinned commit or archive hash, never "latest") |
| adapter version | registry `provider.{id, version}` (`PROVIDERS` in asset-registry.ts) |
| conversion settings | registry `provider.settings` (for an appearance item: its layer); appearance requests record each item's clearance, the weight transfer and the tolerances |
| generated FAE asset identifier | registry `id` (`appearance/shoes02`); for a generated result, the artefact key (`domain/id@version`) |
| resulting fingerprint | registry `fingerprint` (content hashes + version + adapter + settings + dependencies); appearance `fingerprint` (request hash + per-item geometry hashes) |
| dependencies | registry `dependsOn`, `partOf` |

## Per result

Each dressed body's `report.json` lists, for every item, every file it read with its sha256. It also gives the licence
found in the file and the lines the adapter ignored (for example `shader data/shaders/glsl/litsphere`). Example from
bench-03:

```json
{ "item": "female_sportsuit01", "licence": "CC0-1.0",
  "files": [ { "path": "clothes/female_sportsuit01/female_sportsuit01.mhclo", "sha256": "6df057d3…" }, "…" ],
  "ignored": [ "shader data/shaders/glsl/litsphere", "…" ] }
```

Body results record their generator version, Blender version, request hash and geometry hash (Part II). Appearance
results record the body's geometry hash and refuse to run on a body that does not rebuild to it.

## Reproducibility

- **Downloads:** `scripts/fetch-makehuman.sh` downloads exactly the pinned files and checks each sha256. A different
  file is an error, not an update.
- **Same inputs, same result:** the same body, appearance spec, appearance version and Blender version give the same
  request hash. The runner then reuses the cached result; with `--force` it recomputes.
- **Geometry hashes repeat:** item geometry hashes (rounded to 10 µm) are recorded so a re-run can be compared. Two
  runs on bench-03 with the same request gave the same per-item geometry hashes (`e2e-layered`, 2026-12-07).
  Rendered pixels are not compared: Cycles noise differs by sample count.
- **Body hashes repeat:** identical on repeat for all 11 bodies with generator 1.3.0
  ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)).
- **What can change a result:** the Blender version (recorded; the cache refuses a result made with another version),
  the generator version (an appearance refuses a body from another generator), and the files (hash-checked).

## Invalidation

`staleAssets(previous, current)` lists the records whose fingerprint changed or that disappeared, plus everything
that depends on them. A content change without a version change is reported as `silentlyChanged`. The grip registry
([GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md)) and the generation graph
([../UNIVERSAL_GENERATION_ARCHITECTURE.md](../UNIVERSAL_GENERATION_ARCHITECTURE.md)) apply the same rule to grips and
artefacts.
