# Internal Stage 2 Part V handover reconciliation

Stage III Part I (global stage 4). This document reconciles the handover of internal Stage 2 Part V (global stage 3)
with the physical foundation built in this part. What Part II changed is in the section "Stage III Part II" at the
end; the Part I sections are kept as written.

**Summary.** Part I resolves none of the Stage III dependencies S3-1 to S3-9. It builds the solver, the contracts, the
physical QC and a measured character model that the later parts need. Every S3 item stays open until its own
regression tests pass with no limit change.

## Reconciliation

| # | question | answer | how it was checked |
| --- | --- | --- | --- |
| 1 | internal Stage 2 documents inspected | [STAGE3_DEPENDENCIES.md](../character-system/STAGE3_DEPENDENCIES.md), [STAGE2_QUALITY_GATE_STATUS.md](../character-system/STAGE2_QUALITY_GATE_STATUS.md), [STAGE2_VISUAL_QUALITY_REPORT.md](../character-system/STAGE2_VISUAL_QUALITY_REPORT.md), [STAGE2_E2E_VALIDATION.md](../character-system/STAGE2_E2E_VALIDATION.md), [END_TO_END_VALIDATION.md](../character-system/END_TO_END_VALIDATION.md), [STAGE2_ACCEPTANCE_CHECKLIST.md](../character-system/STAGE2_ACCEPTANCE_CHECKLIST.md), [C5_SLEEVE_CONTACT.md](../character-system/C5_SLEEVE_CONTACT.md), [C5_P0_HAND_CONTACT.md](../character-system/C5_P0_HAND_CONTACT.md), [EQUIPMENT_AND_VISOR.md](../character-system/EQUIPMENT_AND_VISOR.md), [STORYBOARD_TEST.md](../character-system/STORYBOARD_TEST.md), [HAIR_APPEARANCE_SYSTEM.md](../character-system/HAIR_APPEARANCE_SYSTEM.md), [SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md) | read in this part |
| 2 | visual benchmark sheets inspected | `docs/character-system/benchmark/c5-sleeve-closeups.jpg` (the inner layer shows at the armpit of e2e-02); `e2e-characters-d1.jpg` (five e2e characters; the wrist device of e2e-01-field is visible) | opened and looked at |
| 3 | branch and HEAD | `claude/modest-carson-vnzd41`; Part I starts on `038078a` | `git rev-parse` |
| 4 | is `038078a` current | yes, as the base. Part I is committed on top of it; nothing was reset or rewritten | `git merge-base --is-ancestor` |
| 5 | 131-commit divergence from `main` | accurate at the start: 131 ahead, 0 behind `origin/main`. Part I adds its own commit | `git rev-list --count` |
| 6 | working tree clean | clean at the start of Part I; clean again after the Part I commit | `git status` |
| 7 | static-and-unit | success on `038078a` | GitHub check runs |
| 8 | integration-render | success on `038078a` | GitHub check runs |
| 9 | draft-film | **skipped** on `038078a`, not executed. A skipped job is not a pass | GitHub check runs |
| 10 | local tests vs 693/693 | yes: the 693 internal Stage 2 tests still pass; with the 36 new physics tests the local run is 729/729 (85 files) | `npm run check` |
| 11 | webhooks | **unverified**. The HTTP 403 seen through the proxy is an unverified integration state | not re-tested |
| 12 | C1 and C4 | still pass: C1 41/41, C4 13/13 on every run (internal Stage 2 measurements; no character code changed) | gate status; `src/engines/character/` untouched |
| 13 | latest C5 | technical fail: passes on e2e-01 and e2e-01-field, fails on the other three (upper-arm and collar pokes 4–12 vertices up to 21.0 mm; inner layer through outer 124 vertices, 36.8 mm in sit, e2e-02) | gate status |
| 14 | latest C10 | technical fail: 18/24 poses on four runs, 20/24 on one | gate status |
| 15 | C5 or C10 threshold changed | **no**. Part I touches no character code, gate or threshold | `git diff 038078a -- src/engines/character src/engines/qc` is empty |
| 16 | C7, C11, C15 | still awaiting the owner's review | gate status; not changed |
| 17 | internal Stage 2 frozen | **no**, it remains unfrozen. Part I does not accept or freeze it | — |
| 18 | S3-1 to S3-9 | all open; see the traceability table | below |
| 19 | findings addressed by implementation | none of the S3 findings. Part I implements foundations they need (solver, cloth, character proxies, physical QC), measured on the generated bodies | below |
| 20 | findings deferred | all nine, to Parts II–VI of the proposed [ROADMAP.md](ROADMAP.md) | — |
| 21 | FAE generator | remains the production generator; the physics layer reads its output and writes nothing back | [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md) |
| 22 | AGPL and non-commercial technologies | still excluded. The only new dependency is Rapier (Apache-2.0). Audit-only tools are not in the production chain | [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md), `docs/DEPENDENCIES.md` |
| 23 | ARCHIVE 001–003 and `projects/` | unchanged | `git diff 038078a -- projects/` is empty |

