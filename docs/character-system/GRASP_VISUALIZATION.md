# Grasp visualization

Internal Stage 2 Part IV (global stage 3). Before Part IV, the grasp adaptation engine
([GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md)) returned numbers only: a strategy, digit contacts,
penetration depths and a verdict. Part IV draws the resolved hold in both renderers, for every registered object
category.

Code:

- scene, pure: `src/engines/character/system/grasp-scene.ts` (`GRASP_SCENE_VERSION` 1.0.0);
- Cycles: `src/engines/character/generation/blender/grasp_views.py`;
- Three.js: `src/engines/character/runtime/grasp-view.ts`, on the shared stage `runtime/view-stage.ts`;
- runner: `src/pipeline/grasp-render.ts`;
- CLI: `npx tsx src/cli/character.ts grasp-render [object...]`.

Tests: `tests/grasp-scene.test.ts`.

## What is drawn

What is drawn is exactly what the solver measured, with no extra posing:

- **Object.** The object's shapes: grey boxes, cylinders and spheres. A compound object is drawn part by part.
- **Forbidden zones.** Translucent red: a screen face, a blade, a hot surface.
- **Digits.** Each digit is its axis segments at the solver's radius, with a sphere at every joint: a capsule chain.
  The solver now returns these points with each digit result (`DigitResult.bones` and `radius`). They are not part of
  any fingerprint, so `GRASP_ENGINE_VERSION` is unchanged.
- **Palm.** A slab through the palm's four corners, at the palm's thickness.
- **Contact markers.** One per digit, at its nearest surface point:

  | Marker | State |
  | --- | --- |
  | green | touching |
  | amber | a contact the strategy requires is not touching |
  | red | deeper than the penetration limit |

  Free digits get no marker.

Coordinates are the object frame (+Y up). Blender gets (x, −z, y), a rotation. The shared stage gives Three.js
(x, z, −y), the inverse. Both renderers use orthographic cameras from two directions (front-right-above and
back-left-below, framed on the scene's bounding sphere), under the comparison light: a sun of irradiance 3 and a
uniform grey world, no tone mapping.

## What it is not

- **Static.** A resolved hold: no reach, approach, release or arm IK (prohibited in Part IV).
- **Not on a skinned character.** The hand is the solver's capsule model, not the posed character mesh. The posed
  mesh holding an object needs the arm and hand poses solved and applied to the rig, which is global stage 4.
- **No new judgement.** The verdict and contacts are the solver's. The drawing makes them reviewable.

## Cases

`graspCases()` lists every registered object and intent, with the tablet first: the tablet `read` hold is the
internal Stage 1 (global stages 1 and 2) regression baseline (docs/TABLET_GRIP.md). In the e2e, step 8 draws the run's
own grips with the character's generated hands (`handFromMeasurements`) into `output/_characters/e2e/<run>/grasp/`.

## Results

Run on 2026-12-07 with `grasp-render` (all registered objects, default hand of length 0.19 m), CPU, Blender 5.0.1.
Cycles took 98.5 s for the 24 views and Three.js 31.9 s. Every case keeps the solver's verdict, `plausible`.

| Case | Plan | IoU a / b | mean abs Δ a / b (8-bit) |
| --- | --- | --- | --- |
| tablet-read (baseline) | R:back-face:flat | 0.9979 / 0.9985 | 5.79 / 8.78 |
| tablet-carry | R:top-edge:edge-pinch | 0.9945 / 0.9924 | 7.02 / 8.16 |
| tablet-present | L+R edge-pinch | 0.9949 / 0.9957 | 8.62 / 8.98 |
| flashlight-aim | R:barrel:cylindrical | 0.9692 / 0.9649 | 17.02 / 15.13 |
| equipment-case-carry | R:handle:hook | 0.9986 / 0.9984 | 14.67 / 15.70 |
| sample-vial-inspect | R:body:precision | 0.9973 / 0.9973 | 16.12 / 15.31 |
| access-card-show | R:face-r:lateral | 0.9970 / 0.9942 | 6.44 / 13.79 |
| supply-crate-lift | L+R bar:hook | 0.9984 / 0.9979 | 20.86 / 18.27 |
| portable-analyser-operate | L+R handle | 0.9982 / 0.9972 | 22.88 / 14.32 |
| trigger-scanner-scan | R:grip-r:handle | 0.9952 / 0.9967 | 14.32 / 18.45 |
| trigger-scanner-hold | R:grip-r:handle | 0.9952 / 0.9967 | 14.32 / 18.45 |
| rock-sample-hold | R:body:wrap | 0.9973 / 0.9974 | 11.91 / 14.09 |

Sheet: [grasp-views.jpg](grasp-views.jpg), the "a" view of every case. Each pair is Cycles, then Three.js, then the
difference.

Reading the frames:

- **Geometry agrees.** The silhouettes match (IoU ≥ 0.965). The lowest IoU, the flashlight, comes from the thin
  barrel and fingertips, where one pixel of edge is a large share of the area.
- **Shading differs on large flat faces.** The colour difference grows with the object's flat area (crate,
  analyser, scanner). Cycles shows the sun's broad specular lobe on the grey plastic; the Three.js stage shows
  almost none. This is the known difference in specular response between the two BSDFs (see
  [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)). It is a material difference, not a grasp difference.
- **The tablet baseline is unchanged.** The read hold shows the four fingers on the back face and the thumb free,
  as in internal Stage 1. The digit chains are on the surface in both renderers.
