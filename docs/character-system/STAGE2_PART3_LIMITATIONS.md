# Internal Stage 2 Part III: known limitations

> **Historical.** This list records internal Stage 2 Part III (global stage 3) as of 2026-12-07.
> It is kept as written and not updated. Current open items: [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md)
> (all engines) and, for the character system,
> [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) and [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md).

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
  - Closing it needs pose-space corrective shapes (global stage 4)
    ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)).
  - No threshold was changed.

## Found by the end-to-end run

Evidence: [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md). Four new test characters went through all fourteen
steps. None passes: every one fails C10, and the run found these defects.

- **Shoes came through the trousers (fixed, appearance 0.2.0).** Shoes were placed last and against the feet only,
  so a trouser leg was never fitted over a shoe's upper and no check compared them. On e2e-03 this showed as light
  patches on both shins. Shoes are now placed first (MakeHuman `z_depth`) and cover the legs; the trouser leg is
  fitted over them and `<shoe>.under.<garment>.<pose>` checks it in every pose. The fit now sees a shoe under a
  garment with its faces turned away from the body: a shoe's lining faces the leg, and with its own orientation a
  few hem vertices were pushed back and forth between lining and upper. Garments keep their own orientation
  (appearance 0.2.1): turned face by face, a loose base layer left an outer-garment vertex inside it on two bodies.
- **The ankle joint is not placed where the plan puts it.** The generator matches stature, eye and shoulder height
  and the segment lengths, but the ankle (`lowerleg02` tail) lands −2.3 to +14.0 mm from the planned height on the
  20 bodies built so far. No check compares the two. On e2e-03 (1.53 m, smallest feet, age 74) it is 14 mm high,
  and the built ankle ratio 0.0514 fails C1's plausibility range (≤ 0.05) although the planned 0.0423 is inside it.
  Closing it: a planned-versus-built ankle check in C1 and the ankle in the proportioning solve (a generator change,
  which re-baselines every body).
- **C4 fails again at age 74 with a petite head.** Two eye–skin intersections the unproportioned fit does not have
  (`proxy.eyes.skinIntersections.new` = 2). Part III's C4 fix covered the benchmark ages; this combination was not
  in the set.
- **The spec's hair colour is not applied.** The hair item keeps its asset texture (owner decision O2): short02
  renders as a grey, shiny cap on e2e-01 and e2e-02, whatever the spec says.
- **A heavy build does not read heavy in the renders.** e2e-02 (build 0.85) looks broad, not heavy, in work clothes.
  Judging it is part of the owner's visual review (C11).
- **Seated renders float.** The sit pose is rendered without a seat.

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

- **Garments are skinned, not simulated.** They do not drape, fold or slide. A hand at the side rests inside the
  trouser leg (reported as `contactInside`, not judged).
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
  - Still open: the joint offsets of upright, relaxed and stooped are not applied by any renderer (global stage 4 pose
    layer).
- **Static posture checks are geometric.**
  - Seat height and overhead reach are checked against the body's segments.
  - Seat depth, back support and posture transitions are not checked.

## Topology, UV and deformation readiness

Evidence: [TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md).

- **Measured, not changed.** No re-topology and no corrective shape was made. Adding edge loops to the base mesh would
  break every proxy, garment and target that shares its topology.
- **Normal maps reach Cycles only.** The garments, shoes and hair use the pack's normal maps in `dressed.blend`; the
  GLB carries base colour only. Tangent and green-channel conventions are unchecked.

## Visual benchmark

Evidence: [VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md).

- **Cycles only, from the generation Blender.** The Cycles–Three.js comparison of generated bodies is Part II's sheet.
- **No equipment scene and no grasp scene** (see above).
- **Regression compares pictures.** A changed shot is a review item: the tool cannot say whether a change is better.
- **No accepted reference exists yet.** Choosing one is the owner's decision.

## Part IV follow-up (2026-12-07)

What Part IV closed and what it found. Status per capability: [PART4_AUDIT.md](PART4_AUDIT.md).

- **Closed:** the ankle and the age-74 eye contacts (generator 1.4.0); the spec's hair colour; the Three.js path for
  dressed characters; an equipment scene and a grasp scene in both renderers; the seat under the sit pose; the
  ponytail seams in Three.js; the short02 shine.
- **Found and left open: the P0 hands.** In P0 (arms straight down) the hands go into loose trouser legs, up to 4 cm on
  e2e-01, and the forearms come through the sleeve cuffs. It is visible on e2e-01's dressed views and in the
  storyboard's F01. Every run now fails C5 on it. Not fixed: changing P0 or the presentation pose is the owner's
  decision, and pushing cloth aside is global stage 4 body–garment collision
  ([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md)).
- **Rigid equipment on skinned surfaces** penetrates in some poses (belt radio up to 20.3 mm). Global stage 4.
- **Three.js drops** subsurface, soft card edges, scene reflections in the visor and the wear roughness
  ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).
- **Teeth–lip contact with an open jaw** stays deferred: it needs facial rigging, which Part IV excludes.
- **C10** still fails on every new body (global stage 4 corrective shapes). C11 and C15 are not accepted.