## Traceability

Status values:

- **open — foundation only.** Part I built something the fix needs; the finding itself is not fixed.
- **open — not started.** Nothing in Part I serves it yet.

| internal Stage 2 finding | measured evidence | dependency | Stage III subsystem | implementation evidence in Part I | tests | status |
| --- | --- | --- | --- | --- | --- | --- |
| C10 self-intersections and edge stretch on generated bodies | e2e-01 stand 271 vs 265, sit 335 vs 325; e2e-03 P0 1706 vs 1574; e2e-02 sit edge 10.71 × rest | S3-1 | deformation correctives | none. [ADR-004](adr/ADR-004-deformable-strategy.md) chooses pose-space correctives first; DQS stays opt-in | `body-generation`, `character-e2e` (unchanged) | open — not started |
| Skin through garment in bent poses (upper arm, neck, collar) | 4–12 vertices up to 21.0 mm; e2e-03 hand into the garment hip in `stand` | S3-2 | cloth, body–garment contact | cloth adapter with body collision and P13 (e2 drape: no particle inside, clearance 8.3 mm); character proxies per body | `physics-sim` e2; `appearance` (unchanged) | open — foundation only |
| Inner garment through outer | e2e-02: 124 vertices, 36.8 mm in sit; 39 at the armpit in `stand` | S3-3 | cloth layers | cloth self-collision only; no layer model yet | `appearance` (unchanged) | open — foundation only |
| Rigid equipment on skinned surfaces | wrist device 3.1 mm into the suit in `present`; the belt radio is clear in 7 poses after the internal Stage 2 Part V socket fix | S3-4 | equipment attachment | rigid bodies, attachments and contact reporting; no skinned attachment | `appearance-equipment` (unchanged) | open — foundation only |
| Posture offsets not drawn; C14 not measured | C14 `not-measured` on every run | S3-5 | animation integration | fixed-step time model, sampling at 24 fps ([ADR-006](adr/ADR-006-time-and-determinism.md)) | `posture`, `temporal` (unchanged); `physics` time plan | open — foundation only |
| Static grasp only | storyboard F07/F08 | S3-6 | dynamic grasp, physics blending | force-based joint motors (pose holding, experimental); the grasp solver is unchanged | `grasp*`, `interaction` (unchanged); `physics-sim` motors | open — foundation only |
| Teeth–lip contact | e2e-03: 14 teeth triangles touching skin (same 14 on the reference head) | S3-7 | facial rig | none; not a physics problem in Part I | `body-generation`, `faces` (unchanged) | open — not started |
| Hair rigid on the head; hair–body clipping | 14–34 of 5203 hair vertices clip the body | S3-8 | hair dynamics | head proxy collides; no hair simulation | `appearance` hair gate (unchanged) | open — not started |
| Dressed cast not drawn in production | `PRODUCTION_RENDERERS_DRAW_APPEARANCE = false` | S3-9 | production integration | none | `look-approval` (unchanged) | open — not started |
| Ceiling refusal on e2e-02 | raised arms reach 2.38 m under the run's 2.20 m ceiling (a correct refusal) | — (internal Stage 2 posture check) | character physics: reach envelope | proxies give the same body's heights; the refusal is untouched | `character-posture` (unchanged) | correct refusal, kept |

