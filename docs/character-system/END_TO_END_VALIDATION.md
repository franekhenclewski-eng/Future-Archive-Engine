# End-to-end validation

Internal Stage 2 Part III (global stage 3; brief §14). Separate module tests do not show that the character pipeline
works as one system. This run takes new characters from a specification through all fourteen steps, on one machine, with
the real tools: Blender 5.0.1, CPU Cycles, the Three.js probe. It also runs the controlled failures. Every number below
comes from a run on 2026-12-07 (generator 1.3.0, appearance 0.2.1, benchmark 0.1.0, 4 vCPU).

The four characters are **test subjects, not character designs**. They are not approved and must never appear in
ARCHIVE 001–003; a test checks that no production spec names them. **C11 and C15 are not accepted**: the renders
wait for the owner's review.

```bash
npx tsx src/cli/character.ts e2e config/characters/e2e/runs/<run>.json [--out=<dir>] [--reference=<earlier benchmark dir>]
npx tsx src/cli/character.ts e2e-failures config/characters/e2e/e2e-01-standard.json
```

Code: `src/pipeline/character-e2e.ts` (runner, verdict, failure cases), `src/cli/character.ts`. Tests:
`tests/character-e2e.test.ts`. A run writes `output/_characters/e2e/<run>/e2e-report.json`, the benchmark renders
in `benchmark/` and the exchange results in `exchange/`.

## The fourteen steps

| # | Step | What runs | Status rule |
|---|---|---|---|
| 1 | Specification | spec 1.1.0 parsed and resolved; identity and appearance fingerprints | fail on a parse or resolve error |
| 2 | Procedural generation | `mh-skeletal@1.3.0` in Blender 5.0.1, from the body request | fail if no body |
| 3 | Anatomy | C1 (40 checks), C4 (13), C10 (24) on the built geometry | fail if any fails |
| 4 | Head, face, hands, feet | head, hand and foot measurements; hand fingerprints; C1 regional checks | fail if a regional check fails |
| 5 | Hair and appearance | hair fit (coverage, clipping per pose), skin, eyes | fail on a hair check; limitation for the GLB |
| 6 | Clothing and layers | fit, layer resolve, poke-through in six poses | fail on a fitted-state check; limitation for skinned-pose failures (`clothingStatus`) |
| 7 | Equipment and attachment | the spec's equipment slots; sockets measured on what the body wears | limitation: no equipment meshes |
| 8 | Grasp | each grip solved with the hand measured on this body (`handFromMeasurements`) | fail if infeasible; limitation: not drawn |
| 9 | Identity and variant | layer fingerprints; for a variant, `variantReport` and `generationDrift` against the base | fail on an invalid variant or drift |
| 10 | Static posture | seat range, overhead reach against the run's ceiling, habitual posture | fail on an unsupported posture |
| 11 | Topology, UV, deformation readiness | readiness rules on `dressed.blend` | limitation for READY WITH LIMITATIONS |
| 12 | Blender rendering | the 27 benchmark views | fail if a view is missing |
| 13 | Three.js | `runExchange`: format round trips and the Three.js probe on the body GLB | limitation for VERIFIED WITH LIMITATIONS |
| 14 | Visual benchmark | contact sheet; comparison with `--reference` | always `review`: a person judges it |

The verdict is `fail` if any step fails, else `pass-with-limitations` if any step is a limitation or review, else
`pass`. The report also carries the C1–C15 gate (`characterGate`) with the built body's C1, C4, C10 and the
appearance checks as C5.

## The characters and what they cover

| Run | Spec | Body | Appearance | Grips | Posture |
|---|---|---|---|---|---|
| e2e-01 | `e2e-01-standard` | 1.75 m, build 0.45, skeletal form 0.7, age 34, seed 301 | male_casualsuit02, shoes01, short02; young_caucasian_male, brown | flashlight aim, tablet read, equipment-case carry (one hand) | upright; seat 0.45 m, ceiling 2.4 m |
| e2e-01-field | `e2e-01-standard-field`, variant of e2e-01 | same body | the same, hair ponytail01 | flashlight aim | relaxed; badge and backpack |
| e2e-02 | `e2e-02-tall-heavy` | 1.93 m, build 0.85, frame 0.85, long arms, short legs, wide waist, age 47, seed 302 | female_sportsuit01 (base) + male_worksuit01 (outer), shoes02, short02; middleage_african_female, brownlight | supply-crate lift, portable-analyser operate, tablet present (two hands) | relaxed; seat 0.45 m, ceiling 2.2 m; tool belt and radio |
| e2e-03 | `e2e-03-senior-petite` | 1.53 m, build 0.3, skeletal form 0, small hands and feet, age 74, seed 303 | female_casualsuit01, shoes06, bob01; old_caucasian_female, blue | sample-vial inspect (precision), access-card show (lateral), trigger-scanner scan | stooped; ceiling 2.0 m; glasses and lanyard |

