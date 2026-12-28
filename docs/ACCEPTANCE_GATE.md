# Visual quality acceptance gate (Part 4, §8)

Internal Stage 1 (rendering system and visual quality; global stage 1, with its technology work in global stage 2)
is complete only when every criterion below is met. Passing the automated tests is necessary but not sufficient
(brief §8). This file records each criterion's evidence and its honest status at the end of Part 4. Where a
criterion is not met, it is an outstanding limitation, not a footnote.

Statuses:
- **met**: the evidence shows it on this machine;
- **partly met**: the mechanism exists and works, but the evidence is incomplete or shows known gaps;
- **not met**: missing, or waiting for something outside this work (a person's review, an approval).

Every number here was measured on this machine: 4 vCPU Xeon @ 2.1 GHz, 16 GB, no GPU, no EGL, Three.js r187 on
SwiftShader, Blender 4.5.17 Cycles on CPU. Verified again in Part 4 (`machine` in every benchmark report).

| | Criterion | Status |
|---|---|---|
| A | Single-shot quality | partly met |
| B | Sequence quality | partly met |
| C | Cross-scene consistency | partly met |
| D | Material consistency | partly met |
| E | Reproducibility | met |
| F | Visual defect detection | met, within the listed limits |
| G | Regression protection | met |
| H | Renderer reliability | met, with documented gaps |
| I | Performance and stability | met for the measured envelope |
| J | Human visual review | **met**: accepted by the owner on 2026-12-06 (internal Stage 2 Part II brief §0) |

**Verdict (2026-12-06): internal Stage 1 is accepted.** The owner approved criterion J in the internal Stage 2
Part II (global stage 3) brief (§0) and decided the six open questions
([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md)). A–D keep their documented gaps:
the owner accepted them as they are, and they stay listed as limitations. The acceptance is the owner's decision,
not a conclusion from the metrics, and it is not an acceptance of global stage 1 or 2.

Until 2026-12-06 the verdict read: "Stage 1 is not complete. J needs the owner's review of the sheets and sequences
below." The sections below are unchanged evidence from Part 4.

---

## A. Single-shot quality — partly met

**Evidence**
- The reference library: 12 controlled scenes in both renderers, with measurements per region
  ([REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md), sheet `reference-scenes/reference-library.jpg`). They cover the lab,
  control centre, corridor, plant room, exterior, night, smoke, steam, metal and glass, material close-up, depth of
  field, rim light and direct/indirect light.
- Look library components (lighting rigs, PBR presets, atmospheres, lenses, grades), versioned and shared by both
  renderers ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)).
- Production QC exposure/readability verdicts and the shot-QC frame checks on every shot.

**Gaps**
- Three.js and Cycles differ measurably in several scenes:
  - dense media (S08: in-scattering exists in Three.js only as an opt-in pass that overshoots,
    [ATMOSPHERE.md](ATMOSPHERE.md));
  - the S10 sky dome;
  - S12's front fill.

  Each is classified in [REFERENCE_SCENES.md](REFERENCE_SCENES.md) and [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).
- "Convincing cinematic" is a judgement. The metrics show coherence (exposure, contrast, colour, readability), not
  convincingness. That part is J.

## B. Sequence quality — partly met

**Evidence**
- **Cycles:** the temporal benchmark on three controlled moving sequences (walk + dolly, steam + orbit, close-up +
  push at f/2) against a 128-sample reference ([TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md)). The current defaults
  (denoised, fixed seed) are temporally the best settings measured. An animated seed raises static flicker up to
  5.9×.
- **Three.js:** shot QC on every ARCHIVE 001 preview shot and on the `high` render of the temporal testbed
  (section I). After calibration, no shimmer or grain finding remains beyond the grade's own film grain. The
  remaining findings are light cues, flashes and blinking indicators, for review ([SHOT_QC.md](SHOT_QC.md)).

**Coverage of the brief's §5 list**

| §5 item | Measured by | State |
|---|---|---|
| flickering | shimmer (shot QC); static flicker, 2nd difference (temporal) | automated |
| exposure instability | exposure-jump (shot QC); mean drift (temporal) | automated |
| volumetric instability | shimmer and grain in smooth regions; S02 steam sequence | automated |
| denoiser artifacts | temporal error vs reference; shimmer | automated (Cycles) |
| reflection instability | temporal error includes the glossy floor (S01) and metal (S02) | indirect: no region-specific reflection metric |
| shadow instability | popping (tile impulses); temporal error | automated, review needed (motion looks alike) |
| texture crawling | temporal error on S03 (fabric, composite detail, push-in) | automated (Cycles); Three.js: shimmer only |
| geometry popping | popping | automated, review needed |
| depth-of-field changes | focus (sharpest tile per frame) | per-frame only; no focus-pumping metric |
| motion blur consistency | — | **not covered**: motion blur is off in every profile, so there is nothing to measure yet |
| character-material stability | colour-shift (whole frame); figure region in lookref | **partly**: no per-frame figure matte in sequences |
| frame-to-frame colour changes | colour-shift (shot QC) | automated |

