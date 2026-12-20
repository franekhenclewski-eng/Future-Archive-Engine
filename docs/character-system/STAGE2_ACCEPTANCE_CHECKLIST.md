# Internal Stage 2 acceptance checklist

Final Part V (end of internal Stage 2, global stage 3). This page is for the owner's final acceptance of
internal Stage 2:

- the verdict of the agent;
- the 33 acceptance criteria of the final Part V brief, each with its status and evidence;
- the decisions only the owner can take;
- the visual review package;
- a proposal for freezing internal Stage 2. It is a proposal: **the freeze is not declared**.

Four things are reported separately:

- **technical completion**: the code exists and runs;
- **gate status**: what C1–C15 measure;
- **production readiness**: what a new production may use today;
- **owner approval**.

A system that runs is not a passed gate: C5 and C10 fail on every e2e character
([STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md)).

## Verdict

**READY WITH DOCUMENTED STAGE 3 DEPENDENCIES**

The dependencies in the verdict are those of Stage III (global stage 4), the internal stage after internal Stage 2.

What this verdict means:

- Every criterion below is met or documented with a measured cause.
- The open defects have a component, a fix and a regression check in
  [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md):
  - C5 fails on three of five runs (S3-2, S3-3);
  - C10 fails on all five (S3-1);
  - the wrist device is in contact in `present` (S3-4);
  - teeth touch the lips on e2e-03 (S3-7).

  None of them was hidden, and no limit was changed.

It is not "READY FOR STAGE 2 FINAL ACCEPTANCE", because C5 and C10 do not pass. It is not "NOT READY FOR CLOSURE",
because no internal Stage 2 deliverable is missing and every failure has a measured cause outside
internal Stage 2's scope (correctives, contact correction, facial rig).

**This is the agent's verdict, not acceptance.** C7, C11 and C15 wait for the owner (D4), and the freeze below is a
proposal.

## Acceptance criteria (final Part V)

Statuses:

