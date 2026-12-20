# Internal Stage 2 capability matrix

Internal Stage 2 Part V (global stage 3). For every major capability of the character system: what exists, with what
evidence, how it is tested, whether productions can use it, and what it waits for. This page also carries the Part V
audit of Part IV: the status column uses the brief's six classes.

Status classes:

- **verified**: implemented and verified;
- **partial**: implemented, partly verified;
- **limited**: implemented with known limitations;
- **not implemented**;
- **owner**: blocked by an owner decision;
- **deferred**: Stage III (global stage 4) or later.

Decisions D1–D8 are in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions); Stage III items
S3-1 to S3-8 are in [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md).

"Production" means the capability may be named by a new production today, outside ARCHIVE 001–003. "Opt-in" means
off unless a spec names it.

## Generation

| Capability | Status | Evidence | Tests | Production | Limitations | Renderers | Stage III / owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Character spec (schema 1.1.0, layers, validation) | verified | [GENERATION_MODEL.md](GENERATION_MODEL.md) | `tests/character-system.test.ts` | yes (`cast[].body`) | — | independent | — |
| Body generation (`mh-skeletal@1.5.0`, D1 P0) | verified | [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md), e2e step 2 | `tests/body-generation.test.ts`, `tests/generator.test.ts` | opt-in (`cast[].body`) | C10 fails on proportioned bodies | Cycles `.blend`, Three.js GLB | S3-1 |
| Head and face (proxies: eyes, brows, lashes, teeth, tongue) | limited | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) | `tests/faces.test.ts` | opt-in | teeth–lip contact with an open jaw | both | S3-7 |
| Anatomy validation (C1 41 checks, C4) | verified | e2e step 3; [ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md) | `tests/body-generation.test.ts` | — | C2 has no method | — | — |
| Identity and variants (layered fingerprints) | verified | [CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md); Part V re-run: fingerprints equal | `tests/character-variants.test.ts`, `tests/identity.test.ts` | yes | — | independent | — |
| Posture layer (habitual offsets) | limited | [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md) | `tests/posture.test.ts`, `tests/character-posture.test.ts` | no | checked, not drawn | — | S3-5 |

## Appearance

| Capability | Status | Evidence | Tests | Production | Limitations | Renderers | Stage III / owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Clothing fitting and layers (MakeHuman CC0 items) | limited | [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md); e2e steps 5–6 | `tests/appearance.test.ts` | owner (O2) | C5 passes on e2e-01 and e2e-01-field; fails elsewhere on upper-arm sleeve pokes and inner layer through outer | both | S3-2, S3-3 |
| Clothing generation (new garments) | not implemented | only fitted CC0 items | — | — | no garment generator | — | after O2/O3 |
| Hair (cards, colour from spec) | limited | [HAIR_APPEARANCE_SYSTEM.md](HAIR_APPEARANCE_SYSTEM.md) | `tests/appearance.test.ts` | owner (O2) | rigid; 14–34 vertices clip; fringe and colour choices are the owner's | Cycles blended, Three.js alpha-tested | S3-8; D5, D6 |
| Skin and eye materials | limited | [SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md) | `tests/surfaces.test.ts` | owner (O4) | no subsurface in Three.js | Cycles full, Three.js approximate | — |
| Material presets (character surfaces) | verified | [MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md) | `tests/surfaces.test.ts`, `tests/look.test.ts` | yes (look library) | procedural detail only in Cycles | both (one preset, two conversions) | — |
| Procedural prop materials in Three.js (`fae_spec`) | verified (Part V) | storyboard F07/F08 | `tests/surfaces.test.ts` | dev tests | mean colour only, no wear | both | — |
| Equipment (box, cylinder, helmet, visor) | limited | [EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md); e2e step 7 | `tests/appearance-equipment.test.ts` | owner (O2) | belt radio clear in all poses since the Part V socket fix; the wrist device goes 3.1 mm into the suit in `present`; visor without scene reflections in Three.js | both | S3-4 |
| Appearance assembly (dressed `.blend` and GLB) | verified | e2e steps 5–7, 12–13 | `tests/appearance.test.ts` | owner (O2) | — | both | — |

