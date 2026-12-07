# Stage 2 Part IV: implementation audit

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
| glTF / GLB reader | designed (adapter architecture) | **verified** | reader 1.0.0; tested on 3 CC0 Khronos samples ([GLTF_ADAPTER.md](GLTF_ADAPTER.md)) |
| FBX, USD, third-party `.blend` readers | designed | **designed (ranked; not built)** | FBX: proprietary. USD: composition graph. `.blend`: code on open. Reasons in GLTF_ADAPTER.md |
| Production availability of the MakeHuman pack | owner (O2: registry records `validated`, not `integrated`) | **owner (O2)** | unchanged. No production uses appearance items; ARCHIVE 001–003 untouched |
| Three.js clothing and hair | partial (GLB exported; cards drawn with sorted blending, dark seams) | **limited** | presets converted to MeshPhysicalMaterial; hair cards alpha-tested with alpha-to-coverage; cornea blended; Cycles-vs-Three.js comparison ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)). Subsurface is dropped in Three.js |
| Material parity | partial (look presets for environment materials only) | **limited** | character surfaces from one preset per part, two conversions; 34 presets in 15 families ([MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md)) |
| Grasp rendering | designed (solver output was numbers only) | **verified (static holds)** | resolved holds drawn as primitives in Cycles and Three.js for every registered object ([GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md)). Reach, approach and release remain out of scope |
| Posture offsets rendering | designed (specified and checked, not drawn) | **designed** | unchanged. Habitual offsets need the animation layer (Stage 3) |
| Full E2E success | partial (steps 1–13 run; C10 failed on 3 of 4 runs; 3 limitation steps) | see [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md) | ankle and C4 fixed; C10 still fails on the same arm–trunk contact |
| C11 (visual quality review), C15 (owner acceptance) | owner | **owner** | not accepted; sheets updated for the review |
| C1 anatomy | verified (40 checks) | **verified (41 checks)** | `ankleHeight` added: the e2e-03 ankle was 14 mm above plan on 1.3.0; generator 1.4.0 solves the foot height |
| C4 integrity at age 74 / small head | limited (bench-07 eyes: 2 new contact pairs) | **verified** | cause: negative MakeHuman weights and float32 rounding at ~1000 eye–lid contacts; fixed in 1.4.0 without changing the limit (0 new pairs) |
| Teeth–lip contact with an open jaw | limited (measured, not fixed) | **deferred** | needs jaw and lip weights, which is facial rigging (prohibited in Part IV) |
| Hair–garment intersections | not measured | **measured** | see [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md) |
| Skinning parity (DQS vs linear) | limited (documented options) | **owner (O5)** | comparison and recommendation ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md)); nothing changed |
