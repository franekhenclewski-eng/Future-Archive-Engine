# Skin, eyes, facial appearance and attachment points

Internal Stage 2 Part III (global stage 3). This is part of the appearance stage
([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)), so the same code, the same command and the same opt-in status apply.
Part II's head proxies (eyes, brows, lashes, teeth, tongue fitted to the generated head) are described in
[HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md).

## Skin

Six CC0 MakeHuman skin textures are in the catalog (`SKINS`):

- young_caucasian_male;
- middleage_caucasian_male;
- middleage_african_female;
- old_asian_male;
- old_caucasian_female;
- young_asian_female.

The skin is the texture plus a Principled BSDF with subsurface scattering. Every number comes from `SKIN_OPTICS` and
says where it comes from:

| Value | Used | Source |
|---|---|---|
| scattering radius R / G / B | 3.67 / 1.37 / 0.68 mm | literature: Jensen et al. 2001, table 1, skin1 mean free path |
| IOR | 1.4 | literature: Tuchin, *Tissue Optics*, epidermis 1.40–1.44 (lower bound) |
| subsurface weight | 1.0 | estimate: the albedo comes from the texture |
| roughness | 0.5 | estimate: typical PBR practice 0.4–0.6 |

Subsurface scale is 0.001 (the radii are in millimetres, the scene in metres).

The textures are as published: they carry their own baked shading, and nothing was repainted. Across the six bodies
rendered (sheet in CLOTHING_FIT_SYSTEM.md), the head close-ups show soft shading without a plastic sheen. Age is visible in the old_caucasian_female texture on bench-06 (wrinkles around the
eyes and mouth). This is a visual observation, not a measured gate.

Not done:

- no pore-level detail or displacement;
- no per-region roughness (an oily T-zone);
- no texture variation within one skin;
- no blending between skins (the texture is chosen, not generated).

## Eyes and the iris study

There are four iris textures (`EYES`): brown, brownlight, blue and green. The eye proxy keeps its fitted geometry;
only the texture changes.

Part II noted that brown eyes looked reddish in renders. The iris study checks whether that comes from the texture,
the lighting or the view transform (`irisStudy: true`):

- a head close-up under a uniform white world, rendered with **AgX** and with **Standard**;
- the mean colour of the iris region in both;
- the texture's own colour: the mean and the most saturated tenth of its pixels.

Result for "brown" on bench-03:

| Where | R, G, B |
|---|---|
| iris render, AgX | 0.448, 0.326, 0.284 |
| iris render, Standard | 0.471, 0.339, 0.297 |
| texture, most saturated tenth | 0.374, 0.212, 0.174 |

The render looks red-brown under neutral light in both view transforms, and the texture's own saturated pixels are
red-brown. So the cast comes from **the texture**, not from the lighting or AgX. A fix is a new or recoloured iris
texture: a creative decision on an asset, left to the owner. The blue, green and brownlight textures render as their
names say (bench-04, bench-06 and bench-02 on the sheet).

## Facial expression foundations

The MakeHuman pack has **no expression shapes**: no blend shapes and no face rig beyond jaw, eyes and tongue bones.
What can be checked now is whether the rig can carry an expression and what the head proxies do when it does. For
each body (`expressions` in `appearance.json`):

- **Jaw.** Opened by 8°, 15° and 22° about the axis that moves the chin down. The axis is found by trying the bone's
  two perpendicular local axes and both signs, then scoring the cosine between the chin's displacement and the wanted
  direction. Rotations about the bone's own (roll) axis are excluded: they do not move the tail, and an earlier
  version chose one and reported a 0 mm chin move.
- **Eyes.** Turned left, right, up and down by the same method.
- **Measured.** The chin displacement, and intersections of the teeth, the tongue and the eyes with the skin
  (proxy-to-skin triangle pairs) against the neutral face.

Results:

| Body | Chin move at 8 / 15 / 22° (mm) | Teeth–skin pairs: neutral → 8 / 15 / 22° | Eyes–skin pairs: neutral → turned |
|---|---|---|---|
| bench-03 | 13.2 / 24.6 / 36.0 (down and back) | 0 → 0 / 34 / 147 | 992 → 1070–1120 |
| bench-02 | — | 6 → 0 / 54 / 218 | — |
| bench-04 | — | 20 → 38 / 77 / 269 | — |
| bench-05 | — | 6 → 0 / 18 / 187 | — |
| bench-06 | — | 30 → 46 / 66 / 236 | — |

Reading it:

- **The jaw axis is right.** The chin moves down and back, as a mandible opening does.
- **The mouth does not open.** Without lip and cheek shapes, the lower teeth cut through the lower lip as soon as the
  jaw opens past ~8°. The rig carries the motion; the face cannot follow it yet. An expression system (blend shapes or a
  face rig driven by FACS-like controls, plus lip corrective shapes) is global stage 4 work and is not presented as
  done.
- **The eye baseline is high.** 992 pairs in the neutral face is the eye proxy's baseline contact with the lids; it
  rises 8–13 % when the eyes turn (bench-03; the other bodies were not measured for eye turns in the table).

## Attachment points

Equipment attachment points are data, not fixed coordinates (`SOCKETS`). Each names a bone, a position along it and
an outward direction:

- **chest-badge:** spine01 at 0.15, the upper chest (Part IV; Part III had spine03, see below);
- **belt-left / belt-right:** pelvis.L / pelvis.R;
- **back-pack:** spine02 at 0.5, backwards (Part IV; Part III had spine03);
- **wrist-left:** lowerarm02.L;
- **head-top:** head.

The appearance stage ray-casts each from its bone outwards to the **outermost surface present**: garment, headwear or
skin. It records the surface hit, the position, the normal and the depth from the bone. So a badge sits on the work
suit, not on the skin under it, and a head lamp sits on the hat if there is one.

Results on bench-03, layered (Part III sockets, before the Part IV move):

| Socket | Lands on | Depth from bone |
|---|---|---|
| chest-badge | male_worksuit01 | 163.8 mm |
| back-pack | male_worksuit01 | 52.3 mm |
| belt-right / belt-left | male_worksuit01 | 116.6 / 116.2 mm (left–right within 0.4 mm) |
| head-top | fedora01 | 15.3 mm |
| wrist-left | body (no sleeve there) | 55.5 mm |

The sockets follow the body because they are measured per body. The internal Stage 1 (global stages 1 and 2) gear blocks
(`components.ts`) still use their authored mounts; connecting them to these sockets is listed in
[STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md).

**Part IV correction.** The first equipment renders showed the Part III chest badge at elbow height. On e2e-01
(stature 1.75 m) the middle of spine03 is at 1.12 m; the nipple line is at 1.27 m. The badge moved to spine01 at
0.15 (about 1.33 m) and the back pack to spine02 at 0.5 (about 1.23 m), with a test in `tests/appearance.test.ts`.
Equipment is in [EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md).
