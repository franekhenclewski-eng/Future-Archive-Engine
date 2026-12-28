# Internal Stage 2 final architecture: the canonical character contract

Internal Stage 2 Part V (global stage 3). This document describes how a character moves from a specification to a
validated FAE character artefact, as the code does it at the end of internal Stage 2. It ties together the existing
documents and does not repeat them. The layered design and its rationale are in [ARCHITECTURE.md](ARCHITECTURE.md). The
shared generation infrastructure is in
[../UNIVERSAL_GENERATION_ARCHITECTURE.md](../UNIVERSAL_GENERATION_ARCHITECTURE.md), and the index in
[../ARTIFACT_INDEX.md](../ARTIFACT_INDEX.md).

Nothing in this document is new code: it is the contract the existing modules already implement. Part V verified it
on the e2e runs ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run)).

## The pipeline

```
 character spec (JSON, schema 1.1.0)                            config/characters/**.json
   │  validate + resolve (pure TS)                              src/engines/character/system/spec.ts, representation.ts
   ▼
 assembly: proportions, sockets, items, face, issues, fingerprints (per layer)
   │
   ├─► body generation (Blender, headless)                      generation/blender/body_gen.py ← src/pipeline/body-generation.ts
   │     body.blend, body GLB, measurements; C1, C4, C10        artefact  character-body/<id>@<requestHash>
   │
   ├─► appearance (Blender)                                     generation/blender/appearance_gen.py ← src/pipeline/appearance.ts
   │     dressed.blend, dressed.glb, appearance.json            artefact  character-appearance/<id>@<requestHash>
   │     garments, hair, skin, eyes, equipment; pose checks     depends on the body and on each material preset
   │
   ├─► grips (pure TS solver; drawn in both renderers)          system/grasp.ts, src/pipeline/grasp-render.ts
   │                                                            artefact  grip/<object>:<intent>@<solution>
   ├─► renderers
   │     Cycles: the .blend files (dual quaternions, every weight)
   │     Three.js: the GLB files (linear skinning, 4 influences), materials converted by preset
   │
   ├─► gate C1–C15                                              system/gate.ts
   └─► persistent index                                         config/characters/artifacts.json
```

The e2e runner (`src/pipeline/character-e2e.ts`) drives the whole chain in 14 steps and writes one report per
character. Every step reports pass, limitation, fail or review, and a failed step never stops the next.

## What is separate

The spec keeps these apart: each is its own layer with its own fingerprint (`fingerprint.ts` `LAYERS`), so a change
to one does not change the identity of another.

| Concern | Where it lives | Fingerprint layer |
| --- | --- | --- |
| Character definition (identity, id) | spec `identity` | part of `identity` |
| Generated anatomy | spec `body`, `head` → body generator | `body`, `head` |
| Clothing and hair | spec `wardrobe` → appearance request | `wardrobe` |
| Equipment | spec `equipment` → sockets, appearance equipment | `equipment` |
| Posture (habitual) | spec `posture` → posture layer (static checks) | `posture` |
| Movement | spec `motion` (global stage 4) | `motion` |
| Narrative metadata | spec `narrative` | `narrative` |
| Look (colours, presets) | appearance request surfaces | appearance `layer:look` (index input) |

Identity = hash(id, body, head). Appearance = hash(body, head, wardrobe, equipment). A recolour changes the look layer
only: the geometry layer and the identity stay equal. This was verified across appearance 0.3.0–0.4.1 and a recolour
([CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md)).

## The canonical artefact

A character artefact is the pair of index records **character-body** and **character-appearance**, with their files.
The record is the contract; the files are its outputs.

| Record field | Meaning |
| --- | --- |
| `domain/id@version` | `character-body/<spec id>@<request hash>`, `character-appearance/<id>@<request hash>` |
| `generator` | `mh-skeletal@1.5.0`, `appearance@0.5.1`, `grasp@…`: a new version marks dependants `generator-changed` |
| `inputs` | request hash; for an appearance also `layer:geometry`, `layer:look` and each item's geometry hash |
| `dependencies` | the appearance depends on its body and on every material preset it uses (`look` records) |
| `provenance` | generated, plus each external asset's licence (CC0 MakeHuman items) |
| `values` | physical values used (layer clearances, skin optics) |
| `gates` | the gate verdicts at build time (C1, C4, C10 for a body; the appearance checks) |

Regeneration is dependency-aware: `character artifacts plan <key>` lists what a change makes stale, dependencies
first (ArtifactGraph). Generation is deterministic: the same request gives the same geometry hash (the `--repeat`
check; the e2e repeat). The reproducibility results are in [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md).

### Canonical and renderer-specific

| Canonical (renderer-independent) | Renderer-specific (derived) |
| --- | --- |
| The spec and its resolved assembly | Cycles: `body.blend`, `dressed.blend` (node materials, dual quaternions, every weight, masks) |
| Proportions and measurements (`measurements.json`, appearance report) | Three.js: `body.glb`, `dressed.glb` (4 influences, linear skinning, glTF materials) |
| The rig: MakeHuman 163-bone skeleton, P0 measurement pose | Three.js material conversion by preset (`appearance-materials.ts`) |
| Material presets `id@version` (`surfaces.ts`), with one conversion per renderer | Cycles procedural detail (wear, weave) on top of the preset |
| Sockets, grip frames, interaction objects | Hair cards: alpha-blended in Cycles, alpha-tested in Three.js |
| Fingerprints and index records | |

