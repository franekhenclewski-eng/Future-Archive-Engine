# Stage III dependencies of the character system

Internal Stage 2 Part V (global stage 3), for Stage III (global stage 4). These are limitations that need animation or
deformation work, which is outside internal Stage 2's scope. Every item here is measured, and none is hidden: each still
fails or is flagged by its check, and no limit was changed to let it pass.

**Not in this list:** the P0 hand penetration. Its cause was P0's definition, an internal Stage 2 item. The owner
approved decision D1 (P0 of generated characters with the upper arms turned out 6°, generator 1.5.0), which removes it
([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)).

Owner decisions are listed in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions).

## Stage III Part I status

Stage III Part I built the physical foundation (`src/engines/physics/`, [docs/physics/](../physics/README.md)). It
resolves **none** of S3-1 to S3-9: each stays open until its regression tests below pass without a limit change.
The traceability table, with what Part I implemented for each item, is in
[STAGE2_HANDOVER_RECONCILIATION.md](../physics/STAGE2_HANDOVER_RECONCILIATION.md).

## Order

1. S3-1 corrective deformation: the base for S3-2 and S3-3.
2. S3-2 body–garment contact, then S3-3 garment layers.
3. S3-4 skinned attachments.
4. S3-5 animation layer (posture offsets, C14 temporal metrics), then S3-6 dynamic grasp.
5. S3-7 facial rig, and S3-8 hair secondary motion. These two are independent of the others.
6. S3-9 dressed cast members in the production renderers. Independent of the deformation items, but a dressed
   production shot shows their limits, so S3-1 to S3-3 come first for action shots.

## S3-1. Deformation correctives (C10)

- **Limitation.** C10 fails on every new body: a few more self-intersections than the unproportioned reference has
  (e2e-01 stand 271 vs 265, sit 335 vs 325; e2e-03 P0 1706 vs 1574) and edge stretch on the heavy body (e2e-02: the
  longest edge in sit is 10.71 × its rest length, above 1.15 × the reference's).
- **Evidence.** The e2e gate reports in `output/_characters/e2e/*/e2e-report.json` (C10 evidence lines),
  [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md), [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md).
- **Module.** `src/engines/character/generation/blender/body_gen.py` (C10 measurement and skin weights).
- **Root cause.** Proportioning moves the skin away from the reference body that the MakeHuman weights were made
  for. Bent joints then fold the skin more than in the reference, and dual-quaternion skinning cannot add the
  missing volume.
- **Required.** Pose-space corrective shapes (or helper bones) per joint region, generated per body and judged by
  the same C10 checks, unchanged.
- **Depends on.** The rig interface ([ARCHITECTURE.md](ARCHITECTURE.md) §4) and the skinning decision D3 (correctives
  are made for one skinning mode).
- **Regression tests.** `tests/body-generation.test.ts` (C10 judging against the reference). The e2e runs' C10
  step must pass on e2e-01 to e2e-03 without a limit change.

## S3-2. Body–garment contact deformation (C5 outside P0)

- **Limitation.** Skin comes through clothes in bent poses: 4–9 vertices at the upper arm and neck, up to 5.8 mm
  (e2e-02, e2e-03, every pose). e2e-03's right hand goes into the hip of the garment in `stand` (149–168 vertices,
  up to 9.1 mm: contrapposto moves the hip towards the hand).
- **Evidence.** `appearance.json` → `poses` of each dressed character; [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)
  (stand rows).
- **Module.** `src/engines/character/generation/blender/appearance_gen.py` (garment skinning and the pose checks).
- **Root cause.** Garments follow the skin's weights (nearest skin triangle, 4 influences). Where the skin folds or
  two body parts meet, the garment folds with the skin and nothing pushes it out. There is no contact response.
  Part V measured the upper-arm and neck pokes in detail ([C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md)):
  - **Weights are not the cause.** The upper-arm garment weights match the skin's: mean L1 difference 0.013–0.024.
  - **No visible upper-arm skin pokes through its own sleeve.** Measured against the garment point each skin vertex
    was bound to, 5–8 of the flagged vertices per garment are hidden under the hanging arm. One is a real collar poke
    at neck01.
  - **The flag comes from the hanging arm.** The garment's own torso panel sinks into the arm, so the nearest garment
    surface to the arm skin is the torso panel, seen from inside. That flips the sign of the nearest-surface
    distance.

  The C5 definition (nearest surface, 2 mm) is unchanged. A measure against the bound garment point for visible skin
  is proposed to the owner, not applied.
