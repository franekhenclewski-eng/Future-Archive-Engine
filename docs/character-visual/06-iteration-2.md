# 6. Second PoC iteration — hands, clothing, helmets, locomotion, interaction, render cost

Status: **experimental — iteration 2 complete (2026-12-04); awaiting the user's visual review.** The hybrid direction (Blender for character shots, Three.js for the rest) is approved as
a development direction only. Nothing here is wired into the production pipeline, and ARCHIVE 001/002/003 are
untouched. "Verified" below means that a script or test was run and its output read, or that a rendered frame was
inspected. Judgements of appearance are the author's, not the user's acceptance.

Legend used in this file: **done+verified**, **implemented, not verified**, **proposed**, **blocked**.

Iteration 1 is described in 03-poc-results.md (results) and 04-architecture-and-migration.md (architecture). Both
documents still describe iteration 1. `FAE_CHAR_ITER=1` rebuilds iteration 1 from the same code, for comparisons.

## 6.1 What changed (summary)

| Area | Iteration 1 | Iteration 2 | Status |
|---|---|---|---|
| Hands | The body hand skinned under a painted suit; fingers fused into mittens, with no palm or knuckles | A constructed glove per hand, cut from the body hand so the fingers stay separate. Real geometry: a grip palm, rubber fingertips, a raised knuckle guard and a gauntlet over the sleeve. The sleeve is cut away under it | done+verified (renders, test) |
| Clothing | Rib bump only; the suit follows the body, so the anatomy shows through | Displaced geometric folds: inner elbow and knee, waist bunching above the belt, boot stacking, armpit diagonals. A front drape over the chest; the crotch is smoothed | done+verified (renders) |
| Chest contour | Bust shape visible through the suit | Handled by garment design: the front panel hangs from the yoke to the belt (`drape_front`), and the chest module sits on the drape surface | done+verified (lineup) |
| Helmets | One dome, gold visor | Three variants in one design language (§6.4) | done+verified (renders, test) |
| Locomotion | Constant-speed walk along a line | Footstep planner along a curved path: idle → accelerate → cruise → turn → decelerate → stop → look-around. Asymmetric arm when carrying a prop | done+verified (metrics, 4-view review, test) |
| Idle | Single breathing sine | Two-period breathing, weight shift over 6.3 s, micro-motion of head and fingers | implemented; seen in previews |
| Interaction B | Static pointing; arm rises on an arc | Timed key presses (hover → press 3 mm → hold → release), head turn to the partner, pointing on the same arc, glance back | done+verified (contact metric, preview) |
| Eevee | not usable headless | Runs headless on CPU via Mesa llvmpipe; thin-glass adaptation; irradiance bake | done+verified (benchmark) |

## 6.2 Hands and gloves

**Construction (`costume.glove`).** The glove is a copy of the body's hand and wrist (the hand zone plus 7.5 cm of
forearm), subdivided once, so every finger keeps its own geometry and weights. It deforms with the 163-bone
MakeHuman rig through the body's own weights. On top of that:

- a 1.8 mm shell offset;
- a gauntlet that ramps to +23.5 mm over the sleeve cuff;
- a raised knuckle guard (+2.2 mm, real displacement);
- reinforced fingertips (+0.6 mm).

The surface is split by isolines into four materials: glove rubber, palm grip fabric, fingertip rubber and a
painted knuckle guard. The palm side is −Z of the MakeHuman hand bones; this was verified visually after a sign
error that put the grip fabric on the back of the hand. The suit's sleeve is removed under the gauntlet
(`remove_hands`), so no suit remnants show at the wrist.

**Test poses (`handlab.py`).** Relaxed, key press, pointing, grip on a handle, and flat palm on a panel; each pose is
rendered as a close-up in a neutral studio (sheet: `hands-iter2.jpg`). The IK poses print the fingertip-to-target
error: **key press 1.8 mm, flat palm on the panel 1.9 mm** (done+verified, run log `handlab2.log`). The first run
gave 28 mm and 52 mm: the keyboard and panel were placed out of the arm's reach and the IK stretched the arm
straight. The props were moved into a natural working distance (keyboard 30 cm in front of and 38 cm under the
shoulder, panel 46 cm in front) rather than forcing the arm, and the IK poles use the corrected pole angle (§6.6).
The grip places the handle inside the closed fist, along the knuckle line, the same way carried props are attached.

**Remaining defects.**

