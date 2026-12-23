# Stage III Part II — regression report

Stage III Part II is work inside global stage 4.

Every internal Stage 2 (global stage 3) regression assigned to Part II (C5 skin through cloth, inner layer through
outer, equipment, P02, P10), with the value as handed over, the value after Part II, the unchanged threshold, the test
and the evidence. The implementation is described in [PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md);
the acceptance criteria are in [PART2_ACCEPTANCE_CHECKLIST.md](PART2_ACCEPTANCE_CHECKLIST.md).

> **Since engine 0.3.0 (Stage III Part VI).** The tables below are the record of Part II (engine 0.2.0, commit
> `f9dfa6f`): the values, the test names and the statuses are those of that commit, and so are the JSON files its keys GR,
> GB and FT stand for. The files now hold the measurement of engine 0.3.0. The C5 definition and every limit are unchanged.
> Two garment checks are not what they were: G12 was a report without a gate (`contactInside`, experimental) and now fails
> on any crossing of skin and cloth (`skinCrossing`); G08 counts those crossings beside its three counts of Part II
> ([PHYSICAL_QC.md](PHYSICAL_QC.md)).
>
> | row | case | Part II | engine 0.3.0 | test now |
> | --- | --- | --- | --- | --- |
> | 1, 2 | failing C5 gate checks after the fit (91 checks) | 2 | **0** | 'C5 gate checks failing: 27 as handed over, none after the fit' |
> | 4 | cuff, e2e-01 and e2e-01-field | not fixed, measured with `contactInside` | **pass**: no skin triangle crosses the cuff in any pose (`skinCrossing`, G12) | 'no open skin crosses a garment in any pose, …' |
> | 6 | collar, e2e-02 | pass, no test of its own | pass; no neck vertex through either suit in any pose | 'collar of e2e-02: …' |
> | 7 | collar, e2e-03 `reach` | 2.25 % **FAIL** | 0.56 % (1 of 178, 5.14 mm) **pass** | 'collar of e2e-03 in `reach`: …' |
> | 8 | inner layer through outer, e2e-02 `sit` | 2.07 % **FAIL** | 0.83 % (14 of 1691, 33.54 mm) **pass** | 'inner layer through outer on e2e-02: …' |
> | 20 | e2e-02 `bind`, inner layer | rose 0 → 0.12 % | 0 → 0 % | 'no check is higher after the fit …' |
> | 36 | e2e-03 `bind`, skin through cloth | rose 0 → 0.56 % | 0 → 0 % | the same |
> | 45 | benchmark g4, a hip box in `sit` | G10, G11 **FAIL** | **pass**, lifted 2.15 mm | `cases[g4-combined].qc.failed` in the JSON is empty |
> | 46–52 | feet | — | the same values: the state hashes are those of Part II | as below |
>
> `contactInside` over all poses: 275 vertices as exported → 185 (193 in Part II). G08 reports where it rises (18 of 35
> poses, experimental, 23 in Part II). It is no longer the measure behind G12: Part II's open question whether that skin is
> cut is answered by `skinCrossing` (1363 pairs as exported, 0 after). No C5 check is higher than in Part II. How the fit
> changed: [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md).

**Summary** (Part II).

- Failing C5 gate checks on the five generated e2e characters: **27 as exported → 2 after the garment fit.**
- **Two still FAIL:** the e2e-03 `reach` collar (2.25 % against 2 %) and the e2e-02 `sit` inner layer through outer
  (2.07 % against 2 %). C5 remains an internal Stage 2 technical failure.
- The wrist device of e2e-01-field in `present` (1 vertex, 3.15 mm into the suit) is clear after the fit. The belt
  radio is clear in all seven poses, before and after.
- With foot anchors, P02 (failed on three bodies) and P10 (failed on one) pass on all four bodies.
- No threshold was changed. C10 is unchanged (not a Part II gate).
- All of this is measured in the opt-in physics engine: the garment rows with the garment engine in validation mode,
  the feet rows with the foot anchors. No renderer draws the fitted garments yet: in a render this is NOT VERIFIED
  (Part VI).

## How it was measured

