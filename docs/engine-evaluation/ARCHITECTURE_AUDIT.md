# Architecture audit (Part 3)

Re-checked at the end of Stage III (global stage 4): [../architecture/README.md](../architecture/README.md) (stage
reviews and the cross-stage weakness register).

The state of the code base after Parts 1–3, against the boundaries in [../ARCHITECTURE.md](../ARCHITECTURE.md). The
facts are measured on the branch (file counts with `find`, tests with vitest, CI with the GitHub Actions API);
findings are judgements and say so.

## Size and shape (measured, 2026-12-06)

| Area | TS files | TS lines | Notes |
|---|---|---|---|
| `src/core` | 22 | 2,968 | schema, timeline, look library (now with `occlusion.ts`), scene contract |
| `src/engines/render` | 38 | 8,194 | Three.js runtime (browser bundle) + host driver |
| `src/engines/character` | 18 | 4,153 | rig, skinned identities, foot contact, grip fit (runtime) + pure measures |
| `src/engines/story` | 16 | 3,286 | |
| `src/engines/audio` | 15 | 2,348 | |
| `src/engines/qc` | 9 | 1,856 | checks, parity, colour metrics, noise, parity verdicts |
| `src/engines/cycles` | 10 | 970 | adapter (TS) + 4,691 lines of Blender Python |
| `src/engines/editing` | 5 | 466 | |
| `src/pipeline` | 17 | 2,193 | runner, identity models, bench metadata |
| `src/cli` | 15 | 2,663 | production CLI and diagnostic tools |

Tests: 48 files, 362 tests (vitest, `npm run check` on `c5e16d6`), plus the Blender-side tests that run when Blender is present. CI
(`.github/workflows/ci.yml`): green on `aee8cce`, `0cb8fbf` and `0f6dd24`; runs superseded by a newer push are cancelled, which is not a
failure.

## What holds

- **Boundaries are enforced, not documented only.** `tests/architecture.test.ts` checks the import table from the
  manifests, the single public entry per engine and the absence of runtime cycles. Part 3 code hit the rule twice
  (`grip.ts`, `bench-meta.ts` importing internals) and was corrected to the public entries, not exempted.
- **Versioned, immutable creative components.** Look library components carry `id@version` and a status; ARCHIVE
  productions may only use stable ones (validator). Part 3 additions follow the rule: `look.ambientOcclusion` and
  `grip`, `animation.contact` and `delivery.color` are optional with no default, and the occlusion table is versioned and frozen.
- **One scene contract between renderers.** The Three.js runtime exports the frame description; the Cycles adapter
  consumes it. The contract version and the adapter sources are part of the Cycles cache key (`fingerprint.ts`), so
  cached frames cannot outlive a change.
- **Diagnostics separate from production.** Parity, lookref, grip, foot-contact and sampling tools render through the
  same code paths, but their experiments (`LightingExperiment`, `FAE_PARITY_PASSES`) are inert in production and are
  excluded from production cache keys (tested).

## Findings

| # | Finding | Evidence | Risk | Recommendation |
|---|---|---|---|---|
| 1 | **Two animation systems.** Three.js poses come from the procedural rig retargeted onto the shared skeleton; Cycles production shots use Blender's `acting.py`/`locomotion.py` (1,030 lines) with their own foot lock and grip. | parity `pose` IoU 0.80–0.82 (doc 09); grip contacts differ by design (TABLET_GRIP.md) | every animation fix is made twice or diverges (Part 3: model 3 and the fitted grip exist only in Three.js) | Medium term: drive Cycles production from the Three.js pose (`FAE_POSE_FILE` already does this for parity) and retire the Blender acting path for new productions. A migration of the production pipeline: needs approval; ARCHIVE stays as is. |
| 2 | **Procedural costume rebuilt in every Blender process.** `costume.py` (1,315 lines) builds the identity per process: 40–41 s of a 43 s scene build. | RENDER_BASELINE.md | cost per Cycles shot and per diagnostic render | Cache the built identity as a `.blend` library keyed by the identity version and adapter hash (proposed in PERFORMANCE.md; not done). |
| 3 | **Image decoding helpers duplicated.** `ffmpeg … rawvideo` readers exist in `lookref.ts`, `parity.ts`, `cycles-sampling.ts`, `qc/checks.ts`, `cycles/grade-stage.ts`, `pipeline/exposure.ts`. | grep | small: divergent scaling/format handling | **Done in Part 4**: `readRgb` in `lib/media/image.ts`, explicit alpha/grey/YUV handling, byte-identical for every consumer (tests/image-io.test.ts). |
| 4 | **Ambient model is a per-rig constant.** Measured Cycles/Three.js ambient ratios range 0.19–1.39 by set and shot. | REFERENCE_SCENES.md, LIGHTING.md | systematic brightness gap in interiors | Done in Part 3 as an opt-in: versioned per-set table + per-shot value (`look.ambientOcclusion`). |
| 5 | **Three.js-only scene elements.** Additive haze cones and glow sprites are drawn only by Three.js; particles are not exported. | `exportNotes`, `noAdditive` experiment | set-light gap (S03/S06) | Measured in Part 3 (LIGHTING.md); export as emissive/volume only with a measured benefit. |
| 6 | **The lookref/parity CLIs are large** (338 and 377 lines) and mix orchestration, rendering and reporting. | wc | moderate: harder to change safely | Extract the measurement/report parts into `qc` when a third consumer needs them; not before (no abstraction without a consumer). |
| 7 | **Blender version pinned to 4.5.17 LTS.** | `config/render.json`, fingerprint | Blender 5.0's null-scattering volumes would help dense media | Upgrade as a separate measured proposal (re-baseline, cache keys change, ARCHIVE unaffected while it uses Three.js). |

## Not changed in Part 3, on purpose

- No production pipeline migration (findings 1, 7): both need the user's approval.
- No refactor of the CLIs (finding 6): no second consumer yet.
- ARCHIVE 001–003: validated unchanged after every change (`npm run fae -- validate archive-00X-…`).
