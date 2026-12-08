# Stage 2 Part V handover reconciliation

Stage III Part I. This document reconciles the Stage 2 Part V handover with the physical foundation built in this
part.

**Summary.** Part I resolves none of the Stage 3 dependencies S3-1 to S3-9. It builds the solver, the contracts, the
physical QC and a measured character model that the later parts need. Every S3 item stays open until its own
regression tests pass with no limit change.

## Reconciliation

| # | question | answer | how it was checked |
| --- | --- | --- | --- |
| 1 | Stage 2 documents inspected | [STAGE3_DEPENDENCIES.md](../character-system/STAGE3_DEPENDENCIES.md), [STAGE2_QUALITY_GATE_STATUS.md](../character-system/STAGE2_QUALITY_GATE_STATUS.md), [STAGE2_VISUAL_QUALITY_REPORT.md](../character-system/STAGE2_VISUAL_QUALITY_REPORT.md), [STAGE2_E2E_VALIDATION.md](../character-system/STAGE2_E2E_VALIDATION.md), [END_TO_END_VALIDATION.md](../character-system/END_TO_END_VALIDATION.md), [STAGE2_ACCEPTANCE_CHECKLIST.md](../character-system/STAGE2_ACCEPTANCE_CHECKLIST.md), [C5_SLEEVE_CONTACT.md](../character-system/C5_SLEEVE_CONTACT.md), [C5_P0_HAND_CONTACT.md](../character-system/C5_P0_HAND_CONTACT.md), [EQUIPMENT_AND_VISOR.md](../character-system/EQUIPMENT_AND_VISOR.md), [STORYBOARD_TEST.md](../character-system/STORYBOARD_TEST.md), [HAIR_APPEARANCE_SYSTEM.md](../character-system/HAIR_APPEARANCE_SYSTEM.md), [SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md) | read in this part |
| 2 | visual benchmark sheets inspected | `docs/character-system/benchmark/c5-sleeve-closeups.jpg` (the inner layer shows at the armpit of e2e-02); `e2e-characters-d1.jpg` (five e2e characters; the wrist device of e2e-01-field is visible) | opened and looked at |
| 3 | branch and HEAD | `claude/modest-carson-vnzd41`; Part I starts on `038078a` | `git rev-parse` |
| 4 | is `038078a` current | yes, as the base. Part I is committed on top of it; nothing was reset or rewritten | `git merge-base --is-ancestor` |
| 5 | 131-commit divergence from `main` | accurate at the start: 131 ahead, 0 behind `origin/main`. Part I adds its own commit | `git rev-list --count` |
| 6 | working tree clean | clean at the start of Part I; clean again after the Part I commit | `git status` |
| 7 | static-and-unit | success on `038078a` | GitHub check runs |
| 8 | integration-render | success on `038078a` | GitHub check runs |
| 9 | draft-film | **skipped** on `038078a`, not executed. A skipped job is not a pass | GitHub check runs |
| 10 | local tests vs 693/693 | yes: the 693 Stage 2 tests still pass; with the 36 new physics tests the local run is 729/729 (85 files) | `npm run check` |
| 11 | webhooks | **unverified**. The HTTP 403 seen through the proxy is an unverified integration state | not re-tested |
| 12 | C1 and C4 | still pass: C1 41/41, C4 13/13 on every run (Stage 2 measurements; no character code changed) | gate status; `src/engines/character/` untouched |
| 13 | latest C5 | technical fail: passes on e2e-01 and e2e-01-field, fails on the other three (upper-arm and collar pokes 4–12 vertices up to 21.0 mm; inner layer through outer 124 vertices, 36.8 mm in sit, e2e-02) | gate status |
| 14 | latest C10 | technical fail: 18/24 poses on four runs, 20/24 on one | gate status |
| 15 | C5 or C10 threshold changed | **no**. Part I touches no character code, gate or threshold | `git diff 038078a -- src/engines/character src/engines/qc` is empty |
| 16 | C7, C11, C15 | still awaiting the owner's review | gate status; not changed |
| 17 | Stage 2 frozen | **no**, it remains unfrozen. Part I does not accept or freeze it | — |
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