Coverage of §14, checked by `tests/character-e2e.test.ts`:

- standard proportions: e2e-01;
- substantially different proportions: e2e-02 and e2e-03 (0.40 m apart in stature);
- several clothing layers: e2e-02 (base and outer garment);
- integrated equipment: equipment slots on all four, sockets measured on each body (no equipment meshes exist);
- one-handed grips: e2e-01, e2e-03; two-handed grips: e2e-02;
- an age-related configuration: e2e-03 (74);
- several static postures: upright, relaxed and stooped habitual postures; stand, sit, reach and overhead in C10
  and the clothing checks; sit, stand and overhead rendered;
- a variant: e2e-01-field (hair declared as the variant change).

Every report carries the source spec, its version, seed and generator, the provider and Blender versions, the layer
fingerprints, the geometry measurements, topology and UV results, the gate, the asset sources with licence and
SHA-256 of each file read, the exchange results and the renders.

## Results (Part III, appearance 0.2.1, generator 1.3.0)

Verdict of every run: **fail**: no new character passes C10. The runs also found real defects in other steps (the
shoe layering, fixed and re-run; the ankle height, open; "Defects found" below). The numbers here are from the
re-runs with the fix. The pipeline
itself ran end to end every time: no stage crashed, every step produced its evidence, and the failures are measured
results, not errors.

| Step | e2e-01 | e2e-01-field | e2e-02 | e2e-03 |
|---|---|---|---|---|
| 1 spec | pass | pass | pass | pass |
| 2 generation | pass | pass (body identical to e2e-01) | pass | pass |
| 3 anatomy | **fail**: C10 18/24 | **fail**: C10 18/24 | **fail**: C10 20/24 | **fail**: C1 39/40, C4 12/13, C10 17/24 |
| 4 head, hands, feet | pass | pass | pass | pass |
| 5 hair, appearance | limitation | limitation | limitation | limitation |
| 6 clothing | pass: 15/15 | pass: 15/15 | limitation: 21/34 | limitation: 10/15 |
| 7 equipment | limitation | limitation | limitation | limitation |
| 8 grasp | limitation (3/3 plausible) | limitation (1/1) | limitation (3/3) | limitation (3/3) |
| 9 identity, variant | pass | pass (valid variant, no drift) | pass | pass |
| 10 posture | limitation | limitation | **fail**: reach above the run's ceiling | limitation |
| 11 readiness | limitation | limitation | limitation | limitation |
| 12 Blender | pass (27 views) | pass | pass | pass |
| 13 Three.js | limitation | limitation | limitation | limitation |
| 14 visual | review | review | review | review |
| gate (C1–C15) | C1, C4, C5 pass; C10 fail | C1, C4, C5 pass; C10 fail | C1, C4 pass; C5, C10 fail | C1, C2, C4, C5, C10 fail |
| wall time | 244 s | 247 s | 226 s | 228 s |

Wall times are with the body cached (a body takes 33–66 s more); about two thirds of each run is the 27 Cycles views.

### e2e-01: standard proportions, one-handed grips

- **Body** (geometry `7c753b7d041594c9`): C1 40/40 and C4 13/13 pass. C10 fails 6 of 24 checks, all small: new
  self-intersections a few above the unproportioned reference (stand 267 vs 265, sit 331 vs 325, reach 221 vs 220,
  overhead 219 vs 218) and 11 folded faces in sit (reference 9).
- **Head, hands, feet:** head 0.233 m high, eye height 1.640 m; hand 0.2015 m; foot 0.264 m; 9/9 regional checks.
- **Clothing:** casual suit and shoes01, 15/15 checks, in all six poses. Measured on `dressed.blend`, appearance
  0.1.0 had 12 trouser vertices inside shoes01 (up to 5.7 mm), and no check compared the two. The first 0.2.0 build
  still left one hem vertex 1.7 mm inside the shoe: the resolve took the shoe's lining, which faces the leg, as the
  surface to push out of. Fitting against the shoe with its faces turned away from the body fixed it (0 vertices
  inside).
