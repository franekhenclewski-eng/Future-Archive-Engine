# Character system: known limitations (internal Stage 2, Part I)

> **Historical.** This list records the state at the end of internal Stage 2 Part I (global stage 3).
> It is kept as written and not updated. Current open items: [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md)
> (all engines) and, for the character system,
> [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) and [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md).

## Implemented and tested
- Spec schema, resolution, proportions and plausibility, building-block registry, fingerprints, approvals, variants,
  legacy bridge (lossless for all 11 library characters), prop and hold model, contact measurement on box, cylinder
  and sphere, asset policy, gate framework, CLI.

## Implemented but not visually validated
- Nothing in Part I draws anything new, so there is nothing to validate visually. The example character converts to
  a legacy record the existing Three.js runtime can draw. It has not been rendered and reviewed as a new character.

## Designed, not implemented
- Body generation from proportions (both backends); garment, footwear, glove, helmet and equipment generators; head,
  face and hair generation; character material presets.
- Runtime use of prop definitions (prop builders, generalised grip fit, per-frame contact for every prop);
  two-handed holds in any renderer.
- The Character Quality Benchmark Library and gate criteria C2–C4, C8, C10, C14 on built geometry and renders.
- Production wiring (a cast entry naming a spec). *Later note, not part of the Part I record: built in Part II as
  `cast[].body` ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)); the production contract per
  cast member is [../production/CHARACTER_PIPELINE.md](../production/CHARACTER_PIPELINE.md).*

## Limits of what exists
- **Proportions:**
  - the foundation table is calibrated on two MakeHuman bodies (P0);
  - head height and foot length are anthropometric values, not measured here;
  - the variation coefficients and plausibility ranges are engineering bounds, not fitted to an anthropometric
    survey;
  - age does not affect the skeleton in 1.0.0.
- **The Three.js body does not use the new proportions yet.** It derives its own from height, build and frame. The
  build report says so for every character.
- **Building blocks are the existing small vocabulary:** 5 outfit bases, 6 headgear, 12 gear items, work gloves and
  one sealed suit. The registry describes them, but generating new garments is Part III.
- **Legacy cinematic identities carry two costume designs** (a Three.js outfit and a Cycles sealed suit), marked with
  `renderers`. New characters have one wardrobe for both backends. There is still no block both backends build.
- **Sockets** are computed in P0 from proportions and girth indices, not measured on a surface.
- **Grasp limits** are engineering estimates for believable holding on screen, not ergonomic standards.
- **The face rule:** Visual Bible §7 (no frontal close-ups of uncovered faces) stays in force. Supporting detailed
  faces in close-up is architectural (head spec, Part IV); using them is a creative decision for the owner.

## Blocked by internal Stage 1
- Gate C12 (lighting compatibility) and C13 (renderer consistency): internal Stage 1 (global stage 1) criterion J is
  open.
- Glossy visor and helmet materials in Three.js: the glint flicker under a moving camera is caused by bloom on
  sub-pixel highlights ([../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md)); a fix is an internal Stage 1 decision.
- Character materials tuned to the final look: Part 4 decisions A–F.

## Requiring creative approval
- Any character design's final look; visible-face close-ups; the use of specs in productions; downloads of face or hair
  assets.

## Requiring more rendering or Blender capability
- None for Part II. Blender 5.0 is not needed for anything planned: MakeHuman import, body-derived garments and curve
  hair work in 4.5 LTS. Revisit only if a specific 5.x feature is shown to be required. The download (estimated at
  about 300 MB in [../engine-evaluation/README.md](../engine-evaluation/README.md); 4.5 unpacks to 1.2 GB here) and
  the re-baseline need approval.
