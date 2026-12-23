# Renderer compatibility of the look library

What each look component does in the Three.js runtime and in the Cycles adapter, and which differences are
properties of the renderers (documented, not bugs). Each component's manifest carries the same information
(`renderers: {threejs, cycles}` = `native` | `approximate` | `none`, and `notes`); see [LOOK_LIBRARY.md](LOOK_LIBRARY.md).

| Area | Three.js | Cycles | Difference to expect |
|---|---|---|---|
| Rig lights | native lights, physical falloff | the same lights via the scene contract | 0.6–1.7× per light on 12 of 13 reference measurements (the thirteenth, S05's key at 0.33, stood above the set's ceiling; `emergency@1.1.0` gives 1.09); set walls, ceilings and doors cast shadows in Cycles only, so a rig light has to stand inside the room: the 1.1.0 rigs do and `fae validate` warns ([LIGHTING.md](LIGHTING.md#rigs-and-rooms)); soft shadows wider in Cycles |
| Shadows | shadow maps, blurred by source radius | ray traced, size from source radius | contact shadows and penumbrae only correct in Cycles |
| Rect (area) lights | `RectAreaLight`, **no shadows** | area light, shadows off under `cast-shadow` | none (by policy); a shadowing soft key is a spot with a radius |
| Ambient / sky | hemisphere × `threejsOcclusion`, unoccluded | world light, occluded by the set | depends on how closed the set is (see LIGHTING.md: the factor belongs to the set) |
| Bounce light / colour bleeding | none (GTAO at the high and final tiers) | path traced | Cycles fills shadows with coloured bounce |
| Reflections | PMREM probe of the room + screen-space nothing | traced | Cycles reflects the real room and other objects; Three.js reflects the probe |
| Glass | transmission of a blurred screen copy | refraction, absorption | no glass-behind-glass and no caustics in Three.js ([MATERIALS.md](MATERIALS.md)) |
| Fog / haze | `FogExp2` (fixed colour) | Principled Volume matched at the subject distance, with in-scattering | Cycles scatters the lights into the medium ([ATMOSPHERE.md](ATMOSPHERE.md)) |
| Light shafts | additive cones, unshadowed | from the volume, shadowed | stronger and cleaner in Three.js |
| Particles (dust, steam, smoke) | point sprites | not exported | Cycles shows only the volume |
| The set's haze cones and glow sprites | drawn (additive) | not exported (`exportNote`) | Three.js brighter around set lights |
| View transform (look) | `agx`: AgX; `neutral`: Khronos PBR Neutral | AgX look None; Khronos PBR Neutral | none: the same curves ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)) |
| Grade, vignette, grain, CA, distortion | shader | the same math on the frames (`grade-stage.ts`) | grain pattern may differ (same distribution) |
| Bloom | UnrealBloom (legacy, 1.0.0 grades); the `excess` model with 1.1.0 grades | compositor Glare (Bloom) | legacy/1.0.0: UnrealBloom adds several times the Glare energy (S01 set 3×); 1.1.0: the same definition ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)) |
| Depth of field | Bokeh pass | thin-lens camera | Cycles bokeh is physical; both use the same f-stop and focus distance |
| Motion blur | none | `shutter` of the camera profile | only Cycles |
| PBR materials | `MeshPhysicalMaterial` + procedural maps | Principled BSDF from the exported GLB | sheen and anisotropy approximate in Cycles |
| Characters | procedural or shared identity GLB | Blender character builder | Part 1 parity (silhouette IoU 0.945 / 0.964 on S02 / S03) |
| Tablet grip | `read` unless the spec says `carry` | `carry` unless the spec says `read` | none when the spec names a grip ([TABLET_GRIP.md](TABLET_GRIP.md)) |
| Locomotion (2.0.0: walks, starts, stops, turns, sitting down and getting up, idle stance) | the plan, drawn by the runtime legs | the same plan from the scene contract, drawn by `legs.py`: pelvis on the plan, both legs by analytic two-bone IK onto the ankle targets, the feet on the plan's sole orientation, the toes bent about the measured MTP line; the evaluated feet are measured with the shared metrics (`footContact` in the report) | none in the plan; each renderer draws its own body (Cycles: the measured identity foot, P0 limits measured on the evaluated rig and mesh: [engines/cycles.md](engines/cycles.md#locomotion)). A production pinned to legacy locomotion (ARCHIVE 001–003) is refused by Cycles |
| Kneel, crouch, recoil (locomotion 2.0.0) | the plan and the action clips | the same plan; the upper body has the numbers of the clips (`acting.py`) | the arms of a recoil stay clear of the helmet in Cycles; `operate`, `examine` and `startle` are refused there (`SUPPORTED_ACTIONS`) |

Measured per-scene values are in [REFERENCE_SCENES.md](REFERENCE_SCENES.md).