- **Grips:** flashlight aim (cylindrical, right hand), tablet read (flat on the back face), equipment case carry
  (hook on the handle): all plausible for this hand.
- **Posture:** sits on 0.15–0.66 m seats (0.45 m: hip 0.534 m, knee 87°); raised hand 2.10 m, under the 2.4 m ceiling.
- **Readiness:** coarsest regions shoulder 1.69×, hip 1.98×, knee 2.05× the body's mean edge length; shoes01 has
  1660 flipped UV triangles; 1859 vertices had more than 4 influences before the GLB's limit.
- **Three.js:** geometry round trip within 0.009 mm; four-influence linear skinning against Blender's
  dual-quaternion pose p99 5.1 mm, max 13.5 mm.

### e2e-01-field: a variant of e2e-01

- **Variant:** valid; the only declared change is `head.hair.style` (`variantChanges: ["hair"]`); variant fingerprint
  `785f6e6bc4a0af22`.
- **No drift:** body geometry and head proxies are identical to the base (`7c753b7d041594c9`). The invalidation is
  conservative: a head-layer change lists the body as invalidated, and the rebuild shows the body unchanged.
- **Hair:** ponytail01 covers 73 % of the scalp (limit 60 %). In the top portraits, dark seams between the hair cards
  run across the top of the head, with a bright highlight beside them. 40 coincident vertices in the hair mesh.
- Everything else as e2e-01.

### e2e-02: tall, heavy, two layers, two-handed grips

- **Body** (`3d734cdebfe56823`): C1 40/40, C4 13/13. C10 fails 4 of 24 on edge stretch, not intersections: longest
  edge 1.21× the reference in P0, 1.24× in walk, 1.29× in sit (limit 1.15×); shortest edge in sit 0.75× (limit 0.85×).
  The long-arm and wide-waist variations stretch the coarse shoulder and hip regions.
- **Head, hands, feet:** eye height 1.810 m; hand 0.2405 m; foot 0.293 m.
- **Clothing:** sports suit (base) under work suit (outer), shoes02: 21/34. Every fitted-state check passes. Failing:
  skin through the sports suit in all five skinned poses (8.7–15.2 %), skin through the work suit (4.1–7.5 %), the
  sports suit through the work suit in sit (7.0 %), stand and walk (2.1 %, limit 2 %). The shoe stays under both
  trouser legs in all six poses.
- **Grips:** supply crate lift (both hands hooked on the bars), portable analyser operate (both handles), tablet
  present (edge pinch, both hands): all plausible.
- **Posture:** sits on 0.15–0.72 m seats; the raised hand reaches 2.38 m, so the arms-raised posture is refused under
  the run's 2.2 m ceiling. That is the check working: the ceiling was set to test it.
- **Readiness:** work suit knee region 1.82×; body shoulder 1.79×, hip 1.90×.
- **Three.js:** geometry within 0.012 mm; skinning p99 6.5 mm, max 17.4 mm against dual quaternion.

### e2e-03: 74 years, petite, precision grips

- **Body** (`202d1627535ecd4e`): three gates fail.
  - C1: the built ankle ratio is 0.0514, above the plausible 0.05. Planned 0.0423; the ankle was built 14 mm higher
    than planned (see "Defects found").
  - C4: two eye–skin intersections that the unproportioned fit does not have.
  - C10: 7 of 24, new self-intersections well above the reference (stand 368 vs 260, sit 396 vs 302, P0 1708 vs
    1574) and 16 folded faces overhead (reference 14).
- **Head, hands, feet:** eye height 1.430 m; hand 0.153 m; foot 0.219 m.
- **Hair:** bob01 covers 98 % of the scalp; 18 vertices clip the head in one pose (within 1 %). Its fringe covers the
  right eye. 225 coincident vertices.
- **Clothing:** female casual suit and shoes06, 10/15. Every fitted-state check passes; skin pokes through the shirt
  at 2.8–4.5 % in the five skinned poses. The jeans now lie over shoes06 in all six poses (0 %).
- **Grips:** sample vial inspect (precision), access card show (lateral pinch), trigger scanner scan (handle grip):
  plausible for the smallest hand of the set (0.153 m).
- **Posture:** stooped, eye height about 1.399 m (1.430 m upright); sits on 0.15–0.56 m; raised hand 1.79 m.
- **Readiness:** hip 2.17×, knee 1.96×; shoes06 UVs fully overlapping (1532 flipped triangles).
- **Three.js:** geometry within 0.009 mm; skinning p99 3.9 mm, max 10.7 mm.

