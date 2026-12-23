# Equipment and the helmet visor

Internal Stage 2 Part IV (global stage 3), appearance 0.4.0; 0.4.1 adds a UV layer to every part.

Code:

- spec, checks and request: `src/engines/character/system/appearance.ts` (`EquipmentSpec`, `equipmentIssues`,
  `appearanceChecks`);
- geometry and measurements: `src/engines/character/generation/blender/appearance_gen.py` (`socket_part`, `helmet`);
- Three.js transmission: `src/engines/character/runtime/appearance-materials.ts`.

Tests: `tests/appearance-equipment.test.ts`.

Equipment is **procedural stand-in geometry**: boxes, cylinders, and a helmet shell with a visor. No third-party
asset is used, and none of it is a production design (owner decision O2/O4). It exists to prove the pipeline:

- parts are placed from the character's own measurements;
- they are bound to the rig;
- they are checked against skin and clothes in every pose;
- they are drawn by both renderers from one material preset.

## Spec

```json
"equipment": [
  { "id": "helmet", "shape": "helmet", "preset": "equipment-powdercoat@1.0.0", "visorPreset": "glass-visor@1.0.0" },
  { "id": "radio", "shape": "box", "socket": "belt-left", "size": [0.06, 0.11, 0.035], "preset": "polymer-glossy@1.0.0" }
]
```

- `box` and `cylinder` sit on a socket (`SOCKETS`): chest-badge, belt-right, belt-left, back-pack, wrist-left,
  head-top. The first helmet run showed the Part III chest badge at elbow height (1.12 m on a 1.75 m body). Part IV
  moved it to the upper chest (spine01 at 0.15) and the back pack between the shoulder blades (spine02 at 0.5); see
  [SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md#attachment-points).
- `size` is width × height × depth in metres. For a cylinder it is diameter, –, depth. Each dimension is
  5 mm–0.5 m.
- `helmet` takes no socket or size: it is fitted to the head. There is at most one helmet, and never together with a
  headwear item.
- Presets are look-library materials. The defaults are `equipment-powdercoat` and, for the visor, `glass-visor@1.0.0`.

The validator refuses an unknown shape, socket or preset; a size out of range; a visor on anything but a helmet; and
two helmets. A request without equipment hashes as before the field existed.

## Socket parts

A socket is found on the **outermost** surface: from a point on a bone, a ray is cast along the socket's direction and
the last surface crossed is kept (skin, a garment or hair).

A part is then placed as follows:

1. **Orientation.** The part's depth axis is the surface normal there. Its width axis is horizontal; its height axis
   is "up" in the surface's plane.
2. **Seating.** The surface curves, so a flat base touching it at the socket point cuts into it elsewhere. The base is
   sampled: a 5 × 5 grid for a box, 3 rings of 12 points for a cylinder. Under each sample, the outermost surface is
   found by a ray cast back along the normal. The part is lifted by the highest of these plus a 2 mm gap
   (`EQUIP_GAP`). The lift is reported (`liftMm`).
3. **Binding.** The part is bound rigidly to the socket's bone (one vertex group, weight 1, armature modifier).
4. **UVs (0.4.1).** Every part, the helmet included, gets a UV layer by box projection (`box_uv`). Each face goes to
   one of six square tiles of a 3 × 3 atlas by its dominant normal axis and sign. Coordinates are scaled by the
   part's largest extent, so the texel density is the same over the part. Faces looking down an axis are mirrored so
   that no UV triangle is flipped (checked on a cube, an ellipsoid and a cylinder: 0 flipped). The first e2e run
   with equipment failed the UV readiness check because the parts had no UV layer and could not be textured.

## Helmet

The helmet is fitted around the head and the hair in the bind pose.

- **Points.** It uses every body vertex whose dominant bone is the head or a bone under it (face, jaw, eyes), and
  every hair vertex above the rim.
- **Ellipsoid.** It is centred on the head's bounding box, with radii equal to the box's half-extents. It is then
  scaled until every covered point is inside, plus 12 mm (`HELMET_CLEARANCE`).
- **Shell.** In head-centred angles (azimuth 0 = the face's direction), the shell covers elevations above −0.45 rad,
  except a face window: azimuth within ±1.15 rad and elevation below +0.35 rad. It is solidified 4 mm outwards.
- **Visor.** The visor covers azimuth ±1.22 rad and elevation −0.85…+0.42 rad. It sits on the same ellipsoid scaled
  by 1.03, so it lies outside the shell and in front of the chin. It is solidified 3 mm.
- **Binding.** Both parts are rigid on the head bone.

Reported:

- the radii;
- the least room left over the covered head and hair points (`minClearanceMm`);
- the visor's least distance to the face (`visorToFaceMm`).

Hair below the rim (a ponytail) is not fitted: it passes under the rim.

## Checks

| Check | Limit | Judged |
| --- | --- | --- |
| `equipment.<id>.present` | built (its socket found) | yes |
| `equipment.<id>.bind.penetrating` | 0 vertices inside the skin or any garment, in the fitted state | yes |
| per pose: vertices inside each layer, deeper than the poke tolerance, within 4 cm | — | reported |

A rigid part on a skinned surface can meet the surface when the body bends: a backpack against a bending spine, or a
radio against the hip in a sit. That is posed contact, reported per pose and layer. It is not judged, as for skin
contact with clothes (CLOTHING_FIT_SYSTEM.md). Following the surface needs a skinned or simulated attachment, which is
global stage 4.

The e2e step 7 is:

- **pass** when every part is built, clear in the fitted state, and clear in every checked pose;
- **limitation** when only posed contact remains, or the run has no equipment;
- **fail** when a socket is missing or a part is inside something where it was fitted.

## Visor optics

`glass-visor@1.0.0` is thin polycarbonate with a gold reflective coating:

- base #3a2c12, metalness 0.65, roughness 0.05;
- transmission 0.25, IOR 1.58, thickness 3 mm.

It is dark from outside. In each renderer:

- **Cycles.** Principled BSDF with Transmission Weight 0.25 and IOR 1.58. The face behind is seen refracted and
  darkened, and the environment is reflected. It is physically path-traced.
- **Three.js.** MeshPhysicalMaterial with transmission 0.25, IOR 1.58 and thickness 3 mm. Three.js renders the opaque
  scene to a texture first and samples a blurred copy of it through the transmissive surface. The face behind is seen,
  but:
  - other transmissive surfaces are not seen through it;
  - there is no absorption colour;
  - the blur is set by roughness and thickness, not traced.

  This is listed as dropped in the surface's `three.dropped`.

`glass-visor@1.1.0` is the visor of new looks: a thin sheet the face is seen and lit through.

- opacity 0.06, metalness 1, base #ead09a, roughness 0.05: 6 % of the light is reflected at each surface of the shell,
  what polycarbonate reflects (5 %) and a faint gold film; 0.94 passes one surface and 0.88 the whole shell
  (`optics.ts`);
- the rest passes straight on, to the camera and from the lamps alike. A solid glass visor does not let lamp light
  through in a path tracer, so the face behind it is dark
  ([../character-detail/VISUAL_VALIDATION.md](../character-detail/VISUAL_VALIDATION.md) F14);
- both renderers draw it alike: Cycles as the Alpha of the Principled BSDF, Three.js as a blended surface that casts
  no shadow. Nothing is dropped. Its reflection does not grow towards grazing angles, as real polycarbonate's does.

A look chooses it by name (`"visorPreset": "glass-visor@1.1.0"`). The default of a helmet that names no visor stays
1.0.0, so a spec written before draws what it drew.

Measured comparison: [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).

## Results

e2e-01-helmet (e2e-01 body, `male_worksuit01`, `shoes02`, `short02`, a helmet and a chest light), first run with the
Part III sockets:

| Value | Result |
| --- | --- |
| helmet radii | 116.4 × 143.7 × 153.1 mm (half-width, half-depth, half-height) |
| covered points | 4103 head and 1755 hair vertices (4642 above the rim) |
| least room over the covered points | 12.02 mm (target 12 mm) |
| visor to face, least | 20.6 mm |
| penetrating vertices, all 7 poses (bind, stand, walk, sit, reach, overhead, present) | 0 for the shell, visor and chest light |
| e2e step 7 | pass |

Reading the renders (`dressed_head.png`, `dressed_side.png`):

- **The fit is right.** The shell clears the hair everywhere and the visor clears the nose and brow.
- **The visor hides the face.** This is the preset, not a defect: `glass-visor@1.0.0` is gold-coated and dark from
  outside, by design. For a shot where the face must read, `glass-visor@1.1.0` is the choice. Which visor
  a production uses is an appearance decision (O4).
- **The nape is open.** The rim is at −0.45 rad all round, so from the side the neck shows under the back of the
  shell. A rim that comes lower at the back would have to be fitted against the neck and trapezius, which move with
  the head. That is a skinned-attachment problem (global stage 4), so the rim was left where no pose reaches it.
- **Proportion.** The shell is an ellipsoid around head and hair plus 12 mm, with no padding layer. It reads as a
  light bubble helmet. A production helmet would add a padding volume and a hard-surface design (O4).
- **The chest light sat at elbow height.** Its socket was wrong; fixed (see Spec). The re-run is in the e2e results
  ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md)).


