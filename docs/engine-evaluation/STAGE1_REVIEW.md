# Internal Stage 1 review before internal Stage 2 (internal Stage 2 brief §1–§2)

Status (2026-12-06): **internal Stage 1 is accepted.** The owner approved criterion J and decided the six open
questions in the internal Stage 2 Part II brief. Record and implementation: [STAGE1_DECISIONS.md](STAGE1_DECISIONS.md).
The review below is the evidence the decisions were taken on. It is kept as written before the decision, with §1 and
§9 updated and its stage labels aligned with the global roadmap on 2026-12-20. Internal Stage 1 maps to
global stages 1 and 2, and internal Stage 2 to global stage 3
([../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#mapping-global-stages-and-internal-work)): criterion J and the rendering
decisions belong to global stage 1, the engine evaluation to global stage 2. The acceptance of internal Stage 1 is
not an acceptance of global stage 1 or 2.

## 1. Criterion J

Accepted by the owner on 2026-12-06 ([../ACCEPTANCE_GATE.md](../ACCEPTANCE_GATE.md)). The review material
is listed there. Internal Stage 2 work that needs J is marked B or C in
[../character-system/ARCHITECTURE.md §5](../character-system/ARCHITECTURE.md#5-internal-stage-1-dependency-what-can-proceed).

## 2. Gaps under A–D, classified

Classes:
- **defect**: wrong output that should be fixed;
- **limitation**: a known property of a renderer or method, documented, not a bug;
- **missing validation**: a property nobody measures yet;
- **decision**: the evidence exists and the owner must choose.

| Criterion | Gap | Class | Action in this Part |
|---|---|---|---|
| A | S05 saturated key differs between renderers | limitation (classified in REFERENCE_SCENES) | none; threshold unchanged |
| A | S08 dense media: Three.js in-scattering opt-in overshoots | limitation + decision (E) | per-shot evaluation, §7 below |
| A | S10 sky dome | limitation | none |
| A | S12 front fill | limitation | none |
| A | "convincing cinematic" | decision (J) | none |
| B | Three.js glint flicker on a moving glossy surface (S02) | **defect** | cause measured, §3 below; fix needs approval |
| B | no reflection-specific temporal metric | missing validation | design, §5 |
| B | no character-region temporal metric | missing validation | design, §5 |
| B | no DOF pumping metric | missing validation | design, §5 |
| B | motion blur not covered | missing validation (blocked: motion blur is off) | none without approval |
| B | sequences not reviewed in motion | decision (J) | none |
| C | no cross-scene metric beyond exposure (colour temperature, contrast drift) | missing validation | proposed, §5 |
| D | reflections differ by design (probe vs path-traced) | limitation | none |
| D | materials not swept across lighting setups | missing validation | proposed: the character benchmark library sweeps lights ([../character-system/VISUAL_QUALITY.md](../character-system/VISUAL_QUALITY.md)) |

No acceptance threshold was relaxed and no parity limit changed (§4).

## 3. The S02 helmet glint flicker (Three.js)

### Method

`testbed-temporal-reference` S02 (`rim-silhouette@1.1.0`: steam, two rims, orbit), all 54 frames, at the high tier,
rendered five ways from the same build with only the post chain or the render scale changed:

- `raw`: no bloom, no grade;
- `ungraded`: bloom, no grade;
- `full`: bloom and grade (what ships);
- `@2`: rendered at 2× in each axis and downsampled to the same 810 px width (2×2 supersampling).

The analysis decodes each frame and measures:
- the frame mean (8-bit luma) and its reversals over 0.5;
- the second-difference energy per 30 px tile, which is flicker: content that alternates;
- the same per pixel.

The scripts are diagnostic tools, not part of the pipeline; the numbers below are copied from their output on this
machine.

### Results

Frames 24–53 (30 frames). Frame 23 of the `ungraded@2` run came back truncated: the top 58 % was black, a partial
readback of the 1620×2880 canvas. The window starts after it, for every variant alike. Glint tiles = the six 30 px
tiles with the most alternating energy in `ungraded@1`, which all lie on the helmet brim (rows 7–9, columns 15–17).

| Variant | Render s (54 frames) | Frame mean range (8-bit) | Reversals > 0.5 | Glint tiles: tile energy | Glint tiles: pixel energy | Median pixel energy (whole frame) |
|---|---|---|---|---|---|---|
| `raw@1` (no bloom, no grade) | 200 | 22.11–22.14 | 0 | 0.10 | 136.6 | 0.06 |
| `raw@2` | 591 | 21.98–22.01 | 0 | 0.03 | 17.3 | 0.02 |
| `ungraded@1` (bloom) | 201 | 25.44–28.43 | 6 | 924.1 | 976.4 | 1.02 |
| `ungraded@2` (bloom) | 607 | 25.23–26.29 | 8 | 398.8 | 416.6 | 0.09 |
| `full@1` (shipped chain) | 206 | 16.51–19.13 | 6 | 868.1 | 946.5 | 20.46 (film grain) |

Over all 54 frames, `full@1` reproduces the Part 4 report: mean
16.48–19.13 with 7 reversals.

Sheet: [../reference-scenes/s02-glint-flicker.jpg](../reference-scenes/s02-glint-flicker.jpg). It shows frames 26–33
of the brim region, 2× enlarged, in rows `raw@1`, `raw@2`, `ungraded@1`, `ungraded@2` and `full@1`. Without bloom
the glint is a thin line on the brim edge. With bloom, the halo around it grows and shrinks from frame to frame. At
2× the swing is smaller but still visible.

### Cause

What the measurements establish:
1. **Bloom produces the frame-level flicker.** Removing bloom (and the grade) removes it: without bloom the frame mean
   varies by 0.03, with bloom by 3.0, and the glint tiles' energy goes from 0.1 to 924. This is an ablation on the
   same build, so this part is proven.
2. **The source is specular aliasing of a sub-pixel highlight.** Without bloom, the glint pixels still alternate
   (pixel energy 137, against a median of 0.06), and 2×2 supersampling reduces that 8× (137 → 17). Aliasing is what
   supersampling removes. The highlight sits on the thin brim edge, where the glossy normal turns fast across one
   pixel.
3. **Bloom amplifies what is left.** The raw pixel is clipped at white in the 8-bit image, so its frame-to-frame
   change looks small. The bloom pass reads the HDR value before tone mapping and spreads it over a large halo. With
   supersampling, the bloomed flicker falls only 2.3× (924 → 399), and the mean range 3× (3.0 → 1.06). That is less
   than the source's 8×: bloom passes on the HDR peak, which supersampling does not bound.

Not separated: the bloom pass runs at half resolution (`post.ts`, `UnrealBloomPass` at width/2 × height/2), so its
high pass also point-samples a one-pixel highlight, which may add its own aliasing. The HDR values were not read back.
Point 3 rests on the ablation and the reduction ratios, not on an HDR measurement.

Also observed: one of the 54 frames rendered at 1620×2880 came back truncated. Any supersampling profile would need
this checked first; shot QC's corrupt-frame and exposure checks would flag such a frame.

### Remedies (none applied; each changes how glossy surfaces render)

| Remedy | Expected effect | Cost | Scope |
|---|---|---|---|
| HDR clamp before bloom (bloom input limited to a ceiling) | removes the amplification; the residual pixel shimmer is the raw level | negligible | changes every bloomed highlight: a new bloom version, opt-in per look |
| Specular anti-aliasing (roughness widened by screen-space normal variance) | reduces the pixel-level aliasing at the source | small per-material shader change | changes every glossy material's look slightly: a new material-shader version, opt-in |
| Supersampling (render scale) | measured: aliasing 8× lower without bloom, bloomed flicker 2.3× lower; not eliminated | 3× render time here (591–607 s vs 200 s for 54 frames) and one truncated frame at 1620×2880 | a quality-profile option |
| Temporal anti-aliasing | reduces alternating highlights | needs motion vectors the runtime does not produce; ghosting risk | largest change; not recommended now |

Recommendation: a versioned, opt-in bloom input clamp first (cheapest; it targets the amplification, which point 3
shows supersampling does not bound), with S02 as its sequence test and the reference library to show what else changes. Then specular AA if the raw shimmer is still
visible. No global change; ARCHIVE 001–003 do not use this look and stay unchanged. This is decision 3 in §9.

**State: unresolved.** The cause is measured. Supersampling reduces the flicker but does not remove it, and no remedy is applied.

## 4. Three.js–Cycles differences

They stay classified as in Part 4 (`config/parity-known.json`, [../REFERENCE_SCENES.md](../REFERENCE_SCENES.md)).
No parity threshold changed. The only open defect among them is the in-scattering overshoot, which is opt-in (§7).

## 5. Missing temporal metrics

| Metric | Safe to add now? | How | Approval |
|---|---|---|---|
| Reflection stability | yes, as a report-only measure | shot QC's shimmer and popping restricted to a material-ID matte of glossy materials (the object-ID matte machinery exists) | no (report only) |
| Character stability | yes, report-only | the same restricted to the figure matte; colour shift inside the matte | no |
| Focus breathing | yes, report-only | the sharpest-tile focus measure tracked per frame; flags oscillation on a static focus plane | no |
| Cross-scene drift (C) | yes, report-only | mean CCT estimate and contrast per shot, compared within one scene | no |
| Motion blur consistency | **no** | needs an approved motion-blur profile first; motion blur stays off | yes |

None of these was implemented in this Part. They are the first internal Stage 1 follow-up when the owner wants it. Each
would be report-only, with its limit in `style.ts`, and none would block a production.

## 6. Declaring intentional effects in shot QC (proposal, not implemented)

Today intent comes from the spec indirectly: `lighting.intent`, flash and fade windows, atmosphere and DOF. An effect
the spec cannot express (a deliberate strobe, a warning beacon, a lens glint the director wants) is reported as an
anomaly with `humanReview`.

Proposal: an optional shot field
`qc.intentional: [{ check: "popping" | "shimmer" | …, region?: [x, y, w, h], frames?: [from, to], reason: string }]`.
- Shot QC reclassifies a matching finding as *intentional* and keeps its numbers. Nothing is hidden.
- The validator requires a `reason`, refuses `hard failure` checks, and refuses the field in ARCHIVE 001–003.
- A declared effect still appears on the sheet, in blue.

Not implemented: it is a spec schema addition with policy consequences (decision 6 in §9). It changes no existing
shot spec and no blocking behaviour, because shot QC blocks nothing today.

## 7. In-scattering per shot

The Part 4 measurements ([../ATMOSPHERE.md](../ATMOSPHERE.md)) do not support a global strength. Per shot:
- S05-like (weak smoke) needs ≈ 0.69 under authored falloff to match Cycles' mean;
- S08-like (dense steam) needs ≈ 0.46;
- the veil's shape differs: flatter than Cycles' lit cone.

So a per-shot strength can match the mean, but not the shape. Recommendation: use it only where a shot needs a veil
in front of the subject in Three.js, choose the strength with `lookref --inscatter=<k>` against Cycles, and have a
person review it. Otherwise render dense hero shots in Cycles. Before any wider use: shadowed point lights in the pass
and a shimmer test of the pass on a sequence. It stays opt-in. Shafts and global brightness are not changed to
compensate.

## 8. Blender 5.0

Not needed for anything planned in internal Stage 2 Part I or Part II (MakeHuman import, body-derived garments, rig
scaling, curve hair all work in 4.5 LTS). It would matter only if a specific 5.x feature (for example the volume
rendering changes for dense media) were shown to be required. The download (about 300 MB, estimated in
[README.md](README.md)) and the re-baseline of every Cycles reference need approval. It was not downloaded.

## 9. The six decisions (decided 2026-12-06: see [STAGE1_DECISIONS.md](STAGE1_DECISIONS.md))

The table is the proposal as it stood before the decision. What was chosen and implemented: [STAGE1_DECISIONS.md](STAGE1_DECISIONS.md).

| # | Decision | Alternatives | Recommendation | Consequences |
|---|---|---|---|---|
| 1 | Part 4 A–F as defaults for **new** productions | per item: keep opt-in / default for new productions / per-production choice | A: default for new productions; B: after the boot-vertex floor check; C: per shot, no default; D: selective interiors; E: opt-in per shot; F: `physical@1.0.0` for dual-backend work ([PART4_DECISIONS.md](PART4_DECISIONS.md)) | defaults change new productions' look; ARCHIVE 001–003 unchanged either way |
| 2 | Shot QC blocking | report only (today) / block on hard failures only / block on hard failures and anomalies | block on hard failures only, after J | blocking on anomalies would stop productions on glints and light cues that need human review |
| 3 | Reflection AA / TAA | none / bloom input clamp / specular AA / supersampling profile / TAA | bloom clamp first, opt-in and versioned (§3) | changes glossy highlights in every look that adopts it |
| 4 | Per-shot in-scattering | off / per-shot strength / Cycles for dense shots | per-shot strength or Cycles, with review (§7) | a per-shot value is a creative and parity decision per shot |
| 5 | Blender 5.0 | stay on 4.5 LTS / upgrade | stay on 4.5 until a 5.x feature is needed (§8) | upgrade needs a download and a full Cycles re-baseline |
| 6 | Intentional-effect declarations | none / the §6 field | the §6 field | a schema addition; needs a policy on who may declare what |