**Found:** an open temporal defect in Three.js. Under an orbiting camera (temporal testbed S02, high tier), the
helmet's rim glint and its bloom halo flicker; the frame mean oscillates 16.5–19.2. The flicker is confined to the
glint's tiles. The internal Stage 2 Part I ablation measured the cause: specular aliasing of a sub-pixel highlight,
amplified by bloom. Supersampling reduces the flicker but does not remove it. The defect is not fixed: a fix changes
every glossy surface and needs an opt-in version and a sequence test
([engine-evaluation/STAGE1_REVIEW.md](engine-evaluation/STAGE1_REVIEW.md#3-the-s02-helmet-glint-flicker-threejs)).

**Gaps:** reflection-specific and character-region temporal metrics; DOF pumping; motion blur (off). No person has
reviewed the sequences in motion yet (J).

## C. Cross-scene consistency — partly met

**Evidence**
- One house grade (`style.ts`, `archive-legacy@1.0.0`) and one view transform per look, the same in both renderers
  ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)).
- The Visual Bible's palette, light motivation and exposure rules. Production QC's per-shot exposure verdicts and
  the ±0.3-stop rule within a scene.
- The ARCHIVE 001 contact sheet and the reference library sheet: one visual language across 12 scenes.

**Gaps:** no automated cross-scene metric beyond exposure (for example colour temperature or contrast drift between
shots of one scene). The judgement is visual (J).

## D. Material consistency — partly met

**Evidence**
- Shared PBR presets ([MATERIALS.md](MATERIALS.md)).
- The material and metal/glass scenes (S03, S06) under one set of lights in both renderers.
- The reflective-region measurements in every lookref, and the close-up push sequence (S03 temporal).

**Gaps**
- Reflections differ between renderers by design: environment probe versus path-traced
  ([RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md)).
- The materials are tested under the reference scenes' lights, not swept systematically across lighting setups.

## E. Reproducibility — met

**Evidence**
- Content-addressed shot cache: `visualShotKey` covers the runtime bundle, the visual spec, the cast, the contact
  model and the tier version.
- The Cycles fingerprint covers the adapter sources, asset pins, profile and Blender version.
- Versioned snapshots of look components and quality tiers (`snapshots.json`, `quality-snapshots.json`), tested.
- `production.json` history records the profile version and hash of every run.
- Blender scene builds are reproducible through the build cache. Warm equals cold at RMSE 0; uncached builds were
  never bit-identical, because of face order ([PERFORMANCE.md](PERFORMANCE.md)).
- The reference library hashes each scene's configuration (`configHash`). **Measured:** S01 (lab) and S11
  (industrial) were rendered again in both renderers (run `20261206-161120`, after a container restart, with the
  Cycles build cache warm). `reference-library check` gives `matches`, and every region's luminance and Lab are
  identical to the recorded reference (0.000 %, ΔE 0.0000).

## F. Visual defect detection — met, within the listed limits

**Evidence:** shot QC with four classes, regions, explanations and annotated sheets ([SHOT_QC.md](SHOT_QC.md)):
- 20 tests on synthetic defects (blank, corrupt, magenta, frozen, jumps, shimmer, popping, fireflies, grain, focus,
  colour shift, silhouette, grain floor, renderer-aware fireflies);
- calibrated on real lossless Cycles sequences (clean settings pass, raw 16 samples fails on three counts) and on
  ARCHIVE 001 previews.

**Limits:**
- intersections, missing shadows, reflection and material correctness, and texture stretching are not automated
  (`NOT_AUTOMATED`, always listed for review);
- detectors cannot tell a light cue from a light popping by mistake;
- shot QC is a report, not a production gate (making it one changes existing films' readiness and needs the owner's
  decision).

## G. Regression protection — met

**Evidence**
- ARCHIVE 001–003 use no look, no experimental component and the 1.0.0 tiers. Their cache keys equal the
  pre-Part-4 formula (tested), so no shared change re-renders or alters them silently.
