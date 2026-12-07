# Stage 2 acceptance checklist

Stage 2 Part V. This page is for the owner's final acceptance of Stage 2:

- the 33 completion criteria of the Part V brief, each with its status and evidence;
- the decisions only the owner can take;
- the visual review package;
- a proposal for freezing Stage 2. It is a proposal: **the freeze is not declared**.

Four things are reported separately:

- **technical completion**: the code exists and runs;
- **gate status**: what C1–C15 measure;
- **production readiness**: what a new production may use today;
- **owner approval**.

A system that runs is not a passed gate: C5 and C10 fail on every e2e character
([STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md)).

## Completion criteria

Statuses:

- **done**: verified in Part V, with the evidence named;
- **done, open item**: verified, with a known item that is documented and classified;
- **not done**: say why.

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Repository and GitHub state verified | done | branch `claude/modest-carson-vnzd41`, synced with origin; CI on the pushed commit (Part V report, section A); webhook delivery unverified (HTTP 403 from the proxy) |
| 2 | Part IV audited | done | [STAGE2_CAPABILITY_MATRIX.md](STAGE2_CAPABILITY_MATRIX.md#part-iv-objectives-re-audited-in-part-v): one wiring defect found and fixed (C9), one renderer defect found and fixed (white props) |
| 3 | Canonical pipeline documented | done | [STAGE2_FINAL_ARCHITECTURE.md](STAGE2_FINAL_ARCHITECTURE.md) |
| 4 | Identity preserved across stages | done | identity = hash(id, body, head); equal across appearance versions and the Part V re-run ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run)) |
| 5 | Anatomy, clothing, hair, materials, equipment integrate | done, open item | e2e steps 2–7 on five runs (D1 re-run); C5 passes on two, fails on three (S3-2, S3-3) |
| 6 | Three.js appearance path works | done, open item | [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md); storyboard F01–F08 in Three.js; linear skinning by default, dual quaternions opt-in (D3) |
| 7 | Blender/Cycles intact | done | the storyboard's F01–F06 repeat with identical pixels; e2e Cycles steps pass |
| 8 | Renderer limitations documented with evidence | done | [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md), [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#part-v-evaluation-what-dual-quaternions-in-threejs-would-leave-over) |
| 9 | Object attachment and static grasp work | done | storyboard F07 (carry) and F08 (read) on the character's own hand, contacts measured ([STORYBOARD_TEST.md](STORYBOARD_TEST.md#part-v-object-interaction-f07-f08)); grasp views for six categories |
| 10 | Presentation and measurement poses separated | done | [STAGE2_FINAL_ARCHITECTURE.md](STAGE2_FINAL_ARCHITECTURE.md#poses-measurement-presentation-animation); storyboard poses are named per frame |
| 11 | P0 remains in QC | done | P0 is still among the appearance check poses and the C10 poses; no check was removed |
| 12 | P0 hand penetration corrected, or documented with a justification and a classification | done | **corrected** by D1 (owner-approved; generator 1.5.0): 0 hand vertices in skin, at most 1 in a garment, on all three bodies; F01 checked by eye ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied)) |
| 13 | C4 re-evaluated, including age 74 and a small head | done | e2e-03: 13/13 |
| 14 | C5 re-evaluated without weaker limits | done | after D1: passes on e2e-01 and e2e-01-field, fails on three (upper-arm sleeve pokes); limits unchanged |
| 15 | C10 still measured, limits unchanged | done | fails on all five runs, limits unchanged (S3-1) |
| 16 | Clothing and appearance regression tests pass, or failures documented | done | `tests/appearance.test.ts`, `tests/surfaces.test.ts`; the full suite in the Part V report |
| 17 | Identities and fingerprints consistent | done | [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run) |
| 18 | E2E pipeline verified | done | four e2e runs repeated in Part V; all five rebuilt for D1 |
| 19 | Storyboard preserved and updated | done | F07 and F08 added; after D1 only the P0 frames F01 and F05 changed; sheet `storyboard-test.jpg` |
| 20 | Cycles and Three.js outputs available | done | every storyboard frame and e2e appearance in both renderers |
| 21 | Reproducibility verified | done | storyboard pixel repeat; e2e re-run against Part IV |
| 22 | E2E characters re-evaluated | done | [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md) |
| 23 | Stage 3 dependencies documented | done | [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) |
| 24 | Asset ecosystem traceable | done | [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md); index records carry provenance |
| 25 | Artefact index verified, not rebuilt | done | the index code is unchanged; the re-run reuses its records |
| 26 | Documentation matches the implementation | done | this page, the matrix, the architecture page; `tests/docs.test.ts` checks paths and links |
| 27 | Visual review material prepared | done | [the package below](#visual-review-package) |
| 28 | C11 and C15 not accepted without the owner | done | both are needs review |
| 29 | No approved production content modified | done | ARCHIVE 001–003 and their specs are unchanged |
| 30 | No limits weakened | done | no limit in `gate.ts`, the appearance checks or C10 changed |
| 31 | Tests and CI reported accurately | done | the Part V report |
| 32 | Branch clean and synced | done | the Part V report |
| 33 | The report separates technical completion, gate status, production readiness, Stage 3 and approval | done | this page and the Part V report |

## Decisions

Each decision says what is asked, why, the recommendation, what happens if it waits, and whether it blocks closing
Stage 2. The owner approved the recommendations on 2026-12-07; what was done for each is in
[Decision status](#decision-status).

| # | Decision | Why | Recommendation | If it waits | Blocks closure |
| --- | --- | --- | --- | --- | --- |
| D1 | Revise P0: turn each upper arm out by 6° | P0 puts the hand inside the thigh; it is the cause of C5 failing in P0 on every character ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)) | **approve**, with a generator version bump and a re-baseline of the C10 references, the Three.js rest pose and the P0 measurements | C5 keeps failing in P0; dressed sheets in P0 show the hands in the trousers | yes, unless the owner accepts C5-in-P0 as a documented limitation |
| D2 | Presentation pose policy | the dressed sheets and the storyboard's first frame show P0; `stand` is not clean on e2e-03 | no general substitute pose. Each sheet or frame names its pose explicitly, as the storyboard does | sheets keep showing P0 | no |
| D3 | Dual-quaternion skinning in Three.js, behind a flag (O5) | linear skinning leaves centimetres in bent poses; DQS with 4 influences would leave p99 0.2–3.6 mm on the body and 0 on garments ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#part-v-evaluation-what-dual-quaternions-in-threejs-would-leave-over)) | approve as an opt-in flag in Stage 3, off for productions until compared on the reference scenes | Three.js stays at linear skinning; Cycles is unaffected | no |
| D4 | C11 and C15 (O1) | only a person can judge close-up quality and production readiness | review the [package below](#visual-review-package) | both stay needs review | no for Stage 2 closure; yes for production use |
| D5 | Hair colour of e2e-02 | the spec gives none; the asset's light ash-brown is used. Inventing one is not allowed | the owner names a colour, or accepts the asset's | it stays the asset's colour | no |
| D6 | e2e-03's fringe over the eye, and what `build` means ("heavy" reads broad) | both are look and spec-scale choices, not defects | fringe: choose another cut or keep it. `build`: calibrate against BMI or waist-to-height, as a new spec version | unchanged | no |
| D7 | Productions selecting clothing and hair (O2), including the MakeHuman pack | it changes what a film may contain. The pack is registered `validated`, not `integrated` | approve after D1 and D4 | appearance stays opt-in, off the production path | no for closure; yes for production use |
| D8 | Look approval of any generated character before a film, including the visor (O4) | approved designs are the owner's | per character, when one is proposed for a film | nothing reaches a film | no |

Downloads for missing garments (O3) are unchanged from Part III and are not needed to close Stage 2.

### Decision status

The owner told the agent to carry out D1–D8 as recommended. Where a decision is the owner's own judgement, the agent
prepared it and did not decide it.

| # | Status | Where |
| --- | --- | --- |
| D1 | **applied**: generator `mh-skeletal@1.5.0`, appearance 0.5.0; P0 of generated characters turns each upper arm out 6°. Production identity assets (ARCHIVE, `cast[].body`) keep the straight-down P0. Results: [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied) | `body_gen.py` `reference_pose` |
| D2 | **applied as a policy**: no substitute pose. Every appearance report records the pose of its sheets (`viewPose`); the storyboard names a pose per frame | `appearance_gen.py` |
| D3 | **applied as an opt-in flag, off**: dual-quaternion skinning in Three.js, measured p99 1.0–1.3 mm against Cycles (linear: 3.9–6.5 mm). Not used by any production | [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#d3-the-opt-in-dual-quaternion-path) |
| D4 | **waiting for the owner**: C11 and C15 stay needs review. The agent cannot accept them. The package below is updated for generator 1.5.0 | [Visual review package](#visual-review-package) |
| D5 | **asset colour kept**: e2e-02 has no hair colour in its spec, so the asset's light ash-brown is used. No colour was invented. If the owner names one, it goes into the run spec's `colours.hair` | `config/characters/e2e/runs/e2e-02.json` |
| D6 | **fringe: another cut** (e2e-03 now wears `short02`). **`build`: measured** against BMI and waist-to-height. It is already a linear, height-independent waist-to-height scale, so a remapping would change nothing, and no new spec version was made. The broad look of e2e-02 comes from frame, `shape.waist` and height | [BUILD_CALIBRATION.md](BUILD_CALIBRATION.md) |
| D7 | **contract applied, drawing not built**: `cast[].appearance` in the production spec, validated; the production renderers do not draw it yet (S3-9), so it is refused rather than drawn as the suit | [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md) |
| D8 | **gate applied**: an appearance needs the owner's look approval for its exact inputs (`config/characters/look-approvals.json`, empty) | [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md#look-approval-d8) |

## Visual review package

All sheets are in the repository. Where a finding has a Part V status, it is in the
[review issues page](VISUAL_REVIEW_PART4.md#part-v-status).

| Subject | Sheet | What to look at |
| --- | --- | --- |
| Overview of the e2e characters | [benchmark/e2e-characters-d1.jpg](benchmark/e2e-characters-d1.jpg) (generator 1.5.0, D1); Part IV: [benchmark/e2e-characters-part4.jpg](benchmark/e2e-characters-part4.jpg) | five dressed runs: front, portrait, hand, feet, sit, wireframe. e2e-03 with `short02` (D6); hair colours are the assets' (D5) |
| Proportions | [benchmark/benchmark-bodies.jpg](benchmark/benchmark-bodies.jpg) | six benchmark bodies; heavy vs average |
| Clothing and hair, both renderers | [appearance/appearance-sheet.jpg](appearance/appearance-sheet.jpg) | garments, hair cards, skin, eyes; Cycles vs Three.js |
| Before and after Part IV fixes | [benchmark/part4-before-after.jpg](benchmark/part4-before-after.jpg) | short02 cap, ponytail seams, seat |
| Faces | [benchmark/face-closeups.jpg](benchmark/face-closeups.jpg) | eyes, lids, teeth (jaw closed) |
| Hands and feet | [benchmark/controls-hands-feet.jpg](benchmark/controls-hands-feet.jpg) | finger and foot shape |
| Object interaction | [grasp-views.jpg](grasp-views.jpg), [storyboard-test.jpg](storyboard-test.jpg) (F07, F08) | grips per category; the tablet on the character's hand |
| Storyboard, Cycles and Three.js | [storyboard-test.jpg](storyboard-test.jpg) | eight frames, each in both renderers; F01 and F05 in the D1 P0 |
| Generated body in a production | [benchmark/generated-in-production.jpg](benchmark/generated-in-production.jpg) | the testbed character in both renderers |

Known differences between the renderers: linear skinning in Three.js (bent elbows and knees), no subsurface, hard
hair-card edges, no scene reflections on the visor ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).

Known defects to look for:

- **radio against the belt** of e2e-01-field in bent poses, up to 20.3 mm (S3-4);
- **inner layer through the outer** on e2e-02 in sit, up to 36.8 mm (S3-3);
- **e2e-03's right hand** at the garment hip in `stand` (S3-2).

Review findings and their status:

| Finding | Status |
| --- | --- |
| short02 grey cap | shine fixed (Part IV); e2e-02's colour: D5 |
| e2e-02 hair colour | asset colour kept, none invented (D5) |
| e2e-03 fringe | another cut: short02 (D6) |
| ponytail seams | fixed (Part IV) |
| heavy body reads broad | measured: frame, waist shape and height, not `build` (D6) |
| P0 hands | fixed by D1 (generator 1.5.0) |
| radio and belt | Stage 3 (S3-4) |
| visor | works in both renderers; look: D8 |
| presentation pose | each sheet names its pose (D2) |

## Freeze proposal

A proposal for what Stage 3 may rely on unchanged. **It is not declared**: it takes effect when the owner accepts
Stage 2.

- **Stable modules:**
  - spec and fingerprints (`src/engines/character/system/`);
  - body generator `mh-skeletal@1.5.0`;
  - appearance 0.5.0;
  - grasp solver;
  - artefact index;
  - material presets;
  - glTF reader.
- **Frozen interfaces:**
  - character spec schema 1.1.0;
  - artefact record fields;
  - the tablet grip contract (`acting.hold_tablet`, `grip.read_tablet`);
  - interaction-object frames;
  - `GateOptions`.
- **Versioned schemas:** spec 1.1.0, storyboard spec, appearance report, index records. A change bumps the version.
- **Opt-in features:**
  - `cast[].body`;
  - the appearance stage;
  - the storyboard dev test;
  - the C5 hand-contact diagnostic;
  - `cast[].appearance` (refused until S3-9);
  - dual-quaternion skinning in Three.js (off).
- **Remaining defects:** C5 outside P0 (S3-2, S3-3, S3-4) and C10 (S3-1).
- **Deferred capabilities:** [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md).
- **Maintenance rule:** after the freeze, a change to a frozen interface or a stable module needs a maintenance
  request that states the defect, the evidence and the regression test. Changes that only add are allowed in Stage 3.
