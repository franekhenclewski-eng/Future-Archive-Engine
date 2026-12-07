# Equipment and the helmet visor

Stage 2 Part IV, appearance 0.4.0.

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
  head-top.
- `size` is width × height × depth in metres. For a cylinder it is diameter, –, depth. Each dimension is
  5 mm–0.5 m.
- `helmet` takes no socket or size: it is fitted to the head. There is at most one helmet, and never together with a
  headwear item.
- Presets are look-library materials. The defaults are `equipment-powdercoat` and, for the visor, `glass-visor`.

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
Stage 3.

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

Measured comparison: [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).