- The thumb is a deformed body thumb with no glove-specific crease, so it looks soft in the grip pose, and it
  does not wrap around the handle: the grip reads as "holding", not as a firm power grip.
- The pointing pose is correct in 3D but reads poorly from the hand-lab camera (the index finger points almost at
  the lens); the operator's pointing in scene B, seen from the side, reads correctly.
- There is no finger self-collision; strong curls could intersect, but the test poses do not.

## 6.3 Clothing

- **Folds.** `fold_field()` is a per-vertex scalar field driving a second displacement (`fae_folds`, at most
  ±8 mm). Its components:
  - compression folds on the inner side of the elbow and knee;
  - horizontal bunching 2–11 cm above the belt;
  - stacking over the boot tops;
  - diagonal folds from the armpit;
  - a low-amplitude noise undulation.

  They are geometry, so they catch light and shadow in Cycles and Eevee.
- **Layering.** The suit, belt, harness, chest module, boots and gloves are separate parts. The gauntlet lies over
  the cuff, and the belt is skinned with the arm bones excluded.
- **Chest contour.** Handled by design rather than by flattening the body: a front panel hangs from 4 cm under the
  neck to the belt in 12 mm columns, then is smoothed (25 passes), so the garment bridges the chest the way stiff
  coverall fabric does. The chest module and markings are placed on that draped surface. Remaining: on the male
  identity the pectoral shape is still slightly visible at grazing light.
- **Crotch.** Smoothing (40 passes) and up to 12 mm of lowering remove the anatomical shape between the thighs.
- **Root-cause fix.** `_dominant` (which decides the bone zone of each vertex) used to pick the new `fae_folds`
  vertex group, whose weight is about 0.5, as if it were a bone. The torso zones were then wrong and the belt was
  stretched to the hands. Groups starting with `fae_` are now ignored.

## 6.4 Helmets

| Variant | Who | Visor | Lights | Respiratory kit | Other |
|---|---|---|---|---|---|
| `dome` | researcher | wide window (±64°), opaque gold coating | side lamps | none | brow guard, side panels, comms pod |
| `halo` | operator | widest window (±80°), **tinted transparent** visor over a hood and mask | LED strip in the brow | face mask with two filters | ridge |
| `slot` | security | narrow slit (±52°) | crown lamp | chest respirator module with filters and hoses | chin guard |

All three variants share:

- a painted polymer shell;
- a rubber visor frame;
- a brushed-metal neck ring with a rubber seal.

No variant shows an uncovered face. The transparent `halo` visor covers a hood and a mask, which keeps the identity
system free of facial animation.

## 6.5 Locomotion and idle

`locomotion.py` plans footsteps along a Catmull-Rom path, from a speed profile:

- acceleration over 1.3 s;
- cruising at 1.25 m/s;
- deceleration over 1.4 s;
- 0.7 s of idle before and 1.6 s after.

Cadence rises with speed (`0.45 + 0.34·v` cycles/s). Each step gets ±3.5 % random variation of length and timing.

**Feet**

- Feet are planted in world space with heel strike, roll and heel-off.
- A swing foot clears the floor on an arc scaled by step length.
- A foot is lifted early when the pelvis is more than 0.4 m ahead of it. This removed a 61 mm leg-reach error during
  acceleration.
- Steps are capped at 0.74 m.
- The last step brings the feet together.
- **Pelvis height.** It must drop so that both legs reach their planted feet. That drop is solved in two passes: pass 1
  records the drop each frame needs; pass 2 uses `smooth_upper()` of that curve (a running max, then a triangular
  average), which is smooth and never higher than the legs allow. The first version used the per-frame value
  directly. It had 2–3 cm kinks, which the discontinuity test found.
- The arm swing fades in over 0.5 s from the first step. Switching it on at once made the hand pop at
  ~150 m/s².

**Upper body**

- The pelvis bobs, sways and drops.
- The chest counter-rotates.
- The body leans into acceleration and into turns.
- The head leads the turn and looks around after the stop.
- An arm carrying a prop swings at 30 % of the free arm. The tablet hangs upright beside the thigh, held by its top
  edge.

**Measured on the review take.** 17 steps over 293 frames:

| Metric | Value |
|---|---|
| Planted-foot drift | 0.2 mm |
| Leg reach error in contact | 0.0 mm |
| Leg reach error in swing | 8.4 mm |
| Planted-foot float | 0.2 mm |

The new test `test_locomotion_planned_walk` adds:

- **discontinuity:** peak joint acceleration of the feet, toes, hands, head and pelvis;
- **penetration:** the lowest foot or toe bone.

Its results are in §6.10.

**Multi-angle review (`walklab.py`).** The camera tracks the walker over a gridded floor, so foot sliding is visible
by eye. Four views are available: front, side, rear and three-quarter. Workbench renders a 360 px take at 2.1 s per
image. Assessment of the side and three-quarter takes:

- start from idle, strides, turn and stop are legible;
- the feet do not slide against the grid;
- the turn leans in.

Weaknesses:

- the gait is still procedural: knee flexion during the stance phase and the toe-off push are modest, so the walk
  reads "careful" rather than natural;
- there is no secondary motion of the backpack or tablet.

**Idle (`idle2`).** Two-period breathing, a weight shift every 6.3 s, small head drift and finger motion. It is used
in the lineup and in scenes A and B.

## 6.6 Interaction (scene B)

Timeline at 30 fps, 2.4 s:

| Time | Researcher | Operator |
|---|---|---|
| 0–0.3 s | settles, leans | idle |
| 0.55 / 1.05 / 1.5 s | presses keys (8,0), (9,1), (8,1): hover, 3 mm press held 0.14 s, release | |
| 0.8–1.7 s | | points at the screen; the arm rises on an arc (the iteration-1 fix is kept) |
| from 2.0 s | turns her head to the operator | |
| 2.15–3.1 s | | glances back at the researcher |

The fingertip-to-key error is measured on every press:

- the test `test_interaction_contact` checks each press;
- in the final preview the error over all pressing frames is 0.6–2.0 mm.

An earlier key, (7,0), was out of the left hand's reach (58.8 mm error), so the key layout was changed rather than
stretching the arm.

**Elbow fix.** The first full-resolution still (f36) showed the typing elbow raised to shoulder height. Measuring
the arm showed why: `arm_ik` used a pole angle of −90°, which on this arm chain does not turn the elbow towards the
pole. 180° does; this was checked for four angles and two poles, logging the elbow position each time. Typing now
uses 180° with a back/down pole, which puts the elbow about 21 cm under the shoulder, beside the body.

Standing closer to the console was also measured. It raised the elbow further, and the body front reached the
desk edge, so it was rejected.

The iteration-1 default (−90°) is unchanged, so `FAE_CHAR_ITER=1` still reproduces iteration 1. The operator's
pointing arm and the wrist check in scene A still use the old angle. They read correctly in the previews, but they
have not been re-tuned.

## 6.7 Render engines — benchmark on identical scenes

### Setup

The test is a fair comparison:

- **Scene:** the iteration-2 build of scene A — the same character, set, lights, camera (40 mm) and frame for every
  engine.
- **Image:** 540×960 (half of 1080×1920) on this machine (4 vCPU Xeon @ 2.3 GHz, no GPU).
- **Command:** `poc/character-visual/tools/bench_render.sh A 0.5 1`. Raw timings are in
  `output/poc-character/bench/results.tsv`.
- **Quality score:** SSIM and PSNR against Cycles 128 (`poc/character-visual/tools/imgcompare.py`).
- **Three.js:** the same character exported to GLB (198 146 triangles, flat PBR approximations of the procedural
  materials). The set was rebuilt by hand in `threejs-glb/page.html` with the same camera, and rendered by
  SwiftShader in headless Chromium.

Sheet: `docs/character-visual/engine-benchmark-A.jpg`.

### Results

| Engine / settings | s per frame at 540×960 | SSIM / PSNR vs Cycles 128 | Notes |
|---|---|---|---|
| Cycles 128 samples, volumetric haze, denoised | 306 | reference | |
| **Cycles 32, haze, denoised** | **88** | **0.993 / 43.3 dB** | indistinguishable from 128 by eye |
| Cycles 32, haze, volume step ×4 | 77 | 0.993 / 43.3 dB | 12 % faster, no visible loss |
| Cycles 16, no haze | 28 | 0.860 / 27.6 dB | loses the atmosphere; fine for motion checks |
| Eevee 64 "high" (ray tracing, fast GI, volumetrics) | 1341 | 0.816 / 22.1 dB | software GL: about 15 s per sample |
| Eevee 16 "standard" | 118 | 0.795 / 21.6 dB | sparkle noise on the suit, darker |
| Eevee 8 "draft" | 69 | 0.783 / 21.3 dB | as above |
| Three.js GLB, SwiftShader (no AO/DOF/post) | 0.28 (0.82 at 1080×1920) | 0.703 / 15.3 dB | flat look; tank lighting and haze missing |
| Three.js production engine, final quality (AO, DOF, reflections) | ~3 (1080×1920) | not comparable: different character asset | docs/PERFORMANCE.md |

