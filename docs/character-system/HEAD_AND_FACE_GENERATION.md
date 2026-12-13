# Head and face generation (§7)

The head is part of the generated body: the same CC0 base mesh, shaped by targets, scaled by the skeletal solve.
This file says which face controls exist, how they reach the geometry, what was generated to check them, and what is
still missing.

**State in one line:** the face controls change the generated head measurably and deterministically. Since generator
1.2.0 the head has eyes, eyebrows, eyelashes, teeth and tongue fitted to it, and surface targets that would press the
lips into each other are separated. Close-ups (C11) can now be reviewed, and sheets were sent to the owner. No face has
a human verdict yet (C15): nothing here says a face looks right.

## Controls (`head.structure`, spec 1.1.0)

Every control is in standard deviations (−2.5 … +2.5, 0 = the base). A value maps to the `decr` or `incr` side of a
MakeHuman target, with weight |SD| ÷ 2.5 (`pair` in `generation.ts`), so ±2.5 SD is the full target and 0 adds
nothing. All the targets are CC0, pinned by commit and checksum in `scripts/fetch-makehuman.sh` (GENPINS).

| Control | Target(s) | Per side | Since |
|---|---|---|---|
| `faceLength` | `head-scale-vert` | — | 1.0.0 |
| `headWidth` | `head-scale-horiz` | — | 1.1.0 |
| `jawWidth` | `chin-bones` | — | 1.0.0 |
| `chin` (prominence) | `chin-prominent` | — | 1.0.0 |
| `chinHeight` | `chin-height` | — | 1.1.0 |
| `cheekbones` | `l-/r-cheek-bones` | yes | 1.0.0 |
| `browRidge` | `forehead-trans` (backward / forward) | — | 1.0.0 |
| `noseLength` | `nose-scale-vert` | — | 1.0.0 |
| `noseWidth` | `nose-scale-horiz` | — | 1.0.0 |
| `mouthWidth` | `mouth-scale-horiz` | — | 1.1.0 |
| `lipFullness` | `mouth-upperlip-volume`, `mouth-lowerlip-volume` | — | 1.0.0 |
| `eyeSpacing` | `l-/r-eye-trans` (in / out) | yes | 1.0.0 |
| `eyeSize` | `l-/r-eye-scale` | yes | 1.1.0 |
| `earSize` | `l-/r-ear-scale` | yes | 1.1.0 |

Related body controls:
- `body.variation.headSize` scales the head segment in the skeletal solve (CV 3.5 % per SD). The surface targets
  above shape the head; `headSize` sizes it.
- `body.asymmetry` (0 … 1) adds seeded per-side offsets of up to ±0.6 SD to the four paired face targets (cheek, eye
  spacing, eye size, ear size), on top of the skeletal asymmetry ([BODY_PROPORTION_ENGINE.md](BODY_PROPORTION_ENGINE.md)).

The 1.0.0 controls existed in Part I as recorded and hashed values; Part II is the first time they shape geometry.
A spec that uses a 1.1.0 control must declare spec 1.1.0 (the validator names the field otherwise).

## How a face control reaches the geometry

1. `bodyRequest` turns the controls into target weights (`surfaceTargets`), merged with the macro targets.
2. `body_gen.py` applies them as shape keys on the base mesh before the skeletal solve.
3. The solve scales bones, not shapes, so the head's shape survives; `headSize` and stature scale it as a whole.
4. Every weight is part of the request, so it is in the request hash. The resulting positions are in the geometry
   hash.

Nothing in the face is random. Two builds of the same spec are identical (checked with `--repeat` on every control
body).

## Control bodies

Three control bodies isolate the face and hand controls. Each is benchmark 03 (average, intermediate form, seed 103)
with one group of controls changed, so a difference from benchmark 03 is caused by those controls alone.

| Body | Changed | Spec |
|---|---|---|
| `ctrl-face-long-narrow` | faceLength +2, headWidth −1.5, jawWidth −1.5, noseLength +1.5, noseWidth −1, mouthWidth −1, earSize −1 | `config/characters/controls/ctrl-face-long-narrow.json` |
| `ctrl-face-broad-strong` | faceLength −1, headWidth +1.5, jawWidth +2, chin +1.5, browRidge +1.5, cheekbones +1.5, noseWidth +1.5, lipFullness +1.5, eyeSpacing +1 | `config/characters/controls/ctrl-face-broad-strong.json` |
| `ctrl-hands-feet-large` | handSize +2, footSize +2, fingerLength +2, fingerThickness +1.5 | `config/characters/controls/ctrl-hands-feet-large.json` ([HANDS_AND_FEET.md](HANDS_AND_FEET.md)) |