Both renderers read files derived from the same Blender scene, so geometry, UVs, weights and presets cannot drift
apart. Where they draw differently (skinning, subsurface, card edges, visor reflections), the difference is measured
in [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md) and [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md). Renderer
parity is not claimed.

## Poses: measurement, presentation, animation

| Kind | Poses | Used by | Rule |
| --- | --- | --- | --- |
| Measurement | **P0** (`identity_asset.reference_pose`), and the check poses `stand`, `walk`, `sit`, `reach`, `overhead` | C1 skeleton measurements, C10, the appearance pose checks (C5), the Three.js rest pose | Fixed by the generator version. P0 stays in QC. A change to P0 is a decision (D1, [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)) |
| Presentation | Any check pose, named per frame in configuration (storyboard `frames[].pose`) | storyboard, review sheets | Explicit, never substituted. A presentation pose does not change any gate result |
| Animation | Clips, locomotion, posture offsets in motion | global stage 4 | Out of internal Stage 2 |

## Objects in a character scene

There are two paths. Both are static: no reach, approach or release.

1. **Grasp engine (any registered object).** The solver picks a plan per hand: affordance and strategy, from the
   interaction object's frames. The solved hold is drawn in Cycles and Three.js with capsule hands and the object's
   affordance shapes, and the contacts are measured ([GRASP_VISUALIZATION.md](GRASP_VISUALIZATION.md)). The e2e runs
   draw their requested grips this way. The character mesh does not hold the object.
2. **Tablet grip contract (on the character's own hand).** `acting.hold_tablet` (carry: a pinch of the top edge) and
   `grip.read_tablet` (read: the board on the palm). The board is parented to `metacarpal3` and the hand pose is
   returned, so the same grip holds in every frame. Used by productions (`render_contract.py`) and, since Part V, by
   the storyboard (`frames[].hold`, frames F07 and F08). **The contract is unchanged.** The storyboard reuses the
   carrying-arm posture that locomotion already uses for carry.

Representative cases, all solved for the e2e characters' hands:

| Category | Object and intent | Strategy | Drawn |
| --- | --- | --- | --- |
| tablet | tablet `read` / `carry` / `present` | flat (back face), edge-pinch (top edge), two-hand edge-pinch | grasp views; on the character: storyboard F07 (carry), F08 (read) |
| cylindrical | flashlight `aim` | cylindrical (barrel) | grasp views; e2e-01-field |
| handle | equipment-case `carry`, supply-crate `lift`, portable-analyser `operate` | hook, handle (one or two hands) | grasp views |
| flat | access-card `show` | lateral (thumb on the face) | grasp views; e2e-03 |
| precision | sample-vial `inspect` | precision (fingertips) | grasp views; e2e-03 |
| edge | tablet `carry` (top edge) | edge-pinch | grasp views; storyboard F07 |

Equipment (box, cylinder, helmet and visor parts) attaches at sockets that are measured on the body, and is checked
for penetration in every pose ([EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md)).

## Posture and scene readiness

- **Habitual posture** is its own layer (spec `posture`). It is resolved and checked statically
  ([POSTURE_SYSTEM.md](POSTURE_SYSTEM.md)) but not drawn: drawing it needs the animation layer.
- **Scene placement** (storyboard, visual benchmark):
  - the lowest point of the posed body is put on the floor;
  - staging props are built from the posed body (seat, desk, wall panel), and the pose is never changed to meet
    them ([STORYBOARD_TEST.md](STORYBOARD_TEST.md));
  - in productions, `cast[].body` draws a generated body ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)).
- **Scene readiness of a dressed character:**
  - it can be drawn in a scene in both renderers;
  - it is not yet in a production: whether productions may choose clothing and hair is decision O2;
  - its look needs approval (O4).

## Quality evaluation

Three layers judge a character. Each has its own place, and none replaces another:

1. **The gate (C1–C15).** Pass or fail against fixed limits, read from the generator's and the appearance stage's own
   measurements (`gate.ts`, [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md)).
2. **The visual-quality system (final Part V).**
   - Seven camera distances under six lights, in Cycles, with an ID mask per camera.
   - Image checks per mask class (framing, clipped and crushed skin, skin saturation, visible eyes) and the
     dimension checks A–G, read from the same measurements as the gate.
   - Each flag becomes a defect with its component, fix, status and regression check.
   - Code: `system/visual-quality.ts` (pure), `pipeline/visual-quality.ts`, `blender/quality_views.py`.
   - It flags; it does not change a gate result
     ([STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md)).
3. **Review.** Subjective notes (`review.json`) carry their author. The owner's approval is per fingerprint (C11,
   C15, O1). The agent's notes are never an approval.

The storyboard test (final Part V) checks the character in a scene: per-frame lights (studio, side, low-key) and
detail framings (clothing, equipment), in both renderers ([STORYBOARD_TEST.md](STORYBOARD_TEST.md)).

## Error reporting

- **Validation.** Every stage validates its input and refuses with a message that names the field: an unknown
  preset, an ARCHIVE source, a held object outside `stand`, a missing dependency.
- **Controlled failures.** The e2e failure suite checks that each refusal happens
  ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#controlled-failures)).
- **Reports.** A failed check is reported in the stage's report and in the gate. It is never turned into a pass.
