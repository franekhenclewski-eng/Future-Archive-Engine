# Internal Stage 1 acceptance and decisions (2026-12-06)

The owner accepted internal Stage 1 criterion J (human visual review) and decided the six open questions of
[STAGE1_REVIEW.md §9](STAGE1_REVIEW.md) in the internal Stage 2 Part II brief (§0). This file records each decision
as given, what was implemented, how it was validated, and what it does **not** do. Internal Stage 1 maps to
global stages 1 and 2, and internal Stage 2 to global stage 3
([../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#mapping-global-stages-and-internal-work)): criterion J and the rendering
decisions belong to global stage 1, the engine evaluation to global stage 2. The acceptance of internal Stage 1 is
not an acceptance of global stage 1 or 2.

ARCHIVE 001–003 are unchanged by every decision below. No existing production's spec, frames or delivery changed.

| | Decision | Implemented as | Default? |
|---|---|---|---|
| J | internal Stage 1 accepted | `STAGE1_J` (`gate.ts`); [../ACCEPTANCE_GATE.md](../ACCEPTANCE_GATE.md) | — |
| D1 | Part 4 A–F become defaults for **new** productions, each on its own, versioned | `src/core/production-defaults.ts`, `fae new --defaults=` | new productions only |
| D2 | Production QC blocks only on genuine hard errors | `SHOT_QC_BLOCKING`, `shotQcCheck` (`src/pipeline/shot-qc.ts`) | on |
| D3 | Optional, versioned brightness limit before bloom; tested on S02; no global SSAA/TAA | `look.bloomClamp: "glint-clamp@1.0.0"` | off; new productions: option G (since `new-production@1.1.0`) |
| D4 | In-scattering per shot (strength, or Cycles), with comparison and documented validation | `shot.look.inscatter` | off |
| D5 | Install Blender 5.0; keep 4.5 until 5.0 passes; version-controlled environment | `config/blender.json`, `scripts/setup-blender.sh` | roles |
| D6 | `qc.intentional` declarations: effect, where, which checks; never hide real problems | `shot.qc.intentional`, `applyDeclarations` | — |

## D1. New-production defaults

`fae new <id> --topic …` applied profile `new-production@1.1.0` when this record was written (1.0.0 was A–F; 1.1.0
adds G). Each option is applied on its own and records its version in `spec.defaults`. The values are **written
into project.json**: the spec stays the single source of truth, and a later change of this file cannot change an
existing production. `--defaults=A,F` picks options and `--defaults=none` applies none. An explicit value in the
spec always wins.

**Note (2026-12-22).** Option B is version 2.0.0 and writes nothing: locomotion 2.0.0 is on for every production
([ADR-050](../production/adr/ADR-050-locomotion-plan.md)). A spec that records B 1.0.0 stays valid without the `animation` block
that B 1.0.0 wrote; with it, the spec is refused with a message that says to delete the block (2026-12-23). The table below is the decision as it was taken.

**Note (2026-12-20).** `fae new` now applies `new-production@1.2.0`, options A–H. Version 1.2.0 adds option H, the
film's embedded metadata (`delivery.metadata: "fae-tags@1.0.0"`,
[ADR-042](../production/adr/ADR-042-quality-downgrades-metadata.md)), from Stage III Part VI (global stage 4); it is
not one of the decisions recorded here. A spec written under 1.0.0 or 1.1.0 stays valid (`DEFAULTS_PROFILE` and
`KNOWN_PROFILES` in `src/core/production-defaults.ts`). Options A–G are unchanged.

| Option | Version | Writes | Condition |
|---|---|---|---|
| A BT.709 delivery | 1.0.0 | `delivery.color: "bt709@1.0.0"` | always |
| B foot contact 3 | 1.0.0 | `animation.contact: 3` | always. Check kneel framing: model 3 kneels with root motion. The boot-vertex floor check is still open ([../FOOT_CONTACT.md](../FOOT_CONTACT.md)) |
| C tablet grip | 1.0.0 | nothing (a grip is creative) | the validator warns on a held tablet or clipboard without `grip` |
| D measured ambient occlusion | 1.0.0 | `look.ambientOcclusion: "set@1.0.0"` per shot | shots in a closed interior (environments measured with the interior rig factor) with a lighting rig |
| E in-scattering | 1.0.0 | nothing | rule: per shot only (D4) |
| F physical falloff | 1.0.0 | `look.falloff: "physical@1.0.0"`, `look.probeCap: "unoccluded"` | productions with at least one Cycles shot; the probe cap only when every shot has a lighting rig |
| G bloom input clamp | 1.0.0 | `look.bloomClamp: "glint-clamp@1.0.0"` | always; added 2026-12-06 after the owner accepted the halo change (D3) |
| H embedded film metadata | 1.0.0 | `delivery.metadata: "fae-tags@1.0.0"` | always; added in `new-production@1.2.0` (note above; not a decision of this record) |

Refused for the protected productions: `applyProductionDefaults` throws, and the validator rejects a `defaults`
record in them. Tests: `tests/stage2-decisions.test.ts` (D1).

## D2. QC blocking on hard errors

Production readiness (`src/pipeline/runner.ts`) now includes a shot-QC check:
- a **hard failure** (e.g. a blank or frozen frame) is a WARN with `blocksProduction`, which blocks readiness. The
  detail names shot, frame, check and reason;
- anomalies and artistic findings are WARN and never block;
- declared intentional findings (D6) pass and are listed.

The policy is `SHOT_QC_BLOCKING = { enabled: true, since: '2026-12-06' }`. Tests: `tests/stage1-decisions.test.ts`.

## D3. Bloom input clamp

`glint-clamp@1.0.0` (`src/core/look/bloom-clamp.ts`, experimental, Three.js only) limits the luminance one pixel may
feed into the bloom. Hue is kept. Off unless a look names it, and refused in ARCHIVE productions. No supersampling
and no TAA were added.

**Choosing the ceiling.** S02 of `testbed-temporal-reference` was rendered at every frame (54) with ceilings 2, 4, 8,
16, 32, 128 and 512, and without a clamp. Measured:
- the flicker: the per-tile alternating energy (second temporal difference) at the glint;
- the luminance reversals of the frame mean;
- the side effects outside the glint's bloom neighbourhood.

| Variant | glint alternating energy | frame-mean reversals | pixels changed > 2/255 outside the glint | other bright surfaces: max change |
|---|---|---|---|---|
| no clamp | 493 | 7 | — | — |
| 8 | 0.27 | 0 | 13.1 % | 15/255 |
| 32 | 0.58 | 0 | 10.0 % | 2/255 |
| **128 (published)** | **2.4** | **0** | **8.6 %** | **2/255** |
| 512 | 19.9 | 0 | 5.2 % | 2/255 |

Ceiling 128 is the highest tried whose residual pulsing is negligible. Low ceilings remove the glint's whole halo;
512 keeps more halo but still pulses visibly in the crops. The pixels changed outside the glint are the halo's
outer bloom, which is a large-radius effect. Other bright surfaces change by at most 2/255.

![S02 glint crops, frames 24–31: no clamp, 32, 128, 512](../reference-scenes/bloom-clamp-s02.jpg)

**What a person should check before adopting it:** with the clamp, the glint keeps a faint, steady halo instead of
the large pulsing one. That is a visible change of the highlight's look.

**Accepted (2026-12-06).** The owner accepted this look change for new productions. It is option G of
`new-production@1.1.0`; a spec that sets `look.bloomClamp` keeps its own value. Existing productions, ARCHIVE 001–003
included, are unchanged, and the clamp is still off unless a spec sets it.

**Note (2026-12-20).** Option G is unchanged in `new-production@1.2.0`, the profile `fae new` applies now (see the
note under D1).

## D4. Per-shot in-scattering

`shot.look.inscatter` (0 … 2) sets the Three.js in-scattering strength for one shot and replaces the atmosphere
profile's value. The rules:
- it needs an atmosphere;
- it is refused at production level (it is a per-shot choice) and in ARCHIVE productions;
- the validator warns until the shot is checked against Cycles.

The alternative is unchanged: render the shot in Cycles (`shot.render.backend`). Tests:
`tests/stage2-decisions.test.ts`.

**Validation.** Testbed `testbed-cinematic-reference`, physical falloff, shafts off. Each strength was chosen so the
increment the medium adds matches Cycles' increment, then rendered and measured. Cycles frames are the same in
every run: the strength is Three.js only.

| Shot | Strength | Three.js increment ÷ Cycles increment (frame) | Figure: Three.js ÷ Cycles | Run |
|---|---|---|---|---|
| S08 (steam, dense) | 1 (Part 4) | 2.19× | 2.03× | `131026` |
| S08 | **0.46** | **1.11×** | **1.26×** | `193436` |
| S05 (smoke, weak) | 1 (Part 4) | 1.45× | 2.22× | `131026` |
| S05 | **0.69** | **0.79×** | **2.18×** | `193819` |

Reading the table:
- **S08.** The per-shot strength brings the dense steam from 2.19× to 1.11× of Cycles' increment. The figure moves
  from 2.03× to 1.26×.
- **S05.** The medium's increment is small in both renderers (frame +0.0033 in Three.js, +0.0042 in Cycles). 0.79× is
  near the noise of such a small difference. The S05 figure is 2.2× brighter in Three.js **without** any medium too
  (run `130649`, clear air: 0.0566 against 0.0253). That is the known base-lighting difference of that shot, which
  in-scattering cannot and should not correct. A shot like S05 is a candidate for Cycles rather than a strength.

![S08 at strength 0.46: legacy (top), look (bottom); Three.js left, Cycles right](../reference-scenes/inscatter-s08-per-shot.jpg)

The shape difference documented in Part 4 remains: Cycles' steam is a lit cone, and the pass is a flatter veil. A
per-shot strength matches the level, not the shape. A person reviews the shot either way.

## D5. Blender 5.0

[../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md):
- 5.0.1 was installed from download.blender.org and its SHA-256 verified;
- the API changes were handled;
- the scene-build cache and the Cycles look references were compared with 4.5;
- 5.0.1 runs the `generation` role, and `production` stays 4.5.17 (re-baseline needed); 4.5.17 stays installed.

## D6. Intentional-effect declarations

`shot.qc.intentional[]` declares one effect each:
- `effect` and `reason`;
- `checks`: which QC checks it explains, from a fixed list (`QC_DECLARABLE_CHECKS`);
- optionally `at`: the seconds within the shot;
- optionally `region`: a normalised frame box.

`applyDeclarations` reclassifies a matching finding as `intentional`. It keeps the measurement, sets `humanReview`,
and prefixes the explanation with the declaration.

Guards against hiding real problems:
- a **hard failure is never reclassified**;
- a finding outside the declared frames or region stays as it was;
- a declared finding still asks for human review and is listed in the production check.

Tests: `tests/stage1-decisions.test.ts`.
