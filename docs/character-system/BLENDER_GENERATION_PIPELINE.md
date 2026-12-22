# Blender generation pipeline (§10)

Blender is the default generation environment. It runs headless and deterministically, one process at a time.

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-03-average-intermediate.json
```

```bash
npx tsx src/cli/character.ts generate <spec.json> --out=<dir> --repeat --force
```

`--repeat` builds a second time in a new process and compares the geometry hashes. `--no-views` skips the six
renders. `--force` ignores the cache. `--provider=mpfb` runs the comparison provider instead
([MPFB_ADAPTER.md](MPFB_ADAPTER.md)). The command exits non-zero if C1, C4 or C10 fails.

## Flow

| Step | Where | What |
|---|---|---|
| 1. parse, resolve | `src/pipeline/body-generation.ts` → character system | spec 1.1.0 → resolved character, proportions (fae-anthro 1.1.0), plausibility |
| 2. request | `generation.ts` `bodyRequest` | provider, target weights, per-side targets, asymmetry; `requestHash` |
| 3. cache | `body-generation.ts` `bodyReuseRefusal` | skip when `result.json` has the same request hash, generator version, Blender version and views, and the two files beside it hold today's keys: `source.key`, the generator sources (`generatorSourceKey`: the provider's script, the modules it imports in its folder and in the Cycles adapter's folder, and the data beside them), and `assets.key`, the asset files the request reads (`bodyAssetsKey`); a result without either is generated again. The decision and the generation hold the directory's lock (`withDirLock`), so of two runs that need the same body one generates it and the other uses it |
| 4. Blender | `findBlender(role 'generation')` → 5.0.1; the provider's script (`body_gen.py <request.json> <dir>`) | 30 min timeout, `--factory-startup`; a provider may set environment variables (`mpfb`: `BLENDER_USER_EXTENSIONS`) |
| 5. shape | `shaped_base` | macro targets (with the young/old age blend), then surface targets, on the CC0 base mesh; new self-intersections the surface targets cause are separated (or, failing that, the targets reduced) and reported; MakeHuman units → metres, Z up, facing −Y; scaled to stature |
| 5b. skin | `smoothed_skin` | shoulder-zone weights smoothed over the surface; used by the solve, the reference and the body ([DEFORMATION.md](DEFORMATION.md)) |
| 6. solve | `solve` | 5 iterations of build → P0 → ground → measure → correct factors ([BODY_PROPORTION_ENGINE.md](BODY_PROPORTION_ENGINE.md) §5) |
| 7. measure | `measure_body`, `segment_measures` | stature, joint heights, segments per side, girths, head, hands, fingers, feet ([ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md)) |
| 8. deformation | `deformation` | the six C10 poses, generated and reference ([DEFORMATION.md](DEFORMATION.md)) |
| 8b. proxies | `build_proxies` | eyes, eyebrows, eyelashes, teeth, tongue fitted to the shaped base, moved with the skeleton, skinned ([HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md)) |
| 8c. integrity | `integrity` | bind-pose C4 against the unproportioned reference, by named pairs; each proxy against the skin; P0 diagnostic ([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)) |
| 9. rebuild check | `main` | builds the solved factors once more and requires identical vertices (else error) |
| 10. export | glTF binary, `.blend` | `body.glb`: skinned mesh, proxies and armature (~2.15 MB); `body.blend`: rig and body only, bind pose, for the production builder ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)) |
| 11. views | `render_views` | Cycles, 24 samples, AgX, clay material, bind pose: front, side, back (720×900, same scale for every body), head front and three-quarter (360×360), face close-up (520×520) |
| 12. judge | `judge` | C1, C4 and C10 from the result, plus warnings for separated or reduced targets; `report.json` with fingerprints, timings, peak RSS |

Output in `output/_characters/<id>/<requestHash>/` (or `--out`):
- `request.json`, `result.json` and `report.json`;
- `source.key` and `assets.key`, written only with a complete result;
- `body.glb` and `body.blend`;
- the six PNG views.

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
| provider | `mh-skeletal@1.5.0` (default), `mpfb@1.0.0` (comparison) | `BODY_PROVIDERS` and `GENERATOR_VERSION` in `body_gen.py` (they must agree: a test checks it, and the pipeline refuses a result that does not) |
| foundation | `fae-anthro@1.1.0` | chosen by `spec.generation.generator` |
| interpreter | `fae-describe@1.0.0` | only for described specs |
| Blender | 5.0.1 (`generation` role) | `config/blender.json` |
| assets | MakeHuman CC0, pinned files and checksums | `scripts/fetch-makehuman.sh` (GENPINS), `src/engines/cycles/assets.manifest.json` |

The request hash covers the spec, the provider version and the names and weights of the targets. It does not cover the
bytes of what runs and what is read, so a result carries two more keys (`generation-inputs.ts`):

- `source.key`: the generator's sources (step 3).
- `assets.key`: the sha256 of each MakeHuman file the request reads (base mesh, skeleton, skin weights, and for
  `mh-skeletal` its weighted targets and head proxies), and for `mpfb` the installed version of the add-on. A file that is
  not installed is keyed by its pin in `scripts/fetch-makehuman.sh`, so a checkout without the assets computes the same
  key as one with them.

A production also records both keys in the drawn character
([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md), step 2). A provider version bump is for a change
of the request or of what a version means; no key needs one.

Provider history:
- `1.0.0`: first version. C4 was measured in P0 and the views were rendered in P0.
- `1.1.0`: C4 is measured in the bind pose (P0 kept as `poseP0`), the views are rendered in the bind pose, and the
  full-body frame is 720 px wide. The geometry is the same for the same request.
- `1.1.1`: the integrity result also counts the self-intersecting triangle pairs that are **new** against the
  reference and those **removed**, and names the bones of the first new ones (`selfIntersections.new`, `removed`,
  `newAt`). The net count `added` alone can hide a new intersection behind a removed one. Geometry unchanged.
- `1.2.0`, a new geometry for every body:
  - head proxies (eyes, eyebrows, eyelashes, teeth, tongue);
  - the age blend of the macro targets (spec `body.age`);
  - surface-target intersection check with lip separation;
  - smoothed shoulder skin;
  - C10 poses;
  - C4 judged by named new pairs and per proxy;
  - face close-up view;
  - `body.blend`.
- `1.3.0`: rest-shape weights smoothed at the neck-head and seat transitions (`REST_SMOOTHING`); the rest finger
  segment lengths are measured.
- `1.4.0`: the foot's vertical scale is solved to the planned ankle height (C1 `ankleHeight`); proxy weights are
  non-negative (the eye-to-lid C4 failure on e2e-03).
- `1.5.0`: P0 with the upper arms turned out 6 degrees (`reference_pose`), so the hands are no longer inside the
  thighs in P0 ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)).

The provider row above is checked against `BODY_PROVIDERS`, the foundation row against `FOUNDATION_VERSION` and the
interpreter row against `INTERPRETER` by `tests/generation-docs.test.ts`.

## Cost

Measured per body (4 vCPU, CPU only), generator 1.2.0: 38–44 s with views (the C10 poses of two bodies and the proxies
add ~15 s), 18–23 s without. Peak RSS ~1,000 MB with views. Generator 1.1.1 took 23–26 s and ~975 MB. Per-body table:
[BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).
