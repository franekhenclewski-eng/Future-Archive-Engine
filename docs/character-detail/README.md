# Character detail (Stage III Part V)

Stage III Part V is work inside global stage 4.

The opt-in `character-detail` engine (`src/engines/character-detail/`): appearance detail for generated characters,
decided per component from coverage and visibility, with facial, eye, oral and hair validation. Validation only;
renderer integration is Part VI. Engine page: [engines/character-detail.md](../engines/character-detail.md).

**Status (commit cbfff51, every Part V round through T merged, with the final review's documentation corrections).**
Validation-only, not used by production; partial against the Part V acceptance criteria; H1 FAIL for the default
deformation stack (this engine reads no corrected positions, so its output does not depend on it). Engine 0.3.0 /
contract 2.2.0; hair dynamics 1.7.0 (defaults `frictionDepth: 'normal'` and `gravityInBody: 'full'`, chosen in round T
on collision 1.5.0), collision 1.5.1, groom 1.4.1, torso 1.1.1 (review fixes of PR #1; the measurements in these
documents are collision 1.5.0 / groom 1.4.0 / torso 1.1.0), representations 1.5.0, hair pipeline 1.2.0, secondary
1.2.0, `head_export.py` 1.3.0, `detail_views.py` 1.7.0, `HAIR_RENDER_CALIBRATION` 1.2.0. Fixed in the Part V rounds:
the hood-up jump (hair dynamics 1.4.0, round G), the hood collar flips (collision 1.3.0, round M), the collar exit
inside the container (1.4.0, round Q), its speed along the eased child wall and the face opening's fallback inside the
container (1.4.1, round Q2), the hood's wall below the head without steps between azimuth columns (1.5.0, round S);
with the opt-in face profiles, e2e-01's red band nasal of the iris and the lash specks. Open: L0 child motion during
the hood-up transition, the afro children after hood-up (cause not traced), long-hair tips after a head stop with the
default parameters, the hood jolt at 400 guides, a braid in the hoods and the CLI's e2e-01 still hood not at rest, the
no-item jolt's 2.832 % segment error with the current defaults (from `bendingInBody: 'skip'`, a default since hair
dynamics 1.5.0; found in the final review, within the test's 3 %
bound), the afro L3 shape and card look, the side-view recess nasal of the iris (shallower, not closed), the lookUp
lash-root line. Register: [CARRYOVER.md](CARRYOVER.md).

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

## Tests skipped in CI

At cbfff51 the CI test step (`npm test` in the `ci` workflow, GitHub Actions run 49189412188) ran 1416 tests: 1406
passed, 10 skipped. CI has no Blender, no local models and no `output/` or asset cache, and each of the ten skips on
its own `skipIf` condition:

| file | skipped | what it needs |
| --- | --- | --- |
| `tests/deformation-c10.test.ts` | 3 | a Blender rig export, `output/_deformation/<id>/rig/rig.json` |
| `tests/face-corrections-blender.test.ts` | 1 | a Blender install (`findBlender`, role `generation`); new in Part V; passes locally with Blender 5.0.1 in about 15 s (13.5 s in the final review) |
| `tests/physics-garment-regressions.test.ts` | 3 | the dressed exports `output/_physics/dressed/<id>.json` of e2e-01-field, e2e-03 and e2e-02 |
| `tests/voice.test.ts` | 1 | the Kokoro and Whisper models in the local model cache |
| `tests/interaction.test.ts` | 1 | the MakeHuman skeleton, `assets/cache/makehuman/default.mhskel` |
| `tests/gltf-import.test.ts` | 1 | the dressed e2e-03 GLB under `output/_characters/` |

The final review's local `npm run check` at cbfff51, with Blender, the models and those outputs present, passed 1416
of 1416 (exit 0).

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