## Character physics on the same bodies

Part I measured the four generated e2e bodies ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)). These are new
measurements, not internal Stage 2 gates:

- mass 38.9–106.3 kg;
- balance margin 65.5–79.8 mm, P09 pass on all;
- passive collapse: all physical QC passes;
- pose holding (experimental): P02 fails on 3 bodies, P10 on 1.

## Addendum T regression cases

- **Executable now.** A test exists in the repository and runs in CI.
- **Specified.** The case is defined with its measured value, but no automated test checks it yet.
- **Later.** It needs a Stage III part that does not exist yet.

| # | case | measured value (internal Stage 2) | executable now | specified | later | test or source |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | C10 on the five e2e characters | 18/24 (20/24 on one) | judging logic | the per-run values | passing needs S3-1 (Part III) | `character-e2e`, `body-generation`; e2e step 3 |
| 2 | shoulder and hip deformation | inside C10's per-pose checks | judging logic | per-region values | correctives (Part III) | `character-e2e` |
| 3 | skin–skin contact in sit and reach | inside C10's self-intersection count per pose (e2e-01 sit 335 vs 325) | judging logic | — | Part III | `character-e2e`, `body-generation` |
| 4 | cuff contact, e2e-01 and e2e-01-field | 15 vertices (wrist, cuff); C5 passes there | yes (C5 step) | — | contact response (Part II) | `appearance`; e2e C5 step |
| 5 | hip contact, e2e-03 | 134 vertices in `stand` (visual quality report); 149–168 up to 9.1 mm (STAGE3_DEPENDENCIES) | the C5 step reports it | — | Part II | `appearance`; e2e C5 step |
| 6 | e2e-02 collar | collar poke at neck01 ([C5_SLEEVE_CONTACT.md](../character-system/C5_SLEEVE_CONTACT.md)) | no dedicated test | yes | Part II | e2e C5 step (report only) |
| 7 | belt radio in 7 poses | clear in all 7 after the socket fix | yes | — | — | `appearance-equipment` ("belt sockets") |
| 8 | wrist device in `present` | 3.1 mm into the suit | the field run's step 7 reports it | — | skinned attachment (Part II) | `appearance-equipment`; e2e-01-field step 7 |
| 9 | teeth–lip, 14 contacts | e2e-03 neutral face: 14 triangles | visual-quality checks | — | facial rig (Part V) | `visual-quality`, `surfaces`, `readiness-benchmark` |
| 10 | hair and ponytail | 14–34 clipping vertices of 5203 | hair gate; ponytail variant | — | hair dynamics (Part V) | `appearance`, `character-variants` |
| 11 | tablet F09/F10 | the tablet lies on the left hand in the read grip in both renderers | no test on the frames | yes ([STORYBOARD_TEST.md](../character-system/STORYBOARD_TEST.md)) | dynamic grasp (Part IV) | storyboard frames F09, F10 |
| 12 | e2e-02 ceiling refusal | 2.38 m reach under 2.20 m | yes (the refusal rule) | e2e-02's own value | — | `character-posture` |
| 13 | fingerprints | stable across runs | yes; physics fingerprints added | — | — | many suites; `physics`, `physics-sim` |
| 14 | incremental artefact index | unchanged records reported as unchanged | yes | — | — | `artifact-index` |
| 15 | deterministic storyboard | repeat judged by decoded pixels | yes | — | — | `storyboard` |

No case above is claimed fixed by Part I. Cases 1–6, 8–11 still fail or are only reported, as in internal Stage 2.

## Stage III Part II

