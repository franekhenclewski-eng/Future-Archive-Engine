# Character system architecture (internal Stage 2)

This document is the architectural audit of the existing character code (internal Stage 2 Part I, global stage 3)
and the target architecture of the universal human character generation system. Module code:
`src/engines/character/system/`.

## 1. Audit: what exists today

The repository already has two working character builders, a shared identity record and a tablet interaction
contract. They were built for specific films and testbeds, not as a generator.

| Area | What exists | Where | Renderer |
|---|---|---|---|
| Character records | 11 hand-written characters: height, build, frame, skin, hair, outfit, gait, optional cinematic build | `src/engines/character/characters.ts` | both |
| Identity | `identityHash`: sha256 of the whole record; cinematic identities exported to Blender | `src/engines/character/identity.ts`, `src/engines/cycles/blender/identities.json` | both |
| Procedural body | lathe limbs and torso, head (cranium, jaw, cheekbones, nose, eyes, brows, mouth, ears), hair; fixed ratios of height | `src/engines/character/runtime/body.ts` | Three.js |
| Rig and controller | joint hierarchy, clips, IK, contact, held props | `src/engines/character/runtime/character.ts`, `clips.ts`, `ik.ts`, `contact.ts` | Three.js |
| Hands | articulated: palm, 4 fingers × 3 joints, thumb × 3; pose presets (`GRIPS`) | `src/engines/character/runtime/hand.ts` | Three.js |
| Outfits | 5 outfit bases, 7 headgear, 12 gear items, drawn procedurally | `src/engines/character/runtime/outfits.ts` | Three.js |
| Shared identity model | the Blender-built skinned GLB drawn by Three.js with the procedural pose retargeted (feature flag) | `src/engines/character/runtime/skinned.ts`, `src/pipeline/identity-models.ts` | Three.js |
| Body (cinematic) | MakeHuman CC0 base mesh, 163-bone rig, skin weights, macro targets (gender, muscle, weight, proportions), sha256-pinned | `src/engines/cycles/blender/mh.py`, `src/engines/cycles/assets.manifest.json` | Cycles |
| Costume (cinematic) | the sealed-suit system: suit derived from the body mesh (inherits its weights), shells, gloves, boots, three helmets, role modules | `src/engines/cycles/blender/costume.py` | Cycles |
| Identity assets | one GLB + reference measurements (pose P0) per cinematic identity, cached by identity hash and builder source hash | `src/engines/cycles/identity-assets.ts`, `src/engines/cycles/blender/identity_asset.py`, `src/engines/character/measurements.json` | both |
| Held props | 6 props (flashlight, clipboard, tablet, sample vial, scanner, wrench) built in one `switch`; hand and hand pose fixed per prop | `src/engines/character/runtime/character.ts` (`buildHeld`) | Three.js |
| Tablet grips | `read` and `carry` contract; fitted fingers (sweep to contact); per-digit gap and penetration against the board | `src/engines/character/interaction.ts`, `src/engines/character/runtime/grip-fit.ts`, `src/engines/character/grip-measure.ts`, `src/engines/cycles/blender/grip.py` | both |
| Motion | the locomotion plan (walks, turns, sits, balance steps, kneels, crouches), its contact metrics, postures, the upper-body clips | `src/engines/character/gait/`, `locomotion-shot.ts`, `contact-metrics.ts`, `posture.ts`, `runtime/clips.ts`; `src/engines/cycles/blender/legs.py`, `acting.py`, `locomotion.py` | both (one plan for root, pelvis and legs; two upper bodies) |
| Validation | parity suite (silhouette, luminance, colour, head region), shot QC, foot contact and grip measurement, framing preflight | `src/cli/parity.ts`, `src/engines/qc/` | both |

### What is reusable

- **The CC0 body foundation.** MakeHuman's base mesh, rig, weights and macro targets give real anatomy with a
  verifiable licence, fetched by hash. It is the right foundation for the cinematic backend. It is not the only
  foundation the architecture allows (§3.B).
- **Body-derived garments.** `costume.py` builds the suit from the body mesh, so the suit inherits the anatomy and the
  skin weights. This is the technique that makes clothing fit any body and any pose. It is the basis of the future
  garment generator.
- **The identity asset pipeline.** Content-addressed builds (identity hash + builder source hash), P0 measurements, and
  GLB export to Three.js. The new layered fingerprints feed the same kind of cache key.
- **The articulated hands, the grip fit solver and the contact measurement.** The fit sweeps each finger until its
  surface touches the object. It needs only a signed distance function, so it generalises from the tablet's box to any
  shape (`shapeSdf`, `src/engines/character/system/props.ts`).