## Interaction and scene

| Capability | Status | Evidence | Tests | Production | Limitations | Renderers | Stage III / owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Interaction objects (8 registered) | verified | [OBJECT_INTERACTION_SPEC.md](OBJECT_INTERACTION_SPEC.md) | `tests/interaction.test.ts` | yes (spec data) | — | independent | — |
| Static grasp solving | verified | [GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md); e2e step 8 | `tests/grasp.test.ts`, `tests/grasp-scene.test.ts` | no (dev) | static only | — | S3-6 |
| Grasp visualisation (capsule hands) | verified | [GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md) | `tests/grasp-scene.test.ts` | no (dev) | the character mesh does not hold the object | both | S3-6 |
| Tablet grip on the character (carry, read) | verified | productions (`render_contract.py`); storyboard F07, F08 | `tests/interaction.test.ts`, `tests/storyboard.test.ts` | yes (shot `holding`) | thumb short of its goal in carry on e2e-01's hand (27 mm) | both | — |
| Measurement vs presentation pose | verified | [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md); storyboard per-frame pose | `tests/storyboard.test.ts` | — | `stand` is not clean on e2e-03; every sheet names its pose (D2, `viewPose`) | — | — |
| Scene staging (floor, seat, desk, panel) | verified | [STORYBOARD_TEST.md](STORYBOARD_TEST.md) | `tests/storyboard.test.ts` | dev tests | props are not contact solves | both | — |
| Storyboard lights and detail framings (studio, side, low-key; clothing, equipment) | verified (final Part V) | [STORYBOARD_TEST.md](STORYBOARD_TEST.md), `storyboard-part5.json` | `tests/storyboard.test.ts` | dev tests | one sun and a uniform world per light (both renderers can draw it) | both | — |
| Generated body in a production | limited | [GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md) | `tests/cast-body.test.ts` | opt-in, testbed only | body without clothes | both | O2 |

## Renderers and interchange

| Capability | Status | Evidence | Tests | Production | Limitations | Renderers | Stage III / owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Blender 5.0.1 / Cycles path | verified | every e2e run, storyboard | `tests/cycles.test.ts` | yes | — | Cycles | — |
| Three.js dressed path | limited | [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md): IoU 0.994–0.999 | `tests/surfaces.test.ts` | preview and storyboard | linear skinning: centimetres in bent poses; no subsurface; hard card edges | Three.js | D3 |
| Skinning parity (O5) | owner | [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md) (Part V: DQS-4 would leave p99 0.2–3.6 mm on the body, 0 on garments) | — | — | not implemented by rule | — | D3 |
| Exchange formats (GLB, FBX, USD, Alembic, OBJ) | limited | [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md) | `tests/exchange.test.ts` | GLB only in the runtime | FBX/USD to other tools not verified | — | — |
| glTF reader | verified | [GLTF_ADAPTER.md](GLTF_ADAPTER.md) | `tests/gltf-import.test.ts` | dev | — | — | — |

## Validation, provenance, reproducibility

