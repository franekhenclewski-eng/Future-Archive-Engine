# Universal human character system (internal Stage 2, global stage 3)

The goal: generate new, believable human characters for any story from structured specifications, reusing procedural
methods, modular blocks and CC0 assets, without a closed set of finished characters. Visual target: cinematic stylized
realism.

**Internal Stage 2 status (closure, Part V):** not accepted and not frozen. The agent's verdict is READY WITH DOCUMENTED
STAGE 3 DEPENDENCIES (dependencies on Stage III, the next internal stage, inside global stage 4); C7, C11 and C15 await
the owner ([STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md); global status in
[../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md)). The Part II status below is kept as written.

**Current state (Stage III Part VI):** the body generator is `mh-skeletal@1.5.0` (the Part II text names 1.2.0, the
version of that day). What a production draws for each cast member (library body, cinematic build, generated body,
rig, costume, what is refused and what is stood in for) is one record, the character production contract:
[../production/CHARACTER_PIPELINE.md](../production/CHARACTER_PIPELINE.md).

**Status (Part II, 2026-12-06):** bodies are generated from a spec in Blender 5.0.1 (headless, deterministic) by
`mh-skeletal@1.2.0`, with fitted eyes, brows, lashes, teeth and tongue, and judged on the built geometry: C1
(proportions), C4 (mesh integrity, head proxies included) and C10 (deformation in six poses, relative to the
unproportioned reference). Six benchmark bodies and three control bodies were generated, measured and rendered as
neutral clay references; two benchmark bodies fail C4 and eight of nine fail C10, which is reported, not hidden
([BENCHMARK_BODIES.md](BENCHMARK_BODIES.md)). A production can draw a generated body through `cast[].body`
([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)); only `testbed-generated-body` does, and
ARCHIVE 001–003 are unchanged. MPFB runs behind the provider adapter for comparison
([MPFB_ADAPTER.md](MPFB_ADAPTER.md)). The appearance has not been approved (C11, C15): the sheets are for the owner's
review. Internal Stage 1 (work inside global stages 1 and 2) was accepted on 2026-12-06 (criterion J); that is not
an acceptance of global stage 1 or 2.

Part I (architecture, foundations) is below in the first table; Part II in the second.

