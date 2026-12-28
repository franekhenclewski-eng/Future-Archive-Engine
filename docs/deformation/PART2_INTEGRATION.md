# Part II integration: the regression gate on corrected skin

Stage III Part III (global stage 4); the Part IV re-run is in "Part IV: the gate with the 2.0.0 correctives". This
document records what the corrected skin of the deformation engine does to the Part II garment results. It is a
measurement, not an integration: the garment engine's defaults, its result store and the registry
`docs/physics/benchmarks/garment-regressions.json` are unchanged, and no production path reads corrected skin. Method:
[ADR-021](adr/ADR-021-part2-gating.md). Records: `docs/deformation/benchmarks/part2-gate.json` (corrected) and
`docs/deformation/benchmarks/part2-identity.json` (control).

## Gate (brief §0 and §9)

| condition | required | result |
| --- | --- | --- |
| C5 checks failing | at most 2, only the two known failures | 2 of 91: the two known ones (e2e-02 `sit` layer, e2e-03 `reach` collar) |
| a C5 check that passed in the registry fails | none | none (0 broke) |
| G07 (no C5 check made worse by the fit) | passes in every pose | passes in 35 of 35 poses |
| G13 (two solves give the same state) | passes in every pose | passes in 35 of 35 poses |
| any garment QC check G01–G13 that passed in the registry no longer passes | none | none |
| equipment (G10, G11) | unchanged | pass in all 14 poses with equipment (e2e-01 `field` and `helmet`), as in the registry |
| feet | unchanged | the correction is 0.00 mm on both feet in every pose (largest correction per body part, below) |
| the injection itself changes nothing | control run equal to the registry | fingerprint and state hash equal to the registry in 35 of 35 poses with `--correctives none` |

**The gate holds. C5 is not resolved.** The number of failures is unchanged (2), and that alone is not a resolution:
of the two known failures, one got worse in degree and one is unchanged. Both are explained below.

Commands (one dressed export per character; the bodies are matched to rig exports by their bind positions):

```
npm run deformation -- part2 output/_physics/dressed/e2e-01.json output/_physics/dressed/e2e-01-field.json output/_physics/dressed/e2e-01-helmet.json output/_physics/dressed/e2e-02.json output/_physics/dressed/e2e-03.json --write docs/deformation/benchmarks/part2-gate.json
npm run deformation -- part2 <the same five files> --correctives none --write docs/deformation/benchmarks/part2-identity.json
```

The garment results go to `output/_deformation/part2/corrected/` and `output/_deformation/part2/identity/`, never to
`output/_physics/garment/`, and the registry is read, never written.

## The control run (`--correctives none`)

With no corrective the injected correction is zero, so every body coordinate of the dressed exports is kept as
exported. All 35 poses then have the fingerprint and the state hash of the registry, C5 is 89/91 with the two known
values (0.0207 and 0.0225), and G07 and G13 pass everywhere. This proves that the injection and the matching of bodies
to rig exports change nothing by themselves; every difference in the corrected run comes from the correction.

## The corrected run (default stack: `tension-relax@1.0.0`, `skin-contact@1.0.0`)

The bind pose of every character has no correction and keeps the registry's fingerprint (5 of 35 poses). The other 30
poses change fingerprint, as they must: the body moved.

### C5 checks whose value changed

All other C5 checks have the registry's value.

| character | pose | check | registry | corrected | status |
| --- | --- | --- | --- | --- | --- |
| e2e-02 | `sit` | `female_sportsuit01.under.male_worksuit01.sit` (inner layer through outer) | 0.0207 | 0.0290 | FAIL before and after; **worse** |
| e2e-02 | `present` | `female_sportsuit01.under.male_worksuit01.present` | 0.0077 | 0.0071 | pass |
| e2e-03 | `walk` | `female_casualsuit01.walk.pokeThrough` | 0.0112 | 0.0056 | pass |
| e2e-03 | `reach` | `female_casualsuit01.reach.pokeThrough` (collar) | 0.0225 | 0.0225 | FAIL before and after; unchanged |
| e2e-03 | `overhead` | `female_casualsuit01.overhead.pokeThrough` | 0.0056 | 0.0112 | pass; worse (limit 0.02) |
| e2e-03 | `present` | `female_casualsuit01.present.pokeThrough` | 0.0112 | 0.0056 | pass |