- **Required.** Pose-time contact correction: garment vertices pushed outside the posed body with a clearance, or
  corrective shapes per pose region (S3-1). It is judged by the existing poke-through and contact checks.
- **Depends on.** S3-1.
- **Regression tests.** `tests/appearance.test.ts`. The C5 step of the e2e runs, with P0 still checked.

## S3-3. Garment layer collision

- **Limitation.** An inner garment comes through the outer one when the body bends: e2e-02's sports suit through
  the work suit, up to 36.8 mm in sit (124 vertices) and 17.7–34.5 mm in the other poses.
- **Evidence.** `appearance.json` → `poses` → `male_worksuit01.layerPoke` (e2e-02).
- **Module.** `appearance_gen.py` (layer resolve in bind, `layerResolve`; per-pose `layerPoke`).
- **Root cause.** Layers are resolved once, in bind: the inner layer is pressed inside the outer one (0 inside
  after the resolve). Both layers are then skinned independently, so they cross again in bent poses.
  Part V's close-ups show that this is the main visible C5-type defect: at the armpit of e2e-02 in `stand`, the
  sports suit shows through the work suit (39 vertices). The skin does not show there
  ([C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md), `benchmark/c5-sleeve-closeups.jpg`).
- **Required.** Per-pose layer resolve, or a shared deformation for stacked layers (the outer one driven by the
  inner one), after S3-2.
- **Depends on.** S3-2.
- **Regression tests.** `tests/appearance.test.ts` (layer order). The e2e-02 C5 step.

## S3-4. Rigid equipment on skinned surfaces

- **Limitation.** Before Part V, the field variant's belt radio went up to 21.7 mm into the suit in stand, sit,
  reach, overhead and present.
  - **Part V fix.** The radio is clear in all seven poses, measured on e2e-01-field.
  - **What remains.** The wrist device goes 3.1 mm into the suit in `present`.
- **Evidence.** [EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md) ("Part V: belt sockets"), e2e-01-field step 7,
  `tests/appearance-equipment.test.ts` ("belt sockets").
- **Module.** `appearance_gen.py` (equipment on sockets); `SOCKETS` in `src/engines/character/system/appearance.ts`.
- **Root cause.** A rigid part follows one bone (the socket). The surface under it follows several bones and bends
  away under it.
  - **The radio.** Part V found a more specific cause: the radio did not move; the hanging arm passed through its top
    corner, because the belt sockets pointed straight sideways. They now point 45° to the rear (sideways and back), out
    of the arm's swing; 45° forward collided in `sit`, measured. This is an internal Stage 2 fix of a socket direction,
    not a fix of rigid attachment.
  - **The wrist device.** It sits where the sleeve cuff bends with the forearm twist.
- **Required.** Skinned attachment (the part follows the surface it sits on, using the surface's weights), or a
  per-pose offset along the socket normal.
- **Depends on.** Nothing in Stage III; it is best done with S3-2.
- **Regression tests.** `tests/appearance-equipment.test.ts`. The field run's step 7 in every pose.

## S3-5. Animation layer: posture offsets and temporal metrics (C14)

- **Limitation.** Habitual posture offsets (stoop, head forward) are specified and checked, but not drawn. C14 is
  `not-measured` on every run.
- **Evidence.** [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md); the gate's C14 evidence ("needs animated renders").
- **Module.** `src/engines/character/system/posture.ts`, `src/engines/character/posture.ts`.
- **Root cause.** Internal Stage 2 builds still poses. Offsets act on motion, and temporal metrics need sequences.
- **Required.** An animation layer that applies posture offsets to any clip, and animated renders for the per-region
  temporal metrics (internal Stage 1 temporal QC, global stage 1).
- **Depends on.** S3-1 (correctives must hold in motion).
- **Regression tests.** `tests/posture.test.ts`, `tests/character-posture.test.ts`, `tests/temporal.test.ts`.

## S3-6. Dynamic grasp: reach, approach, release

- **Limitation.** Holds are static. A grip is solved once, for a posed arm; there is no reach to an object, no
  approach, no release and no transition between grips. In a standing still pose the tablet carry grip uses the
  locomotion's carrying-arm posture, unchanged (storyboard F07).
- **Evidence.** [GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md) ("what it is not"); [STORYBOARD_TEST.md](STORYBOARD_TEST.md) F07 and F08.
- **Module.** `src/engines/character/system/grasp.ts`, `src/engines/cycles/blender/acting.py`,
  `src/engines/cycles/blender/grip.py`.
- **Root cause.** By scope: internal Stage 2 forbids dynamic reach, release, full-arm IK and physical manipulation.
- **Required.** Arm IK to grip frames with timing, approach and release phases, and contact maintained through
  motion.
- **Depends on.** S3-5.
- **Regression tests.** `tests/grasp.test.ts`, `tests/grasp-scene.test.ts`, `tests/interaction.test.ts`.

## S3-7. Facial rig: teeth–lip contact with an open jaw

- **Limitation.** With the jaw open, the upper teeth touch the inside of the lip on some heads (measured in Part
  III; deferred in Part IV).
- **Evidence.** [PART4_AUDIT.md](PART4_AUDIT.md) ("Teeth–lip contact").
- **Final Part V.** The visual-quality system also checks the closed mouth. On e2e-03 (age 74), the neutral face
  shows 14 teeth triangles touching the skin. The body report's reference head has the same 14 (C4
  `proxies.teeth`: 0 new), so they come from the age and face targets on the MakeHuman teeth proxy, not from the
  proportioning. The other runs show 0.