Measured head (bounding box of the head vertex group, in P0; metres):

| Body | Width (incl. ears) | Depth | Height (vertex → lowest head-bound point) | C1 | C4 |
|---|---|---|---|---|---|
| bench-03 (base, age 40) | 0.168 | 0.210 | 0.227 | pass | pass |
| ctrl-face-long-narrow | 0.125 (−26 %) | 0.181 (−14 %) | 0.232 (+2 %) | pass | pass |
| ctrl-face-broad-strong | 0.205 (+22 %) | 0.229 (+9 %) | 0.224 (−1 %) | pass | pass (lips separated, below) |

Generator 1.2.0, 2026-12-06. In 1.1.1 bench-03 measured 0.170 / 0.212 / 0.225; the small change comes from the age
targets, which 1.2.0 applies.

Stature, eye height and every body segment are the same in all three (C1 passes on each): the face controls change
the head's shape without moving the skeleton. Each was built twice in separate processes with identical geometry
hashes.

**The lips (fixed in 1.2.0).** In 1.1.1, `ctrl-face-broad-strong` failed C4: one new self-intersecting pair at the
lips. C4 also missed a larger problem. It compared against a reference that already carried the face targets, and the
targets on their own pressed the lips into each other.

1.2.0 checks the surface targets themselves (`shaped_base` in `body_gen.py`):

1. It counts the body's self-intersecting triangle pairs with the macro targets only (`macroOnly`), then with every
   target (`shaped`).
   - The plain base mesh has 0 pairs.
   - bench-03's macros give 56, all at the toes. These come from MakeHuman's own macro targets and are outside this
     check.
2. If the surface targets add pairs, the vertices of the intersecting triangles are moved apart along their normals,
   0.1 mm per step for at most 30 steps, until no new pair is left (`separated` in the result, and a warning in the
   report).
3. Only if that fails are the targets that cause pairs on their own reduced by bisection (`resolved`, also a
   warning). This keeps the face the spec asked for wherever the geometry allows it.

Result on `ctrl-face-broad-strong`:

- lip volume +0.6 and head-scale-vert −0.4 added 118 pairs at `oris01`/`oris03` (174 shaped against 56 from the macros);
- 97 vertices were moved apart by at most 0.8 mm in 8 steps;
- every target was kept at its requested weight;
- C4 now passes (0 new pairs).

An earlier attempt reduced the culprit targets. It had to scale the lip and head-height targets down to 2 % of their
weight, which erased the requested face. That method is kept only as the fallback.

**Proxies against the skin (C4).** Each proxy is fitted twice, to the unproportioned reference and to the generated
head. C4 fails if the generated fit cuts the skin in more triangle pairs than the reference fit
(`proxy.<name>.skinIntersections.new`).

- 0 new pairs on bench-01 to bench-05 and on the three controls.
- bench-06 (age 63, neck lengthened 34 %) has 3 new teeth pairs and fails.
- With age, the testbed operator's eyelashes gained 2 pairs. Its spec was set to age 30, where it passes.

![Head views: benchmark 03 and the two face control bodies, front and three-quarter](benchmark/controls-heads.jpg)

The sheet is a geometry reference in clay with textured eyes, brows and lashes.

![Face close-ups of the nine generated bodies, generator 1.2.0, front, same lighting](benchmark/face-closeups.jpg)

The close-ups are the `face.png` view of each body (orthographic, the same lights for all). They show the fitted
eyes, brows and lashes, and the lips the resolver separated (ctrl-face-broad-strong). They are for the owner's
review: the eye material reads reddish-brown, and the faces are clay with no skin, hair or expression.

## Eyes, brows, lashes, teeth, tongue (1.2.0)

The CC0 MakeHuman proxies (`eyes/high-poly`, `eyebrow001`, `eyelashes01`, `teeth_base`, `tongue01`) are pinned in
`scripts/fetch-makehuman.sh` (PROXYPINS) and fitted with their `.mhclo` reference triangles and offsets. The fitting
works in two steps:

