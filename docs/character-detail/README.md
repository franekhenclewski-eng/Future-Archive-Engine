# Character detail (Stage III Part V)

The opt-in `character-detail` engine (`src/engines/character-detail/`): appearance detail for generated characters,
decided per component from coverage and visibility, with facial, eye, oral and hair validation. Validation only;
renderer integration is Part VI. Engine page: [engines/character-detail.md](../engines/character-detail.md).

**Status (commit 75638b8, every Part V round through N merged).** Validation-only, not used by production; partial
against the Part V acceptance criteria; H1 FAIL for the default deformation stack (this engine reads no corrected
positions, so its output does not depend on it). Engine 0.3.0 / contract 2.2.0; hair dynamics 1.6.0, collision 1.3.0,
groom 1.4.0, representations 1.5.0, `detail_views.py` 1.7.0, `HAIR_RENDER_CALIBRATION` 1.2.0. Fixed in the later
rounds: the hood-up jump and the hood collar flips; with the opt-in face profiles, e2e-01's red band nasal of the iris
and the lash specks. Open: L0 child motion during the hood-up transition, long-hair tips after a head stop with the
default parameters, the hood jolt, the afro L3 shape and card look, the side-view recess nasal of the iris (shallower,
not closed), the lookUp lash-root line. Since then, round Q: collision 1.4.0 (the hood's collar exit stays inside the
container); round Q2: collision 1.4.1 (the collar exit's speed follows its path length, by chord, on the eased child wall, the face
opening's fallback inside the container); round S: collision 1.5.0 (the hood's wall below the head continuous, no steps
between azimuth columns); hair dynamics 1.7.0 (rounds R, R2; round T chose its defaults on collision 1.5.0:
`frictionDepth: 'normal'`, `gravityInBody: 'full'`). Register: [CARRYOVER.md](CARRYOVER.md).

- [CARRYOVER.md](CARRYOVER.md): what Parts I–IV left open, the class of each item, what Part V did with it, and
  what Part V found outside its own code.
- [VISUAL_VALIDATION.md](VISUAL_VALIDATION.md): the renders that were looked at, what was seen, findings F1–F14, and
  the hair renders (styles, levels of detail, LOD colour, hood and helmet).
- [PERFORMANCE.md](PERFORMANCE.md): planning time, caching, determinism, head export and check times, hair build and
  dynamics times.
- Decision records: [adr/README.md](adr/README.md) (ADR-029 boundary, ADR-030 visibility and LOD, ADR-031 face, eye,
  oral and rig checks, ADR-032 hair system, ADR-033 cover optics and iris).
- Hair system: `src/engines/character-detail/hair/` (scalp, colliders, groom, representations, dynamics, torso,
  measures, pipeline, render calibration), the
  checkpointed timeline (`timeline.ts`) and secondary dynamics (`secondary.ts`). Approximate dynamics, labelled
  `APPROXIMATION_LABEL` in every result; not a physical hair simulation.
- H1 and the safe boundary that keeps corrective deformation out of this engine's inputs:
  [deformation/TEMPORAL.md §9](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md).

## Run modes

`FAE_CHARACTER_DETAIL` = `disabled` (default) | `preview` | `validation`. `production-opt-in` is refused while no
production stage consumes the engine, and every mode but `disabled` is refused for ARCHIVE 001–003
(`src/engines/character-detail/modes.ts`).

## Head export

`blender -b --factory-startup <dressed.blend> --python src/engines/character-detail/blender/head_export.py -- x <out.json>`
writes `fae.character-detail.head-export/1`: the posed head skin, teeth, tongue, eyes, brows, lashes, hair and helmet
geometry for a list of jaw and gaze states, the bone frames, and a ray-cast visibility measurement per view (the ground
truth for the visibility model). Output under `output/_detail/head/` (not committed).

## Commands

```bash
npm run detail -- head-export <dressed dir> --mode validation   # Blender: head geometry per jaw/gaze state
npm run detail -- check e2e-01 e2e-03                           # eye, face, rig and oral checks of head exports
npm run detail -- expressions                                   # the generator's expressions blocks
npm run detail -- views <dressed dir> <plan.json> <out dir> --mode validation   # Blender close-up renders
npm run detail -- iris                                          # iris colour of the catalogue eye textures
npm run detail -- optics                                        # transmission of the cover presets
npm run detail -- bench                                         # planning time, cache, determinism
npm run detail -- scalp-fixture output/_detail/head/e2e-01.json <out.json> e2e-01   # hair tests' scalp fixture
npm run detail -- hair-body|hair-export|hair-plan|hair-colour|hair-sequence …   # hair validation pipeline (src/cli/detail-hair.ts)
npm run detail -- hair-sequence e2e-01 --style long --scenario hood --mode validation   # scenarios: head-turn, head-turn-rigid, jolt, walk (needs --body), helmet-off, hood
```

Every command reads and prints; `head-export`, `views` and the writing `hair-*` commands write under `output/` and need
a run mode, `fixture`,
`scalp-fixture`, `check --write` and `bench --write` write the file they are given. None touches a production, a character's files or
a renderer's production path.