- **Internal Stage 1 (global stages 1 and 2):** PBR material presets, mattes, the parity suite, shot QC, the
  reference library and the quality tiers.

### What is incomplete or coupled

| Problem | Effect | Addressed by |
|---|---|---|
| One record (`CharacterDef`) carries two different costume designs: a Three.js outfit and a Cycles sealed suit | the backends can drift apart; neither is the design | the spec describes one wardrobe; renderer restriction exists only for legacy records (`renderers`) |
| `identityHash` covers the whole record | a wardrobe change changes the identity; continuity checks cannot tell a costume change from another person | layered fingerprints (`fingerprint.ts`) |
| No shared proportion model: Three.js uses fixed ratios of height, Cycles uses MakeHuman macros | silhouettes differ between backends (parity pose IoU 0.75–0.82) | `fae-anthro` foundation table and proportions (`anthropometry.ts`) |
| Props are code in a `switch`; the `holding` enum is closed; the hand and the grip are fixed per prop | every new prop needs runtime code; no two-handed holds; no fit to hand size | prop library and hold model (`props.ts`) |
| Outfit bases, headgear and gear are closed lists; sealed-suit roles hard-code palettes and modules | new occupations need code | building-block registry with versions (`components.ts`) |
| Faces: no facial structure variation in either backend; the Visual Bible avoids frontal close-ups of uncovered faces | visible-face characters cannot carry a close-up | spec records facial structure now; the head generator is a later Part; the close-up rule is a creative decision |
| Motion exists twice (TypeScript and Python) | drift between backends | global stage 4 (not changed here) |

### What stays unchanged

The Three.js runtime, the Blender builder and costume system, the identity asset pipeline, the tablet grip
implementation, the motion code, the scene contract (1.4.0), the production spec schema and every existing character
record. ARCHIVE 001–003 do not touch the new modules.

## 2. Target architecture

```
           character spec (JSON, versioned)                        shot spec (existing)
  identity · narrative · body · head · wardrobe · equipment          holding / grip / actions
                           │                                                │
                           ▼                                                ▼
   ┌──────────────── character system (renderer-independent, pure) ──────────────────┐
   │ A spec.ts        schema 1.0.0, validation                                        │
   │ B anthropometry  foundation table, proportions, plausibility                     │
   │ C components     building blocks: garments, footwear, gloves, headwear, equipment │
   │ E (materials)    internal Stage 1 PBR presets by reference                       │
   │ G fingerprint    layered hashes, approvals, variants                             │
   │ H representation resolve(): proportions, sockets, items, face, issues, build      │
   │ I props          prop library, grip sites, holds, feasibility, contact           │
   │   gate           Character Visual Acceptance Gate                                │
   │   legacy         CharacterDef ⇄ spec (lossless)                                  │
   └───────────────┬───────────────────────────────────────────────┬──────────────────┘
                   │ assembly                                       │ assembly
                   ▼                                                ▼
   D geometry: Three.js adapter                      D geometry: Blender adapter
     today: legacy CharacterDef → runtime              today: legacy CharacterDef → costume.py
     later: assembly → procedural body + blocks        later: assembly → MakeHuman + body-derived garments
                   │                                                │
                   └────────────── F rig / deformation interface ───┘
                         (MakeHuman 163-bone skeleton, P0 measurements; global stage 4 motion)
```

### Responsibilities (brief §7 A–I)

| Layer | Module | Status in Part I |
|---|---|---|
| A. Character specification | `spec.ts` | implemented, tested |
| B. Human foundation | `anthropometry.ts` | proportions and plausibility implemented; surface anatomy, heads and faces designed |
| C. Clothing and equipment | `components.ts` | registry of the existing blocks with regions, layers, sockets, palettes, parameters; new garment generators designed |
| D. Geometry and construction | the two builders | unchanged; reached through the legacy bridge |
| E. Materials and surfaces | Internal Stage 1 `src/core/look/materials.ts` | referenced by `id@version` from items; character-specific presets (skin, hair, fabrics) designed |
| F. Rigging and deformation | `FOUNDATION`, sockets, P0 measurements | interface defined (§4); implementation unchanged |
| G. Identity and continuity | `fingerprint.ts` | implemented, tested |
| H. Renderer integration | `representation.ts`, `legacy.ts` | assembly and per-backend build reports implemented; new adapters designed |
| I. Hand-prop interaction | `props.ts` | data model, feasibility and contact measurement implemented; runtime use designed |

### Renderer integration