### What the renders show

Sheet: [benchmark/e2e-characters.jpg](benchmark/e2e-characters.jpg). Six of the 27 views of each character: front,
portrait, left hand, feet, seated, wireframe. These are observations to help the owner's review. They are not a
verdict on C11 or C15.

- The shoes now sit under the trouser hems. In the first e2e-03 renders, the upper of shoes06 came through the jeans
  as light patches on both shins.
- short02 renders as a grey, shiny cap on e2e-01 and e2e-02, whatever hair colour the spec gives.
- e2e-02's build 0.85 reads broad rather than heavy under the work suit.
- e2e-03's fringe hides one eye. The ponytail of e2e-01-field shows dark seams between its cards on top of the head.
- The seated view has no seat: the figure sits on air.
- The hand view shows the fingers of a hand at rest going into the trouser leg (`contactInside`: reported, not
  judged).

## Part IV re-run (appearance 0.4.1, generator 1.4.0)

Run on 2026-12-07, Blender 5.0.1, 4 vCPU. The four Part III runs plus `e2e-01-helmet` (e2e-01 in the work suit with
the procedural helmet, the gold visor and a chest light). Bodies were rebuilt by generator 1.4.0 (ankle in the
solve, C4 eye contacts fixed); appearances by 0.4.1 (look-library presets, spec hair colour, P0 among the checked
poses, equipment, UVs on equipment).

| Step | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 |
|---|---|---|---|---|---|
| 1 spec | pass | pass | pass | pass | pass |
| 2 generation | pass | pass | pass | pass | pass |
| 3 anatomy | **fail**: C10 18/24 (C1 41/41, C4 13/13) | **fail**: C10 18/24 | **fail**: C10 18/24 | **fail**: C10 20/24 | **fail**: C10 18/24 (C1 41/41, C4 13/13) |
| 4 head, hands, feet | pass | pass | pass | pass | pass |
| 5 hair, appearance | limitation | limitation | limitation | limitation | limitation |
| 6 clothing | limitation: 16/17 | limitation: 16/17 | limitation: 11/17 | limitation: 23/39 | limitation: 11/17 |
| 7 equipment | limitation (none worn) | limitation: posed penetration of the belt radio | **pass**: helmet and chest light | limitation | limitation |
| 8 grasp | limitation: 3/3 plausible, drawn | limitation | limitation: 1/1 | limitation: 3/3 | limitation: 3/3 |
| 9 identity, variant | pass | pass | pass | pass | pass |
| 10 posture | limitation | limitation | limitation | **fail**: reach above the run's ceiling (intended) | limitation |
| 11 readiness | limitation | limitation (was an error on 0.4.0: equipment had no UVs) | limitation | limitation | limitation |
| 12 Blender | pass (27 views) | pass | pass | pass | pass |
| 13 Three.js | limitation | limitation | limitation | limitation | limitation |
| 14 visual | review | review | review | review | review |
| gate | C1, C4 pass; C5, C10 fail | same | same | same | same |
| wall time | 324 s | 307 s | 328 s | 323 s | 333 s |

**What changed against Part III.**

- **e2e-03's C1 and C4 now pass** (41/41, 13/13): the ankle and the eye contacts were fixed at their causes in
  generator 1.4.0, without changing a limit.
- **C10 still fails on every new body**, for the same reasons: a few new self-intersections over the reference
  (e2e-01: stand 271 vs 265, sit 335 vs 325) and edge stretch on e2e-02. Stage III (global stage 4) corrective shapes.