| item | value | source |
| --- | --- | --- |
| C5 definition | covered visible skin vertex whose signed distance to the nearest garment face exceeds 2 mm (sign from that face's normal); inner layer: a covered inner-garment vertex outside the outer garment by more than 2 mm | `src/engines/physics/garment/measure.ts` (the internal Stage 2 definition, reimplemented unchanged) |
| C5 gate | at most 2 % of the covered vertices, per item and per pose | `thresholds.c5Fraction` 0.02 in [garment-regressions.json](benchmarks/garment-regressions.json) |
| cloth–body penetration (G03, P13) | 2 mm | `thresholds.clothPenetrationM` 0.002 |
| P02 / P10 | resting penetration ≤ 5 mm / planted slide ≤ 10 mm | `thresholds` in [feet.json](benchmarks/feet.json): `restingPenetrationM` 0.005, `footSlideM` 0.01 |
| engine | physics 0.2.0, Rapier `@dimforge/rapier3d-deterministic-compat` 0.21.0 | `engine`, `environment.solver` |
| machine | node v22.23.5, linux-x64, 4 CPUs | `environment` |
| garment run | validation mode, each pose solved twice (`--repeat`), no cache (`--no-cache`) | `npm run physics -- garment …` |
| characters and poses | e2e-01, e2e-01-field, e2e-01-helmet, e2e-02, e2e-03; bind, stand, walk, sit, reach, overhead, present | `runs[].character`, `runs[].poses[].pose` |

- **As exported** is the internal Stage 2 measurement on the skinned positions of the Blender export
  (`src/engines/physics/blender/export_dressed.py`). **After** is the same measurement on the fitted positions.
- The body surface of the fit computes signs from angle-weighted pseudo-normals. That sign is **not** used to judge
  C5. No new C5 measure was introduced.
- The test `tests/physics-garment-regressions.test.ts` › 'were measured with this engine version and the unchanged
  internal Stage 2 limits' asserts the 0.02 limit on every check and that `clothPenetrationM` equals the Part I P13
  threshold.

## Keys used in the table

**Evidence.**

| key | file | path |
| --- | --- | --- |
| GR | [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json) | `runs[<character>].poses[<pose>]`: `.c5.before` / `.c5.after` (checks), `.contact.before` / `.contact.after` (vertex counts and depth), `.contact.equipmentBefore` / `.equipmentAfter`, `.seats`, `.qc` |
| GB | [benchmarks/garment.json](benchmarks/garment.json) | `cases[<id>]` |
| FT | [benchmarks/feet.json](benchmarks/feet.json) | `cases[<id>].runs[original \| anchored]` |

`runs` and `cases` are arrays; `<character>` is the `character` field (for example `e2e-02-de77c96eab3e0e46`).

**Tests.** File `tests/physics-garment-regressions.test.ts` unless another file is named.

| key | test |
| --- | --- |
| T1 | 'C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing' |
| T2 | 'no check that passed as handed over fails after the fit; the two that rose stay far inside the limit' |
| T3 | 'remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails' |
| T4 | 'remaining failure 2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails' |
| T5 | 'inner layer through outer on e2e-02: over the limit in stand, sit and present as handed over, in sit after' |
| T6 | 'hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after' |
| T7 | 'wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after' |
| T8 | 'belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat' |
| T9 | 'cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not claimed fixed' |
| T10 | 'P02 failed on three bodies and P10 on one as handed over; with anchors no P check fails on any' |
| T11 | `tests/physics-feet.test.ts` › 'P02: e2e-01-standard sinks past 5 mm as handed over, and stays above ground when anchored' |
| T12 | `tests/physics-feet.test.ts` › 'P10: e2e-03-senior-petite creeps past 10 mm as handed over, and holds when anchored' |
| T13 | `tests/physics-feet.test.ts` › 'a foot the animation lifts is let go, follows its track and is anchored again where it lands' |
| R1 | re-run on the export, e2e-01-field: 'wrist device in `present` and belt radio in every pose, same state as the committed measurement' |
| R2 | re-run on the export, e2e-03: 'stand passes C5 after the fit; reach still fails at the collar with the committed value' |
| R3 | re-run on the export, e2e-02: 'two layers: the inner layer is under the outer one in six poses; sit still fails with the committed value' |

- T1–T10 read the committed JSON. They prove what was measured, not that it is still so.
- R1–R3 run the engine again on the real exports and compare with the committed state hashes. They need
  `output/_physics/dressed/*.json` (Blender and the generated characters) and are **SKIPPED** without them, for
  example in CI. A skipped test is not a pass. In the documentation check, in a container where the exports exist,
  `npx vitest run tests/physics-garment-regressions.test.ts` ran R1–R3 with the file's other 13 tests: 16 passed,
  none skipped. With the `contactInside` test added later the file has 17; a later run there: 17 passed, none
  skipped.
- T11–T13 re-simulate committed fixtures (`tests/fixtures/physics/`) or a synthetic world and need no Blender.

## Regression table

Status: the status after Part II. `pass` / `FAIL` inside the value cells is the status of that value. Percentages are
of the covered vertices of the item in that pose ("12 of 145" = 12 vertices over the limit of 145 covered).

| # | case | original value | new value | threshold | test | status | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **C5 — all checks** | | | | | | | |
| 1 | failing C5 gate checks, five characters × seven poses (91 checks) | 27 failing (internal Stage 2: C5 passes on 2 of 5 runs, e2e-01 and e2e-01-field) | 2 failing | 2 % per item per pose | T1, T2 | **FAIL** (2 checks) | GR `c5` |
| 2 | per character | e2e-01 0, e2e-01-field 0, e2e-01-helmet 6, e2e-02 15, e2e-03 6 | 0, 0, 0, 1, 1 | 2 % | T1 | e2e-02 and e2e-03 **FAIL** | GR `c5` |
| **C5 — the internal Stage 2 handover cases** | | | | | | | |
| 3 | upper-arm and shoulder pokes (internal Stage 2: 4–12 vertices, up to 21.0 mm) | e2e-02 `stand` `male_worksuit01.stand.pokeThrough`: 8.28 % (12 of 145, 20.95 mm; 7 at `upperarm02.L`, 5 at `upperarm02.R`) FAIL | 0.69 % (1 of 145, 11.30 mm) pass | 2 % | T1 | pass | GR `e2e-02` / `stand` |
| 4 | cuff, e2e-01 and e2e-01-field (internal Stage 2: 15 vertices at wrist and cuff; C5 passes there) | e2e-01 `present`, hand skin inside the cuff (`contactInside`, report-only): 10 vertices, 39.24 mm; C5 `male_casualsuit02.present.pokeThrough` 0 % pass | `contactInside` 11 vertices, 39.34 mm (e2e-01-field: 10 → 14 vertices); C5 0 % pass | none for `contactInside` (not a gate); C5 2 % | T9 | **not fixed**: the fit does not move skin; G08 and G12 experimental | GR `e2e-01` / `present` `.contact.*.male_casualsuit02.contactInside` |
| 5 | hip, e2e-03 `stand` (internal Stage 2: 134 vertices in the visual quality report; 149–168 up to 9.1 mm in STAGE3_DEPENDENCIES) | hand skin inside the garment at the hip (`contactInside`): 149 vertices, 8.68 mm; C5 `female_casualsuit01.stand.pokeThrough` 4.49 % (8 of 178, 5.81 mm) FAIL | `contactInside` 1 vertex, 3.28 mm (G12 experimental, no limit); C5 1.12 % (2 of 178, 3.17 mm) pass | C5 2 % | T6, R2 | pass (C5) | GR `e2e-03` / `stand` |
| 6 | collar, e2e-02 (internal Stage 2: collar poke at `neck01`) | `female_sportsuit01.<pose>.pokeThrough` FAIL in all six non-bind poses (3.63–5.65 mm), with 1–2 vertices at `neck01` in each | 0 % in every pose; `male_worksuit01.overhead.pokeThrough` 1.38 % (2 of 145, both at `neck01`, 10.13 mm) pass | 2 % | T1 (item-level; no assertion on `neck01` alone) | pass | GR `e2e-02` |
| 7 | collar, e2e-03 `reach` | `female_casualsuit01.reach.pokeThrough` 2.81 % (5 of 178, 5.81 mm) FAIL | 2.25 % (4 of 178, 2.89 mm; 3 of the 4 at `neck01`) **FAIL** | 2 % | T3, R2 | **FAIL** (G05) | GR `e2e-03` / `reach` |
| 8 | inner layer through outer, e2e-02 `sit` (internal Stage 2: 124 vertices, 36.8 mm) | `female_sportsuit01.under.male_worksuit01.sit` 6.92 % (117 of 1691, 36.80 mm) FAIL | 2.07 % (35 of 1691, 35.04 mm) **FAIL** | 2 % | T4, T5, R3 | **FAIL** (G06) | GR `e2e-02` / `sit` |
| 9 | inner layer through outer, e2e-02 `stand` (internal Stage 2: 39 vertices at the armpit) | 2.42 % (41 of 1691, 30.65 mm) FAIL | 0.41 % (7 of 1691, 30.76 mm) pass | 2 % | T5, R3 | pass | GR `e2e-02` / `stand` |
| **C5 — every other check that failed or changed** | | | | | | | |
| 10 | e2e-01 `reach` `male_casualsuit02.reach.pokeThrough` | 0.26 % (1 of 380, 2.62 mm) pass | 0 % pass | 2 % | T2 | pass | GR |
| 11 | e2e-01 `overhead` `male_casualsuit02.overhead.pokeThrough` | 0.26 % (1 of 380, 4.59 mm) pass | 0 % pass | 2 % | T2 | pass | GR |
| 12 | e2e-01-field `reach` `male_casualsuit02.reach.pokeThrough` | 0.26 % (1 of 380, 2.62 mm) pass | 0 % pass | 2 % | T2 | pass | GR |
| 13 | e2e-01-field `overhead` `male_casualsuit02.overhead.pokeThrough` | 0.26 % (1 of 380, 4.59 mm) pass | 0 % pass | 2 % | T2 | pass | GR |
| 14 | e2e-01-helmet `stand` `male_worksuit01.stand.pokeThrough` | 7.95 % (12 of 151, 13.59 mm) FAIL | 1.32 % (2 of 151, 18.21 mm) pass | 2 % | T1 | pass | GR |
| 15 | e2e-01-helmet `walk` `male_worksuit01.walk.pokeThrough` | 6.62 % (10 of 151, 18.18 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 16 | e2e-01-helmet `sit` `male_worksuit01.sit.pokeThrough` | 7.95 % (12 of 151, 13.60 mm) FAIL | 1.32 % (2 of 151, 18.21 mm) pass | 2 % | T1 | pass | GR |
| 17 | e2e-01-helmet `reach` `male_worksuit01.reach.pokeThrough` | 4.64 % (7 of 151, 13.60 mm) FAIL | 0.66 % (1 of 151, 18.21 mm) pass | 2 % | T1 | pass | GR |
| 18 | e2e-01-helmet `overhead` `male_worksuit01.overhead.pokeThrough` | 4.64 % (7 of 151, 13.60 mm) FAIL | 0.66 % (1 of 151, 18.21 mm) pass | 2 % | T1 | pass | GR |
| 19 | e2e-01-helmet `present` `male_worksuit01.present.pokeThrough` | 5.30 % (8 of 151, 10.45 mm) FAIL | 1.32 % (2 of 151, 17.07 mm) pass | 2 % | T1 | pass | GR |
| 20 | e2e-02 `bind` `female_sportsuit01.under.male_worksuit01.bind` | 0 % pass | 0.12 % (2 of 1691, 5.66 mm) pass — **rose** | 2 % | T2 | pass | GR |
| 21 | e2e-02 `stand` `female_sportsuit01.stand.pokeThrough` | 15.22 % (7 of 46, 5.65 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 22 | e2e-02 `walk` `female_sportsuit01.walk.pokeThrough` | 13.04 % (6 of 46, 5.55 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 23 | e2e-02 `walk` `male_worksuit01.walk.pokeThrough` | 6.21 % (9 of 145, 17.97 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 24 | e2e-02 `walk` `female_sportsuit01.under.male_worksuit01.walk` | 1.95 % (33 of 1691, 34.48 mm) pass | 0.35 % (6 of 1691, 34.40 mm) pass | 2 % | T2, T5 | pass | GR |
| 25 | e2e-02 `sit` `female_sportsuit01.sit.pokeThrough` | 15.22 % (7 of 46, 5.65 mm) FAIL | 0 % pass | 2 % | T1, T4 | pass | GR |
| 26 | e2e-02 `sit` `male_worksuit01.sit.pokeThrough` | 8.28 % (12 of 145, 20.95 mm) FAIL | 0.69 % (1 of 145, 11.35 mm) pass | 2 % | T1 | pass | GR |
| 27 | e2e-02 `reach` `female_sportsuit01.reach.pokeThrough` | 8.70 % (4 of 46, 4.44 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 28 | e2e-02 `reach` `male_worksuit01.reach.pokeThrough` | 4.83 % (7 of 145, 20.95 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 29 | e2e-02 `reach` `female_sportsuit01.under.male_worksuit01.reach` | 1.06 % (18 of 1691, 17.73 mm) pass | 0.41 % (7 of 1691, 14.62 mm) pass | 2 % | T2, T5 | pass | GR |
| 30 | e2e-02 `overhead` `female_sportsuit01.overhead.pokeThrough` | 8.70 % (4 of 46, 4.44 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 31 | e2e-02 `overhead` `male_worksuit01.overhead.pokeThrough` | 5.52 % (8 of 145, 20.95 mm) FAIL | 1.38 % (2 of 145, 10.13 mm) pass | 2 % | T1 | pass | GR |
| 32 | e2e-02 `overhead` `female_sportsuit01.under.male_worksuit01.overhead` | 1.30 % (22 of 1691, 17.73 mm) pass | 0.18 % (3 of 1691, 14.62 mm) pass | 2 % | T2, T5 | pass | GR |
| 33 | e2e-02 `present` `female_sportsuit01.present.pokeThrough` | 6.52 % (3 of 46, 3.63 mm) FAIL | 0 % pass | 2 % | T1 | pass | GR |
| 34 | e2e-02 `present` `male_worksuit01.present.pokeThrough` | 6.90 % (10 of 145, 18.11 mm) FAIL | 0.69 % (1 of 145, 7.91 mm) pass | 2 % | T1 | pass | GR |
| 35 | e2e-02 `present` `female_sportsuit01.under.male_worksuit01.present` | 2.01 % (34 of 1691, 18.34 mm) FAIL | 0.77 % (13 of 1691, 19.21 mm) pass | 2 % | T1, T5 | pass | GR |
| 36 | e2e-03 `bind` `female_casualsuit01.bind.pokeThrough` | 0 % pass | 0.56 % (1 of 178, 2.81 mm) pass — **rose** | 2 % | T2 | pass | GR |
| 37 | e2e-03 `walk` `female_casualsuit01.walk.pokeThrough` | 5.62 % (10 of 178, 5.62 mm) FAIL | 1.12 % (2 of 178, 4.62 mm) pass | 2 % | T1 | pass | GR |
| 38 | e2e-03 `sit` `female_casualsuit01.sit.pokeThrough` | 4.49 % (8 of 178, 5.81 mm) FAIL | 1.12 % (2 of 178, 3.16 mm) pass | 2 % | T1 | pass | GR |
| 39 | e2e-03 `overhead` `female_casualsuit01.overhead.pokeThrough` | 2.25 % (4 of 178, 5.81 mm) FAIL | 0.56 % (1 of 178, 2.39 mm) pass | 2 % | T1 | pass | GR |
| 40 | e2e-03 `present` `female_casualsuit01.present.pokeThrough` | 3.93 % (7 of 178, 5.05 mm) FAIL | 1.12 % (2 of 178, 3.05 mm) pass | 2 % | T1 | pass | GR |
| **Equipment** | | | | | | | |
| 41 | wrist device, e2e-01-field `present` (internal Stage 2: 3.1 mm into the suit) | 1 vertex of the wrist device inside `male_casualsuit02`, 3.15 mm | none | penetration ≤ 2 mm (`validation.penetrationToleranceM` 0.002, G10) | T7, R1 | pass (G10, G11) | GR `e2e-01-field` / `present` `.contact.equipmentBefore` / `equipmentAfter` `wrist-device` |
| 42 | belt radio (`hip.L`), e2e-01-field, seven poses (internal Stage 2: clear in all 7 after the socket fix) | clear in 7 of 7 | clear in 7 of 7; `seats[radio].liftM` 0 in every pose | ≤ 2 mm | T8, R1 | pass | GR `e2e-01-field` `equipmentBefore` / `equipmentAfter` `radio`, `seats` |
| 43 | backpack (`back`) and badge (`chest`), e2e-01-field, seven poses | clear in 7 of 7 | clear in 7 of 7 | ≤ 2 mm | — (JSON only) | pass | GR `e2e-01-field` |
| 44 | chest light, e2e-01-helmet, seven poses | clear in 7 of 7 | clear in 7 of 7 | ≤ 2 mm | — (JSON only) | pass | GR `e2e-01-helmet` |
| 45 | benchmark g4: a part on the outer layer at the hip of e2e-02 (not an internal Stage 2 case) | — | `sit`: G10 and G11 **FAIL** (the thigh folds into the hip box) | ≤ 2 mm; lift within `maxLiftM` | — (benchmark) | **FAIL** in `sit` | GB `cases[g4-combined].qc.failed` |
| **Feet (Part I handover)** | | | | | | | |
| 46 | P02, e2e-01-standard | resting 5.16 mm (peak 7.48 mm) FAIL | resting 0.16 mm (peak 3 mm) pass | resting ≤ 5 mm | T10, T11 | pass | FT `e2e-01-standard` `P02` |
| 47 | P02, e2e-01-standard-field (same body) | 5.16 mm (peak 7.48 mm) FAIL | 0.16 mm (peak 3 mm) pass | ≤ 5 mm | T10 (no fixture) | pass | FT `e2e-01-standard-field` |
| 48 | P02, e2e-02-tall-heavy | 5.16 mm (peak 7.01 mm) FAIL | 0.12 mm (peak 2.97 mm) pass | ≤ 5 mm | T10 (no fixture) | pass | FT `e2e-02-tall-heavy` |
| 49 | P02, e2e-03-senior-petite | 4.52 mm (peak 7.85 mm) pass | 0.19 mm (peak 3.13 mm) pass | ≤ 5 mm | T10 | pass | FT `e2e-03-senior-petite` |
| 50 | P10, e2e-03-senior-petite (Part I: 2–3 mm/s drift) | max planted slide 12.5 mm; left foot `driftRateMS` 0.00309 m/s (3.09 mm/s) FAIL | 1.1 mm; drift rate below 0.01 mm/s pass | planted slide ≤ 10 mm | T10, T12 | pass | FT `e2e-03-senior-petite` `P10`, `feet[]` |
| 51 | P10, e2e-01-standard, e2e-01-standard-field, e2e-02-tall-heavy | 8.7 mm, 8.7 mm, 7.6 mm pass | 1 mm, 1 mm, 0.9 mm pass | ≤ 10 mm | T10 | pass | FT `P10` |
| 52 | foot release: a step (synthetic, not an internal Stage 2 case) | — | F01, F02 (0.57 mm), F03 (0.14 mm from the track) pass; P02, P04 pass; P10 300 mm FAIL with and without anchors | F01 ≤ 5 mm, F02 ≤ 10 mm, F03 ≤ 10 mm from the track | T13 | pass (F01–F03); P10 FAIL (see below) | FT `cases[foot-step].checksAnchored`, `runs[]` |

Rows 3, 5, 7, 8, 9 and 10–40 are the 36 C5 checks that failed before or after or whose value changed (row 6
summarises checks that also have rows of their own). The other 55 of the 91 checks are 0 % before and after.

## The two remaining C5 failures

Both are stated as failures. Neither threshold was changed.

1. **e2e-03 `reach`, collar** (`female_casualsuit01.reach.pokeThrough`): 2.81 % → 2.25 % against 2 %. **FAIL**, G05
   fails in that pose. Cause given by the implementation: the fit moves each garment particle only along the normal of
   its own skin frame. A collar particle framed on the shoulder cannot move sideways away from the neck. Waits for: a
   formulation with tangential motion; no Part schedules one yet.
2. **e2e-02 `sit`, inner layer through outer** (`female_sportsuit01.under.male_worksuit01.sit`): 6.92 % → 2.07 %
   against 2 %. **FAIL**, G06 fails in that pose. Cause given by the implementation: the thigh folded against the
   trunk leaves less room than the thicknesses of the two layers (a confined zone, reported by G04: 17 particles, 1
   where the two body parts overlap; GR `e2e-02` / `sit` `.qc` G04). The deepest inner vertex barely moves (36.80 →
   35.04 mm). Waits for: body-side room; G04 (`src/engines/physics/garment/qc.ts`) names the deformation correctives
   of Part III. That correctives resolve this case is NOT VERIFIED.

## What else the table shows

- **Two checks rose**, both in the bind pose and far inside the limit: rows 20 and 36. No check that passed as
  exported fails after the fit (G07 passes in all 35 poses). Test T2 asserts exactly these two.
- **Fewer vertices, not always shallower.** In seven checks that pass after the fit, the deepest remaining vertex is
  deeper than the deepest before: e2e-01-helmet rows 14 and 16–19 (up to 18.21 mm), e2e-02 layer rows 9 (30.65 →
  30.76 mm) and 35 (18.34 → 19.21 mm). C5 judges the fraction of vertices, and these checks pass it. The vertices
  that remain are still intersections.
- **Internal Stage 2 counts are not all reproduced exactly.** The e2e-02 `sit` layer case is 117 vertices here and 124
  in internal Stage 2 (36.80 mm against 36.8 mm). The e2e-02 `stand` armpit case is 41 here and 39 in internal Stage 2.
  The cuff case is 10 vertices here (e2e-01 `present`) and 15 in internal Stage 2. The sources of this report do not
  record the reason for the differences. The hip case (149 vertices) matches the lower end of the internal Stage 2 range
  149–168.
- **The collar of e2e-02** has no test of its own. It is covered by the item-level C5 check of each pose (T1 asserts
  that only the two failures above remain).

## Garment QC over the 35 poses

Counted from GR `runs[].poses[].qc`. Statuses: pass, fail, not-measured, not-applicable, experimental; only pass is a
pass.

| check | pass | fail | experimental | not applicable |
| --- | --- | --- | --- | --- |
| G01 numerical validity | 35 | 0 | 0 | 0 |
| G02 converged and settled | 35 | 0 | 0 | 0 |
| G03 cloth–body penetration ≤ 2 mm | 35 | 0 | 0 | 0 |
| G04 cloth between body parts with no room | 22 | 0 | 13 | 0 |
| G05 skin through cloth (C5) | 34 | 1 (e2e-03 `reach`) | 0 | 0 |
| G06 inner layer through outer (C5) | 34 | 1 (e2e-02 `sit`) | 0 | 0 |
| G07 no C5 check made worse | 35 | 0 | 0 | 0 |
| G08 vertex counts not increased | 12 | 0 | 23 | 0 |
| G09 edge strain against the skinned garment | 0 | 0 | 35 | 0 |
| G10 equipment penetration ≤ 2 mm | 14 | 0 | 0 | 21 |
| G11 equipment lift within its limit | 14 | 0 | 0 | 21 |
| G12 uncovered skin inside a garment | 0 | 0 | 35 | 0 |
| G13 repeatable (same state hash twice) | 35 | 0 | 0 | 0 |

No check is `not-measured` (test 'every pose converged and solved twice to the same state (G13); nothing was
skipped'). G08 is experimental in 23 poses because a vertex count rose inside its gate. Most of those rises are "skin
inside" (`contactInside`) counts, the same counts G12 reports; the fit does not move skin.

## Uncovered skin inside a garment (`contactInside`)

`contactInside` is the internal Stage 2 report-only measure behind G12: visible skin that a garment does not cover but
that lies inside it, deeper than 2 mm and less than 4 cm. It is not a gate in internal Stage 2 and not one here. Summed
over the seven poses (vertex counts, committed JSON; test 'uncovered skin inside a garment (contactInside, report-only)
falls on e2e-03 and rises on three garments'):

| character | garment | as exported | after the fit | poses that rose / fell |
| --- | --- | --- | --- | --- |
| e2e-03 | `female_casualsuit01` | 167 | 9 | 0 / 7 |
| e2e-01 | `male_casualsuit02` | 33 | 37 | 4 / 0 |
| e2e-01-field | `male_casualsuit02` | 33 | 40 | 4 / 0 |
| e2e-01-helmet | `male_worksuit01` | 16 | 41 | 7 / 0 |
| e2e-02 | `male_worksuit01` | 24 | 63 | 6 / 0 |
| e2e-02 | `female_sportsuit01` | 2 | 3 | 1 / 1 |

All 35 poses: 275 → 193 vertices. The fall comes from e2e-03 (167 → 9), most of it the hip case (149 → 1 in
`stand`); without e2e-03 the sum rises from 108 to 184. On `male_worksuit01` most of the rise is at the upper arms
(`upperarm02`: net +55 of +64 over e2e-01-helmet and e2e-02; the rest at `neck01` +4 and `spine01` +5; for example
e2e-02 `stand` 2 → 11: neck 2 → 3, upper arms 0 → 8). On `male_casualsuit02` it is one more vertex at `spine01` in
`stand`, `walk`, `sit` and `present` on both characters, and on e2e-01-field `present` also wrist.L 3 → 6. On e2e-02
`female_sportsuit01`: `bind` 0 → 2 at `neck01`, `reach` 2 → 1. The deepest vertex after the fit is 14.48–25.80 mm
on `male_worksuit01` (14.51–22.39 mm as exported) and 39.34 mm on `male_casualsuit02` (39.24–39.25 mm as exported).
Per pose it changes by at most 0.7 mm on these two garments, except `overhead` (e2e-02 22.39 → 25.80 mm,
e2e-01-helmet 20.50 → 22.23 mm) and e2e-01-helmet `bind` (none → 17.19 mm).

The fit moves cloth, never skin, so every change in this count comes from moved cloth. One reading, not checked:
raised cloth now encloses uncovered skin near an opening (a sleeve end, a collar). The regions do not contradict it:
the new vertices are at `upperarm02`, `neck01`, `spine01` (the top of the spine, below the neck) and `wrist.L`; none
is in a hem region. Region names are bone names, not measured distances to an opening. Whether the skin is visible
in a render, or only a consequence of the measure's sign near an open edge, is **NOT VERIFIED**: no renderer consumes
the result yet, and no picture of these poses was checked for it. The cause was not investigated further in Part II.
It is recorded as an open finding, not as a pass and not as a fixed defect; every pose with any of it reports G12 as
experimental (same test), and that is all 35 poses.

## P10 and the step

P10 compares every low, slow sample of a foot with its first sample. That is right for a standing pose; for a foot
that steps it reads the whole stride as sliding. In the synthetic step (row 52) P10 reads 300 mm with and without
anchors. P10 was left unchanged. F02 measures drift stance by stance with the P10 threshold (0.57 mm). P04 now
measures a time-windowed joint only inside its window, against the anchor made at activation; the P thresholds are
unchanged ([FOOT_ANCHORING.md](FOOT_ANCHORING.md)).

## C10

C10 is not a Part II gate and was not re-measured in Part II. It remains an internal Stage 2 technical failure: 18/24
poses on four runs, 20/24 on one (internal Stage 2 values, recorded in
[STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)). Part II does not deform the body, does not
touch skinning, does not enable DQS and changed no character code: `git diff 0e46a1e f9dfa6f --
src/engines/character` is empty. The garment fit moves garment particles only, never skin. C10 is assigned to S3-1
(Part III).

## Internal Stage 2 boundaries

C5 remains an internal Stage 2 technical failure. C10 remains an internal Stage 2 technical failure.
Internal Stage 2 is not accepted and not frozen. C7, C11 and C15 are reserved for the owner and are not accepted. This
report does not claim that all internal Stage 2 gates pass. The garment engine is opt-in and disabled by default; no
production render, approved project or ARCHIVE 001–003 uses it.