### Garment QC statuses that changed

| character | pose | check | registry | corrected |
| --- | --- | --- | --- | --- |
| e2e-01 | `sit` | G04 (cloth between body parts with no room) | experimental | pass |
| e2e-01 `field` | `sit` | G04 | experimental | pass |

Every other G01–G13 status of every pose equals the registry's. Totals over the 35 poses: G01, G02, G03, G07, G13 pass
35; G04 pass 24, experimental 11; G05 and G06 pass 34, fail 1 each (the two known failures); G08 pass 12, experimental
23; G09 and G12 experimental 35; G10 and G11 pass 14, not applicable 21.

### Failure 1: e2e-02 `sit`, inner layer through outer layer (worse: 0.0207 → 0.0290)

The check counts the vertices of the inner garment (`female_sportsuit01`) that the outer garment (`male_worksuit01`)
covers and that pass through it, as a fraction of the covered vertices (1,691). It was 35 vertices in the registry
and 49 after the correction. The deepest crossing is unchanged at 35.04 mm, so the failure's worst point is the same.

**Attribution by corrective** (each alone, same gate): `tension-relax` alone gives 0.0225; `skin-contact` alone gives
0.0225; both give 0.0290. Each moves the seated body's hip and thigh surface, and the effects add.

**Where the added crossings are.** Comparing the vertex lists of the control run and the corrected run (the
`contact.after.items.male_worksuit01.layerPoke.female_sportsuit01.which` field of the two garment results of e2e-02
`sit`), and taking for each inner-garment vertex the dominant bone of the nearest body vertex in the dressed export's
`sit` pose:

| vertices | count | nearest body bones |
| --- | --- | --- |
| crossing only after the correction | 22 | `upperleg01.L` 6, `upperleg01.R` 5, `spine04` 4, `spine05` 3, `pelvis.R` 2, `upperleg02.L` 2 |
| crossing only before the correction | 8 | `upperleg01.L` 4, `spine05` 2, `upperleg01.R` 1, `lowerleg01.R` 1 |
| crossing in both | 27 | `upperleg01.L` 6, `upperleg02.L` 4, `upperarm02.R` 3, `lowerleg01.R` 3, `upperleg02.R` 3, `spine02` 2, `lowerleg01.L` 2, `upperleg01.R` 2, `upperarm02.L` 1, `pelvis.R` 1 |

The added crossings are at the top of the thighs, the hips and the lower back of the seated body: the region where the
correction is largest in this pose (pelvis up to 24.2 mm, legs up to 24.7 mm). The correction separates thigh and
belly skin that skinning had pushed into each other. The garment engine fits both layers to the moved body: the outer
layer moved by up to 54.8 mm (mean 0.35 mm over its vertices) and the inner layer by up to 25.0 mm (mean 0.34 mm).

**Root cause, as far as it was traced.** Part II gave the cause of this failure as the thigh folded against the trunk
leaving less room than the two layers' thicknesses, with 17 cloth particles confined where the body leaves no room
(G04; [../physics/MULTI_LAYER_CLOTHING.md](../physics/MULTI_LAYER_CLOTHING.md)). With the corrected body, G04 in the
same pose reports **2** confined particles instead of 17 (1 where two body parts overlap, as before), and the skin
inside the outer suit (G08, G12) falls from 12 to 11 vertices. So the correction gives the cloth the room Part II
asked for, and the layer check still gets worse: the added crossings are not explained by lack of room. They are
where the outer layer, fitted along its own skin's normals, does not stay above the inner layer at the hip, thigh and
lower back, which the correction reshapes. Which step of the layer fit lets them through (the lower bounds from the
inner layer, which count only inner faces near in the bind pose and facing the same way in the pose, or the inner
layer's ceilings) was NOT traced. The failure was already there with skinned bodies (0.0207 after the Part II fit,
0.0692 before it; [../physics/MULTI_LAYER_CLOTHING.md](../physics/MULTI_LAYER_CLOTHING.md)); the correction makes it
worse in degree. It was not changed in Part III: the garment engine is Part II's, and S3-2 and S3-3 are to be
monitored here, not implemented. NOT VERIFIED: that a change of the layer fit would fix it without breaking another
check.

