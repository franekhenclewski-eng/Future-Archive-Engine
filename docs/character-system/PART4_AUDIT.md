# Internal Stage 2 Part IV (global stage 3): implementation audit

Classification of character-system capabilities at the start of Part IV (after Part III, commit 277aa64) and at its
end. Categories:

- **verified**: implemented and verified;
- **partial**: implemented in part;
- **limited**: works, with stated limitations;
- **designed**: designed only;
- **owner**: blocked on an owner decision;
- **deferred**: deferred to a later stage.

Evidence is in the linked documents. Part IV changes are in the last column.

| Capability | Start of Part IV | End of Part IV | Evidence / what changed |
| --- | --- | --- | --- |
| Persistent artefact index | designed (the graph existed in memory; each runner used its own cache) | **verified** | `config/characters/artifacts.json`, written by `generate`, `dress` and `e2e`; status, plan, retire-on-new-version, atomic writes ([../ARTIFACT_INDEX.md](../ARTIFACT_INDEX.md)) |
| Non-character artefact records | designed (`DOMAINS` listed them; no adapter) | **verified for look components** | `lookArtifact`: materials, lighting rigs, cameras, grades and atmospheres as authored, immutable records. Appearances depend on their material presets. Render shots, environments and audio: still designed |
| glTF / GLB reader | designed (adapter architecture) | **verified** | reader 1.0.0 at the end of Part IV (historical; the current reader is 1.0.1, which refuses values of the wrong JSON type); tested on 3 CC0 Khronos samples ([GLTF_ADAPTER.md](GLTF_ADAPTER.md)) |
| FBX, USD, third-party `.blend` readers | designed | **designed (ranked; not built)** | FBX: proprietary. USD: composition graph. `.blend`: code on open. Reasons in GLTF_ADAPTER.md |
| Production availability of the MakeHuman pack | owner (O2: registry records `validated`, not `integrated`) | **owner (O2)** | unchanged. No production uses appearance items; ARCHIVE 001–003 untouched |
| Three.js clothing and hair | partial (GLB exported; cards drawn with sorted blending, dark seams) | **limited** | presets converted to MeshPhysicalMaterial; hair cards alpha-tested with alpha-to-coverage; cornea blended; Cycles-vs-Three.js comparison ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)). Subsurface is dropped in Three.js |
| Material parity | partial (look presets for environment materials only) | **limited** | character surfaces from one preset per part, two conversions; 34 presets in 15 families ([MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md)) |
| Grasp rendering | designed (solver output was numbers only) | **verified (static holds)** | resolved holds drawn as primitives in Cycles and Three.js for every registered object ([GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md)). Reach, approach and release remain out of scope |
| Posture offsets rendering | designed (specified and checked, not drawn) | **designed** | unchanged. Habitual offsets need the animation layer (global stage 4) |
| Full E2E success | partial (steps 1–13 run; C10 failed on 3 of 4 runs; 3 limitation steps) | **partial** | five runs end to end on 0.4.1, no stage crashed; every run fails C10 (unchanged cause) and C5 (P0 now checked: hands in the trouser legs, forearms through the cuffs). e2e-03's C1 and C4 now pass ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-iv-re-run-appearance-041-generator-140)) |
| Equipment and helmet | designed (sockets measured, nothing built) | **limited** | procedural box, cylinder and helmet-with-visor parts on sockets, UVs, presets, checked for penetration in every pose; the helmet run passes step 7. Rigid parts on skinned surfaces penetrate in some poses (belt radio up to 20.3 mm): global stage 4 ([EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md)) |
| Storyboard-level dev test | not started | **verified with a recorded defect** | six frames of e2e-01 in both renderers; repeat gives identical pixels. Frame F01 (P0) shows the hands in the trouser legs ([STORYBOARD_TEST.md](STORYBOARD_TEST.md)) |
| Owner's visual review issues (Part III sheets) | reported | **classified** | short02 shine fixed (preset) and colour from the spec; ponytail seams fixed; seat added; fringe and heavy build are owner decisions; the P0 hands are an unacceptable penetration left open ([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md)) |
| Identity continuity across look changes | designed (layered fingerprints) | **verified** | geometry layer equal across appearance 0.3.0–0.4.1 and a recolour; only the look layer changes ([CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md)) |
| C11 (visual quality review), C15 (owner acceptance) | owner | **owner** | not accepted; sheets updated for the review |
| C1 anatomy | verified (40 checks) | **verified (41 checks)** | `ankleHeight` added: the e2e-03 ankle was 14 mm above plan on 1.3.0; generator 1.4.0 solves the foot height |
| C4 integrity at age 74 / small head | limited (bench-07 eyes: 2 new contact pairs) | **verified** | cause: negative MakeHuman weights and float32 rounding at ~1000 eye–lid contacts; fixed in 1.4.0 without changing the limit (0 new pairs) |
| Teeth–lip contact with an open jaw | limited (measured, not fixed) | **deferred** | needs jaw and lip weights, which is facial rigging (prohibited in Part IV) |
| Hair–garment intersections | not measured | **measured** | see [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md) |
| Skinning parity (DQS vs linear) | limited (documented options) | **owner (O5)** | comparison and recommendation ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md)); nothing changed |

## Part V

Part V re-audited these objectives against the code and the re-run results. The result, with one wiring defect
(C9) and one renderer defect (white held props) found and fixed, is in
[STAGE2_CAPABILITY_MATRIX.md](STAGE2_CAPABILITY_MATRIX.md#part-iv-objectives-re-audited-in-part-v).
