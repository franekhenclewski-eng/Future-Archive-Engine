# Part 4 decision report: A–F

Six choices that Part 3 left open. Each is implemented as an **opt-in**, measured, and documented in its own file.
None is a default. ARCHIVE 001–003 use none of them, and the validator refuses the experimental ones in ARCHIVE
productions.

The owner decides whether any becomes a default for **new** productions. Changing an existing production is a
production migration (brief §10.6), which needs explicit approval.

**Decided 2026-12-06 (internal Stage 1 decision D1, global stage 1):** A–F become defaults for new productions only,
each on its own and versioned, through profile `new-production@1.0.0` applied by `fae new`. ARCHIVE 001–003 are refused.
What each option writes and when: [STAGE1_DECISIONS.md §D1](STAGE1_DECISIONS.md#d1-new-production-defaults). The table
below is the Part 4 recommendation the decision was taken on.

"Safe without approval" below means safe to *use in a new production that opts in*. Making any of these a
global default always needs approval (§10.9).

| | Option | Where it is | Recommendation | Default change needs approval |
|---|---|---|---|---|
| A | BT.709 delivery conversion | `delivery.color: "bt709@1.0.0"` | adopt for new productions | yes |
| B | Foot contact model 3 | `animation.contact: 3` | adopt for new productions after the floor check | yes |
| C | Tablet grip | `grip: "read" \| "carry"` per action | specify per shot; no default grip | yes (a default grip is creative) |
| D | ambientOcclusion (Three.js ambient calibration) | `look.ambientOcclusion` | selective: closed interiors with a look | yes |
| E | Atmospheric presets / in-scattering | atmosphere profiles; `inscatter` (Part 4) | opt-in, shot-specific, checked against Cycles; no new global preset | yes |
| F | Lighting falloff (and the probe cap) | `look.falloff`, `look.probeCap` (Part 4) | `physical@1.0.0` for dual-backend productions | yes |

---

## A. BT.709 delivery conversion

**Technical explanation.** Every frame is converted to YUV with the BT.601 matrix in the intermediate encode. The
delivery encode only *tags* the stream BT.709, so a player that honours the tag decodes BT.601 numbers with the
BT.709 matrix. `bt709@1.0.0` adds one matrix conversion at the end of the composition graph. Details:
docs/COLOR_MANAGEMENT.md, "Delivery colour pipelines (Part 3)".

**Visual evidence.** [color/delivery-legacy-vs-bt709.jpg](../color/delivery-legacy-vs-bt709.jpg) and
[color/delivery-colorcheck-sheet.jpg](../color/delivery-colorcheck-sheet.jpg). Saturated patches go from up to
18.7 ΔE to at most 2.5 (within 1.3 of the 8-bit floor). Skin goes from ≤ 3.7 to ≤ 0.65; greys are unchanged.
Composition with captions: legacy max 19.15 ΔE, bt709 max 2.29.

**Pros.** Correct colour on every tag-honouring player: saturated reds, greens and cyans, the LED strips, and
teal/amber grades. Only the compose stage changes; no shot is re-rendered.

**Cons.** Colours chosen by eye on legacy deliveries look different: more saturated greens and cyans, less orange
reds. QC colour metrics read from delivery files change. The ice-rim patch reads 0.8 ΔE worse (legacy's error was
clipped by chance).

**Compatibility.** Pure ffmpeg filter; both renderers' frames go through it the same way.

**Effect on existing productions.** None. The legacy path is byte-identical, and the validator refuses any
`delivery.color` in ARCHIVE 001–003.

**Recommendation.** Use `bt709@1.0.0` for every new production. A series-wide default would be a new spec
version, never a silent change of `legacy`.

**Safe without approval:** opting in on a new production, yes. Changing the default, no.

## B. Foot contact model 3

**Superseded** by locomotion 2.0.0 ([ADR-050](../production/adr/ADR-050-locomotion-plan.md)), which removed the contact
models; the text below is the decision of its time.

**Technical explanation.** Three.js stance lock for walks and turns, plus held contacts for kneel and crouch, in the
character controller with IK. Details: docs/FOOT_CONTACT.md.

**Visual evidence.** [foot-contact/model3-walk-turn-fix.jpg](../foot-contact/model3-walk-turn-fix.jpg). In the 28
measured cases, slide falls from 102–340 mm (model 1) to 1.7–9.1 mm. Walk jitter goes from 13 to 0.6 mm per frame.
Every gated foot is within 10 mm.

**Pros.** Measurably better on every slide and stability case: walk, turn, kneel, crouch, transitions, headings
and raised floors.

**Cons.**
- Kneels move the body (root motion of about 0.27 m), which changes staging.
- 9 mm of slide remains in the last frames of a walk stance, and the heel rises 38 mm at stance end.
- Kneel and crouch foot heights are the clip's. No mesh-level floor check exists yet (open item).

**Compatibility.** Three.js: native. Cycles via parity (shared pose): identical. Cycles production acting
(`acting.py`, `locomotion.py`) has its own foot lock and ignores `animation.contact`.

**Effect on existing productions.** None unless a spec sets `animation.contact: 3`. ARCHIVE 001–003 do not, and
turning it on would change their delivered motion and kneel framing.

**Recommendation.** Preferred setting for new productions once the boot-vertex floor check exists. Check kneel
framing when enabling it.

**Safe without approval:** opt-in for a new production, yes. A default, no.

## C. Tablet grip

**Technical explanation.** `read` (screen up, thumb free) and `carry` (screen inward, thumb over the edge). Both are
fitted to the drawn hand in Three.js and implemented in Cycles (`grip.py`). Details: docs/TABLET_GRIP.md.

**Visual evidence.** [reference-scenes/tablet-grip-p3.jpg](../reference-scenes/tablet-grip-p3.jpg) and
[tablet-grip-fit.jpg](../reference-scenes/tablet-grip-fit.jpg). In the legacy grip the fingers sink up to 6 mm
into the board. The fitted grips touch with every finger and nothing penetrates.

**Pros.** Contact is correct, the thumb behaves as specified, and the wrist and elbow meet the contract in both
renderers.

**Cons.** The choice between `read` and `carry` is creative (what the character is doing), so no default is
correct for every shot. In Cycles `read`, the little finger is 18.6 mm off the board and the palm 13.6 mm (open item
in `grip.py`).

**Compatibility.** Both renderers. The Cycles `read` gaps remain.

**Effect on existing productions.** None. The legacy grip (no `grip`) draws exactly as before.

**Recommendation.** New productions name a grip on every tablet action. The validator could warn when a tablet
action has none (not added; a warning on new productions is cheap). Do not choose a default grip.

**Safe without approval:** yes per shot. A default grip, no (creative).

## D. ambientOcclusion (selective interior use?)

**Technical explanation.** Three.js cannot occlude world light, so each lighting rig carries a factor
(`threejsOcclusion`, 0.35 interiors). The measured per-environment table `set@1.0.0` holds the share of world light
the geometry lets through in Cycles: lab 0.10, control centre 0.21, corridor 0.13, biotech 0.30, exterior 0.80.
`look.ambientOcclusion` replaces the rig's factor with that value. Details: docs/LIGHTING.md, "Ambient calibration".

**Visual evidence.** [reference-scenes/ambient-calibration.jpg](../reference-scenes/ambient-calibration.jpg). On
the look frames the mean renderer distance falls from 0.60 to 0.54 stops. The largest gains are in closed rooms:
S03 0.49 → 0.57, S06 0.62 → 0.68, S07 figure 0.65 → 0.77. Cycles does not change except where the probe
saturates (S10 +1.6 %; see F for the probe cap).

**Pros.** Three.js interiors stop carrying 1.2–3.5× too much ambient against Cycles. Closed rooms get the contrast
Cycles shows.

**Cons.**
- The spread within one set is large (lab 0.05–0.31), so a per-environment value is only a default.
- It darkens Three.js frames by 2–11 %.
- It does not touch the shots whose gap has another cause (S08 steam, S10 sky).

**Compatibility.** Three.js only. Cycles is unaffected by construction, except the probe saturation that the
Part 4 `probeCap` option removes.

**Effect on existing productions.** None. It requires a look, which ARCHIVE productions do not use, and the
validator refuses it there.

**Recommendation: selective.** Use `set@1.0.0` for closed interiors (lab, control centre, corridor) in new
productions that use a look and are compared with or move to Cycles. Use a measured per-shot value where a shot is
critical. Leave exteriors on the rig's factor (0.9 vs measured 0.80: small). Not a global default.

**Safe without approval:** opt-in per production, yes. A default, no.

## E. Atmospheric presets (steam, smoke, shafts; in-scattering)

**Technical explanation.** Three.js' `FogExp2` blends towards one fixed colour; Cycles scatters every light into the
medium. Part 3 showed that the additive shaft cones cannot close the S08 gap, because the figure never changes.
Part 4 adds a screen-space single-scattering pass (`runtime/inscatter.ts`, opt-in through an atmosphere's `inscatter`
strength) that evaluates the same integral as Cycles' volume.

**Evidence** ([ATMOSPHERE.md](../ATMOSPHERE.md#in-scattering-in-threejs-part-4-measured-opt-in-not-adopted-as-a-default),
`docs/reference-scenes/inscatter.jpg`, lookref runs `084053`, `115926`, `130649`, `131026`, all measured on this
machine):
- the pass puts the veil in front of the figure, which the shafts could not;
- at strength 1 the medium's added light is 2.19× Cycles' in S08 and 1.45–2.11× in S05 (physical / authored falloff);
- the pass gives a flatter veil than Cycles' lit cone.

| | |
|---|---|
| Pros | Light transport through the medium in Three.js at no measurable still cost. The figure is reached. Parameters shared with Cycles. |
| Cons | Overshoots by a shot-dependent factor. Unshadowed point lights. No multiple scattering. Sequence stability not yet measured. |
| Compatibility | Opt-in per atmosphere profile. No published profile sets it. Cycles unchanged. |
| Effect on existing productions | None: ARCHIVE 001–003 use no look, so the pass is never reached and their frames and hashes are unchanged. |
| Recommendation | Keep it opt-in. No new global steam or smoke preset, and no change to shaft intensity. Use it shot-specifically, checked against Cycles and reviewed by a person. Dense hero shots can stay on Cycles. Blender 5.0 is untested (its download needs approval). |
| Safe without approval? | Yes as it stands (opt-in, nothing uses it). A published profile that sets `inscatter`, or a new default, needs approval. |

## F. Lighting falloff (and the probe cap)

**Technical explanation.**
- The sets' own lights use non-physical Three.js falloff (decay 1.3–1.8, a range); Cycles' lamps are 1/d² without
  range. `falloff` is now a versioned look component (`authored@1.0.0` = legacy, `physical@1.0.0`), and the scene
  contract 1.4.0 carries each light's `decay`. The Cycles report lists what it cannot reproduce.
- The probe cap option `probeCap: "unoccluded"` removes the Cycles probe term's dependence on the Three.js ambient
  factor.
- Details: docs/LIGHTING.md, "Light falloff contract (Part 4)" and "Environment probe cap (Part 4)".

**Visual evidence.**
- [reference-scenes/falloff-physical.jpg](../reference-scenes/falloff-physical.jpg): set solo Cycles/Three.js
  0.49 → 0.86 (S03) and 0.51 → 0.89 (S06), with Three.js within 1 %. Look frame 0.49 → 0.64 and 0.62 → 0.79.
- [reference-scenes/probe-cap.jpg](../reference-scenes/probe-cap.jpg): S10 Cycles −2.3 %, Three.js unchanged.

**Pros.**
- The largest set-light gap between the renderers is halved or better.
- Three.js keeps its look, because each light is matched at the subject.
- The contract states what each renderer does, and a remaining mismatch is reported, not silent.

**Cons.**
- Lights now fall off faster than the sets were lit by eye: brighter near the lamps, darker beyond the subject,
  and no range cut-off.
- One scale per light matches at one distance only (residual 7–14 %).
- Cycles frames of an opted-in shot change by about 30 % in these two shots: they get brighter, closer to Three.js.

**Compatibility.** Both renderers compute the same falloff under `physical@1.0.0`. The probe option affects only
what Cycles receives.

**Effect on existing productions.** None. Both options are opt-in look fields; ARCHIVE productions use no look,
and the validator refuses them there. The contract's new `decay` field changes Cycles cache keys once, not pixels.

**Recommendation.**
- `physical@1.0.0` and `probeCap: "unoccluded"` for new productions that render in both backends, or may move
  shots between them (hybrid).
- `authored` stays the default for Three.js-only work.
- A future look-library version could include both in its presets (a new version; the published ones stay
  frozen).

**Safe without approval:** opt-in, yes. A default, no.