| Capability | Status | Evidence | Tests | Production | Limitations | Renderers | Stage III / owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Gate C1–C15 | partial | [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md) | `tests/character-system.test.ts` | — | C2, C3, C6, C8, C12, C13 have no measurement on generated characters; C10 fails; C5 fails on 3 of 5 runs | — | S3-1, S3-2; O1 |
| E2E runner (14 steps) | verified | [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md) | `tests/character-e2e.test.ts` | dev | — | both | — |
| Persistent artefact index | verified | [../ARTIFACT_INDEX.md](../ARTIFACT_INDEX.md) | `tests/artifact-index.test.ts`, `tests/character-artifacts.test.ts` | yes | render shots and audio not indexed | — | — |
| Asset registry and licences | verified | [ASSET_LICENSES.md](ASSET_LICENSES.md), [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md) | `tests/asset-registry.test.ts` | owner (O2: registered `validated`, not `integrated`) | — | — | O2, O3 |
| Determinism and repeat checks | verified | [DETERMINISM_AND_RECOVERY.md](DETERMINISM_AND_RECOVERY.md); storyboard pixel repeat | `tests/storyboard.test.ts`, `tests/body-generation.test.ts` | — | one machine; another CPU or Blender build may change Cycles noise | Cycles | — |
| Visual benchmark | verified | [VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md) | `tests/readiness-benchmark.test.ts` | dev | — | both | — |
| C5 hand-contact diagnostic | verified (Part V) | [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md) | read-only Blender script | dev | — | Blender | — |
| C5 sleeve-contact diagnostic (bound garment point, weights) | verified (final Part V) | [C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md) | read-only Blender script | dev | diagnostic only; the C5 definition is unchanged | Blender | S3-2, S3-3 |
| Human visual-quality system (7 distances × 6 lights, mask measurements, checks A–G, defects) | verified (final Part V) | [STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md) | `tests/visual-quality.test.ts` | dev | image limits are estimates (flags, not verdicts); subjective notes are kept apart | Cycles | O1 (review) |
| Technology audit (alternatives, licences, measured comparison) | done (final Part V) | [STAGE2_TECHNOLOGY_AUDIT.md](STAGE2_TECHNOLOGY_AUDIT.md) | — | — | Blender Human Base Meshes accepted as a CC0 reference, not integrated | — | S3-1 |

## Part IV objectives, re-audited in Part V

| Part IV objective | Part IV reported | Part V finding |
| --- | --- | --- |
| Persistent artefact index | verified | verified: the Part V e2e re-run updated the index without new keys for unchanged inputs |
| glTF reader | verified | verified |
| Three.js clothing and hair | limited | limited. A new defect was found and fixed: materials without a preset drew white (held props) |
| Material parity | limited | limited, unchanged |
| Grasp rendering | verified (static) | verified (static). The tablet contract is also used on the character in the storyboard |
| Full e2e success | partial | partial: no stage crashes; C10 fails on every run and C5 on three, with causes known |
| Equipment and helmet | limited | limited (S3-4) |
| Storyboard dev test | verified with a defect | verified. F01's defect is root-caused (D1); F07/F08 add object interaction |
| Visual review issues | classified | re-classified in [VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md#part-v-status) |
| Identity continuity | verified | verified |
| C1 (41 checks), C4 at age 74 | verified | verified (Part V re-run) |
| Teeth–lip contact | deferred | deferred (S3-7) |
| Skinning parity (O5) | owner | owner (D3), now with an evaluation of the DQS option |
| C9 in the gate | not reported (showed "no holds requested" although grips were solved) | **fixed**: the gate takes the grasp engine's grips |

No Part IV regression was found: F01–F06 of the storyboard repeat with identical pixels, and the e2e re-run reproduces
the Part IV fingerprints ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run)).

## Added by the owner's decisions (D1–D8)

| Capability | Status | Evidence | Tests | Use | Limitation | Renderers | Next |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Dual-quaternion skinning in Three.js (D3) | verified, off | [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#d3-the-opt-in-dual-quaternion-path) | `tests/dq-skinning.test.ts` | opt-in, not in productions | max error unchanged (4-influence truncation); needs the reference-scene comparison before use | Three.js | reference scenes, C12 |
| `cast[].appearance` and look approval (D7, D8) | contract and gate verified; drawing not built | [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md) | `tests/look-approval.test.ts` | refused until S3-9; ARCHIVE never | production renderers draw the suit | — | S3-9 |
| `build` measured against BMI and waist-to-height (D6) | verified | [BUILD_CALIBRATION.md](BUILD_CALIBRATION.md) | `tests/build-calibration.test.ts` | spec guidance (`buildMeasures`) | highest build reaches waist-to-height 0.47 at average muscle | both | re-measure per generator version |