- **done**: verified in the final Part V runs, with the evidence named;
- **done, open item**: verified, with a known item that is documented and classified;
- **not done**: with the reason.

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Repository and GitHub verified | done | branch `claude/modest-carson-vnzd41`, synced with origin; CI on the final commit (final report, section A). Webhook delivery stays **unverified** (HTTP 403 from the proxy) |
| 2 | Part IV audited | done | [STAGE2_CAPABILITY_MATRIX.md](STAGE2_CAPABILITY_MATRIX.md#part-iv-objectives-re-audited-in-part-v) |
| 3 | Architecture evaluated against alternatives | done | [STAGE2_TECHNOLOGY_AUDIT.md](STAGE2_TECHNOLOGY_AUDIT.md): eleven candidates with licences. Blender Human Base Meshes were downloaded, measured and rendered against FAE |
| 4 | Best solution selected | done | the FAE generator stays; HBM is a CC0 reference and component source; AGPL and non-commercial candidates rejected; migration rule ([STAGE2_TECHNOLOGY_AUDIT.md](STAGE2_TECHNOLOGY_AUDIT.md#decision-and-migration-policy)) |
| 5 | Generation contract documented | done | [STAGE2_FINAL_ARCHITECTURE.md](STAGE2_FINAL_ARCHITECTURE.md), with the quality-evaluation section |
| 6 | Anatomy validated | done, open item | C1 41/41 and C4 13/13 on all five runs; C10 fails (S3-1) |
| 7 | Static head and face validated | done, open item | head close-ups at 85 mm under six lights (framed on head and jaw skin); `eyes.visible` passes on every face that is not behind a visor. Teeth touch the lips on e2e-03 (14 triangles, as in its reference head: S3-7) |
| 8 | Skin and eye materials validated | done, open item | `skin.clipped`, `skin.crushed`, `skin.saturation` pass on every run. The brown iris reads red-brown (asset; owner decision); light skin turns pale under the cinematic key (saturation 0.14–0.16 under the cinematic light, judged, not flagged) |
| 9 | Hair validated | done, open item | scalp coverage and clipping pass; development colours on e2e-02 and e2e-03 (§8, §24.2). Card-edge cracks at the ponytail crown are an asset limitation (S3-8). The alpha-bleed experiment was rejected (§19) |
| 10 | Hands validated | done, open item | left-hand close-ups at six lights on every run; `hands.contact` measured: 15 wrist and cuff vertices (e2e-01, -field), 134 hand vertices at the hip in `stand` (e2e-03), S3-2. The depth is quoted only where it is a hand depth (Part V fix, tested) |
| 11 | Clothing validated | done, open item | C5 passes on e2e-01 and -field. It fails on three runs: sleeve and collar pokes, and the inner layer through the outer on e2e-02 (124 vertices, 36.8 mm in sit). Cause measured ([C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md)); S3-2, S3-3 |
| 12 | Equipment validated | done, open item | belt radio clear in all seven poses after the socket change (was 21.7 mm in); wrist device 1 vertex, 3.14 mm in `present` (S3-4); helmet clears the head by 12.0 mm, visor 20.6 mm from the face |
| 13 | Identity preserved | done | identity fingerprints equal to D1 on all five runs; bodies reused by request hash ([STAGE2_E2E_VALIDATION.md](STAGE2_E2E_VALIDATION.md)) |
| 14 | Renderer compatibility measured | done | final storyboard, ten frames in Cycles and Three.js: mean abs Δ 3.3–20.2, luminance Three.js / Cycles 0.67–1.00. The side light is darker in Three.js ([STORYBOARD_TEST.md](STORYBOARD_TEST.md#final-part-v)) |
| 15 | Cycles preserved | done | e2e step 12 passes on five runs; the storyboard repeat ([STORYBOARD_TEST.md](STORYBOARD_TEST.md#final-part-v)) |
| 16 | Three.js preserved | done | every storyboard frame drawn; e2e step 13 (GLB probe). Linear skinning stays the default; dual quaternions opt-in only (D3) |
| 17 | Static grasp preserved | done | the grasp solver is unchanged since Part IV. Six-category views: [grasp-views.jpg](grasp-views.jpg). The tablet read hold in F09 and F10 of the final storyboard, in both renderers |
| 18 | P0 and C5 honestly evaluated | done | P0 is still in QC; the limits are unchanged; C5 fails where it fails ([STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md)) |
| 19 | C10 honestly evaluated | done | fails on all five runs, 18/24 or 20/24 poses; limits unchanged |
| 20 | All of C1–C15 reported | done | [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md#audit-23): status, measurement, regression coverage, limitations, closure relevance, Stage III, owner |
| 21 | Visual-quality benchmarks created | done | seven distances × six lights, ID masks, checks A–G, defects with component, fix and status ([STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md)) |
| 22 | Multi-character regression | done | five runs against their earlier benchmarks: 27/27, 22/27, 27/27, 22/27, 10/27 shots unchanged, each change explained ([STAGE2_E2E_VALIDATION.md](STAGE2_E2E_VALIDATION.md)) |
| 23 | E2E production test | done, open item | fourteen steps on five runs. e2e-02 step 10 is a correct refusal (raised arms reach 2.38 m under the run's 2.20 m ceiling) |
| 24 | Storyboard test | done | full, medium, close-up, clothing, equipment and object interaction, under studio, side and low-key light; no ARCHIVE content ([STORYBOARD_TEST.md](STORYBOARD_TEST.md#final-part-v)) |
| 25 | Reproducibility | done | bodies and identities reused by hash; e2e-01 and -helmet rendered 27/27 unchanged after a re-dress; the storyboard repeat |
| 26 | Licences and provenance | done | no asset was added to the repository in Part V. HBM is CC0, verified from its metadata, and not committed. AGPL candidates were rejected ([ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)) |
| 27 | Stage III dependencies | done | [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md), updated with the final Part V findings |
| 28 | Architecture docs updated | done | [STAGE2_FINAL_ARCHITECTURE.md](STAGE2_FINAL_ARCHITECTURE.md), [STAGE2_CAPABILITY_MATRIX.md](STAGE2_CAPABILITY_MATRIX.md) |
| 29 | Visual-review package | done | [the package below](#visual-review-package) |
| 30 | No approved production content modified | done | `projects/` and the ARCHIVE 001–003 specs have no change since the start of Part V (`git diff`) |
| 31 | No thresholds weakened | done | `gate.ts` unchanged; the appearance check tolerances unchanged; the new image limits are new checks, not relaxed ones |
| 32 | Branch clean and synced | done | final report, section A |
| 33 | Final report | done | the final report (Polish, sections A–L) |

## Decisions

Each decision says what is asked, why, the recommendation, what happens if it waits, and whether it blocks closing
internal Stage 2. The owner approved the recommendations on 2026-12-07; what was done for each is in
[Decision status](#decision-status).

| # | Decision | Why | Recommendation | If it waits | Blocks closure |
| --- | --- | --- | --- | --- | --- |
| D1 | Revise P0: turn each upper arm out by 6° | P0 puts the hand inside the thigh; it is the cause of C5 failing in P0 on every character ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)) | **approve**, with a generator version bump and a re-baseline of the C10 references, the Three.js rest pose and the P0 measurements | C5 keeps failing in P0; dressed sheets in P0 show the hands in the trousers | yes, unless the owner accepts C5-in-P0 as a documented limitation |
| D2 | Presentation pose policy | the dressed sheets and the storyboard's first frame show P0; `stand` is not clean on e2e-03 | no general substitute pose. Each sheet or frame names its pose explicitly, as the storyboard does | sheets keep showing P0 | no |
| D3 | Dual-quaternion skinning in Three.js, behind a flag (O5) | linear skinning leaves centimetres in bent poses; DQS with 4 influences would leave p99 0.2–3.6 mm on the body and 0 on garments ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#part-v-evaluation-what-dual-quaternions-in-threejs-would-leave-over)) | approve as an opt-in flag in Stage III, off for productions until compared on the reference scenes | Three.js stays at linear skinning; Cycles is unaffected | no |
| D4 | C11 and C15 (O1) | only a person can judge close-up quality and production readiness | review the [package below](#visual-review-package) | both stay needs review | no for internal Stage 2 closure; yes for production use |
| D5 | Hair colour of e2e-02 | the spec gives none; the asset's light ash-brown is used. Inventing one is not allowed | the owner names a colour, or accepts the asset's | it stays the asset's colour | no |
| D6 | e2e-03's fringe over the eye, and what `build` means ("heavy" reads broad) | both are look and spec-scale choices, not defects | fringe: choose another cut or keep it. `build`: calibrate against BMI or waist-to-height, as a new spec version | unchanged | no |
| D7 | Productions selecting clothing and hair (O2), including the MakeHuman pack | it changes what a film may contain. The pack is registered `validated`, not `integrated` | approve after D1 and D4 | appearance stays opt-in, off the production path | no for closure; yes for production use |
| D8 | Look approval of any generated character before a film, including the visor (O4) | approved designs are the owner's | per character, when one is proposed for a film | nothing reaches a film | no |

Downloads for missing garments (O3) are unchanged from Part III and are not needed to close internal Stage 2.

### Decision status

The owner told the agent to carry out D1–D8 as recommended. Where a decision is the owner's own judgement, the agent
prepared it and did not decide it.

| # | Status | Where |
| --- | --- | --- |
| D1 | **applied**: generator `mh-skeletal@1.5.0`, appearance 0.5.0; P0 of generated characters turns each upper arm out 6°. Production identity assets (ARCHIVE, `cast[].body`) keep the straight-down P0. Results: [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied) | `body_gen.py` `reference_pose` |
| D2 | **applied as a policy**: no substitute pose. Every appearance report records the pose of its sheets (`viewPose`); the storyboard names a pose per frame | `appearance_gen.py` |
| D3 | **applied as an opt-in flag, off**: dual-quaternion skinning in Three.js, measured p99 1.0–1.3 mm against Cycles (linear: 3.9–6.5 mm). Not used by any production | [SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#d3-the-opt-in-dual-quaternion-path) |
| D4 | **waiting for the owner**: C11 and C15 stay needs review. The agent cannot accept them. The package below is updated for generator 1.5.0 | [Visual review package](#visual-review-package) |
| D5 | **asset colour kept in D1; development colour in the final Part V.** The final brief (§8, §24.2) lets the agent choose hair colours for development and benchmark characters: e2e-02 has `#2a1d16` and e2e-03 `#b5afa8` in their run specs. These are not production specifications and not the owner's artistic approval. The owner can name others | `config/characters/e2e/runs/e2e-02.json`, `e2e-03.json` |
| D6 | **fringe: another cut** (e2e-03 now wears `short02`). **`build`: measured** against BMI and waist-to-height. It is already a linear, height-independent waist-to-height scale, so a remapping would change nothing, and no new spec version was made. The broad look of e2e-02 comes from frame, `shape.waist` and height | [BUILD_CALIBRATION.md](BUILD_CALIBRATION.md) |
| D7 | **contract applied, drawing not built**: `cast[].appearance` in the production spec, validated; the production renderers do not draw it yet (S3-9), so it is refused rather than drawn as the suit | [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md) |
| D8 | **gate applied**: an appearance needs the owner's look approval for its exact inputs (`config/characters/look-approvals.json`, empty) | [PRODUCTION_APPEARANCE.md](PRODUCTION_APPEARANCE.md#look-approval-d8) |

## Visual review package

All sheets are in the repository. Where a finding has a Part V status, it is in the
[review issues page](VISUAL_REVIEW_PART4.md#part-v-status).

| Subject | Sheet | What to look at |
| --- | --- | --- |
| Visual quality per character (final Part V) | [benchmark/quality-e2e-01.jpg](benchmark/quality-e2e-01.jpg), [-field](benchmark/quality-e2e-01-field.jpg), [-helmet](benchmark/quality-e2e-01-helmet.jpg), [e2e-02](benchmark/quality-e2e-02.jpg), [e2e-03](benchmark/quality-e2e-03.jpg) | seven distances (rows) under six lights (columns) and the ID mask; the defects per character are in [STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md#results) |
| Storyboard, final Part V | [storyboard-part5.jpg](storyboard-part5.jpg) | ten frames on e2e-01-field: full, medium, close-up, clothing and equipment detail, the tablet held; studio, side and low-key light; Cycles over Three.js |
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

- **wrist device** of e2e-01-field in `present`, 1 vertex, 3.14 mm (S3-4). The belt radio is clear since the final
  Part V socket change;
- **inner layer through the outer** on e2e-02 in sit, up to 36.8 mm (S3-3);
- **e2e-03's right hand** at the garment hip in `stand` (S3-2);
- **teeth against the lips** of e2e-03 in the neutral face (S3-7);
- **ponytail crown** card gaps in low-key light (asset, S3-8).

Review findings and their status:

| Finding | Status |
| --- | --- |
| short02 grey cap | shine fixed (Part IV); e2e-02's colour: D5 |
| e2e-02 hair colour | asset colour in D1 (D5); a development colour in the final Part V (§8, §24.2), not an artistic approval |
| e2e-03 fringe | another cut: short02 (D6) |
| ponytail seams | fixed (Part IV) |
| heavy body reads broad | measured: frame, waist shape and height, not `build` (D6) |
| P0 hands | fixed by D1 (generator 1.5.0) |
| radio and belt | fixed in the final Part V (belt sockets 45° to the rear); the wrist device remains (S3-4) |
| visor | works in both renderers; look: D8 |
| presentation pose | each sheet names its pose (D2) |

## Freeze proposal

A proposal for what Stage III may rely on unchanged. **It is not declared**: it takes effect when the owner accepts
internal Stage 2.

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
- **Maintenance rule:** after the freeze, a change to a frozen interface or a stable module needs a maintenance request
  that states the defect, the evidence and the regression test. Changes that only add are allowed in Stage III.