Building the scene took 26–30 s before each render. The Eevee light-probe bake took a further 11.5 s.

### Findings

- **Eevee is not an option on this machine.** It runs through Mesa llvmpipe, a software rasteriser. It is slower
  than Cycles at every quality level, and its image is noticeably different: darker, with sparkle noise on the
  rough fabric. Eevee's advantage exists only on a GPU. That claim is not measured here; no GPU is available.
- **Cycles 32 with denoising is the quality/cost optimum.** 128 samples buy nothing visible. Increasing the volume
  step rate is a free 12 %.
- **The haze is the single largest cost:** 16 samples with haze ≈ 50 s, without haze 28 s.
- **Correction to iteration 1: the Three.js frame time was under-measured.** Iteration 1 used `gl.finish()` to time the Three.js frame
  and reported 0.15 s; Chromium returns from it without waiting for its GPU process. With a forced read-back, the
  real cost is 0.82 s at 1080×1920 for this asset without post effects. Three.js stays two orders of magnitude
  cheaper than Cycles, but the picture is far from it (SSIM 0.70).

## 6.8 Full-film estimates from the actual projects

### Inputs

- **Frame counts** come from the projects themselves: `format.fps` is 30 (the schema default; no project
  overrides it), and the shot durations are read from each `project.json`.
- **Character shots** are the shots that list `characters`:

| Film | Character shots | Duration |
|---|---|---|
| 001 | S03, S04, S06, S08, S09 | 20.6 s of 43.2 s |
| 002 | S03, S04, S06, S07, S08 | 19.4 s of 38.4 s |
| 003 | S01, S03, S05, S07, S08 | 18.6 s of 38.0 s |

- **Frame costs** are measured on this machine at 1080×1920:
  - Cycles 32 with haze: 396 s, the average of scenes A / B / C in iteration 2 (339 / 330 / 520 s; the hall in
    scene C is the most expensive);
  - Cycles 128: 1102–1327 s (iteration 1, average 1196 s);
  - Cycles 16 without haze: 128 s, an estimate (the half-resolution measurement × 4, scaled by the same scene
    average).
- **Other shots** in the hybrid use the Three.js production renderer, at ~3 s per frame.

Command: `python3 poc/character-visual/tools/film_estimate.py --cost ...`

### Render time on this machine (4 vCPU, no GPU), wall clock

| Film | Frames (all / character) | Cycles 128: whole / hybrid | **Cycles 32: whole / hybrid** | Cycles 16 no haze (est.): whole / hybrid |
|---|---|---|---|---|
| ARCHIVE 001 | 1296 / 618 | 431 h / 206 h | **143 h / 69 h** | 46 h / 23 h |
| ARCHIVE 002 | 1152 / 582 | 383 h / 194 h | **127 h / 65 h** | 41 h / 21 h |
| ARCHIVE 003 | 1140 / 558 | 379 h / 186 h | **125 h / 62 h** | 41 h / 20 h |

Iteration 1 used "a 60-second film is 1440 frames". The real films are 38–43 s, and only about half of their frames
show characters. **Even so, the hybrid at the chosen quality takes 62–69 hours per film on this machine. That is not
a production option here.** It is a feasible overnight job only on much faster hardware (§6.9).

The per-scene spread is large: scene C costs 1.5× scene A. A real film's mix of sets would move these numbers by
about ±25 %.

## 6.9 Render budgets and hardware / cloud cost (research only — nothing bought or rented)

**Budgets (proposed; per frame, this machine unless stated):**

