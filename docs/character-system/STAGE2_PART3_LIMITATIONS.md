# Stage 2 Part III: known limitations

This page lists what Part III does not do, or does only partly, as of 2026-12-07. Each item gives the evidence and
the step that would close it. Part II's list, with its history, is in
[PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md). Next steps are in [STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md).

## Status of the acceptance criteria

- **C11 and C15 are not accepted.** They wait for the owner's visual review of the benchmark sheets
  ([VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md)). No automated result replaces it.
- **C10 still fails for most bodies.** It passes for 1 of 9 benchmark and control bodies (2 of 11 with the testbed
  bodies).
  - What remains is contact in the sit and reach poses at the shoulder and hip, a few percent above the
    unproportioned reference.
  - Those regions are also the coarsest of the base mesh: shoulder 1.67×, hip and knee 2.0× the body's mean edge
    length ([TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md)).
  - Closing it needs pose-space corrective shapes (Stage 3) ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)).
  - No threshold was changed.

## Compatibility

Evidence: [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md).

- **Skinning mode is lost in every exchange format.** No format keeps dual-quaternion skinning. GLB, and so Three.js,
  keeps only 4 influences per vertex, where the generator writes up to 9. The same pose differs by up to 12.7 mm
  between Cycles and Three.js. The options need an owner decision, because they re-baseline bodies.
- **The GLB carries base colour only.** A dressed character in Three.js loses:
  - skin subsurface;
  - the eye material: the irises read orange-red in a Cycles render of the GLB.
- **Only Blender 4.5.17 and 5.0.1 and Three.js 0.187 were tested.** No other tool was available on this machine. A
  5.0.1 `.blend` opened in 4.5.17 warns of data loss.

## Assets

Evidence: [ASSET_VALIDATION.md](ASSET_VALIDATION.md), [ASSET_LICENSES.md](ASSET_LICENSES.md).

- **One asset family.** The appearance pack (MakeHuman system assets, CC0) is the only integrated source: 15 items.
  - It has no lab coat, gloves, facial hair or equipment meshes.
  - Downloads of candidates need the owner's approval and a per-item licence read.
- **The pack is not available to productions.** Its registry status is `validated`, not integrated.
- **FAE reads MakeHuman proxy files only.** Third-party FBX, glTF, USD or `.blend` assets would need a reader first.
- **Shared and mirrored UVs** in shoes, teeth, eyes and lashes block painting unique detail on those meshes.

## Clothing, hair, skin and face

Evidence: [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md), [HAIR_APPEARANCE_SYSTEM.md](HAIR_APPEARANCE_SYSTEM.md),
[SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md).

- **Garments are skinned, not simulated.** They do not drape, fold or slide.
  - Poke-through in skinned poses is measured and reported, not corrected.
  - Clearances are estimates.
- **Hair is card hair from the pack.**
  - No strands, no grooming, no facial hair.
  - No hair–garment collision; hair against a hat is resolved.
  - No parametric colour.
- **Teeth cut the lips** past about 8° of jaw opening. There are no expression or corrective shapes.
- **The appearance stage is opt-in.**
  - The Three.js runtime does not draw garments or hair.
  - No production uses the stage.

## Grasp and interaction

Evidence: [GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md), [GRIP_VALIDATION.md](GRIP_VALIDATION.md).

- **Grasps are static and are not drawn.**
  - The engine solves digit placements against primitive shapes, with no arm, wrist IK, force or friction.
  - Neither renderer draws a solved grasp: the authored tablet contract stays what films use.
  - The visual benchmark therefore has no "hands holding objects" scene.

## Identity, posture and variants

Evidence: [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md), [CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md).

- **Habitual posture is specified, not drawn.**
  - Fixed in Part III: posture has its own fingerprint layer and no longer changes the body, identity or appearance.
  - Still open: the joint offsets of upright, relaxed and stooped are not applied by any renderer (Stage 3 pose
    layer).
- **Static posture checks are geometric.**
  - Seat height and overhead reach are checked against the body's segments.
  - Seat depth, back support and posture transitions are not checked.

## Topology, UV and deformation readiness

Evidence: [TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md).

- **Measured, not changed.** No re-topology and no corrective shape was made. Adding edge loops to the base mesh would
  break every proxy, garment and target that shares its topology.
- **The asset pack has no normal maps.** Tangent and normal-map conventions are unchecked because nothing uses them.

## Visual benchmark

Evidence: [VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md).

- **Cycles only, from the generation Blender.** The Cycles–Three.js comparison of generated bodies is Part II's sheet.
- **No equipment scene and no grasp scene** (see above).
- **Regression compares pictures.** A changed shot is a review item: the tool cannot say whether a change is better.
- **No accepted reference exists yet.** Choosing one is the owner's decision.
