# 4. Recommended architecture, character system and staged migration

> Provenance: this file was written during the first PoC iteration but never committed and was lost from the
> working tree. It was recovered verbatim from the authoring session log (its original text, not a rewrite) and
> describes the state after iteration 1; see 06-iteration-2.md for what changed since. One edit since then: on
> 2026-12-20, for the stage-label rules of [../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#writing-stage-labels), the
> words "stage 3" in the last sentence of §4.3 (a stage of this migration plan, not a roadmap stage) became "step 3
> of the migration plan above". Nothing else was changed.

Status: **proposal awaiting the user's decision.** Nothing in production uses the new character system; the
current engine (`src/engines/character/`, version 2.1.0) remains the only one wired into the pipeline.

## 4.1 Recommendation

**Hybrid, with Blender/Cycles as the final-picture backend for character shots and Three.js kept for drafts.**

- The asset problem (mannequin bodies, painted-on suits, single-value materials) is solved by a skinned CC0 body,
  a constructed costume and layered procedural materials. The PoC shows the same asset already looks far better in
  Three.js than the current characters (comparison sheet), so the asset work pays off in both backends.
- The light problem (no GI, no soft area light, no volumetric haze) is a renderer limit that only a path tracer
  solves on this CPU-only hardware. Cycles does; UE5 would, but needs GPU hardware that is not available here.
- Render cost decides how far Cycles can go (see §4.5): on 4 vCPU it is affordable for stills and short character
  inserts, not for every frame of every film. More CPU cores or a GPU would change that — a cost decision for the
  user, not taken here.

## 4.2 Character-system architecture

```
projects/<id>/project.json (cast, placements, actions, cameras)       <- single source of truth (unchanged)
        │
        ▼
character identity  (characters.json-style record: body params, role, costume version)
        │   identity hash → recorded in production.json for continuity checks
        ▼
character builder  (Blender, Python, versioned like an engine)
   mh body + rig ─► costume modules (suit, helmet, boots, gloves, straps, role modules) ─► materials
        │                                     │
        ├─► GLB export (skinned) ─────────────┼─► Three.js runtime (drafts/previews)
        └─► Cycles scene (sets, lights, camera from the spec) ─► final frames for character shots
motion  (shared, deterministic): locomotion timing (existing, also drives footstep audio) → walk solver with foot
        locking; posing/IK with contact solver for interactions
```

Modules and their contracts:

| Module | Responsibility | Contract |
|---|---|---|
| `identity` | Load an identity, hash it | `identity_hash(id)` stable across runs; changes when anything visible changes |
| `body` (mh.py) | Body from macro parameters + skeleton + weights | 163-bone rig, all vertices weighted, height in range |
| `costume` | Role → suit + parts, all attached to bones or skinned | every part parented to the rig; material zones present |
| `materials` | Procedural PBR, flat fallback for glTF | every material has a `fae_emit` flat record |
| `pose` / `motion` | Standing, IK, contact, walk | contact error < 5 mm, foot drift < 5 mm, knees forward |
| `sets` | Blender versions of environments | lights and practicals defined per set |
| `scenes` | Spec shot → Blender scene | 1080×1920, vertical sensor fit, focus on the character |
| asset manifest | ids, versions, sources, licences, sha256, dependencies | CI test: manifest ⇔ fetch script ⇔ licences |

## 4.3 Staged migration plan (each stage reversible)

| Stage | Content | Exit criterion | Rollback |
|---|---|---|---|
| 0 — PoC (this milestone) | Everything under `poc/character-visual/`, docs, tests | User reviews the frames and decides | Delete the branch; nothing else changed |
| 1 — Character builder as a tool | Move PoC modules to `tools/character-builder/` with an engine manifest, version and CLI; Blender install documented in `scripts/setup.sh` behind an opt-in flag; identity records per project | Blender tests green in CI (optional job); asset manifest test in `npm run check` | Remove the tool; pipeline untouched |
| 2 — Skinned characters in Three.js drafts | Runtime loads the builder's skinned GLB per cast entry when `cast[].model: "skinned"` (optional field, default = current engine); clips retargeted to the MakeHuman skeleton | ARCHIVE 001–003 drafts render unchanged with the default; a test film with `skinned` renders | Default stays `primitive`; drop the optional field |
| 3 — Cycles backend for character shots | `shot.render.backend: "cycles"` (optional) for chosen shots; sets exported from the Three.js runtime (GLTFExporter) or rebuilt in `sets.py`; frames composited into the existing edit/audio pipeline | Visual acceptance criteria (doc 5) pass on a test film; render budget fits | Shots fall back to Three.js when the field is removed |
| 4 — QC integration | QC checks: identity hash constant per character, contact/foot-lock metrics, backend parity (framing, timing) | QC green on the test film | QC checks are additive; disable them |

The current engine is removed only after step 3 of the migration plan above has been used on real films and the user
approves it.

## 4.4 Complexity (estimates, not commitments)

| Stage | Size | Main risks |
|---|---|---|
| 1 | small–medium | Blender install time in CI; keeping Python and TypeScript contracts in step |
| 2 | medium–large | Retargeting the existing clips (`clips.ts`) to a 163-bone skeleton; SwiftShader cost of skinning ~180 k triangles per character |
| 3 | large | All eight environments need Blender equivalents (export bridge or rebuild); render time |
| 4 | small | — |

## 4.5 Render budget

Measured figures are in `03-poc-results.md` (§ performance). The consequence for production is derived there from
the measurements, not estimated here.
