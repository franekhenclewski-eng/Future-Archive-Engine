# Character detail (Stage III Part V)

Stage III Part V is work inside global stage 4.

The opt-in `character-detail` engine (`src/engines/character-detail/`): appearance detail for generated characters,
decided per component from coverage and visibility, with facial, eye, oral and hair validation. Validation only;
renderer integration is Part VI. Engine page: [engines/character-detail.md](../engines/character-detail.md).

**Status (close-out of global stage 4).** Validation-only, not used by production; partial against the Part V
acceptance criteria; H1 passes for the default deformation stack since deformation engine 0.7.0, on the three tracks of
its rule (this engine reads no corrected positions, so its output does not depend on it).
Engine 0.4.0 / contract 2.3.0; hair dynamics 1.8.0, collision 1.6.0, groom 1.4.2, torso
1.2.0, representations 1.5.1, hair pipeline 1.3.0, secondary 1.2.0, `head_export.py` 1.4.0, `detail_views.py` 1.8.0,
`HAIR_RENDER_CALIBRATION` 1.2.0. The measurements of the Part V rounds are those of the versions they name. Fixed
since Part V: hair at rest on a still head in every style and item measured (every strand held at the latest two
seconds after the head and the body last moved) and quiet under a figure that breathes, the segment error after a
jolt, hair that moved through the chest, the back, a backpack and the shoulders, strands that went faster than hair
falls (1 m/s relative to the head), the jump when a hood or helmet comes off, the afro strands that went through the
front of a hood going up (hair dynamics 1.8.0), children thrown along the trunk away from their guides
(representations 1.5.1), the jump of a radial surface at its lowest row (collision 1.6.0), the missing diagonal gazes
(`head_export.py` 1.4.0 poses them, and they are checked). Fixed in the Part V rounds: the hood-up jump (round G), the
hood collar flips (round M), the collar exit inside the container (rounds Q and Q2), the hood's wall below the head
(round S); with the opt-in face profiles, e2e-01's red band nasal of the iris and the lash specks. Open: L0 child
motion during the hood-up transition, single locks that slip off the shoulder late after some neck motions, a hold
that can stop a strand in the middle of its fall (a rule, not physics), the whip of long hair after a head turn
(smaller than in Part V, but its criterion, under 5 mm a frame in frame 49, is missed: 25, 30 and 33 mm on the three
heads), hair between the collar of a garment and the neck, the hood is a rigid container and not a garment (its hem
stays on the body, the rest turns with the head), no person has judged the animated hair, the afro L3 shape and card
look, the side-view recess nasal of the iris (shallower, not closed), the lookUp lash-root line, 10 of the 12 diagonal
gazes of the three e2e heads (PARTIAL with `face-eye-oral@1.4.0`), e2e-03's eye width. Register:
[CARRYOVER.md](CARRYOVER.md).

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

This table is the record of that run. Today's files and the number of gated tests in each (`tests/deformation-c10.test.ts`
has 4) are in [production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md).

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
npm run detail -- hair-body <dressed dir> --name e2e-01 --mode validation   # Blender: the torso the hair lies on
npm run detail -- hair-sequence e2e-01 --style long --scenario hood --body output/_detail/hair/body/e2e-01-body.json --mode validation   # scenarios: head-turn, head-turn-rigid, jolt, walk, helmet-off, hood
```

Every command reads and prints; `head-export`, `views` and the writing `hair-*` commands write under `output/` and need
a run mode, `fixture`,
`scalp-fixture`, `check --write` and `bench --write` write the file they are given. None touches a production, a character's files or
a renderer's production path.