### Failure 2: e2e-03 `reach`, collar poke-through (unchanged: 0.0225)

Four of the 178 covered body vertices pass through the casual suit: three at `neck01` and one at `upperarm02.R`
(deepest 2.89 mm). The same four vertices fail, equally deep, in the control run and in the corrected run. In this pose
the correction moves the torso (up to 4.3 mm), the left arm (3.3 mm) and the left hand (5.4 mm) and nothing else: the
`neck01` vertices belong to the head part and `upperarm02.R` to the right arm, and both parts have a largest correction
of 0.00 mm in this pose. `tension-relax` acts only at `spine05`, `pelvis`, `upperleg01` and `root`, and `skin-contact`
moved nothing there. The failure is the garment's fit at the collar, which the deformation engine
does not change.

The neighbouring `overhead` check (pass) rose from 1 to 2 of 178 vertices (0.0056 → 0.0112, limit 0.02): body vertex
1723 at `upperarm02.R`, 2.90 mm deep, now crosses in `overhead` as well. It already crosses in the control run's
`walk`, `reach` and `present` poses.

## Largest correction per body part (mm)

From `correctionByPartMm` in `part2-gate.json`. The bind pose is 0 everywhere. Head and both feet are 0.00 in every pose:
no facial geometry and no foot contact changes.

| body | pose | torso | pelvis | arm L/R | hand L/R | leg L/R | head | feet |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 | `stand` | 0.27 | 0 | 0.80 / 0.80 | 10.35 / 9.00 | 0 / 0 | 0 | 0 |
| e2e-01 | `walk` | 1.07 | 3.48 | 3.38 / 0 | 10.35 / 9.00 | 0.14 / 1.32 | 0 | 0 |
| e2e-01 | `sit` | 0.27 | 22.17 | 0.80 / 0.80 | 10.35 / 9.00 | 11.32 / 11.32 | 0 | 0 |
| e2e-01 | `reach` | 0.27 | 0 | 0.80 / 0 | 10.35 / 0 | 0 / 0 | 0 | 0 |
| e2e-01 | `overhead` | 0.27 | 0 | 0.80 / 0 | 10.35 / 0 | 0 / 0 | 0 | 0 |
| e2e-01 | `present` | 0 | 0.36 | 0 / 0 | 10.48 / 10.48 | 0.14 / 0.14 | 0 | 0 |
| e2e-02 | `stand` | 0 | 0 | 0 / 0 | 7.05 / 10.30 | 0 / 0 | 0 | 0 |
| e2e-02 | `walk` | 0 | 4.51 | 0 / 0 | 7.05 / 10.43 | 0.60 / 2.13 | 0 | 0 |
| e2e-02 | `sit` | 0.23 | 24.21 | 0 / 0 | 7.05 / 10.30 | 24.74 / 24.74 | 0 | 0 |
| e2e-02 | `reach` | 0 | 0 | 0 / 0 | 7.05 / 0 | 0 / 0 | 0 | 0 |
| e2e-02 | `overhead` | 0 | 0 | 0 / 0 | 7.05 / 0 | 0 / 0 | 0 | 0 |
| e2e-02 | `present` | 2.09 | 4.18 | 0.01 / 0.01 | 16.58 / 16.58 | 1.10 / 1.10 | 0 | 0 |
| e2e-03 | `stand` | 4.33 | 0 | 3.28 / 3.28 | 5.35 / 4.96 | 0 / 4.46 | 0 | 0 |
| e2e-03 | `walk` | 6.84 | 0 | 2.30 / 3.70 | 5.35 / 4.96 | 0 / 0 | 0 | 0 |
| e2e-03 | `sit` | 4.33 | 14.63 | 3.28 / 3.28 | 5.35 / 4.96 | 13.19 / 13.19 | 0 | 0 |
| e2e-03 | `reach` | 4.33 | 0 | 3.28 / 0 | 5.35 / 0 | 0 / 0 | 0 | 0 |
| e2e-03 | `overhead` | 4.33 | 0 | 3.28 / 0 | 5.35 / 0 | 0 / 0 | 0 | 0 |
| e2e-03 | `present` | 5.20 | 0.92 | 4.77 / 4.77 | 8.06 / 8.06 | 0.35 / 0.35 | 0 | 0 |