1. The fit is made on the shaped base before proportioning, where MakeHuman's per-axis offset scales are valid.
2. The fitted points are then moved by the skeletal proportioning, using the skin weights of their reference
   vertices. So a proxy follows the generated head as the skin it sits on does.

Fitting on the proportioned body pushed bench-01's eyes through the lids, and moving the fitted points by the
barycentric displacement of their reference vertices gave 8–116 new eye-to-lid pairs. Both were rejected.

The proxies are skinned to the rig, exported in `body.glb`, and in the proxy hash of the result. The eyes are
textured (brown iris); brows and lashes use alpha textures. Teeth and tongue have plain materials.

## Face, eye and oral corrections (opt-in, `face-eye-oral@1.0.0`)

The character-detail checks (docs/engines/character-detail.md) found faults in the fitted MakeHuman proxies of every
e2e character:

- eyeballs of 14.3–16.5 mm radius (adult 10.5–13.5);
- lid skin inside the eye;
- upper and lower crowns through each other (674 triangle pairs) and the tongue through the teeth (736–914 pairs);
- 84 hair vertices weighted to the jaw chain;
- a red "brown" iris (hue 10.5°, saturation 0.95; the brown range is 15–45°, 0.3–0.85);
- lashes that keep the texture's colour when the hair is recoloured.

An appearance spec can name a correction profile:

```json
{ "id": "...", "items": [...], "corrections": "face-eye-oral@1.0.0" }
```

**Off by default.** Without `corrections` the request, its hash, the appearance fingerprint and its two layers, the
look-approval key and the built files are those of the code before the profile. This was measured on e2e-01/02/03:
the same hashes, a byte-identical `dressed.glb`, renders with 0 differing pixels, and the same 77 detail checks. A
test pins the keys (`tests/appearance-corrections.test.ts`).

**On.** The profile's parameters (`FACE_CORRECTIONS` in `src/engines/character/system/appearance.ts`) are copied into
the request, so they move the request hash, both fingerprint layers and the approval key. Changing a value is a new
request. `appearance_gen.py` applies them right after the proxies are fitted and reports what it did under
`corrections` in `appearance.json`.

| Fault | Correction | Parameters (1.0.0) |
|---|---|---|
| Eyeball radius | Sphere fit of each eye's inner shell, without the front 40° cap. Each eye is scaled about its eye bone head (the gaze pivot) into the range, then weighted 100 % to its eye bone. | `eyeballRadiusMm` [10.5, 13.5], `eyesRigid` |
| Lids in gaze | TRANSFORM constraints make the lid bones (`orbicularis03` upper, `orbicularis04` lower) follow the eye bone's pitch, by fraction and direction. The brow weights on those bones move to `head`, so the brows stay rigid with the head. | upper up 1 / down 0.8, lower up 0.4 / down 0 |
| Bite | The upper teeth (jaw-chain weight ≤ 0.5) are raised along the head bone in steps until no upper crown triangle crosses a lower one. | `bite` step 0.25 mm, at most 4 mm |
| Tongue | The tongue is scaled about an anchor (a fraction of its bounding box) by `scale × step^k` until it crosses no tooth. | anchor [0.5, 0.5, 0.6], scale [0.85, 0.9, 0.7], step 0.97, at most 12 steps |
| Hair on the jaw | The hair's jaw-chain weights are moved to `head`. | `hairJawWeights: zero` |
| Brown iris | Brown eyes only: the hue of the saturated tenth of `brown_eye.png` is rotated to the target and every saturation scaled. The result is written to `textures/eyes_brown_corrected.png` and packed. | hue 28°, saturation × 0.72 |
| Lash colour | With `colours.hair`, the lashes take the hair tint, as the brows already do. | `lashesFollowHair` |

The lower lid does not follow down-gaze (down 0). With 0.8 there, lookDown pushed the lower lid lining 2.6 mm through
the cornea, and it showed in the front view.

**Measured** (e2e-01 / e2e-02 / e2e-03; `appearance.json` `corrections` and `npm run detail -- check`; head export
1.3.0):

| | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|
| Eyeball radius (mm) | 15.37 → 13.5 (scale 0.878) | 16.53 → 13.5 (0.817) | 14.26 → 13.5 (0.947) |
| Upper teeth raised (mm) | 1.5 | 1.75 | 1.5 |
| Crown pairs, neutral (detail check) | 674 → 0 | 676 → 0 | 674 → 0 |
| Incisal vertical (mm) | −1.76 → −0.27 | −2.04 → −0.29 | −1.55 → −0.06 |
| Tongue × teeth, neutral (detail check) | 809 → 0 | 759 → 0 | 914 → 0 |
| Tongue scale steps | 2 | 2 | 4 |
| Hair vs head at jaw 30° (mm) | 1.69 → 0 | 2.01 → 0 | 1.43 → 0 |
| Lid clearance (mm) | −3.39 → −1.49 | −3.77 → −0.80 | −3.55 → −2.76 |
| Measured lid follow (upper up/down, lower up/down) | 1.0 / 0.8, 0.4 / 0 | same | same |
| Detail checks FAIL / PARTIAL / PASS | 15/8/52 → 5/0/70 | 19/7/49 → 7/2/66 | 17/10/48 → 7/5/63 |

Every e2e character moves from FAIL or PARTIAL to PASS on:

- `eyes.eyeball-radius`;
- `oral.neutral.occlusion`;
- `oral.{neutral,jaw8,jaw15,jaw22,jaw30}.tongue`;
- `rig.scope.jaw8/15/22/30` (the hair on the jaw);
- `rig.scope.look*`.

No check gets worse. The corrected brown iris measures hue 27.9°, saturation 0.68 (`checkIris` PASS).

**What the profile does not fix:**

- **Lid lining.** The lid lining still sits inside the eye (`eyes.lid-clearance` FAIL on all three). The deepest
  vertices are upper-lid lining that is only 50–54 % driven by the eye. That comes from the body's skin weights,
  which the profile does not change.
- **Gaze through the lids.**
  - lookUp still FAILs: the lining changes by −0.66 mm on e2e-01 (before −1.15 mm).
  - On e2e-03, lookUp is now also seen through the lids: 56 px, 2.67 mm.
  - On e2e-02 the smaller eye opens a corner tunnel in side gaze: 1–3 px, up to 14 mm deep.
- **Teeth through the mouth pocket.** Teeth × skin at jaw 15–30° is unchanged (e2e-01 32/146/322 pairs). The skin
  they hit is the mouth pocket, which only partly follows the jaw. That is a body weight, and the gums cannot be
  reshaped out of it.
- **Lid follow is Blender-only.** The constraints are in `dressed.blend`, not in the GLB. Three.js would need the same
  rule. The `expressions` block of `appearance.json` is measured before the constraints are added, so it counts gaze
  without lid follow.

**Narrow eyes of e2e-03.** The visible eye width of e2e-03 is 21.1 mm (provisional 22–38). That is the petite body
(1.53 m) scaling the whole MakeHuman head:

- Head height: e2e-01 233.3 mm, e2e-02 258.5 mm, e2e-03 208.1 mm.
- Eye radius and aperture shrink together. Relative to e2e-01, e2e-03's eye radius is 0.928 and its aperture 0.924.
- Aperture / eyeball radius is 1.48, 1.46 and 1.48.
- So neither the eye fit nor the senior target causes it. With the profile the width is 20.8 mm.

**Two diagnostics fixes, applied to every build.** Neither changes geometry or fingerprints.

- `appearance_gen.py` `axis_for` now reads its reference tails from the evaluated rest pose. Before, lookDown could be
  scored against eyes already turned up and record lookUp's axis. That happened in 18 of the 68 `appearance.json`
  files under `output/`.
- `head_export.py` 1.3.0 counts bones constrained to an eye bone as eye-driven. A rig without constraints exports
  the same drivers as 1.2.0.

## What is still missing

- **Hair.** Not fitted (no CC0 hair proxy was pinned).
- **No human verdict (C15).** The close-up sheets were sent to the owner for review. Until the owner answers, the
  face quality gate is open; it is not declared passed.
- **Eye material.** The iris reads reddish-brown and the specular highlight is large in the clay views: it is a
  reference material, not a look. The opt-in profile above recolours the brown iris; the default keeps it.
- **No expression or face rig.** The base rig's face bones are carried and not posed.
- **No soft-tissue asymmetry** beyond the four paired targets.
- **Range:** each control reaches at most its full target at ±2.5 SD. A face beyond the targets' range needs new
  targets, which were not downloaded.
