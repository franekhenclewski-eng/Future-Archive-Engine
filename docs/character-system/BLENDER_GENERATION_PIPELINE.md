# Blender generation pipeline (§10)

Blender is the default generation environment. It runs headless and deterministically, one process at a time.

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-03-average-intermediate.json
```

```bash
npx tsx src/cli/character.ts generate <spec.json> --out=<dir> --repeat --force
```

`--repeat` builds a second time in a new process and compares the geometry hashes. `--no-views` skips the five
renders. `--force` ignores the cache.

## Flow

| Step | Where | What |
|---|---|---|
| 1. parse, resolve | `src/pipeline/body-generation.ts` → character system | spec 1.1.0 → resolved character, proportions (fae-anthro 1.1.0), plausibility |
| 2. request | `generation.ts` `bodyRequest` | provider, target weights, per-side targets, asymmetry; `requestHash` |
| 3. cache | `body-generation.ts` | skip when `report.json` has the same request hash, generator version, Blender version and views |
| 4. Blender | `findBlender(role 'generation')` → 5.0.1; `body_gen.py <request.json> <dir>` | 30 min timeout, `--factory-startup`, no add-ons |
| 5. shape | `shaped_base` | target weights on the CC0 base mesh; MakeHuman units → metres, Z up, facing −Y; scaled to stature |
| 6. solve | `solve` | 5 iterations of build → P0 → ground → measure → correct factors ([BODY_PROPORTION_ENGINE.md](BODY_PROPORTION_ENGINE.md) §5) |
| 7. measure | `measure_body`, `segment_measures` | stature, joint heights, segments per side, girths, head, hands, fingers, feet ([ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md)) |
| 8. integrity | `integrity` | bind-pose C4 against the unproportioned reference; P0 diagnostic ([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)) |
| 9. rebuild check | `main` | builds the solved factors once more and requires identical vertices (else error) |
| 10. export | glTF binary | `body.glb`: skinned mesh + armature (~0.97 MB) |
| 11. views | `render_views` | Cycles, 24 samples, AgX, clay material, bind pose: front, side, back (720×900, same scale for every body), head front and three-quarter (360×360) |
| 12. judge | `judge` | C1 and C4 from the result; `report.json` with fingerprints, timings, peak RSS |

Output in `output/_characters/<id>/<requestHash>/` (or `--out`):
- `request.json`, `result.json` and `report.json`;
- `body.glb`;
- the five PNG views.

`output/` is not committed. The benchmark sheets in `docs/character-system/benchmark/` are small JPEG contact
sheets made from these views.

## Determinism

- No randomness in the Blender script. The seed acts only in TypeScript (asymmetry factors), and its result is part
  of the request.
- Factors are rounded to 5 decimals before every build, so the recorded factors rebuild exactly. Before this
  rounding, a rebuild from the recorded factors differed by ~1e-6 m. Found and fixed in Part II.
- `--factory-startup` is used: no user preferences, no add-ons.
- The geometry hash covers positions (0.01 mm), faces and bones.

## Versions

| Item | Version | Where |
|---|---|---|
| provider | `mh-skeletal@1.1.1` | `BODY_PROVIDERS` and `GENERATOR_VERSION` in `body_gen.py` (they must agree: a test checks it, and the pipeline refuses a result that does not) |
| foundation | `fae-anthro@1.1.0` | chosen by `spec.generation.generator` |
| interpreter | `fae-describe@1.0.0` | only for described specs |
| Blender | 5.0.1 (`generation` role) | `config/blender.json` |
| assets | MakeHuman CC0, pinned files and checksums | `scripts/fetch-makehuman.sh` (GENPINS), `src/engines/cycles/assets.manifest.json` |

Provider history:
- `1.0.0`: first version. C4 was measured in P0 and the views were rendered in P0.
- `1.1.0`: C4 is measured in the bind pose (P0 kept as `poseP0`), the views are rendered in the bind pose, and the
  full-body frame is 720 px wide. The geometry is the same for the same request.
- `1.1.1`: the integrity result also counts the self-intersecting triangle pairs that are **new** against the
  reference and those **removed**, and names the bones of the first new ones (`selfIntersections.new`, `removed`,
  `newAt`). The net count `added` alone can hide a new intersection behind a removed one. Geometry unchanged.

## Cost

Measured per body (4 vCPU, CPU only): 23–26 s with views, 7.5–8.5 s without. Peak RSS ~975 MB with views, ~365 MB without. Per-body table:
[BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).
