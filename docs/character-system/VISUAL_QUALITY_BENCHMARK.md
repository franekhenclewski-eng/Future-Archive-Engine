# Visual quality benchmark

Internal Stage 2 Part III (global stage 3). Technical tests show that a character is measurably sound. They do not show
that it looks right on screen. This benchmark renders every character the same way, from the same views and under the
same lights, so that:

- a person can judge it (C11, C15);
- a later change can be compared shot by shot.

**C11 and C15 are not accepted.** They wait for the owner's visual review. Nothing in this document, and no number the
tool writes, stands in for that review.

```bash
npx tsx src/cli/character.ts benchmark <body.blend | dressed.blend | dressed.glb> [--out=<dir>] [--quick] [--reference=<earlier run>]
```

Code:

- `src/engines/character/generation/blender/visual_benchmark.py`: views, lights, inspection, readiness measurements;
- `src/pipeline/visual-benchmark.ts`: runner, contact sheet, comparison;
- `src/engines/character/system/visual-benchmark.ts`: regression rules and scene coverage (pure);
- `src/engines/character/system/readiness.ts`: topology, UV and deformation rules
  ([TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md)).

Tests: `tests/readiness-benchmark.test.ts`.

## What is rendered

All shots are Cycles renders from the generation Blender (5.0.1), 400×600:

- full run: 32 samples, denoised, about 2 minutes for a dressed character on 4 vCPU;
- `--quick`: 8 samples, studio light only, about 30 s.

Framing comes from the model's own measurements, so the same configuration frames any body the same way:

- bounding box for full-body views;
- `head` bone for portraits;
- vertices weighted to the left hand's bones for the hand view.

| Group | Shots | Purpose |
|---|---|---|
| views (studio light) | full body front, three-quarter, back; portrait front and three-quarter; left hand; feet; torso | anatomy, proportions, face, hands, feet, clothing material |
| lights | side (hard, one source), top (corridor), back (rim) × full three-quarter, both portraits, hand | defects that one light hides: surface lumps, flat skin, ears and hairline, seams |
| topology | wireframe over the model, full body and head | edge flow, density, poles, where garments are dense or sparse |
| UV | 40×40 checker in UV space, full body and head | stretching, seams, mirrored or shared islands |
| postures | stand, sit, overhead (the C10 poses), grounded, three-quarter | deformation under the static postures ([POSTURE_SYSTEM.md](POSTURE_SYSTEM.md)) |

The lights are defined in `visual_benchmark.py` (`LIGHTS`), relative to the character's height. Rig names:

| Rig | Lamps | World |
|---|---|---|
| `studio` | key, fill, rim | 0.2 |
| `side` | one small source at 90° | 0.02 |
| `top` | one overhead source | 0.03 |
| `back` | rim from behind, weak front fill | 0.04 |

### Coverage of the required scenes

From `BENCHMARK_SCENES`:

| Scene | Status | Note |
|---|---|---|
| full-body view, facial portrait, hands, feet, clothing close-up | rendered | left hand only |
| multi-layer clothing, variants, age comparison | rendered | one run per character, variant or age |
| topology and UV inspection | rendered | wireframe and checker |
| static postures, deformation readiness | rendered | stand, sit, overhead; the numbers are C10 and the appearance per-pose checks |
| character with equipment | **not rendered** | no equipment mesh is integrated: sockets are measured, nothing is attached to them |
| hands holding objects | **not rendered** | solved grasps are not drawn by either renderer ([GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md)) |
| Cycles versus Three.js | **elsewhere** | `benchmark/generated-in-production.jpg` (Part II); the Three.js exchange probe ([COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md)) |

## Metrics: what is measured, and what is judged

The tool keeps measurement and judgement apart. Nothing subjective is reported as an automated result.

| Kind | Where | Automated? |
|---|---|---|
| geometry (proportions, integrity) | C1, C4 in the body report | yes |
| compatibility | `character.ts exchange` | yes |
| contact and collision | appearance per-pose poke-through, hair clipping; grasp contacts | yes |
| fingerprints | `character.ts check`, artefact records | yes |
| topology and UV | `readiness` in this tool | yes |
| deformation | C10, appearance per-pose checks | yes |
| rendering regression | this tool, against an earlier run | yes: says what changed, not whether it is better |
| visual quality | the contact sheet | **no: a person decides** |

## Regression

`--reference=<dir>` compares each shot with the same shot of an earlier run:

- a 40×60 luminance thumbnail;
- mean absolute difference ≤ 0.01;
- changed pixels (> 0.1) ≤ 1%.

Each shot is reported as `unchanged`, `changed` (with the region that changed), `new` or `missing`. These tolerances
are new.

- **Repeatability.** Two quick runs of bench-03 on this machine gave 15/15 unchanged.
- **References are read-only.** The tool refuses to write its output into the reference directory. Choosing and
  keeping an accepted reference is the owner's decision.

## First results (2026-12-07)

These are working observations from the first runs. They are not a judgement of quality.

1. **The GLB is not the look.** The same dressed bench-03 rendered from `dressed.glb`:
   - the irises read orange-red with a hard highlight;
   - the skin is paler and flatter.

   The appearance stage's own Cycles render, made with the full materials, shows brown irises and warmer skin
   (subsurface). The GLB carries base colour only.

   The appearance stage now also saves `dressed.blend`, and the benchmark of a dressed character uses it. The GLB is
   what Three.js receives, and the difference is recorded as a limitation.
2. **A GLB is a poor topology witness.** It is triangulated and split at UV seams, so:
   - open edges and poles are inflated;
   - the body has fewer vertices (the delete-verts mask is applied on export).

   Readiness is measured on the `.blend`.
3. **Shared and mirrored UVs** in the MakeHuman assets: shoes (all triangles overlap their mirror), teeth, eyes and
   lashes. This is correct for the pack's textures; it blocks painting unique detail.

The benchmark is step 12 and step 14 of the end-to-end run, which renders it for four new test characters
([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md)).

## For the owner's review (C11, C15)

To review a character:

1. Open its sheet.
2. Check the identification line at the top: model, Blender version, benchmark version.
3. Compare it with the known limitations:
   - [STAGE2_PART3_LIMITATIONS.md](STAGE2_PART3_LIMITATIONS.md);
   - the "first results" above.

Things to look at:

- face and eyes under the side and top lights;
- the hand close-ups;
- garment edges in the wireframe;
- the sit posture.

Creative choices (which hair, which clothes, which skin) are the owner's to make; the benchmark makes none of them.