| Document | Contents |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | audit of the existing character code, target architecture (layers A–I), renderer integration, compatibility, dependencies, rig interface, what can proceed before internal Stage 1 is accepted |
| [GENERATION_MODEL.md](GENERATION_MODEL.md) | spec schema 1.0.0, proportions (foundation table), building blocks, resolution, generation technology |
| [IDENTITY_AND_VERSIONING.md](IDENTITY_AND_VERSIONING.md) | layered fingerprints, variants, approvals, migration rules |
| [ASSET_LIBRARY.md](ASSET_LIBRARY.md) | library structure, external asset records, licence policy, downloads |
| [HAND_PROP_INTERACTION.md](HAND_PROP_INTERACTION.md) | prop, grip site and hold model; feasibility; contact on any shape; the tablet as one case |
| [VISUAL_QUALITY.md](VISUAL_QUALITY.md) | Character Visual Acceptance Gate, benchmark library design, temporal metrics, internal Stage 1 integration |
| [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) | Parts by dependency |
| [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | what is implemented, validated, designed, blocked |

| Part II document | Contents |
|---|---|
| [PART2_TECHNOLOGY_EVALUATION.md](PART2_TECHNOLOGY_EVALUATION.md) | MakeHuman, MPFB, own generator: licences, headless use, determinism; the choice and its cost |
| [ANATOMICAL_FOUNDATION.md](ANATOMICAL_FOUNDATION.md) | fae-anthro 1.1.0 (barefoot), calibration, plausibility ranges, what is not claimed |
| [BODY_PROPORTION_ENGINE.md](BODY_PROPORTION_ENGINE.md) | spec 1.1.0 body controls, the description interpreter, the macro grid, the skeletal solve, asymmetry |
| [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) | face controls → targets, head proxies (eyes, brows, lashes, teeth, tongue), the lip resolver, face control bodies, close-ups |
| [HANDS_AND_FEET.md](HANDS_AND_FEET.md) | hand, finger and foot controls and measurements |
| [GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md) | the base mesh, C4 checks, bind pose against P0 |
| [DEFORMATION.md](DEFORMATION.md) | C10: six reference poses, judging against the reference, the shoulder skin fix, results |
| [BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md) | the headless flow, caching, determinism, versions, cost |
| [ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md) | C1, C4 and C10: checks, tolerances, tests |
| [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md) | the six benchmark and three control bodies: specs, hashes, verdicts, measurements, sheets; the testbed bodies |
| [GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md) | `cast[].body`: a generated body in a film, validation, Blender, identity assets, the testbed |
| [MPFB_ADAPTER.md](MPFB_ADAPTER.md) | MPFB 2.0.18 behind the provider adapter; comparison with `mh-skeletal` on bench-03; decision |
| [PART2_IMPLEMENTATION_ROADMAP.md](PART2_IMPLEMENTATION_ROADMAP.md) | what Part II delivered, what comes next |
| [PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md) | what Part II does not do |

### Internal Stage 2 Part III

Opt-in tools outside production; nothing here changes ARCHIVE 001–003 or an approved design.

| Document | Contents |
|---|---|
| [STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md) | what Part III delivered, owner decisions, Stage III dependencies |
| [STAGE2_PART3_LIMITATIONS.md](STAGE2_PART3_LIMITATIONS.md) | what Part III does not do |
| [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md) | C4 (age) resolved, C10 causes and corrections, generator 1.3.0 |
| [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md) | formats and engines: round trips, Three.js probe, verdicts |
| [TECHNOLOGY_EVALUATION.md](TECHNOLOGY_EVALUATION.md) | tools and libraries considered for Part III |
| [ASSET_DISCOVERY.md](ASSET_DISCOVERY.md) | catalogue of external resources, licences, recommendations |
| [ASSET_LICENSES.md](ASSET_LICENSES.md) | licence policy and usage restrictions |
| [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md) | provenance records, hashes, repeatability of dressed results |
| [ASSET_VALIDATION.md](ASSET_VALIDATION.md) | what an imported asset is checked for; nothing in it is executed |
| [ASSET_ADAPTER_ARCHITECTURE.md](ASSET_ADAPTER_ARCHITECTURE.md) | how external assets enter through adapters |
| [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md) | garment fitting, layers, six-pose checks, sockets |
| [HAIR_APPEARANCE_SYSTEM.md](HAIR_APPEARANCE_SYSTEM.md) | hair fitting and checks |
| [SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md) | skin, eyes, facial appearance foundations |
| [OBJECT_INTERACTION_SPEC.md](OBJECT_INTERACTION_SPEC.md) | interaction objects: shapes, affordances, intents |
| [GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md) | static grasp solver for any hand |
| [GRIP_VALIDATION.md](GRIP_VALIDATION.md) | grip checks and results |
| [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md) | habitual posture as its own layer; static posture checks |
| [CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md) | variant classification, history, rollback, invalidation, drift |
| [ANATOMICAL_DIVERSITY.md](ANATOMICAL_DIVERSITY.md) | coverage of the parameter space, boundaries, compatibility |
| [TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md) | topology, UV and skinning measurements |
| [VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md) | fixed views, lights, regression comparison |
| [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md) | four new test characters through 14 steps |
| [DETERMINISM_AND_RECOVERY.md](DETERMINISM_AND_RECOVERY.md) | reproducibility, caching, recovery, controlled failures |

### Internal Stage 2 Part IV

| Document | Contents |
|---|---|
| [PART4_AUDIT.md](PART4_AUDIT.md) | classification of every capability at the start of Part IV |
| [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md) | the dressed GLB in Three.js; measured comparison with Cycles |
| [MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md) | versioned, renderer-aware material presets; hair and fabric colour |
| [EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md) | procedural equipment on sockets; helmet and visor |
| [GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md) | solved holds drawn in both renderers |
| [GLTF_ADAPTER.md](GLTF_ADAPTER.md) | the glTF reader |
| [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md) | skinning across renderers (O5); the opt-in dual-quaternion path (D3) |
| [STORYBOARD_TEST.md](STORYBOARD_TEST.md) | the storyboard dev test (not a film) |
| [VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md) | the owner's visual review findings: causes, classification, status |

### Internal Stage 2 Part V: closure

| Document | Contents |
|---|---|
| [STAGE2_FINAL_ARCHITECTURE.md](STAGE2_FINAL_ARCHITECTURE.md) | the canonical character contract, poses, objects, error reporting |
| [STAGE2_CAPABILITY_MATRIX.md](STAGE2_CAPABILITY_MATRIX.md) | every capability: status, evidence, tests, readiness; Part IV re-audit |
| [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md) | C1–C15 on the e2e characters |
| [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md) | why the hands were inside the thighs in P0; the correction (D1) and its results |
| [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md) | clothing and hair in productions (D7) and the look approval (D8) |
| [BUILD_CALIBRATION.md](BUILD_CALIBRATION.md) | what `build` means, measured against BMI and waist-to-height (D6) |
| [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) | what Stage III must build, with evidence |
| [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md) | the 33 criteria, owner decisions, visual review package, freeze proposal |

The end-to-end validation of Part V is a section of [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run).

Shared generation architecture: [../UNIVERSAL_GENERATION_ARCHITECTURE.md](../UNIVERSAL_GENERATION_ARCHITECTURE.md),
[../GENERATION_INTEGRITY_ADAPTATION.md](../GENERATION_INTEGRITY_ADAPTATION.md).

Blender versions and their roles: [../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md).

History: the earlier character work (diagnosis, technology evaluation, Blender PoC, shared identity models, parity)
is in [../character-visual/](../character-visual/); its architecture (doc 04) is the starting point this system
generalises.

## Use

```bash
npx tsx src/cli/character.ts check config/characters/example-senior-biotechnologist.json tablet@1.0.0:read
```

```bash
npx tsx src/cli/character.ts legacy researcher-hb04
```

```bash
npx tsx src/cli/character.ts props 0.17
```

```bash
npx tsx src/cli/character.ts describe "a very tall, slim woman with long legs" --id=my-character --seed=7 --out=my-character.json
```

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-03-average-intermediate.json --repeat
```

`check` resolves a spec and prints:
- fingerprints per layer;
- proportions and sockets;
- the face per backend and the building blocks;
- what each backend can build;
- issues, legacy drawability and the gate.

It exits 1 on structural errors. `legacy` prints a library character as a spec. `props` lists every hold and its
feasibility for a hand length. `describe` turns a body description into a spec and says what each phrase set and
which words it did not know. `generate` builds the body in Blender, judges C1, C4 and C10, and writes the GLB,
`body.blend`, the measurements and six clay views to `output/_characters/` ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)).

Code: `src/engines/character/system/` (pure TypeScript, no renderer imports); tests: `tests/character-system.test.ts`.