There is one representation, the assembly that `resolve()` returns. A backend adapter reads only the assembly, never
the spec, so generation logic exists once:

- **Body:** proportions in metres. The Blender adapter maps them to MakeHuman macro values, or uses pinned
  `body.foundation` values. The Three.js adapter scales its procedural segments to them.
- **Sockets:** mount points in the character frame. Equipment builders attach there, not at hand-tuned offsets.
- **Items:** block reference, colours, internal Stage 1 material references, parameters. Each block declares which
  backend builds it natively, approximately or not at all (`build`).
- **Build report:** per backend, what it cannot build and what it draws differently. A missing capability is
  reported, never silently replaced.

Known internal Stage 1 renderer differences apply to characters too: unoccluded ambient light, shadows from one key
light, probe reflections, and no media transport in Three.js. Character materials are defined once (PBR presets), but
the two backends will not render them identically. The parity suite measures the difference per character before an
asset is accepted (gate criterion C13).

### Compatibility

- `toLegacy(fromLegacy(def))` equals `def` for every library character, and its identity hash is unchanged (tested).
  The legacy library remains the source of truth for existing casts.
- A new spec built only from blocks the existing builders support converts to a `CharacterDef`. Today's Three.js
  runtime (and, with a sealed suit, the Blender costume system) can draw it. The example spec
  `config/characters/example-senior-biotechnologist.json` is such a character.
- No production references a character spec yet. Wiring specs into productions (a cast entry naming a spec file)
  is a schema change to the production spec and is planned as an optional field ([IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md)).

## 3. Dependencies

```
narrative ─┐ (no geometry)
body ──────┼─► proportions ─► sockets ─► equipment placement
head ──────┤        │
wardrobe ──┼────────┴─► garment fit (body-derived) ─► rig weights (inherited)
equipment ─┘
props (shot) ─► hand length (proportions) ─► hold feasibility ─► grip fit (built hand)
materials ──► internal Stage 1 presets ─► both renderers (known differences)
```

- Clothing depends on the body: garments are derived from it. The body never depends on clothing; the fingerprints
  enforce this, since a wardrobe change leaves the body and identity hashes unchanged.
- Props depend on the hand, not the other way round. A prop never changes identity, because props belong to the shot.
- Rendering depends on everything above and on the internal Stage 1 decisions (§5).

## 4. Rigging and deformation interface (for global stage 4)

Part I fixes the interface, not the implementation:

- **Skeleton:** the MakeHuman default skeleton (163 bones) is the reference skeleton of the cinematic backend. The
  Three.js rig maps onto it (`skinned.ts`, retargeting).
- **Reference pose:** P0 (standing, arms down, palms to the thighs). Proportions, sockets and measurements are all
  expressed in P0.
- **Joint-centre proportions** (`proportions()`) are what a rig needs: joint heights and segment lengths. Generated
  bodies must measure within tolerance of their representation (gate C1, on built geometry).
- **Deformation:** garments inherit the body's weights (costume technique). Rigid equipment attaches to bones through
  sockets. Hands keep their joints under gloves.
- **Motion:** owned by global stage 4. The spec carries only `motion.gait`, which was already part of identity.

## 5. Internal Stage 1 dependency: what can proceed

Internal Stage 1 is not complete: criterion J (human review) is open and Part 4 decisions A–F are pending
([ACCEPTANCE_GATE.md](../ACCEPTANCE_GATE.md), [PART4_DECISIONS.md](../engine-evaluation/PART4_DECISIONS.md)).

| Class | Internal Stage 2 work |
|---|---|
| A. Safe now, independent | spec schema, proportions, building-block registry, fingerprints and approvals, legacy bridge, prop and hold model, contact measurement on any shape, asset policy, gate framework, documentation (all done in Part I); body generation in Blender from proportions; garment generation from the body mesh; P0 measurement of generated bodies; geometry integrity checks |
| B. Needs approved internal Stage 1 rendering features | character material presets tuned for the final look (depends on look defaults A–F); the in-scattering interaction with characters; any character-specific light rig; glossy visor and helmet materials in Three.js while the glint flicker remains unresolved (§1.3 of the brief) |
| C. Needs final visual acceptance | gate criteria C12 (lighting compatibility) and C13 (renderer consistency); the Character Quality Benchmark Library renders as references; any claim that a character looks cinematic |
| D. Needs explicit approval | using specs in productions; visible-face close-ups (Visual Bible §7 creative rule); downloading face or hair assets or datasets; Blender 5.0; new global visual defaults; changes to ARCHIVE 001–003 |
