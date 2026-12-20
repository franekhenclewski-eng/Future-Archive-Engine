# MPFB adapter (`--provider=mpfb`)

Internal Stage 2 Part II (global stage 3). The owner approved installing MPFB (GPL-3.0-or-later) on 2026-12-06, for
evaluation behind the provider adapter. It is not part of the repository and no FAE code imports it at load time.

| | |
|---|---|
| What | MPFB 2.0.18, the MakeHuman Plugin For Blender, as a Blender extension |
| Source | extensions.blender.org, pinned by SHA-256 `c075b3e9…2dad` (`scripts/setup-mpfb.sh`) |
| Licence | GPL-3.0-or-later (code); the MakeHuman assets it uses are CC0, the same ones `mh-skeletal` uses |
| Installed to | `~/.cache/fae/blender-extensions` (`BLENDER_USER_EXTENSIONS`), outside the repository and outside the user's own Blender extensions. MPFB also writes its log configuration to `~/.config/blender/5.0/mpfb/` the first time it starts. |
| Code | `src/engines/character/generation/blender/mpfb_gen.py`, adapter version 1.0.0, provider `mpfb` in `BODY_PROVIDERS` (`src/engines/character/system/generation.ts`) |
| Used by | only `character generate --provider=mpfb`; productions always use `mh-skeletal` |

```bash
scripts/setup-mpfb.sh
```

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-03-average-intermediate.json --provider=mpfb --repeat
```

## What the adapter does

1. It enables MPFB and calls `HumanService.create_human` with the request's macro values: gender, age, muscle,
   weight and proportions, plus an equal ethnic blend. Age is converted to MakeHuman's slider: 0.5 = 25 years,
   1.0 = 90 years.
2. It adds MPFB's `default` rig with MPFB's own weights.
3. It bakes the shape keys and keeps only the body surface. MPFB keeps helper geometry for its proxies.
4. It scales uniformly to the requested stature. It first scales by the bind-mesh height, then corrects twice by
   the stature C1 measures in P0. Without that correction the body measured 9 mm too tall (1.7093 m for 1.70 m),
   because the bind pose's legs are slightly bent.
5. It measures exactly as `mh-skeletal` does, using the same functions from `body_gen.py`: C1 measurements, C10
   poses, views, geometry hash.

MPFB has no per-segment control. The fae-anthro segment lengths, shoulder and hip widths and foot length are
therefore not something it can meet; that difference is the point of the comparison. Face, hand and shape targets
are not applied. The result has no unproportioned reference, so C4 (relative integrity) and C10 (relative
deformation) are not judged. The absolute C10 numbers are recorded as `deformationAbsolute`.

## Comparison on bench-03 (2026-12-06, Blender 5.0.1)

| | `mh-skeletal@1.2.0` | `mpfb` (adapter 1.0.0, MPFB 2.0.18) |
|---|---|---|
| Deterministic (`--repeat`) | yes | yes (geometry `722c00e4da039e42` twice) |
| Topology | 13,380 vertices, 13,378 quads | the same (the same CC0 base mesh) |
| C1 | **PASS** (40 checks) | **FAIL**, 6 checks (below) |
| Time (with views) / peak RSS | 40.8 s / 1,006 MB | 30.6 s / 963 MB |
| GLB | 2.15 MB (with eyes, brows, lashes, teeth, tongue) | 0.97 MB (body only) |
| Head proxies, C4, C10 judging | yes | no |

C1, target → measured:

| Measure | Target | `mh-skeletal` | `mpfb` |
|---|---|---|---|
| stature | 1.700 | 1.6998 | 1.7000 |
| shoulder height | 1.3523 | 1.3523 | 1.3550 |
| shoulder half-width | 0.1815 | 0.1815 | **0.1731** (−4.6 %) |
| hip half-width | 0.1017 | 0.1017 | **0.1048** (+3.0 %) |
| foot | 0.255 | 0.255 | **0.239** (−6.3 %) |
| shin | 0.4261 | 0.4261 | 0.4189 (−1.7 %, inside ±2 %) |
| forearm | 0.2438 | 0.2438 | 0.2400 (−1.6 %, inside ±2 %) |

Absolute deformation in the reference poses:

| Pose | `mh-skeletal` folded faces / new intersections / edge min…max | `mpfb` |
|---|---|---|
| P0 | 22 / 1536 / 0.29…3.03 | 24 / 1816 / 0.26…3.07 |
| stand | 3 / 291 / 0.21…1.95 | 8 / 372 / 0.13…1.88 |
| walk | 3 / 269 / 0.21…1.99 | 7 / **75** / 0.13…1.96 |
| sit | 9 / 367 / 0.13…4.86 | 23 / **232** / 0.13…4.28 |
| reach | 0 / 235 / 0.21…2.78 | 6 / 194 / 0.12…2.85 |
| overhead | 8 / 235 / 0.21…4.48 | 25 / 205 / 0.13…5.03 |

What the comparison shows:

- MPFB's default rig and weights fold more faces in every pose (no shoulder smoothing) and compress edges further:
  minimum 0.12–0.13 against 0.21.
- They cut through themselves less in walk and sit. MPFB's weights at the hips and thighs are not the published
  `default_weights.mhw` that `mh-skeletal` uses.
- This is a lead for the remaining hip and sit limitation (DEFORMATION.md): compare those hip weights before
  building corrective shapes.
- Neither result was used to change the other generator.

Visual: [benchmark/mpfb-vs-mh-skeletal.jpg](benchmark/mpfb-vs-mh-skeletal.jpg) (front and side, neutral clay).

## Decision

`mh-skeletal` stays the production provider: C1 needs per-segment control, which MPFB does not have. `mpfb` stays
available as a comparison provider. It refuses to run without the extension installed, and nothing in a production
can select it: a cast member's `body` always uses the default provider.