Part II (commit `f9dfa6f`, on top of Part I `0e46a1e`) built the garment–body contact engine: a per-pose garment fit
on the posed skin, explicit layer order, equipment attachment and foot anchoring. It is opt-in and disabled by
default. Full results: [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md),
[PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md),
[PART2_ACCEPTANCE_CHECKLIST.md](PART2_ACCEPTANCE_CHECKLIST.md).

**Summary.**

- Part II changes the technical status of S3-2, S3-3 and S3-4 only, and only where it has measured evidence.
- It resolves none of them for production: no renderer draws the fitted garments (Part VI).
- It also changes the status of the Part I physical QC failures P02 and P10.
- Every other S3 item keeps its Part I status.
- Internal Stage 2 is still not accepted and not frozen.

### What Part II changed

Measured in validation mode on the five generated e2e characters in seven poses, with the internal Stage 2 C5 definition
and limits unchanged (2 mm, 2 % of covered vertices per item per pose). GR is
[benchmarks/garment-regressions.json](benchmarks/garment-regressions.json); FT is
[benchmarks/feet.json](benchmarks/feet.json). Tests are in `tests/physics-garment-regressions.test.ts` unless named.

> **Since engine 0.3.0 (Stage III Part VI)** no garment check of the opt-in engine fails: the collar 0.56 %, the inner
> layer in `sit` 1.24 %, the cuff with no crossing triangle. The rows below are the record of Part II (engine 0.2.0,
> commit `f9dfa6f`), its values and test names included; what replaced them is at the top of
> [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md).

| internal Stage 2 finding | dependency | as exported (Part II measurement) | after Part II | test | Part II status |
| --- | --- | --- | --- | --- | --- |
| Skin through garment in bent poses (upper arm, neck, collar) | S3-2 | 24 failing skin-through-cloth checks over 35 poses; e2e-02 `stand` worksuit 12 of 145 vertices, 20.95 mm | 1 failing: e2e-03 `reach` collar 2.25 % (limit 2 %) | 'C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing'; 'remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails' | **open — improved, not resolved** |
| e2e-03 hand into the garment hip in `stand` | S3-2 | `contactInside` 149 vertices, 8.68 mm; C5 check 4.49 % FAIL | `contactInside` 1 vertex, 3.28 mm (G12, experimental); C5 1.12 % pass | 'hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after' | passes C5 in the opt-in engine |
| Inner garment through outer | S3-3 | e2e-02: 3 failing checks (`stand`, `sit`, `present`); `sit` 117 of 1691 vertices, 36.80 mm (6.92 %) | 1 failing: `sit` 35 of 1691, 35.04 mm (2.07 %, limit 2 %) | 'remaining failure 2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails' | **open — improved, not resolved** |
| Rigid equipment on skinned surfaces | S3-4 | wrist device in `present`: 1 vertex, 3.15 mm into the suit; belt radio clear in 7 poses | wrist device clear; radio clear in 7 poses, never lifted | 'wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after'; 'belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat' | **technical fix measured, opt-in**; not drawn in production (S3-9) |
| Pose-holding ragdoll feet (Part I P02, P10) | — (Part I QC) | P02 fails on 3 bodies (resting 5.16 mm); P10 fails on e2e-03 (12.5 mm, 3.09 mm/s) | with anchors no P check fails on any of the 4 bodies (P02 0.12–0.19 mm, P10 0.9–1.1 mm) | 'P02 failed on three bodies and P10 on one as handed over; with anchors no P check fails on any'; `tests/physics-feet.test.ts` P02 and P10 regressions | **pass with anchors** (opt-in); thresholds unchanged |

The Part II measurement does not reproduce every internal Stage 2 count exactly: the `sit` layer case is 117 vertices
here and 124 in internal Stage 2 (36.80 mm against 36.8 mm); the armpit case in `stand` is 41 here and 39 in
internal Stage 2; the cuff case is 10 vertices in `present` here and 15 in internal Stage 2. The hip case (149) matches
the lower end of the internal Stage 2 range 149–168. The reason for the differences is not recorded in the Part II
sources.

### C5 after Part II