| Use | Settings | Budget | Measured |
|---|---|---|---|
| Look-dev still | Cycles 16, no haze, 540×960 | ≤ 60 s including build | 28 s + 28 s build |
| Motion preview | Cycles 8, no haze, 324×576 | ≤ 12 s/frame | A 8.6 s, B 11.2 s (+ 1–2 min build) |
| Walk/motion review | Workbench, 288–360 px, 4 views | ≤ 3 s per image | 2.1–2.3 s |
| Final character frame | Cycles 32 + denoise, haze, 1080×1920 | ≤ 60 s/frame (so that one film's character shots finish overnight, ≤ 10 h) | 330–520 s: **over budget by 5.5–9×** on this machine |
| Non-character frame | Three.js production, final | ≤ 5 s | ~3 s |

**Hardware options.** Research only: nothing was bought, rented or subscribed to. Third-party figures were read on
2026-12-04 and are estimates, not measurements on this project.

| Option | Basis | Estimated Cycles-32 frame (1080×1920) | Hybrid render per film (≈ 600 character frames) | Cost |
|---|---|---|---|---|
| This machine (4 vCPU Xeon 2.3 GHz) | measured | 330–520 s (average 396 s) | 62–69 h | already available |
| Desktop 16-core CPU (Ryzen 9 7950X class) | Blender Open Data CPU score ≈ 600; BMW27 ≈ 50 s. Estimated at 5–8× this machine (4× the cores, ~2× the clock) | 50–80 s | 8–14 h | purchase (needs approval) |
| One RTX 4090 (OptiX) | Blender Open Data median ≈ 13 000 (Blender 3.6), ~20× the 7950X. Estimated at 100–160× this machine | 2.5–4 s | 25–40 min | purchase, or cloud ~$0.34–0.74/h (RunPod community/secure), ~$0.13–0.80/h (Vast.ai marketplace) → **well under $1 per film** at these rates |
| RTX 5090 | ~36 % faster than the 4090 in the Blender benchmark | 1.8–2.9 s | 18–30 min | purchase |
| Cloud L4 (24 GB) | RunPod ~$0.43/h vs GCP ~$1.15/h | slower than a 4090 (not quantified here) | — | paid service (needs approval) |

How the GPU estimate was made: (open-data GPU score ÷ open-data CPU score of a 16-core desktop) × (desktop ÷ this
machine). Two independent ratios multiply, so the error bars are wide. **Before any decision, one paid hour on a
cloud GPU with this exact scene would replace the estimate with a measurement.** That costs under $1, but it is a
paid service and needs the user's approval.

Other cost factors that are not in the table:

- data transfer: the CC0 assets are 7.8 MB; scene builds are code, so only the frames come back;
- Blender is free;
- a GPU would also make Eevee viable (it runs ~1–2 orders of magnitude faster on a GPU than on llvmpipe; not
  measured here).

Sources:

- tomshardware.com — "RTX 5090 beats RTX 4090 by 36 percent in the Blender benchmark"; "Blender 4 released and
  tested";
- openbenchmarking.org/result/2403273-PTS-2403264P75 (7950X BMW27);
- tech.yahoo.com — AMD Ryzen 9 9950X engineering-sample article (Blender CPU scores);
- hostinger.com — cloud GPU pricing tutorial;
- vast.ai/blog — "How much does it cost to rent a GPU in the cloud";
- spheron.network — "GPU cloud pricing comparison RunPod vs Vast.ai 2026";
- dev.to — "Cloud GPU pricing compared: RunPod vs Vast.ai vs Lambda Labs 2026".

**Recommended render strategy (proposal).**

- **Now, on this machine:**
  - keep Three.js for all drafts and all non-character shots;
  - use Cycles 32 for stills, thumbnails and look-dev;
  - use Workbench for motion review.
- **For a final film with the new characters:**
  - render the character shots with Cycles 32 + denoise (volume step ×4) on a GPU;
  - the measured quality gap between 32 and 128 samples is negligible (SSIM 0.993), so 32 is the default;
  - **this requires the user's approval of a hardware purchase or a paid cloud budget.**
- **Not recommended:** Eevee on CPU; 128-sample Cycles; rendering whole films in Cycles. Character-free shots gain
  little from path tracing at 100× the cost.

## 6.10 Validation

### Blender tests (`poc/character-visual/blender/tests.py`)

The suite now has 15 tests, 4 of them new:

| New test | What it checks | Latest result |
|---|---|---|
| `test_gloves_cover_separated_fingers` | every fingertip is within 12 mm of the glove; no webbing between index and middle finger; the suit is cut away from the hand | tips ≤ 3.3 mm, finger gap 9.2 mm, suit 120 mm from the palm |
| `test_helmet_variants` | each variant has a shell, visor, frame and brow guard, and no empty part; chin guard and respirator follow the variant table; the part sets differ | dome 14, halo 14, slot 17 parts |
| `test_locomotion_planned_walk` | **sliding** (planted-foot drift < 3 mm); **floating** (< 3 mm); **reach** (contact < 3 mm, swing < 15 mm); **penetration** (foot and toe bones never more than 10 mm under the floor); **discontinuities** (frame-to-frame acceleration: hands, head and pelvis < 15 m/s², feet < 40 m/s²) | drift 0.2 mm, float 0.2 mm, swing reach 11.0 mm, body peak 9.5 m/s², feet 29.0 m/s², lowest foot bone +13 mm |
| `test_identity_records_v2` | every identity is costume v0.2.0, names an existing helmet variant, and hashes uniquely | 3 unique hashes |

**The new test found a real defect.** Its first run failed with a 97.8 m/s² jump of the left hand at frame 39.
Tracing the frames showed two separate causes:

- the arm swing switched on at the first step;
- the per-frame pelvis drop had 2–3 cm kinks.

Both were fixed (§6.5) and the test now passes.

**Full suite, final run after all iteration-2 changes (2026-12-04): `RESULT 15/15 passed`, exit code 0.**

| Test | Result | Time |
|---|---|---|
| test_assets_match_manifest | 22 files verified | 0.0 s |
| test_skeleton_and_weights | 163 bones, 13380/13380 vertices weighted, height 1.662 m | 0.5 s |
| test_costume_roles | researcher 48, operator 44, security 46 parts | 92 s |
| test_materials_have_flat_fallback | 6 materials | 0.2 s |
| test_identity_hash | researcher 756168f2…, operator 0b45223c… | 0.0 s |
| test_placement_ground_contact | lowest worn point 0.00 mm | 30 s |
| test_interaction_contact | fingertip-to-key 1.7, 1.8, 1.7 mm (with the corrected typing elbow) | 172 s |
| test_walk_footlock_and_knees | drift 0.0 mm, reach 0.0 mm, knees forward 104/104 | 43 s |
| test_camera_frames_character | head and both feet inside 9:16 | 30 s |
| test_renderer_smoke | Cycles CPU render, 11174 bytes | 33 s |
| test_version_compatibility | Blender 4.5.17 LTS | 0.1 s |
| test_gloves_cover_separated_fingers | tips ≤ 3.3 mm, gap 9.2 mm, suit 120 mm from palm (L and R) | 29 s |
| test_helmet_variants | dome 14, halo 14, slot 17 parts | 82 s |
| test_locomotion_planned_walk | 11 steps / 211 frames; drift 0.2 mm, float 0.2 mm, swing reach 11.0 mm, body 9.5 m/s², feet 29.0 m/s², lowest foot bone +13 mm | 122 s |
| test_identity_records_v2 | 3 unique hashes (researcher-hb04, operator-ops11, security-sec02) | 0.0 s |

### TypeScript

`npm run check` (tsc + vitest): 29 files, 194 tests, green. Final run: 34.7 s, while the Blender suite was using
the CPU at the same time; the encode test (below) passed under that load.
`tests/character-visual-poc.test.ts` now also checks the new manifest fields: `name`, `commercialUse`, per-file
`size` and `totalSize`.

### Encode-test timeout: cause, then fix

`tests/encode.test.ts` checks that the delivery and review encodes are bit-reproducible. Each case does two x264
encodes and two decodes of a noisy 1.5 s 1080×1920 clip, under vitest's 60 s per-test timeout, while other test
files run in parallel.

Measured on this machine:

| Encode | Idle | Under Blender load |
|---|---|---|
| `slow` preset, 1080×1920, 1.5 s | 9.9 s | 16.1 s |
| `veryfast`, 1080×1920, 1.5 s | 1.2 s | 2.3 s |
| `slow`, 540×960, 1.0 s | 1.6 s | — |

The test's real cost, two `slow` encodes plus decodes, is about 22 s when the machine is idle and well over 35 s
under load. Together with parallel test files and slow-preset lookahead threads this reached the timeout. **Cause:
the test input is 4× larger than what the property under test needs.** It is not a code regression.

The property under test is that the argument set is deterministic: CRF without VBV. Frame size does not matter for
that. A control run at 540×960 shows the smaller test still detects the regression:

- with `-maxrate/-bufsize` (VBV), three encodes gave three different MD5s;
- without VBV, two encodes gave identical MD5s.

The test now uses 540×960. It runs in 6.8 s when the machine is idle, and in 11.5 s while Blender renders a preview in
parallel (load average ~2.7). There, the full `npm run check` passed with 29 files and 194 tests in 38 s. The
timeout was not raised.

### Visual regression workflow

`poc/character-visual/tools/imgcompare.py BASE CAND --regress --threshold 0.97` returns non-zero when SSIM drops below the threshold
and writes a heat map. A fixed reference is a deterministic render: the same build, frame, seed and samples.

1. Render the reference.
2. Make the change.
3. Re-render.
4. Compare.

A drop below the threshold must be explained by an intended change; it is never "accepted" automatically.
`FAE_CHAR_ITER=1` rebuilds the previous iteration for side-by-side sheets.

This iteration's comparisons:

| Comparison | Result |
|---|---|
| Benchmark renders against Cycles 128 | §6.7 |
| Line-up iteration 1 vs 2 | sheet `lineup-iter1-vs-iter2.jpg` |
| Fold diagnosis | full / no folds / no drape renders; the cause was found from those, not guessed |
| Scenes A/B/C: current engine vs iteration 1 vs iteration 2 | sheet `comparison-iter2.jpg` (below) |
| Hands, five test poses | sheet `hands-iter2.jpg` (§6.2) |
| Walk from four angles; motion strip | sheets `walk-4view-iter2.jpg`, `motion-sheet-iter2.jpg` (§6.5) |

**`comparison-iter2.jpg`.** All three columns are full-resolution (1080×1920) frames.

- *Current engine*: frames of the real ARCHIVE shots. Their cameras and sets differ from the PoC scenes, so this
  column compares the character and the general look, not the same shot.
- *Iteration 1 / 2*: identical cameras and sets. In C, iteration 2 is shown at f90, mid-walk, while iteration 1 is
  at f30; the planned walk (start, turn, stop) puts the character at a different place on the same frame number.
- *B, iteration 2*: the re-render after the elbow fix (§6.6). The typing elbow is beside the body, not at shoulder
  height.
- *Visible differences, iteration 1 → 2* (author's reading): gloves with separate fingers; layered chest rig and
  folds; helmet variants with brow lights (halo on the operator); the tablet carried at the side in C; the
  researcher leaning into the console in B.
- *No T-poses*: no T-pose appears in the nine frames or in the walk and motion sheets (the frames that were inspected).

**Human review is still required.** The visual judgements in this file are the author's. The user's assessment
is recorded separately and is not implied by any passing check.

### Identity consistency

The identity hash covers the identity record and the role definition. Iteration 2 adds the helmet variant to the
role, so these are the costume v0.2.0 hashes. Any change to a record or a role changes its hash, which is how a
continuity check notices it.

| Identity | Hash |
|---|---|
| researcher | `756168f20a2834d0` |
| operator | `0b45223c7001ffca` |
| security | `97be7a028098eea3` |

The same identity builds the same character in every scene (A, B, C, line-up, hand lab, walk lab): one code path,
`scenes.character(name, identity)`.

## 6.11 Asset licences (re-verified) and storage strategy

**Licences (re-checked in this iteration).** All 22 third-party files match their pinned sha256. Each of them is
CC0:

| Asset | Licence evidence |
|---|---|
| `base.obj` | Header: "explicitly released as CC0 in september 2020" |
| `default.mhskel` | `"license": "CC0"` |
| `default_weights.mhw` | `"license": "CC0"` |
| The 18 macro targets | CC0 headers |
| MakeHuman `LICENSE.md` | Section C: assets CC0, output unrestricted |

The data sits in `assets/cache/makehuman/` (7.8 MB). It is fetched by `fetch_assets.sh` (now `scripts/fetch-makehuman.sh`) and gitignored.

Everything else is original project code: the suit, gloves, helmets, materials and sets. Blender is GPL, which
covers the program but not the files or images it produces. No textures, HDRIs, models or sounds were downloaded.

The manifest `poc/character-visual/assets.manifest.json` → `src/engines/cycles/assets.manifest.json` (moved in iteration 3) now records, for every asset:

- `name`, `version`, `source`, `licence`, `licenceEvidence`, `commercialUse`;
- per file: `path`, `sha256`, `size`;
- `totalSize`.

`tests/character-visual-poc.test.ts` checks every field.

**Storage strategy for outputs.**

| What | Size | Where | Why |
|---|---|---|---|
| Code, specs, manifests, docs | small | git | source of truth |
| Contact / comparison sheets | 0.1–0.5 MB JPEG each | git, `docs/character-visual/` | review evidence travels with the change (CLAUDE.md allows small JPEG sheets) |
| CC0 source assets | 7.8 MB | `assets/cache/` (gitignored); reproducible by `fetch_assets.sh` (now `scripts/fetch-makehuman.sh`) with pinned hashes | no need to version a third-party copy |
| Stills, frame sequences, previews, review MP4s | 1–100 MB per take | `output/` (gitignored), regenerated from code | derived data; deterministic builds make it reproducible |
| Final deliverables (approved films only) | ~50 MB per film | outside git: a release asset or the user's own storage | delivery, not source |

**Git LFS — evaluated, not recommended now.** GitHub Free and Pro include 10 GiB of LFS storage and 10 GiB of
bandwidth per month. Beyond that, LFS is metered ($0.07/GiB-month storage, $0.0875/GiB bandwidth), or blocked when
no payment method is on file (docs.github.com, "Git LFS" billing page, read 2026-12-04). Every fresh cloud session
clones the repository and pulls LFS objects, so bandwidth would be used up quickly by render outputs that can be
regenerated anyway.

LFS would make sense only for assets that cannot be regenerated, such as scanned or purchased models, recorded
narration or licensed music. Each of these needs the user's approval, and none exists today. Adopting LFS later is
a non-destructive change (`git lfs track` for new paths). Migrating existing history would need a history rewrite,
which is not proposed.

## 6.12 Limitations

- **Procedural motion, no motion capture.** Gait, idle and gestures are hand-built functions. They are clean by
  every metric, but they read "careful" rather than natural:
  - weak stance-phase knee flexion;
  - no toe-off push;
  - no secondary motion on the backpack, hoses or tablet.

  Real natural motion needs CC0 or licensed mocap clips plus retargeting. That is a licence and size question for
  the user; none was downloaded.
- **No cloth simulation.** The folds come from a designed displacement field, not from simulation. They are
  convincing at medium distance, subtle at long distance, and they do not respond dynamically to motion.
- **Hands.**
  - There is no finger self-collision.
  - The glove thumb has no dedicated crease.
  - The grip pose places the prop in the fist; the fingers are not solved against the prop surface.
- **Faces.** All variants hide the face by design. A visible face would need a separate head and face pipeline,
  which is not started.
- **Body.**
  - A slight pectoral shape still shows on the male identity at grazing light.
  - The body proportions come from the MakeHuman macro targets only.
- **Eevee on CPU** renders through Mesa llvmpipe, which works but is software rasterisation. Its timings are not
  representative of Eevee on a GPU, which is typically one to two orders of magnitude faster.
- **Hardware numbers for other machines** (§6.9) are third-party benchmark medians and list prices read on
  2026-12-04. They are estimates, not measurements on this project's scenes.
- **One machine.** Every measurement in this file comes from one 4-vCPU Xeon @ 2.3 GHz with no GPU and 15 GB RAM.
  Some runs overlapped with other work; where that happened it is noted.

## 6.13 Status of the recommendation

| Item | Status |
|---|---|
| CC0 MakeHuman body + 163-bone rig, sha256-pinned, licence re-verified | **validated** (tests, manifest) |
| Constructed gloves, folds, chest drape, three helmet variants | **validated as a PoC** (renders + tests); **not production-ready**: no cloth sim; the PoC look still needs the user's review |
| Footstep-planned locomotion with metrics | **validated as a PoC** (metrics, 4-view review, discontinuity test); **not production-ready**: procedural, no mocap |
| Timed interaction (typing, pointing, gaze) | **validated as a PoC** (contact 1.7–1.8 mm in the test, typing elbow corrected and re-rendered); operator pointing pole not re-tuned |
| Cycles 32 + denoise as the character-shot renderer | **validated on quality** (SSIM 0.993 vs 128); **cost not viable on 4 vCPU** for whole films (§6.8) |
| Eevee on this machine | **rejected** (slower than Cycles and worse; measured) |
| Hybrid: Cycles for character shots, Three.js for the rest | **experimental, approved as a development direction only**. Production use **needs approval**, with the hardware decision of §6.9 |
| A GPU or cloud rendering budget | **needs approval** (paid). Nothing bought or rented |
| Mocap library for natural motion | **needs approval** (licence and download size). Not downloaded |
| Wiring the PoC into `src/engines/character` / the production runner | **proposed**, not started; ARCHIVE 001/002/003 untouched |
| Final-quality renders of ARCHIVE films with the new characters | **blocked** on script approval and hardware decision |