## Part V: belt sockets

The belt radio of e2e-01-field went into the suit in five of the seven poses. The radio did not move: the hanging
left arm passed through its top corner, because the belt sockets pointed straight sideways (`[±1, 0, 0]`).

Three socket directions were tried, all measured on e2e-01-field across the seven poses:

| Belt socket direction | Radio lift off the pelvis | Radio penetration |
| --- | --- | --- |
| sideways (Part III) | 13.5 mm | up to 21.7 mm in stand, sit, reach, overhead and present |
| 45° forward | 20.5 mm | clear except sit: 13.5 mm into the body, 16.7 mm into the suit (the thigh comes up) |
| **45° to the rear (chosen)** | 15.5 mm | **none, in all seven poses** |

- **The new sockets.** `belt-right` is `[-0.7071, 0.7071, 0]` and `belt-left` is `[0.7071, 0.7071, 0]`: sideways and
  back, out of the arm's swing and of the thigh in a sit. The penetration check and its tolerance are unchanged.
- **The test.** `tests/appearance-equipment.test.ts` ("belt sockets") fixes the rearward direction.
- **The fingerprints.** The change moves the appearance fingerprint of every character that wears belt equipment, so
  those characters are re-dressed. Bodies are reused.
- **What remains.** The wrist device goes 3.1 mm into the suit in `present`. That is a rigid part on a twisting
  forearm (STAGE3_DEPENDENCIES.md, S3-4).
