# Proof-of-concept and look-dev labs (`poc/`)

`poc/character-visual/` began as the proof of concept for the Blender-built character (the history documents 01–05
in [docs/character-visual/](../docs/character-visual/README.md)). It is now a live look-dev lab and holds the
Blender-side tests. It is **not production code**: nothing in `src/` imports it, and no film depends on it.

The production Cycles adapter and its character library live in `src/engines/cycles/blender/`. The Blender scripts
here put that folder on `sys.path` and import from it (costume, acting, materials and so on), so the labs and the
tests exercise the same code that renders Cycles shots. New production code goes into `src/engines/`, not here.

## Contents

| Path | What it does |
|---|---|
| `poc/character-visual/blender/scenes.py` | Benchmark scenes A, B and C in Cycles: stills and previews |
| `poc/character-visual/blender/lineup.py` | The three identities side by side (front three-quarter and back): costume, helmet and continuity review, and the visual-regression reference for the characters |
| `poc/character-visual/blender/walklab.py` | The planned walk seen from four tracking cameras on a gridded floor (Workbench); prints WALK metrics |
| `poc/character-visual/blender/handlab.py` | Five hand poses as close-ups; prints the fingertip-to-target contact error |
| `poc/character-visual/blender/export_glb.py` | Exports a dressed, posed benchmark character to GLB for the Three.js comparison |
| `poc/character-visual/blender/tests.py` | Blender-side tests (walk, parity passes, assets); each prints PASS or FAIL with its measured value; exit code 0 means all passed |
| `poc/character-visual/blender/identity.py`, `poc/character-visual/blender/sets.py` | Helpers: identities from the shared character library; the procedural lab and hall sets |
| `poc/character-visual/threejs-current/` | The benchmark scenes rendered by the current Three.js pipeline (`render.ts`, `spec.json`) |
| `poc/character-visual/threejs-glb/` | The Blender-built GLB drawn by Three.js in headless Chromium (`render.ts`, `page.html`), to separate renderer limits from asset limits |
| `poc/character-visual/tools/` | `make_sheet.py` (labelled JPEG sheets for `docs/`), `imgcompare.py` (PSNR and SSIM, visual regression), `film_estimate.py` (render-time estimates per project), `bench_render.sh` (Cycles and Eevee benchmark matrix), `assemble_views.sh` (walklab views into one review video) |

Each script's header gives its exact command line. A typical run:

```bash
blender -b --factory-startup --python poc/character-visual/blender/scenes.py -- --scene A --mode still
```

Outputs go to `output/poc-character/`, which is git-ignored. `bench_render.sh` defaults to a Blender 4.5 install
path; set `BLENDER` to use another installation.

## Requirements

- Blender: the pinned versions and their roles are in `config/blender.json` and
  [docs/BLENDER_ENVIRONMENT.md](../docs/BLENDER_ENVIRONMENT.md); `scripts/setup-blender.sh` installs them.
- The MakeHuman base assets: `scripts/fetch-makehuman.sh` (checksums in `src/engines/cycles/assets.manifest.json`).
- The Python tools need numpy and Pillow.

## Tests

- `tests/cycles-blender5.test.ts` runs `poc/character-visual/blender/tests.py` when Blender and the MakeHuman assets
  are installed; otherwise those cases are skipped (CI has no Blender). Its static check, which runs everywhere, also
  reads the Python files here.
- `tests/character-visual-poc.test.ts` checks the asset manifest, the pinned fetch script and the identities the
  Blender builder reads, without Blender.

## Rules

- Never commit outputs. A sheet for `docs/` is a small JPEG made with `make_sheet.py`, within the image-size rule in
  [docs/ASSET_STRATEGY.md](../docs/ASSET_STRATEGY.md).
- Only original procedural content or assets with a verifiable licence, as everywhere in the repository.
