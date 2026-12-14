# Quality profiles (Part 4)

Four versioned tiers, one per run quality: `npm run fae -- produce <id> --quality draft|preview|high|final`.
Settings for Three.js are in `src/engines/render/profiles.ts` (`QUALITY`). Settings for Cycles are in
`config/render.json` (`cycles.profiles`, chosen through `cycles.qualityToProfile`).
`src/engines/render/quality-snapshots.json` records the version and content hash of every tier in both renderers.
Related: [PERFORMANCE.md](PERFORMANCE.md), [RENDERING.md](RENDERING.md), [TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md).

| Tier | Purpose | Delivery | Script approval | Encode |
|---|---|---|---|---|
| draft | blocking, timing, staging | no | not needed (run labelled UNAPPROVED) | review |
| preview | look review of a whole film | no | not needed (labelled) | review |
| high (Part 4) | every final effect at 3/4 resolution: the last check of AO, shadows, DOF and lighting before an approved final render | no | not needed (labelled) | review |
| final | delivery | yes | **required**; production narration provider | delivery |

Final quality stays approval-gated (`src/pipeline/policy.ts`). A high run is a review run: its film is
`<id>.high.mp4`, it cannot be approved (only final films can), and its resolution can never pass as a delivery.

## Settings per renderer

Values are tier 1.0.0. "—" means the renderer has no such setting; the column says what stands in for it.

### Three.js (`QUALITY`)

| Category | Setting | draft | preview | high | final |
|---|---|---|---|---|---|
| resolution | width × height | 360×640 | 540×960 | 810×1440 | 1080×1920 |
| anti-aliasing | MSAA samples of the composer target | 0 | 2 | 4 | 4 |
| shadows | shadow map size (px) | 512 | 1024 | 2048 | 2048 |
| textures | procedural texture size (px) | 256 | 512 | 1024 | 1024 |
| reflections | prefiltered environment probe (PMREM) | on | on | on | on |
| post | ambient occlusion (GTAO, 12 samples) | off | off | on | on |
| post / camera | depth of field (bokeh) on shots that ask for it | off | on | on | on |
| volumetrics | particle count multiplier (dust, steam sprites) | 0.5 | 0.7 | 1 | 1 |
| volumetrics | in-scattering pass (opt-in per atmosphere, Part 4) | same at every tier | | | |
| sampling / denoising | — (rasteriser: one sample per pixel plus MSAA; no noise, nothing to denoise) | | | | |
| geometry | — (same meshes at every tier) | | | | |
| temporal | — (no temporal accumulation; each frame stands alone) | | | | |

### Cycles (`config/render.json`)

| Category | Setting | draft (`draft`) | preview (`review`) | high (`high`) | final (`production`) |
|---|---|---|---|---|---|
| resolution | fraction of 1080×1920 | 0.3 | 0.5 | 0.75 | 1 |
| sampling | samples per pixel | 8 | 16 | 24 | 32 |
| sampling | adaptive noise threshold | 0.1 | 0.05 | 0.03 | 0.02 |
| denoising | OpenImageDenoise | on | on | on | on |
| light paths | max bounces (diffuse and glossy capped at 3) | 4 | 6 | 8 | 8 |
| volumetrics | volume (fog, haze) | off | on | on | on |
| volumetrics | volume step rate | 4 | 4 | 4 | 4 |
| temporal | animated seed (new noise pattern per frame) | off | off | off | off |
| temporal | motion blur (also on when the look sets a shutter) | off | off | off | off |
| performance | persistent data | on | on | on | on |
| shadows, reflections, textures, geometry | — (path traced; same at every tier) | | | | |
| post | the shared grade stage (same as Three.js) | same at every tier | | | |

Cycles frames are scaled to the Three.js size of the run, so a high run's Cycles shots are 810×1440 too.

The Cycles `high` profile is new in Part 4. Its values sit between `review` and `production` on every ladder
setting. The profile itself was not rendered in Part 4. The measured 16- and 32-sample settings of the temporal
benchmark bracket it, and that benchmark confirmed its denoiser and seed choices (denoised, fixed seed)
([TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md)).

## Guarantees and how they are enforced

| Guarantee | Enforcement |
|---|---|
| Profiles are reproducible | Each run records `profile: {version, hash}` in `production.json`. Tiers are `Object.freeze`d, so no code can change one while running. |
| A changed tier is a new version | `tests/quality-profiles.test.ts` regenerates the snapshot and fails on any difference. Versions in a history must increase, and each new version must change the hash. |
| Changing a tier does not touch existing results silently | The shot cache key (`visualShotKey`) includes the tier's version once it is not 1.0.0, so a changed tier re-renders instead of reusing old shots. Cycles keys already include the whole profile. Existing keys are unchanged because every published tier is still 1.0.0. |
| Final never inherits lower settings | `assertDeliveryProfile` makes a final run refuse any profile that is not exactly the published final one. `profileFor(cfg, 'final')` refuses a configuration where the final profile is below full resolution or below a lower tier in any ladder setting (e.g. `final → review`). |
| Each tier is at least as good as the one below | `qualityLadderIssues` / `cyclesLadderIssues`, tested. |
| Shot overrides are explicit | There is no per-shot quality override. A shot can only choose its backend (`render.backend`); its profile is the run's. A future per-shot override must be a spec field with a version, never a default. |
| Final rendering stays gated | The policy is unchanged: final needs the script approval and a production narration provider. High needs neither, and it is never a delivery. |

## Publishing a new tier version

1. Change the settings. For Three.js, edit `QUALITY` and bump `QUALITY_VERSIONS`. For Cycles, edit
   `config/render.json`.
2. Run `npx tsx src/engines/render/quality-snapshot.ts [--bump=<cycles-profile>@<version>] > src/engines/render/quality-snapshots.json`.
3. Render the reference scenes at that tier and compare with the previous version
   ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)). A final-tier change also needs the sequence benchmarks
   ([TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md)) and the owner's approval, because it changes every new final render
   (brief §10.9).

ARCHIVE 001–003 are not affected by this file: their published tiers are unchanged, and any future final-tier
change would re-render them only on an approved final run.

## Measured cost

Per-frame cost of draft, preview and final: [PERFORMANCE.md](PERFORMANCE.md) and `config/render-benchmarks.json`.
`npm run fae -- estimate <id> --quality high` scales from the nearest benchmark (pixels × samples) and says so,
and uses a shot's own measured time once it has one.

**High tier, Three.js, measured (Part 4).** `render testbed-temporal-reference --quality high --workers 1`, 3 shots ×
54 frames at 810×1440 with AO, DOF and reflections (the final effects; `samples` 4):

| Shot | Content | s / frame |
|---|---|---|
| S01 | lab, walking figure, dolly | 2.37 |
| S02 | control centre, steam look, orbit | 4.06 |
| S03 | close-up push at f/2 | 2.81 |

Whole run: 524 s wall time. Peak RSS of the whole process tree (Node, Chromium, ffmpeg), sampled each second: 1842 MB.
The Chromium worker alone fits the `WORKER_MEMORY_MB.high` budget (1450 MB, the final value). The figure is still
a budget, not a per-worker measurement. For comparison, the final tier's benchmark frame is 3.07 s
(`bench-render.ts final`, another scene). The Cycles `high` profile was not rendered: no shot of this testbed asks
for Cycles.