| Stage 2 finding | measured evidence | dependency | Stage III subsystem | implementation evidence in Part I | tests | status |
| --- | --- | --- | --- | --- | --- | --- |
| C10 self-intersections and edge stretch on generated bodies | e2e-01 stand 271 vs 265, sit 335 vs 325; e2e-03 P0 1706 vs 1574; e2e-02 sit edge 10.71 × rest | S3-1 | deformation correctives | none. [ADR-004](adr/ADR-004-deformable-strategy.md) chooses pose-space correctives first; DQS stays opt-in | `body-generation`, `character-e2e` (unchanged) | open — not started |
| Skin through garment in bent poses (upper arm, neck, collar) | 4–12 vertices up to 21.0 mm; e2e-03 hand into the garment hip in `stand` | S3-2 | cloth, body–garment contact | cloth adapter with body collision and P13 (e2 drape: no particle inside, clearance 8.3 mm); character proxies per body | `physics-sim` e2; `appearance` (unchanged) | open — foundation only |
| Inner garment through outer | e2e-02: 124 vertices, 36.8 mm in sit; 39 at the armpit in `stand` | S3-3 | cloth layers | cloth self-collision only; no layer model yet | `appearance` (unchanged) | open — foundation only |
| Rigid equipment on skinned surfaces | wrist device 3.1 mm into the suit in `present`; the belt radio is clear in 7 poses after the Part V socket fix | S3-4 | equipment attachment | rigid bodies, attachments and contact reporting; no skinned attachment | `appearance-equipment` (unchanged) | open — foundation only |
| Posture offsets not drawn; C14 not measured | C14 `not-measured` on every run | S3-5 | animation integration | fixed-step time model, sampling at 24 fps ([ADR-006](adr/ADR-006-time-and-determinism.md)) | `posture`, `temporal` (unchanged); `physics` time plan | open — foundation only |
| Static grasp only | storyboard F07/F08 | S3-6 | dynamic grasp, physics blending | force-based joint motors (pose holding, experimental); the grasp solver is unchanged | `grasp*`, `interaction` (unchanged); `physics-sim` motors | open — foundation only |
| Teeth–lip contact | e2e-03: 14 teeth triangles touching skin (same 14 on the reference head) | S3-7 | facial rig | none; not a physics problem in Part I | `body-generation`, `faces` (unchanged) | open — not started |
| Hair rigid on the head; hair–body clipping | 14–34 of 5203 hair vertices clip the body | S3-8 | hair dynamics | head proxy collides; no hair simulation | `appearance` hair gate (unchanged) | open — not started |
| Dressed cast not drawn in production | `PRODUCTION_RENDERERS_DRAW_APPEARANCE = false` | S3-9 | production integration | none | `look-approval` (unchanged) | open — not started |
| Ceiling refusal on e2e-02 | raised arms reach 2.38 m under the run's 2.20 m ceiling (a correct refusal) | — (Stage 2 posture check) | character physics: reach envelope | proxies give the same body's heights; the refusal is untouched | `character-posture` (unchanged) | correct refusal, kept |

## Character physics on the same bodies

Part I measured the four generated e2e bodies ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)). These are new
measurements, not Stage 2 gates:

- mass 38.9–106.3 kg;
- balance margin 65.5–79.8 mm, P09 pass on all;
- passive collapse: all physical QC passes;
- pose holding (experimental): P02 fails on 3 bodies, P10 on 1.

## Addendum T regression cases

- **Executable now.** A test exists in the repository and runs in CI.
- **Specified.** The case is defined with its measured value, but no automated test checks it yet.
- **Later.** It needs a Stage III part that does not exist yet.

| # | case | measured value (Stage 2) | executable now | specified | later | test or source |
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

No case above is claimed fixed by Part I. Cases 1–6, 8–11 still fail or are only reported, as in Stage 2.