- **Still an internal Stage 2 technical failure.** Failing C5 gate checks: 27 as exported → 2 after the fit (GR).
- **The two that remain:** e2e-03 `reach` collar, 2.25 % against 2 %, and e2e-02 `sit` inner layer through outer,
  2.07 % against 2 %.
- **Unchanged measure.** The definition and both limits are unchanged; no new C5 measure was introduced. The fit's
  pseudo-normal sign is not used to judge C5.
- **Opt-in engine only.** The improvement exists in the opt-in garment engine only. No internal Stage 2 run, production
  render or approved project uses the fitted garments.

### C10 after Part II

- **Unchanged.** It remains an internal Stage 2 technical failure: 18/24 poses on four runs, 20/24 on one. It was not
  re-measured.
- **Nothing in Part II touches it.** Part II does not deform the body, does not touch skinning and does not enable
  DQS. `git diff 0e46a1e f9dfa6f -- src/engines/character` is empty.
- **Where it waits.** C10 waits for S3-1 (Part III). The e2e-02 `sit` layer failure is also a body-side lack of room,
  reported by G04.

### Addendum T cases, Part II

Cases 1–3 and 9–15 are unchanged from the Part I table above.

| # | case | Part II test | value as exported → after | status |
| --- | --- | --- | --- | --- |
| 4 | cuff contact, e2e-01 and e2e-01-field | 'cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not claimed fixed' | e2e-01 `present` `contactInside` 10 vertices, 39.24 mm → 11, 39.34 mm; C5 passes before and after | executable; **not fixed** (the fit does not move skin) |
| 5 | hip contact, e2e-03 | 'hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after' | 149 vertices, 8.68 mm → 1, 3.28 mm; C5 4.49 % → 1.12 % | executable; C5 passes in the opt-in engine |
| 6 | e2e-02 collar | no dedicated test; the item-level C5 checks are in 'C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing' | sportsuit pokes with `neck01` vertices FAIL in six poses → 0 % in every pose | specified and measured; dedicated test NOT VERIFIED |
| 6b | e2e-03 collar in `reach` (not a separate Addendum T case; listed because it still fails) | 'remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails' | 2.81 % → 2.25 %, limit 2 % | executable; **FAIL** |
| 7 | belt radio in 7 poses | 'belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat' | clear → clear | executable; pass |
| 8 | wrist device in `present` | 'wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after' | 1 vertex, 3.15 mm → clear | executable; pass in the opt-in engine |

- **What these tests read.** They read the committed measurement (GR). They prove what was measured, not that it is
  still so.
- **Re-runs.** Three more tests re-run the engine on the real exports. They are SKIPPED without
  `output/_physics/dressed/*.json`, for example in CI; a skipped test is not a pass.

### What remains open

| item | status | waits for |
| --- | --- | --- |
| e2e-03 `reach` collar | FAIL | a fit with tangential motion; no Part schedules it yet |
| e2e-02 `sit` inner layer | FAIL | body-side room: deformation correctives (Part III), as G04 states; that they resolve it is NOT VERIFIED |
| Fitted garments in a render (all of S3-2, S3-3, S3-4) | NOT VERIFIED | production integration (Part VI, S3-9) |
| Cuff: hand skin inside the cuff opening | not fixed | not scheduled; the fit does not move skin |
| C10 (S3-1) | open — not started | Part III |
| S3-5 to S3-9 | unchanged from Part I | Parts IV–VI |

### Boundaries

- C1 and C4 are unchanged; no character code changed.
- C5 and C10 remain internal Stage 2 technical failures.
- C7, C11 and C15 are reserved for the owner and not accepted.
- Internal Stage 2 is not accepted and not frozen. Part II does not claim that all internal Stage 2 gates pass.
- The physics engine and the garment engine are opt-in and disabled by default. No production render, approved
  project or ARCHIVE 001–003 uses them. `production-opt-in` is refused while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS`
  is false.
- DQS is not enabled globally; no Part III skinning decision was made.
- Rapier 0.21.0 stays the solver.
