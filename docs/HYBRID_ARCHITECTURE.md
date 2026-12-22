# Hybrid rendering architecture (Part 4, §3.1)

Three.js stays the primary renderer. Cycles (Blender) is an optional, per-shot backend. Neither is migrated or
removed (brief §3.1, §10.7). This file maps each requirement of the brief to where it is implemented, and lists
what is still missing.

Related: [ARCHITECTURE.md](ARCHITECTURE.md) (module map), [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md),
[QUALITY_PROFILES.md](QUALITY_PROFILES.md), [engine-evaluation/README.md](engine-evaluation/README.md) (engine
selection).

```
 spec (intent)                      shared definitions                    implementations
 ─────────────                      ──────────────────                    ───────────────
 projects/<id>/project.json   ──▶   src/core/look/*  (id@version)   ──▶   Three.js runtime (src/engines/render/runtime)
   shot.look, lighting.intent        lighting rigs, PBR presets,            │ describe.ts
   shot.render.backend               atmosphere, camera, grade,             ▼
   animation.contact, grip           falloff models                       scene contract (src/core/scene-contract.ts, 2.0.0)
                                    src/core/style.ts (tokens)              │ render_contract.py (adapter)
                                    config/render.json (profiles)           ▼
                                                                         Cycles (Blender 5.0)
                                    shared post: core/look/grade.ts  ◀──  both: the same grade and lens math on frames
```

## Requirements and where they are met

| Requirement (§3.1) | Implementation | State |
|---|---|---|
| Shared contracts | Scene contract `SCENE_CONTRACT_VERSION` 2.0.0 (zod schema, `src/core/scene-contract.ts`). It carries the set GLB, lights (with group, radius, decay), materials, cameras, poses, look and, per character, the shared locomotion plan (locomotion 2.0.0, drawer `identity`) sampled per frame: root, heading, pelvis and each foot's sole frame, toe angle, ankle target, phase and contact points. 1.x versions added optional fields only; 2.0.0 replaced the 1.x root `track` with that `locomotion` block, so both renderers draw one plan of the feet. | met |
| Adapters | Three.js → contract: `runtime/describe.ts`. Contract → Cycles: `cycles/blender/render_contract.py`. The adapter reports what it cannot reproduce (`falloff`, warnings) instead of approximating silently. | met |
| Versioned scene configs | The spec is versioned by its hash (approval binds to it). Look components are `id@version` with content snapshots (`snapshots.json`). Quality tiers are versioned (`quality-snapshots.json`). | met |
| Shared camera, light and material definitions | Look library: camera profiles, lighting rigs, PBR presets, atmosphere, grade (`src/core/look`). Each component's manifest states per-renderer support (`native` / `approximate` / `none`). | met; set lights authored in the sets are exported, not shared definitions (see gaps) |
| Explicit renderer overrides | `shot.render.backend` (opt-in, feature flag `cycles.enabled` / `FAE_CYCLES`). A refusal or fallback is logged and shown in QC (`render-backends`). Look fields that only one renderer reads say so (`ambientOcclusion`: Three.js only; `probeCap`: Cycles input only). | met |
| Colour contract | [COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md): working space, view transform per look, the shared grade stage (the same math on Cycles frames as in Three.js), `readRgb` semantics, delivery pipelines (`legacy`, `bt709@1.0.0`). | met |
| Reproducible shot configs | Shot cache key `visualShotKey` (everything that changes pixels). Cycles key: adapter source hash, pinned assets, profile, Blender version. Build cache for the Blender scene build. Benchmark metadata (commit, machine, versions) in every report. | met, with one known non-reproducibility: a fresh Blender build differs in face order (the build cache makes runs reproducible: [PERFORMANCE.md](PERFORMANCE.md)) |
| Dependency-aware cache invalidation | Three.js: runtime bundle hash, spec fields that reach pixels, cast, contact model, quality tier version (Part 4). Cycles: plus adapter sources, asset pins, profile and Blender major.minor. Each of these is tested to change the key, and spec-only fields (narration, captions) to leave it unchanged. | met |
| Separation of intent from implementation | The spec states intent: look references, `lighting.intent`, `grip`, `animation.contact`, `render.backend`. The renderers implement it. A creative change is a spec change, never a code default (every new field is optional with no default). | met |
| Per-shot renderer selection | `shot.render.backend: "cycles"`. Unsupported features fall back to Three.js with the reason recorded (`cyclesCandidates`). | met |

## Gaps (measured, documented, not hidden)

| Gap | Effect | Where documented |
|---|---|---|
| Set lights are authored in each set's Three.js code, not as shared definitions. They reach Cycles through `describe.ts` export. | Their falloff differed between renderers until the falloff contract (`physical@1.0.0`, opt-in). | [LIGHTING.md](LIGHTING.md) |
| The S10 exterior sky dome is not exported to Cycles. | Most of the S10 set gap. | [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) |
| Three.js has no light transport through media. | The in-scattering pass (opt-in) approximates single scattering. Point lights in it are unshadowed. | [ATMOSPHERE.md](ATMOSPHERE.md) |
| Three.js ambient is not occluded. | Calibrated per rig or per set (`ambientOcclusion`, opt-in). | [LIGHTING.md](LIGHTING.md) |
| Particles and shaft cones are Three.js-only effects. They are not exported. | Cycles draws the volume instead. | [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md) |

## OpenUSD evaluation (Part 4)

Question: would OpenUSD be *materially* useful now?

| Criterion | Finding | Basis |
|---|---|---|
| A consumer | No renderer in this project reads USD. Three.js has no USD loader in its core distribution, and the project uses GLB. Blender 4.5 imports and exports USD (Blender manual), but the Cycles path already gets a GLB plus the JSON contract. | official documentation; not tested here |
| What USD would add | One scene description instead of GLB + JSON, composition (layers, variants), and UsdLux/UsdShade/UsdSkel schemas. The JSON contract already carries lights, materials, poses and look in a versioned, validated form. | design comparison |
| Cost | A USD exporter (Node has no first-party USD library; the reference implementation is C++/Python), a second path to keep in parity, and the tests for it. | estimate (not measured) |
| When it pays | When a third renderer that reads USD natively (Omniverse, or UE5 through its USD importer) is approved (brief §10.7: needs approval). The mapping would be: set objects to prims, lights to UsdLux, PBR presets to UsdPreviewSurface, identity models to UsdSkel. | design |

**Decision: not adopted.** It adds no capability the two current renderers use. The JSON scene contract stays the
interchange. Revisit only together with an approved USD-native renderer. This decision is unchanged from Part 3,
re-checked against the Part 4 contract (1.4.0).