- The validator refuses experimental components in ARCHIVE productions.
- Every new feature is opt-in with no default: falloff, probe cap, in-scattering, BT.709, contact model 3 (removed
  since: locomotion 2.0.0 took its place, [FOOT_CONTACT.md](FOOT_CONTACT.md#history-contact-models-1-2-and-3)), grip, `high`.
- Snapshot tests fail on any change to a published component or tier.
- The reference library's `check` compares a new render with the recorded references (`referenceQc`: 5 %
  luminance, ΔE 2). It was exercised on a fresh render of two scenes: `matches` (section E).
- `libraryIssues` fails when a reference scene changes without a new version.
- Cross-renderer parity rerun after all Part 4 changes, with the baselines' frames
  ([BENCHMARKING.md](BENCHMARKING.md#parity-verdicts-srcenginesqcparity-verdictts)):
  - material testbed: acceptable, unchanged (S01 renderer 1.307 against the recorded 1.321);
  - hybrid testbed: S02 and S03 identical to Part 3 (no regression, nothing resolved);
  - S01, measured for the first time, was outside the figure limit (new). Its cause was isolated (unoccluded
    Three.js ambient, the same as S02's) before it was recorded as known.

## H. Renderer reliability — met, with documented gaps

**Evidence**
- The scene contract (1.4.0, zod) and the adapter report what Cycles cannot reproduce. Shot-specific backend
  selection with logged fallback ([HYBRID_ARCHITECTURE.md](HYBRID_ARCHITECTURE.md)).
- The final-delivery guard (`assertDeliveryProfile`) and the Cycles ladder check refuse a final run on anything but
  the published final profile.
- The full reference run rendered all 12 scenes in both renderers without error (run `20261206-131419`).
- Both parity testbeds re-rendered in Cycles and Three.js without error (runs `20261206-163626`, `20261206-165007`).

**Gaps:** the ones listed in [HYBRID_ARCHITECTURE.md](HYBRID_ARCHITECTURE.md#gaps-measured-documented-not-hidden):
- set lights are not shared definitions;
- the sky dome is not exported;
- Three.js has no media transport;
- particles are Three.js-only;
- the ambient and shadow policies differ (Three.js: unoccluded ambient, one shadowed light per set), which keeps
  the hybrid testbed's figures 1.3–2.1× brighter in Three.js (known gaps, doc 09 §9.2.6).

## I. Performance and stability — met for the measured envelope

**Evidence**
- [PERFORMANCE.md](PERFORMANCE.md), `config/render-benchmarks.json`, the benchmark history
  (`docs/benchmarks/history.jsonl`), the temporal benchmark's frame times and peak memory, and the `high`-tier
  measurement in [QUALITY_PROFILES.md](QUALITY_PROFILES.md#measured-cost).
- Resumption: shots and Cycles frames resume by content key. The Blender build cache cuts about 30 s per character.
- One Blender process at a time; worker memory budgets per tier.

**Limits**
- Only CPU was measured. No GPU figure here is a measurement, and none is claimed.
- A final film takes about 20–25 min in Three.js. A Cycles final is much longer and is approval-gated; none was
  rendered in Part 4.

## J. Human visual review — met (owner's acceptance, 2026-12-06)

**Material prepared for review** (all small JPEGs in `docs/`; full-size outputs are rebuilt by the commands in each
document):

| What | Where |
|---|---|
| Reference library, 12 scenes, Three.js against Cycles | `docs/reference-scenes/reference-library.jpg` |
| Temporal sequences (row per setting) | `docs/reference-scenes/temporal-reference.jpg` (2026-12-28: `temporal-reference-20261228.jpg`); the MP4s in `output/_bench/temporal/<run>/` |
| In-scattering: before, pass, Cycles | `docs/reference-scenes/inscatter.jpg` |
| Shot QC findings on ARCHIVE 001 | `docs/reference-scenes/shot-qc-archive-001.jpg` |
| Falloff, probe cap, ambient calibration, look versions | `docs/reference-scenes/*.jpg` |
| ARCHIVE 001 contact sheet | `docs/archive-001-contact-sheet.jpg` |

**What a person must decide:**
- whether the frames are convincing (A);
- whether the sequences hold up in motion (B);
- whether the remaining Three.js–Cycles differences are acceptable per scene (A, D);
- the opt-in decisions A–F in [engine-evaluation/PART4_DECISIONS.md](engine-evaluation/PART4_DECISIONS.md), and the
  six internal Stage 1 decisions in [engine-evaluation/STAGE1_REVIEW.md](engine-evaluation/STAGE1_REVIEW.md#9-the-six-decisions-decided-2026-12-06-see-stage1_decisionsmd)
  (open at the time; since decided: [engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md)).

**Outcome (2026-12-06).** The owner accepted J and chose the six decisions. The record is in
[engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md), with what was implemented for each.
Code: `STAGE1_J` in `src/engines/character/system/gate.ts` (character gate criteria C12/C13 read it) and
`SHOT_QC_BLOCKING` in `src/pipeline/shot-qc.ts` (decision D2).