The three e2e-01 characters share one body, so their rows are equal. The poses are those of the Part II dressed exports; `present` is not a C10 pose, and whether the others equal the C10 poses of the same names was not checked. Hand corrections of 5–17
mm come from `skin-contact` separating fingers (`tension-relax` does not act on the hands). The precision is 0.01 mm: "0" means below 0.005 mm.

## Part IV: the gate with the 2.0.0 correctives

Stage III Part IV re-ran the gate with the new default stack (`tension-relax@2.0.0`, `skin-contact@2.0.0`,
[TEMPORAL.md §8](TEMPORAL.md)) and the control run, with the same five dressed exports and the same rules. Records:
`docs/deformation/benchmarks/part2-gate-part4.json`; the control run matched `part2-identity.json` row for row (35 of
35 poses, fingerprints and state hashes equal to the registry, C5 89/91 with the two known values), so it was not
stored again. Garment results: `output/_deformation/part2/corrected/` and `identity/`, as before.

```
npm run deformation -- part2 <the same five files> --write docs/deformation/benchmarks/part2-gate-part4.json
```

| condition | Part III (1.0.0) | Part IV (2.0.0) |
| --- | --- | --- |
| C5 checks failing (of 91) | 2 | 1: e2e-02 `sit` layer |
| a C5 check that passed in the registry fails | none | none |
| a C5 check that failed in the registry passes | none | 1: e2e-03 `reach` collar, 0.0225 → 0.0169 |
| G07 / G13 | pass in 35 of 35 | pass in 35 of 35 |
| a garment QC check that passed in the registry no longer passes | none | none |
| poses with the registry's fingerprint | 5 (the bind poses) | 8: the 5 bind poses and e2e-02 `stand`, `reach`, `overhead`, where 2.0.0 changes nothing (their 1.0.0 correction was at the fingers) |
| largest correction on the feet / on the hands | 0.00 mm / 5–17 mm | 0.00 mm in every pose / 0.5 mm in one pose (`hand.R`, e2e-03 `stand`), 0.00 mm in the other 34 |

C5 values that differ from the registry or from Part III (limit 2 % for every check):

| check | registry | 1.0.0 | 2.0.0 |
| --- | --- | --- | --- |
| e2e-02 `sit`, inner layer through outer layer | 0.0207 | 0.0290 | **0.0242** (fails) |
| e2e-02 `present`, inner layer through outer layer | 0.0077 | 0.0071 | 0.0053 |
| e2e-03 `reach`, collar poke-through | 0.0225 | 0.0225 | **0.0169** (passes) |
| e2e-03 `stand`, `sit` poke-through | 0.0112 | 0.0112 | 0.0056 |
| e2e-03 `walk`, `present` poke-through | 0.0112 | 0.0056 | 0.0056 |
| e2e-03 `overhead` poke-through | 0.0056 | 0.0112 | 0.0112 |

**e2e-02 `sit`, localised again** (the method of "Failure 1"): 41 inner-layer vertices cross the outer layer with
2.0.0, against 35 in the control run and 49 with 1.0.0; the deepest is 34.76 mm (control 35.04 mm). 27 crossings are
common to the control run and 2.0.0. 2.0.0 adds 14, by the body's dominant bone under them: `upperleg01.L` 4,
`upperleg01.R` 3, `spine04` 3, `pelvis.R` 2, `upperleg02.R` 1, `spine05` 1; 11 of the 14 were also added by 1.0.0. It
removes 8 of the control run's: `upperleg01.L` 5, `lowerleg01.R` 2, `upperleg02.R` 1. The cause is the one found in
Part III: `skin-contact` flattens the thigh and the belly where they meet (correction there up to 24.78 mm at the
pelvis and 25.29 mm at the legs), and the two-layer suit's fit, computed per pose by Part II, leaves the inner layer
crossing the outer one over the moved skin. G04 (particles confined by the body) reports 17 in the control run, 2 with
1.0.0, none with 2.0.0.