- **Module.** `body_gen.py` (head proxies, lip resolver).
- **Root cause.** The MakeHuman jaw and lip weights are not adapted to the generated head's proportions.
- **Required.** Jaw and lip weights per head, or lip-corrective targets. This is facial rigging, excluded from
  internal Stage 2.
- **Depends on.** Nothing in Stage III.
- **Regression tests.** `tests/body-generation.test.ts` (head proxies), `tests/faces.test.ts`.

## S3-8. Hair secondary motion and hair–body clipping

- **Limitation.** Card hair is rigid on the head bone. 14–34 hair vertices of 5203 clip the body in the checked poses
  (within the hair gate). Long hair does not react to motion.
- **Evidence.** [HAIR_APPEARANCE_SYSTEM.md](HAIR_APPEARANCE_SYSTEM.md); `appearance.json` → `poses` → hair
  `clippingVertices`.
- **Module.** `appearance_gen.py` (hair fitting).
- **Root cause.** No hair simulation or hair bones: by scope (no cloth or hair simulation in internal Stage 2).
- **Required.** Hair bones or a simulation pass, with collision against the head, neck and shoulders.
- **Depends on.** S3-5.
- **Regression tests.** `tests/appearance.test.ts` (hair gate).

## S3-9. Dressed cast members in the production renderers (D7, D8)

- **Limitation.** The production spec can name clothing and hair for a generated cast member (`cast[].appearance`,
  decision D7), and the validator gates it on the owner's look approval (D8). The production renderers still build
  every cast member in the sealed-suit costume, so the validator refuses even an approved appearance rather than
  drawing the suit in its place.
- **Evidence.** [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md); `PRODUCTION_RENDERERS_DRAW_APPEARANCE = false`
  in `src/engines/character/look-approval.ts`.
- **Module.** `costume.py` and `builder.py` (Cycles), `identity_asset.py` (Three.js export), the material presets of
  the dressed comparison.
- **Root cause.** Integration, not a defect: the dressed objects exist (`dressed.blend`) and are compared in both
  renderers, but no production scene loads them.
- **Required.**
  - Append the dressed objects in place of the costume in Cycles, and export them with the identity asset for Three.js.
  - Convert their materials by preset.
  - Make the shot acting that assumes the suit (gloves, helmet, held props) work with them.
  - Set the flag, and render one non-protected test production in both renderers, with the frames looked at.
- **Depends on.** S3-1 to S3-3 for shots with bent poses; static and walking shots do not.
- **Regression tests.** `tests/look-approval.test.ts`.

## Not Stage III

These are open but are not deformation or animation work:

- **Three.js skinning difference (O5).** Decision D3: an opt-in dual-quaternion path exists and is off for productions
  until the reference-scene comparison. [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md).
- **Three.js material limits** (no subsurface, alpha-tested hair cards). A renderer limitation.
  [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).
- **C11, C15 and the look of each character.** Owner decisions.