- **C5 now fails on every run.** P0 was added to the checked poses in Part IV. In P0 every garment fails its
  skin-through check: on e2e-01 the forearms come through the sleeve cuffs (6.3 % of the covered skin, limit 2 %),
  and the hands go into the trouser legs ([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md#fingers-inside-the-trouser-leg-p0)).
  e2e-02, e2e-03 and the helmet run (work suit on e2e-01) also fail the skinned poses, as in Part III. The limits were
  not changed and P0 was not taken out.
- **The helmet run's step 7 passes:** the shell clears head and hair by at least 12.0 mm, the visor is 20.6 mm in
  front of the face, and no equipment part penetrates in any pose.
- **The field variant's belt radio** goes up to 20.3 mm into the suit in overhead, reach and sit: a rigid part on a
  skinned surface (Stage III, skinned attachment).

**Selected character for the storyboard test: e2e-01.** It has the fewest clothing failures (only P0) and one
garment layer, and it is the base of the field, helmet and recolour variants. Its storyboard frames are in
[STORYBOARD_TEST.md](STORYBOARD_TEST.md). Its one visible defect there is the P0 hands in F01.

Sheets: [benchmark/e2e-characters-part4.jpg](benchmark/e2e-characters-part4.jpg) (the same six views as the Part III
sheet, five runs) and [benchmark/part4-before-after.jpg](benchmark/part4-before-after.jpg) (short02 and the seat).

## Part V re-run

Run on 2026-12-07, Blender 5.0.1, 4 vCPU, after the Part V code changes: the C9 gate wiring, the material-record
conversion in Three.js, and the storyboard's held objects. Four runs (e2e-01, e2e-01-field, e2e-02, e2e-03) went to
`output/_characters/e2e-p5/<id>`, each with `--reference` to its Part IV benchmark. e2e-01-helmet was not repeated:
it shares e2e-01's body, and none of the Part V changes touches equipment.

| | e2e-01 | e2e-01-field | e2e-02 | e2e-03 |
| --- | --- | --- | --- | --- |
| identity / appearance fingerprints | equal to Part IV | equal | equal | equal |
| body request and geometry hash | equal (reused) | equal (reused) | equal (reused) | equal (reused) |
| appearance fingerprint | equal (reused by request hash) | equal | equal | equal |
| steps 1–14 | same status as Part IV | same | same | same |
| gate | C1, C4 pass; C5, C10 fail; 11 open | same | same | same |
| visual benchmark | 27/27 shots unchanged | 27/27 | 27/27 | 27/27 |
| C9 evidence | 3 grips plausible, drawn | 1 grip | 3 grips | 3 grips |
| wall time | 255 s | 222 s | 216 s | 211 s |

**What changed against Part IV.**

- **Only the C9 evidence.** Part IV showed "no holds requested". It now lists the grips the run solved and their drawn
  contacts, for example "drawn tablet-read: Cycles and Three.js, silhouette IoU 0.9947 / 0.9976; contacts 5
  touching, 0 penetrating, 0 missing". C9 stays **not measured**: the holds are drawn with capsule hands, not
  measured on the built hand mesh.
- **Everything else is the same.** No step changed status. The fingerprints and hashes are equal, and all 108
  benchmark shots are identical to Part IV. The index recorded only `unchanged` events.
- **Why it was faster.** The bodies and appearances were reused by request hash, as the index intends. The
  from-scratch rebuild was shown in Part IV (see [Reproducibility](#reproducibility)).

**C5 in P0**, the one visible defect, has its root cause measured in [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md).

**Storyboard.** The storyboard test was run again with two new frames: F07, the tablet carried, and F08, the tablet
read, both on e2e-01's own hand. F01–F06 are pixel-identical to Part IV. The contacts and clearances are in
[STORYBOARD_TEST.md](STORYBOARD_TEST.md#part-v-object-interaction-f07-f08).

## D1 re-run (generator 1.5.0, appearance 0.5.0)

Run on 2026-12-07 after the owner approved decision D1: the P0 of generated characters now turns the upper arms out
6° ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied)).

- All five runs went to `output/_characters/e2e-d1/<id>`, each with `--reference` to its Part IV benchmark.
- Every body and appearance was rebuilt from scratch. The generator version is part of the request hash, so nothing
  was reused.
- e2e-03 now wears `short02` instead of `bob01` (decision D6: the fringe over the eye).

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 |
| --- | --- | --- | --- | --- | --- |
| identity fingerprint | equal | equal | equal | equal | equal |
| body request / geometry hash | new (1.5.0) | new | new | new | new |
| step 6 (clothing layers) | **limitation → pass**, 17/17 | **limitation → pass** | limitation, 11/17 | limitation, 24/39 (was 23) | limitation, 11/17 |
| C5 | **fail → pass** | **fail → pass** | fail | fail | fail |
| C10 | fail, unchanged | unchanged | unchanged | unchanged | fail; P0 self-intersections 1 706 → 666 |
| other steps | unchanged | unchanged | unchanged | unchanged | unchanged |
| gate | 3 pass, 1 fail (C10), 11 open | same | 2 pass, 2 fail, 11 open | same | same |
| benchmark (step 12) | 27 Cycles views, pass | pass | pass | pass | pass |
| wall time | 313 s | 290 s | 250 s | 280 s | 295 s |

- **C5 on e2e-01-helmet, e2e-02 and e2e-03** fails on skin of the upper arm through the sleeve in every pose, P0
  included. D1 does not address it: that is S3-2.
- **Storyboard** (`output/storyboard-d1`, repeat of Part V):
  - Only F01 and F05, the two P0 frames, changed. F02–F04 and F06–F08 are pixel-identical.
  - In F01 the hands now hang clear of the thighs in both renderers. Before, the fingers were inside the trouser legs.
    The frames were looked at.

## Defects found

| Defect | Where | Status |
|---|---|---|
| Shoes were fitted after the garments and against the feet only. Trouser legs and shoes were never fitted against each other or checked against each other; the shoe upper came through the jeans | e2e-03 render; 12 unchecked overlaps on e2e-01 | **fixed** in appearance 0.2.0 (`tests/appearance.test.ts`): trouser legs now lie over the shoes in every pose of all four runs |
| The ankle joint is built −2.3 to +14 mm from its planned height; nothing compares the two | e2e-03 fails C1 plausibility | **fixed** in generator 1.4.0 (Part IV): the ankle is in the proportioning solve and `ankleHeight` is a C1 check; e2e-03 C1 41/41 |
| Eye–skin intersections at age 74 with a small head | e2e-03 C4 | **fixed** in generator 1.4.0 at the cause (negative MakeHuman weights, float32 rounding); the limit unchanged; e2e-03 C4 13/13 |
| C10 fails on every new body | all four | open: Stage III corrective shapes, as for the Part II bodies |
| The gate showed C9 "no holds requested" although every run solves grips | all Part IV reports | **fixed** in Part V: the gate takes the grasp engine's grips (`tests/character-system.test.ts`); C9 stays not measured |
| In P0 (arms straight down) the hands go into loose trouser legs and the forearms through the sleeve cuffs | all five Part IV runs; visible on e2e-01 and in storyboard F01 | open. Part V: root cause is the P0 definition (the hand is inside the thigh); a 6° correction is verified but awaits decision D1 ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)) |
| Equipment parts had no UV layer; the readiness step reported an error | e2e-01-field on appearance 0.4.0 | **fixed** in appearance 0.4.1 (box-projected UVs, tested) |
| The chest-badge and back-pack sockets were at elbow height | Part III sockets, seen on the field variant | **fixed** in Part IV (spine01 and spine02, tested) |
| The spec's hair colour is not applied | e2e-01, e2e-02 | **fixed** in appearance 0.3.0 (Part IV): the spec's colour recolours the run's hair item and the brows. e2e-02's spec sets no colour |
| An explicit `FAE_BLENDER` that does not exist fell back silently to the pinned Blender | controlled failure | **fixed**, tested |
| C5 and C10 showed `not-measured` in the gate although both were measured | first e2e reports | **fixed**: the gate takes the generated C10 and the appearance checks, tested |

## Controlled failures

```bash
npx tsx src/cli/character.ts e2e-failures config/characters/e2e/e2e-01-standard.json
```

All nine stop before any Blender work with an error that names the cause. The table with the exact messages is in
[DETERMINISM_AND_RECOVERY.md](DETERMINISM_AND_RECOVERY.md#controlled-failures). Cases: an invalid stature, a missing
seed, an unknown provider, a missing Blender, missing garment assets, two pairs of shoes, two garments on one layer,
an item outside the catalogue, and an object too large for the hand.

## Reproducibility

- **Body:** the reruns reused each body by request hash; the geometry hashes match the first runs.
- **Appearance:** e2e-01's appearance (0.2.1) was built twice from scratch, by the run and by
  `character.ts dress … --force`; both builds have fingerprint `57117d92a30967ea`. The same held for 0.2.0
  (`c0e37d2f4bc6e4d7`, twice) and for the first build (`80119b1fe1150324`, three times).
- **Renders:** e2e-01 run again with `--reference` to the first run: 27 of 27 shots unchanged
  (`output/_characters/e2e/e2e-01-repeat`).
- **Variant:** the variant's body is bit-identical to its base's.
- **Part IV (0.4.1):** e2e-01 run again with `--reference=output/_characters/e2e/e2e-01/benchmark` (the benchmark
  directory of the first run): 27 of 27 shots unchanged, the same appearance record reused by request hash
  (`e2e-01@e5c476056eed6648`). The storyboard test repeats with identical pixels in all six frames
  ([STORYBOARD_TEST.md](STORYBOARD_TEST.md)). The recolour build of the same body reproduces the geometry layer
  (`b1781cc2375226ff`) ([CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md)).

Not covered: reproducibility on another machine or another Blender build.