**Not fixed, and why.** The failure was 2.07 % before any correction (Part II's own result) and is a layer-fit limit of
the garment engine. Reducing the correction at the hip would lower it, and rebuilding Part II's fitting would address
it; the Part IV brief forbids both ("Do not optimize H1 by simply reducing the corrective strength"; "Do not rebuild
Part II's garment engine"). The threshold stays 2 %. Status: a pre-existing Part II failure, made worse by the
correction (2.07 → 2.42 %), less than in Part III (2.90 %).

**Fixed since, in the garment engine.** Garment fit 1.1.0 (physics engine 0.3.0, Part VI close-out;
[ADR-010](../physics/adr/ADR-010-garment-fit.md)) moves cloth sideways where the height fit cannot, and both failures
of the gate pass: with the default stack of engine 0.7.0 C5 is at 91 of 91, at most 1.38 % (e2e-02 `present`,
poke-through), the `sit` layer at 1.30 % and the e2e-03 `reach` collar at 0.56 %; G07, G12 and G13 pass in 35 of 35
poses. The threshold is unchanged. Record: `docs/deformation/benchmarks/part2-gate-part6-fit11.json`, made with the
command above and the same five files.

### Skinning 2.0.0 (Part VI, global stage 4)

Part VI wrote the skinning functions again ([ADR-016](adr/ADR-016-skinning.md), amendment); positions move by at most
0.023 mm. The gate was run again with the same five dressed exports, the same rules and the same default stack. Record:
`docs/deformation/benchmarks/part2-gate-skinning2.json`. The control run (`--correctives none`) equals
`part2-identity.json` byte for byte.

| C5 value (limit 0.02) | registry | skinning 1.0.0 | skinning 2.0.0 |
| --- | --- | --- | --- |
| checks passing | 89 of 91 | 90 of 91 | 89 of 91 |
| e2e-02 `sit`, inner layer through outer layer | 0.0207 | 0.0242 (fails) | 0.0231 (fails) |
| e2e-02 `present`, inner layer through outer layer | 0.0077 | 0.0053 | 0.0065 |
| e2e-03 `reach`, collar poke-through | 0.0225 | 0.0169 (passes) | **0.0225 (fails)** |
| e2e-03 `walk` poke-through | 0.0112 | 0.0056 | 0 |

The other 87 checks are equal; no check that passed in the registry fails; G07 and G13 pass in 35 of 35 poses, and no
garment QC check that passed in the registry stops passing.

**The `reach` collar never passed safely.** The check counts vertices: 3 of 178 pass, 4 of 178 fail. The bone positions
of the pose were moved at random by up to 0.001 mm per coordinate, 12 times, and the gate run on each (a session
script, not a command of the engine): with skinning 1.0.0 the check fails in 11 of the 12 runs, with 2.0.0 in 11 of 12
as well. The pass recorded in Part IV was one of the few passing cases, and the check is counted as failing from here
on. The e2e-02 `sit` check fails in every such run, 8 for each version (0.0237 to 0.0254 with 1.0.0, 0.0231 to 0.0254
with 2.0.0).

### Default stack of engine 0.6.0 (Part VI, global stage 4)

The gate with the new default stack ([ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md)), the same five dressed
exports and the same rules. The gate judges single poses, so the blend over time plays no part. Record:
`docs/deformation/benchmarks/part2-gate-part6.json`.

C5 stays at **89 of 91** with the same two failures. Nothing that passed fails; G07 and G13 pass in 35 of 35 poses; no
garment QC check stops passing. Four values differ from the run with the stack of engine 0.5.0:

| C5 value (limit 0.02) | engine 0.5.0 | engine 0.6.0 |
| --- | --- | --- |
| e2e-02 `sit`, inner layer through outer layer | 0.0231 (fails) | 0.0242 (fails) |
| e2e-01-helmet `overhead` poke-through | 0.0066 | 0.0132 |
| e2e-03 `walk` poke-through | 0 | 0.0056 |
| e2e-02 `overhead`, inner layer through outer layer | 0.0018 | 0.0024 |

e2e-03 `reach` collar is unchanged (0.0225, fails).

All four are higher, by five vertices in all. Each was traced by running the pose with the new stages added one by one and
by comparing the nearest cloth face of the vertex before and after (tolerance 2 mm):

| value | vertices | stage that adds them | what happens there |
| --- | --- | --- | --- |
| e2e-02 `sit` | 39 → 41 (left thigh) | shoulder relaxation | rounding: neither the point nor the cloth next to it moves by more than 4e-8 mm. The nearest point of the outer layer lies on an edge between two faces that see the vertex from opposite sides, and both are equally near (17.491785556 mm; 33.636289919 mm at the other vertex). Rounding decides which of the two counts as the nearest, and with it the sign |
| e2e-03 `walk` | 0 → 1 (right upper arm) | shoulder relaxation | the same: two faces 2.055232 mm away, one on each side; the cloth moves by 8e-8 mm |
| e2e-01-helmet `overhead` | 1 → 2 (neck) | shoulder relaxation | the skin does not move, the cloth beside it does (2.3 mm), and the nearest point slides onto such an edge: 6.8 mm inside becomes 7.3 mm outside |
| e2e-02 `overhead` | 3 → 4 (right upper arm) | shoulder relaxation and joint volume together | a real crossing: the skin of the raised arm moves by 16 mm and the inner layer comes out by 2.28 mm, 0.28 mm over the tolerance |

So one of the five is caused by the fuller shoulder. The other four show a property of the check, not of the skin: C5 takes
the side from the normal of the single nearest face, as internal Stage 2 (global stage 3) defined it
(`src/engines/physics/garment/mesh.ts`), and that is undecided where the nearest point lies on a fold of the cloth. The
definition was not changed. The failing e2e-02 `sit` value is above the limit without any correction as well (35 vertices,
0.0207).

### Default stack of engine 0.7.0 (Part VI, global stage 4)

Run again because the thumb stage changed ([ADR-052](adr/ADR-052-correction-within-a-budget-of-the-motion.md)): the same 91 values as
with engine 0.6.0, one by one, so **89 of 91** with the same two failures, and what is said above holds. G07 and G13 pass in 35 of 35
poses. Only the hands are corrected differently: in `present` by up to 7.0 to 12.0 mm instead of 7.3 to 12.1 mm, in the other poses by at
most 0.5 mm instead of 1.9 to 3.1 mm. Record:
`docs/deformation/benchmarks/part2-gate-part6b.json`, made with garment fit 1.0.0.

With garment fit 1.1.0 the gate passes: C5 91 of 91, and no garment check fails in any of the 35 poses (record
`docs/deformation/benchmarks/part2-gate-part6-fit11.json`; "Fixed since, in the garment engine", above).

### Foot anchoring re-run (I5)

Part III did not re-run the foot anchoring, arguing only that the correction on the feet is 0.00 mm. Part IV re-ran it
on the four bodies of the Part II record and compared run by run:

```
npm run physics -- feet output/_characters/e2e-01-standard/221b1c90684ef97d output/_characters/e2e-01-standard-field/0c76373d10c17bf7 output/_characters/e2e-02-tall-heavy/5447aa750a8690c1 output/_characters/e2e-03-senior-petite/6e3157821739d8bd --write docs/deformation/benchmarks/feet-part4.json
```

All 16 runs (8 cases of two runs each: the four character exports of three bodies, e2e-01 twice as
standard and field, and the four synthetic cases the command adds, loaded feet and a step) had the state hash and
fingerprint of `docs/physics/benchmarks/feet.json` as it was then (physics engine 0.2.0); only the wall-clock times
differed. The state hashes are still equal with engine 0.3.0, whose version is part of its fingerprints. This is expected: the foot anchoring builds its proxies from the skeleton and the body's girths, not from skin
positions, so no skin corrective can reach it, and the correction on the feet is 0.00 mm in every gate pose anyway. The
motion engine's planted-foot checks (foot slide, drift, penetration) are separate and documented in
[../motion/README.md](../motion/README.md).

## What this is and is not

- It is the Part II gate on corrected skin for the five dressed exports of Part II, computed with the garment engine in
  validation mode. It is not a Blender re-export of dressed characters with corrected bodies (ADR-021 explains why).
- The corrected body was not wired into the garment engine's defaults, and no registry entry was rewritten: the
  registry is still the baseline of Part II.
- Equipment is checked by G10/G11 on the two e2e-01 characters that carry equipment; foot anchoring was not re-run in
  Part III, because the feet do not move, and was re-run in Part IV with bit-identical results (above).
- Determinism here means G13 (two solves in one process) and the control run's equal fingerprints. Repeatability across
  machines is NOT VERIFIED ([CACHE.md](CACHE.md)).
- The vertex localisation of failure 1 was done once, by reading the two garment result files named above with a short
  script in this session; it is not a command of the engine.
