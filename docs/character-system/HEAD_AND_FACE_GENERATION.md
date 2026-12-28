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

## Face, eye and oral corrections (opt-in, `face-eye-oral@1.1.0` to `face-eye-oral@1.4.0`)

The character-detail checks (docs/engines/character-detail.md) found faults in the fitted MakeHuman proxies of every
e2e character:

- eyeballs of 14.3–16.5 mm radius (adult 10.5–13.5);
- lid skin inside the eye;
- upper and lower crowns through each other (674 / 676 / 674 triangle pairs on e2e-01 / e2e-02 / e2e-03) and the
  tongue through the teeth (720–914 pairs; ranges re-counted on all three exports in the final review);
- the teeth through the mouth pocket when the jaw opens (e2e-01 32/146/322 pairs at jaw 15/22/30°);
- 84 hair vertices weighted to the jaw chain;
- a red "brown" iris (hue 10.5°, saturation 0.95; the brown range is 15–45°, 0.3–0.85);
- lashes that keep the texture's colour when the hair is recoloured.

An appearance spec can name a correction profile:

```json
{ "id": "...", "items": [...], "corrections": "face-eye-oral@1.1.0" }
```

`face-eye-oral@1.0.0` was never released (no project used it). Review round C replaced it with 1.1.0; the name
`1.0.0` is refused.

**Off by default.** Without `corrections` the request, its hash, the appearance fingerprint and its two layers, the
look-approval key and the built files are those of the code before the profile. Round C measured e2e-01 built without
the profile against the round-B1 build: byte-identical `dressed.glb` (sha256 `ec5a1eee…`), fingerprint
`722c3e66e8a16873`, and `appearance.json` equal apart from timing and peak memory. A test pins the keys
(`tests/appearance-corrections.test.ts`). The lid follow lives in `appearance_gen.py` only:
`src/engines/cycles/blender/pose.py` is an identity source hashed into the Cycles fingerprints and is not touched.

**On.** The profile's parameters (`FACE_CORRECTIONS` in `src/engines/character/system/appearance.ts`, frozen all the
way down) are copied into the request, so they move the request hash, both fingerprint layers and the approval key.
Changing a value is a new request. `appearance_gen.py` applies them right after the proxies are fitted and reports what
it did under `corrections` in `appearance.json`.

| Fault | Correction | Parameters (1.1.0) |
|---|---|---|
| Eyeball radius | Sphere fit of each eye's inner shell, without the front 40° cap. Each eye is scaled about its eye bone head (the gaze pivot) to the target, then weighted 100 % to its eye bone. | `eyeballRadiusMm` [10.5, 13.5], `eyeballTargetMm` 13, `eyesRigid` |
| Gap at the lid corners | The outer (transparent) shell's band more than 45° off the gaze is pulled onto the eyeball sphere + 0.1 mm where it lies farther out (blended in over 10°). The smaller eye then leaves no tunnel at the corners. | `outerShell` gap 0.1 mm, band 45°, blend 10° |
| Lids in gaze | Blender drivers turn the lid bones (`orbicularis03` upper, `orbicularis04` lower) by a fraction of the eye bone's pitch, separately for up and down gaze. Yaw does not move them. | `lidFollow` upper up 0.7 / down 0.6, lower up 0.2 / down 0.25 |
| Brows over the skin | The brow proxy's lid-bone weights move to `head`. Each body vertex gives its lid-bone weight to `head` by 1 − smoothstep(3, 9 mm, distance to the nearest brow vertex). | `browSkin` 3 / 9 mm |
| Lid lining in the eye | The rig is posed through a gaze sweep (neutral, yaw alone to ±25°, pitch alone to ±20°, in 5° steps; the lid-follow drivers and skin weights move the lids). In each pose, every skin triangle near the eye is sampled at its corners and at barycentric points inside it, against the posed outer shell. Where a sample is less than 0.1 mm outside in some pose, the triangle's corners move at rest away from the shell's sphere centre: the least move that lifts the sample. Skin and lash vertices within 2 mm follow with a smooth falloff. This repeats until no pose has a shortfall (at most 8 rounds). | `lidLining` clearance 0.1 mm, falloff 2 mm, sweep yaw 25° / pitch 20° / step 5° |
| Bite | The lower teeth (jaw-chain weight > 0.5) move back 2 mm. The upper arch is then pitched about its incisal edge (posterior up) in 0.5° steps until no upper crown triangle crosses a lower one, at most 8°. | `bite` lowerBack 2 mm, step 0.5°, max 8° |
| Teeth through the mouth pocket | Skin below the upper incisal edge, not labelled `oris*`, whose normal faces the nearest lower tooth: its jaw-chain weight is raised to 1 − smoothstep(15, 35 mm, distance to that tooth) where it is lower. The other groups are scaled down. | `mouthPocket` 15 / 35 mm |
| Tongue | The tongue is scaled about an anchor (a fraction of its bounding box) by `scale × step^k` until it crosses no tooth. | anchor [0.5, 0.5, 0.6], scale [0.85, 0.9, 0.7], step 0.97, at most 12 steps |
| Hair on the jaw | The hair's jaw-chain weights are moved to `head`. | `hairJawWeights: zero` |
| Brown iris | Brown eyes only: the hue of the saturated tenth of `brown_eye.png` is rotated to the target and every saturation scaled. The result is written to `textures/eyes_brown_corrected.png` and packed. | hue 28°, saturation × 0.72 |
| Lash colour | With `colours.hair`, the lashes take the hair tint, as the brows already do. | `lashesFollowHair` |

**1.2.0: side views (round H).** 1.1.0 made 65° side close-ups worse than the default: a red or dark band nasal of
the iris, 2–3 px dark specks at the inner end of the lifted upper lid in up-gaze, and side down-gaze read as a slit.
`face-eye-oral@1.2.0` keeps every other 1.1.0 parameter and makes two changes; 1.1.0 itself is unchanged (its request hash
is pinned in `tests/appearance-corrections.test.ts`).

| Fault (1.1.0, side views) | Correction (1.2.0) | Parameters |
|---|---|---|
| Band nasal of the iris | **Not fixed.** The 13 mm eye leaves the nasal socket lining 2.3–2.9 mm (e2e-01) and 3.3–3.9 mm (e2e-02) off the globe; MakeHuman has no caruncle. A ray cast from the 65° camera found body skin in the band, seen past the globe's edge. A procedural caruncle was tried in round H: a wall behind the lid margin from the globe to just under the skin, weights from the nearest skin vertex. Its foot cannot reach the globe, because the lining sweep turns the cornea 25° under it and the cornea stands up to 1.06–1.17 mm off its sphere; it stayed 0.7–1.2 mm off, and the band showed through above it and under its foot. Across the whole nasal half it read as a jagged pink strip on the e2e-01 close-ups. At the canthus only, its fixed pink read as a bright chip on e2e-02's darker skin, front and side. It was dropped. A real fix needs tissue that moves with the gaze (or a skin-matched colour) and a remodelled inner corner. | – |
| Specks above the lifted upper lid | MakeHuman weights the lashes to the lid bones alone, while the skin at the inner end of the upper lid is partly on the head (its own weights and the brow-skin correction). With the lid following an up-gaze, the lashes there turned further than the skin and their tips came out through it. Each lash vertex now takes the bone weights of its nearest body vertex. | `lashSkinWeights` |
| Side down-gaze reads as a slit | Down-gaze lid follow: upper lid 0.6 → 0.5, lower lid 0.25 → 0.4 (up-gaze unchanged). Estimates chosen on 65° close-ups of e2e-01. With the lashes on the skin's weights the side down-gaze shows more of the iris, but it is still narrow. | `lidFollow` upper down 0.5, lower down 0.4 |

On e2e-01 and e2e-02 the detail check gives the same statuses as 1.1.0 (76 PASS, 1 NOT TESTED, 1 SKIPPED, no FAIL or PARTIAL; lid clearance 0.81 / 0.82 mm, lid-visible 0 px); on e2e-01 only the lookDown lid clearance moves (0.91 → 0.9 mm). e2e-03 was not rebuilt with 1.2.0 in round H.

**1.3.0: the socket lining coloured from the skin (round L).** What the 65° camera sees in the band is the eye-socket
lining past the edge of the 13 mm eyeball (its socket was made for the 15.4 mm MakeHuman eye). Ray casts on e2e-01
put the band on body faces 14.9–17.2 mm from the eye pivot whose normals face the eye (cos 0.94–1.0) and whose UVs lie
in MakeHuman's socket-lining island (u ≈ 0.1, v ≈ 0.58), which the skin textures paint red (texel ≈ sRGB 0.84 / 0.38 /
0.35 on e2e-01; dark brown on e2e-02). `face-eye-oral@1.3.0` is 1.2.0 plus `socketSkin`; 1.1.0 and 1.2.0 are unchanged
(request hashes pinned in `tests/appearance-corrections.test.ts`). Geometry, UVs and weights are not changed.

| Fault (1.2.0, side views) | Correction (1.3.0) | Parameters |
|---|---|---|
| Red (e2e-01) / dark brown (e2e-02) band nasal of the iris | The lining (body faces with every corner within 5 mm of the outer eye shell's sphere and a normal facing its centre, cos > 0.85: 293 faces per eye on e2e-01, 285 on e2e-02) gets a second material slot, `fae_skin_socket`: a copy of the skin material (subsurface, roughness, preset) whose base colour is the median skin texel under the skin faces 5–10 mm from the sphere that face away from it, darkened by 0.15 (linear: × 0.85). The band reads as shaded skin instead of red. | `socketSkin` reach 5 mm, sample 5–10 mm, facing cos 0.85, darken 0.15 |

Measured on renders (480 × 320, 32 samples, same plan as round H; pixels whose RGB changed by more than 24 of 765):

- **e2e-01:** the red band is gone in side neutral, lookUp and lookDown (209 / 214 / 266 px change; their mean goes
  from sRGB 114 / 41 / 35 to 98 / 58 / 42, i.e. from red to a brown skin shade). The lining is also seen through the
  cornea: in front lookDown the pupil read dark red in 1.2.0 and reads dark brown with 1.3.0 (55 px, mean 65 / 17 / 11
  → 46 / 21 / 13). Front neutral and lookUp change by 35 and 57 px at the corners.
- Ray cast through every pixel of the side camera (lashes and the transparent shell skipped), mean render colour on the
  pixels that land on the lining faces: e2e-01 side 322 px, sRGB 119 / 60 / 53 → 107 / 72 / 57 (R − G 59 → 35); side
  lookUp 464 px, 119 / 73 / 68 → 109 / 83 / 71 (R − G 46 → 27); e2e-02 side 518 px, 44 / 26 / 23 → 42 / 28 / 23.
- **e2e-02:** practically unchanged (largest change 22 of 765, no pixel above 24): its lining texture was already dark
  and the darkened skin median (sRGB 0.353 / 0.188 / 0.125 × 0.85 linear) is close to it. The band still reads as a
  dark recess nasal of the iris.
- Detail check on e2e-01 and e2e-02: every line identical to 1.2.0 (76 PASS, 1 NOT TESTED, 1 SKIPPED, no FAIL or
  PARTIAL; lid clearance 0.81 / 0.82 mm, lid-visible 0 px, aperture 22.56 / 24.11 mm, lookDown lid clearance 0.9 mm on
  e2e-01). Separately, the appearance build gate of e2e-02 (`report.json`, 34 of 48) fails the same 14 garment
  pokeThrough/layer checks with the same values as 1.2.0; they are not detail checks and not caused by the profile.
- Not changed: the band's width. The lining stays 2.3–2.9 mm (e2e-01) / 3.3–3.9 mm (e2e-02) off the eyeball, so the
  side views still show a recess between iris and inner corner; it now reads as skin in shadow, not as red tissue.
  Pulling the socket in (bounded by the gaze sweep) and a strip that moves with the eye were not tried in round L. The
  thin dark jagged line along the inner part of the lifted upper lid in front lookUp is unchanged (not investigated
  further).
- The slot is a second material on the body (`fae_skin_socket`); the GLB carries it as a second primitive. Not checked
  in Three.js. e2e-03 was not rebuilt with 1.3.0.

**1.4.0: the nasal socket lining pulled toward the eye (round N).** 1.3.0 left the lining where MakeHuman put it, 2–4
mm off the 13 mm eye, so the 65° side views still showed a recess between iris and inner corner.
`face-eye-oral@1.4.0` is 1.3.0 plus `socketPull`; 1.1.0, 1.2.0 and 1.3.0 are unchanged (request hashes pinned in
`tests/appearance-corrections.test.ts`, 1.3.0 `7cd56b04b4d202a6` as computed on fdbcf98).

| Fault (1.3.0, side views) | Correction (1.4.0) | Parameters |
|---|---|---|
| Recess between iris and inner corner (the nasal lining 2–4 mm off the eye) | `socket_pull` in `appearance_gen.py`, after the lid lining. The lining is socketSkin's selection (faces within 5 mm of the outer shell's sphere, normal toward its centre). Each lining vertex is weighted by its azimuth about the gaze: 1 within 45° of the direction toward the midline, smoothstep to 0 at 90°, so the upper and lower lid lining is left alone. It moves at rest toward the eyeball's centre until 0.6 mm off the eyeball sphere (at most 3.5 mm). The lid margin (lining vertices on a face that is not lining) and all other skin stay put; the lining blends in over 1.5 mm behind the margin (smoothstep), so the aperture and the inner corner do not move. Gate: the rig is posed through the lid-lining sweep (19 poses), and every skin triangle with a moved corner is sampled as the lining sweep samples it, against both eye shells. A triangle that comes nearer than 0.25 mm (or nearer than before the pull, where it already was) scales its moved corners' pull by 0.6, at most 6 rounds; what still fails keeps no pull. | `socketPull` reach 5 mm, facing cos 0.85, nasal 45°/90°, target 0.6 mm, max 3.5 mm, margin blend 1.5 mm, clearance 0.25 mm, backoff 0.6, 6 rounds |

Two drafts were dropped on the way.

- The first gate measured only against the transparent cover. It passed its own sweep, but the detail check's
  `eyes.lookLeft` / `eyes.lookRight` went PARTIAL on e2e-01: 3 new eye–skin triangle pairs, between the eyeball and
  the pulled lining at yaw 20°. The gate now measures against both shells.
- The second draft let the skin within 1.5 mm of the pulled lining follow, the lid margin included. On e2e-01 the inner
  corner then read as a softer, lighter fold in front views (about 500 px changed, mean sRGB 103/77/66 → 140/103/87).
  But the aperture got 0.3 mm shorter at its nasal end on both heads (e2e-01 22.56 → 22.26 mm, provisional minimum 22),
  and on e2e-02 `face.distance.intercanthal` went from 44.41 to 46.41 mm, a FAIL (provisional 23–45). The margin now
  stays put.

Measured (e2e-01 and e2e-02, same render plan as rounds H and I; nasal gap = distance off the 13.0 mm eyeball sphere
of the lining vertices within 45° of the nasal direction, at rest, min / median / max):

- **Geometry.** e2e-01: 318 lining vertices per eye, 48 on the margin, 138 pulled, 150 reduced by the gate (3 rounds,
  none refused), 276 body vertices moved, at most 2.42 mm; nasal gap (83 vertices per eye) 0.6 / 2.34 / 3.08 →
  0.6 / 1.3 / 2.0 mm. e2e-02: 308 lining vertices, 42 on the margin, 133 pulled, 152 reduced (2 rounds), 266 moved, at
  most 3.45 mm; nasal gap (82 vertices) 1.28 / 3.13 / 4.03 → 0.6 / 1.64 / 3.99 mm (the 3.99 is next to the margin,
  where the blend leaves the lining where it was). The smallest swept distance of a gated skin triangle to the eye is
  0.18 mm (e2e-01) and 0.19 mm (e2e-02) before and after: the pull adds nothing below it.
- **Detail check** (head export, then `npm run detail -- check`): on both heads every status is the same as with 1.3.0
  (76 PASS, 1 NOT TESTED and 1 SKIPPED on each head; no FAIL or PARTIAL). eyes.lid-clearance
  0.81 / 0.82 mm, eyes.lid-visible 0 px, aperture 22.56 / 24.11 mm, intercanthal 40.43 / 44.41 mm and the lookDown
  lid clearance (0.9 / 1.02 mm) are unchanged. The only changed lines are approximate region label counts
  (`face.regions`: 6 / 4 vertices move from scalp to unassigned) and the skin vertex counts of `rig.scope.look*`
  (1–2 fewer vertices moving). e2e-02's appearance build gate fails the same 14 garment pokeThrough/layer checks as
  with 1.3.0.
- **Renders** (front and 65° side, neutral / lookUp / lookDown, against the 1.3.0 builds; changed pixels = more than
  24/765 sRGB difference, mean sRGB of those pixels before → after). e2e-01: front 338 / 361 / 278 px, side 302 / 417 /
  266 px; side neutral 105/63/47 → 124/79/60, side lookUp 80/46/33 → 104/63/45, side lookDown 107/64/47 → 129/82/62.
  e2e-02: front 151 / 72 / 222 px, side 423 / 540 / 356 px; side neutral 35/19/14 → 56/31/24, side lookUp 30/16/12 →
  52/29/21, side lookDown 48/30/23 → 68/43/35. Looked at at 2–3× crop: on e2e-02 the black crevice between iris and
  recess wall in the side views is mostly filled with dark-brown skin (clearest in lookUp); on e2e-01 the recess reads
  a little lighter and narrower next to the globe. At contact-sheet scale both heads look practically the same as
  with 1.3.0. The recess is shallower, not closed; the inner corner and the front views are essentially unchanged.
- **Front lookUp line.** The thin dark jagged line along the inner part of the lifted upper lid (round L, not
  investigated then) was ray-cast on e2e-01's front lookUp render (a Blender scene ray cast from the camera through every
  dark pixel in the lid box): the line's pixels that were listed (rows 111–112 of the crop, about 60 px) all hit
  `Gen_eyelashes`, the roots of the lash proxy along the lifted margin, not skin and not a gap to the eye. The other dark pixels in the box are the lashes themselves, the iris and
  pupil seen through the cover, and 53 px of the socket slot seen through the cornea. Not changed in 1.4.0.
- **Three.js.** A body GLB whose mesh has a second primitive with the `fae_skin_socket` material loads as two
  SkinnedMeshes on the same skeleton, and `convertAppearanceMaterials` gives both the skin preset (roughness,
  metalness, specular, double-sided) while the socket primitive keeps its own base colour
  (`tests/appearance-socket-primitive.test.ts`, an in-memory GLB; no code change was needed).
- **e2e-03** was rebuilt with 1.4.0 at the close-out of global stage 4 (80 PASS; the eye width stays FAIL, 21.33 mm).
  A diagonal gaze brings up to 26 skin triangles into the eye at the lids (PARTIAL on all three e2e heads,
  [ADR-031](../character-detail/adr/ADR-031-face-eye-oral-checks-and-rig-contracts.md)): `lidLining.sweep` poses yaw
  and pitch alone.

**What the pull does not change.** The recess in the side views is the lining seen through the aperture past the
eyeball's edge. Its width on screen is set by where the inner corner of the lids sits relative to the eye. The pull
brings the lining nearer the eye, so the recess reads shallower and lighter, but the corner itself stays where it
is. Vertices near the cornea's path in nasal gaze are held back by the gate; these are the ones that stay 1–2.6 mm
off. Closing the recess further needs a remodelled inner corner (caruncle and plica) that moves with the gaze.

**Sources and estimates.**

- The eyeball range is `EYE_LIMITS.eyeballRadius` (adult axial length about 23–25 mm, provisional). The 13.0 mm target
  sits 0.5 mm inside its upper end. 1.0.0's 13.5 mm was the end itself and passed only by rounding.
- The upper lid follows vertical gaze about 1:1 (Becker & Fuchs 1988, lid–eye coordination during vertical gaze).
  The rig turns the whole upper-lid region rigidly about the eye centre, fold and lashes included. So the profile's
  fractions are lower: they are estimates chosen on close-up renders. The lower-lid fractions are estimates too (the
  lower lid moves less, mostly in down gaze).
- Overbite and overjet of about 2 mm are the commonly quoted norms (2–3 mm). The 2 mm lower move gives that overjet on
  the e2e heads with no crown intersecting, and the pitch keeps the default's overbite.
- The brow and mouth-pocket distances, the lining clearance and the tongue start scale are estimates chosen on the e2e
  heads. They are reported with every result.
- The sweep's range is the rig contract's comfortable gaze range (`EYE_CONTRACT.ranges`: yaw ±25°, pitch ±20°). It
  covers the detail check's look states (yaw ±20°, pitch ±15°).

**Why `eyes.lid-clearance` failed (1.0.0).** The 1.0.0 notes blamed the lid follow (lining only 50–54 % driven by the
eye). That is not the cause: the check is measured at rest, where the lid follow plays no part. The cause is
geometric. The MakeHuman eye sits in the lid lining, and the eyeball size trades one fault for another:

- A larger eye closes the lid corners but sits deeper in the lining. At 13.5 mm, 1.0.0 measured −1.49 / −0.80 /
  −2.76 mm.
- A smaller eye leaves the lining, but its outer shell no longer fills the corners. The skin behind is then seen
  through it. 1.0.0 measured 1–3 px up to 14 mm deep on e2e-02 in side gaze, and 6 px on e2e-03 at rest.

1.1.0 separates the two:

- The outer shell hugs the eyeball, so the corners stay closed at any size.
- The lining is moved out of the eye in every pose of the sweep, so the eye is free to be the size the anatomy range
  asks for.

A sweep of the rest pose only was not enough. It left e2e-03's lining 0.43 mm inside the cornea at yaw 20°
(lookLeft/Right FAIL). Clearing the vertices only was not enough either: the lining's triangles, up to 7 mm across,
still cut into the round eye by their sagitta (54–119 eye–skin triangle pairs). A margin-weight attempt (raising the
lid weight of the lining) helped lookUp but made the corners fail in side gaze, so it was dropped.

**Lid follow: who carries it.** The rule is a set of Blender drivers, with simple expressions that run without Python
auto-execution. They are on the lid bones' Euler and quaternion channels and read the eye bone's local rotation.

- **Every Blender consumer of `dressed.blend` carries the drivers.** A pose reset leaves them in place, whether it is
  `identity_asset` `pose.reset` (which removes constraints, and so dropped 1.0.0's TRANSFORM constraints) or the Euler
  resets of `head_export.py` and `detail_views.py`. The following turn the eyes and so show the lid follow:
  - `appearance_gen.py`'s expression checks: the `expressions` block is now measured with the lid follow;
  - `head_export.py`: the character-detail look states. 1.3.0 counts the driven lid bones as eye-driven;
  - `detail_views.py`: close-ups with `eyePitch`.

  The other consumers (`quality_views`, `appearance_views`, `storyboard_frames`, `c5_*`, `skinning_compare`,
  `hbm_compare`, physics `export_dressed`) keep the drivers but never turn the eyes, so the lids stay at rest.
- **The GLB and Three.js do not.** glTF has no drivers. The rule is written as data on the rig: the armature's custom
  property `fae_lid_follow` (JSON: lid, eye, axes, expression), exported as the armature node's `extras`. The runtime
  does not read it and does not turn eye bones today. A runtime gaze must apply the rule itself.

**Measured** (e2e-01 / e2e-02 / e2e-03; without the profile → with 1.1.0; `appearance.json` `corrections` and
`npm run detail -- check` on a head export 1.3.0):

| | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|
| Eyeball radius (mm) | 15.37 → 13.0 (scale 0.846) | 16.53 → 13.0 (0.786) | 14.26 → 13.0 (0.912) |
| Outer-shell vertices hugged (of 256), max move | 121, 0.69 mm | 118, 0.75 mm | 121, 0.59 mm |
| `eyes.lid-clearance` (mm) | −3.39 FAIL → 0.81 PASS | −3.77 FAIL → 0.82 PASS | −3.55 FAIL → 1.0 PASS |
| `eyes.lid-visible` (lid seen through the shell) | 25 px PASS → 0 px PASS | 40 px PARTIAL → 0 px PASS | 20 px PARTIAL → 0 px PASS |
| Lining: skin under 0.1 mm in the sweep, before (mm); body / lash vertices moved; max move | −1.97; 192 / 46; 2.48 mm | −1.08; 68 / 16; 1.42 mm | −3.28; 348 / 82; 4.05 mm |
| Look states left/right/up/down | PARTIAL/PARTIAL/FAIL/PARTIAL → all PASS | FAIL/FAIL/FAIL/FAIL → all PASS | PARTIAL/PARTIAL/FAIL/FAIL → all PASS |
| Eye–skin triangle pairs, neutral / worst look | → 0 / 0 | → 0 / 0 | → 0 / 0 |
| Iris visible, lookUp / lookDown | 0.23 / 0.63 → 0.47 / 0.77 | 0.19 / 0.64 → 0.42 / 0.75 | 0.23 / 0.65 → 0.48 / 0.75 |
| Measured lid follow (upper up/down, lower up/down) | 0.7 / 0.6, 0.2 / 0.25 | same | same |
| `face.brow-follow` lookUp / lookDown (mm; 1.0.0 in brackets) | 0 / 0 (1.17 / 0.93) | 0 / 0 (1.25 / 1.0) | 0 / 0 (1.13 / 0.9) |
| Crown pairs, neutral | 674 → 0 | 676 → 0 | 674 → 0 |
| Incisal vertical (mm; < 0 overbite) | −1.77 → −1.77 | −2.04 → −2.04 | −1.55 → −1.55 |
| Overjet (mm) | 0.0 → 2.0 | 0.1 → 2.1 | −0.09 → 1.91 |
| Upper arch pitch (°), occlusion gap (mm) | 3.5, 0.04 | 4.0, 0.13 | 4.0, 0.23 |
| Teeth × skin at jaw 0/8/15/22/30° | 0/0/32/146/322 → 0 | 0/4/41/191/377 → 0 | 14/0/16/150/292 → 0 |
| Mouth-pocket vertices given jaw weight | 121 | 115 | 134 |
| Tongue × teeth (appearance), steps | 872 → 0, 3 | 855 → 0, 3 | 978 → 0, 4 |
| Hair vs head at jaw 30° (mm) | 1.69 → 0 | 2.01 → 0 | 1.43 → 0 |
| Detail checks FAIL / PARTIAL / PASS (of 78; the other two are 1 NOT TESTED and 1 SKIPPED) | 15/8/53 → 0/0/76 | 19/7/50 → 0/0/76 | 17/10/49 → 2/0/74 |

The bite keeps the default's overbite (1.6–2.0 mm, at the lower end of the 2–3 mm norm) and adds a 1.9–2.1 mm overjet,
with no crown intersecting. 1.0.0 had raised the upper arch, which cleared the molars only by taking the incisors out
of overlap (vertical −0.06 to −0.29 mm). The gums are not reshaped. The mouth pocket follows the jaw instead, and no
tooth, crown or gum crosses the skin in any jaw state. `appearance.json` reports the corrected brown iris at hue
28.0° (before 10.7°). No check is worse than without the profile, and no check is worse than with 1.0.0.

**Close-ups** (`detail_views.py`, 480×320, 32 samples, with and without the profile, all three characters; front at
0.33 m with eye pitch ±20° and yaw 20°, the left eye at 0.12 m from the front and at 0.2 m from 65° to the side):

- lookDown reads as looking down: the iris and pupil show under the lowered upper lid. 1.0.0 (upper 1.0 / 0.8 down,
  lower 0.4 / 0) and the first 1.1.0 draft (0.75, 0.4) read as nearly closed and showed a pale band of lower lining.
  Without the profile the static lids leave white above the iris and the look reads as a stare. On e2e-03 the pupil
  reads dark red in lookDown.
- lookUp covers the top of the iris. The outer lashes fan up towards the brow tail but do not reach it, and the dark
  dashes that 1.0.0 drew under the brow are gone. Without the profile the iris goes half under a lid that does not
  move.
- Yaw 20° from the front and the lid corners from the front look natural.
- **The 65° side views are worse than without the profile.** A dark (e2e-02) or reddish (e2e-01, e2e-03) band shows
  between the iris and the nasal corner at rest and in lookUp. In side lookDown the eye reads as a slit of lashes and
  dark skin. Ray casts on e2e-02 show what the camera sees there:
  - at rest, the outer skin of the inner corner, 1.3–2 mm off the eyeball sphere, which the default 16.5 mm eye
    covered;
  - in lookDown, lid lining that faces the eye, 1.3–4 mm off it, inside the aperture.

  On e2e-02, 45° and more off the gaze, the lining stands a median 2.9–4.1 mm off the 13 mm eye (up to 4.8 mm). On
  the default eye it lies about 0.3 mm inside. An experiment drew it in to 0.5 mm off the outer shell. Moving the
  lining that is visible from the front narrowed the visible eye on e2e-02 from 24.1 to 20.2 mm (`eyes.aperture` and
  `face.distance.eyeWidth` FAIL). Moving only the lining hidden from the front changed nothing visible. Neither is in
  1.1.0. A fix needs the inner corner remodelled around the smaller eye (there is no caruncle in the MakeHuman head).

**What the profile does not fix:**

- **e2e-03's narrow eyes.** The visible eye width is 21.1 mm without the profile and 21.3 mm with 1.1.0 (provisional
  22–38): `eyes.aperture` and `face.distance.eyeWidth` FAIL. The petite body (1.53 m) scales the whole MakeHuman head
  (head height e2e-01 233.3 mm, e2e-02 258.5 mm, e2e-03 208.1 mm). Eye radius and aperture shrink together: relative
  to e2e-01, e2e-03's eye radius is 0.928 and its aperture 0.924, and aperture / eyeball radius is 1.48, 1.46 and 1.48.
  So neither the eye fit nor the senior target causes it.
- **Lid follow outside Blender** (above): the GLB carries the rule as data only.
- **Combined gaze.** The sweep poses yaw and pitch alone. Diagonal gazes (both at once) are checked since
  `head_export.py` 1.4.0: with the profile 1.4.0, 10 of the 12 on the three e2e heads are PARTIAL (above, at 1.4.0).
- **Rigid lids.** The lid bones turn the whole region rigidly, so the fractions stay below the anatomical 1:1. A
  higher upper fraction swung the lashes up to the brow in lookUp.
- **The lining is moved, not remodelled.** At rest it now sits 0.8–1.0 mm off the eye (the `eyes.lid-clearance`
  value). From the front it is hidden behind the lid margin: `eyes.lid-visible` reads 0 px, and the front close-ups
  show no gap.
- **The inner corner from the side.** The 65° side views show a dark or reddish band nasal of the iris, and side
  lookDown reads as a slit (close-ups above). The default's oversized eye hid the corner skin and lining. Filling the
  corner narrowed the visible eye below the provisional range, so the profile does not change it.
- **Cached builds.** The profile did not change `APPEARANCE_VERSION` (0.5.0 then), and until global stage 4 `dressBody`
  reused a build with the same request hash, version and Blender: a default build made before the `axis_for` fix below
  kept its old lookDown axis in `appearance.json` `expressions`. Its geometry was unaffected. A build is now also keyed by
  the generator's sources (`source.key`, [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)), so such a build is made again.

**Diagnostics fixes, applied to every build.** None changes geometry or fingerprints.

- `appearance_gen.py` `axis_for` now reads its reference tails from the evaluated rest pose. Before, lookDown could be
  scored against eyes already turned up and record lookUp's axis. That happened in 17 of the 68 `appearance.json`
  files under `output/` on 2026-12-13.
- `head_export.py` 1.3.0 counts bones driven by an eye bone (drivers) as eye-driven. A rig without drivers exports
  the same as 1.2.0.
- `eyes.ts` judges a look state's lining on the change of penetration, min(0, clearance) (`liningDeeperMm`). A lining
  that stays outside the turned eye is not in it, however much the clearance shrinks. Where the lining is inside the
  eye at rest and in the look state (every head without the profile), the value is the plain change, as before.
- `face.ts` adds `face.brow-follow`: each brow vertex is bound to the skin triangle under it in neutral and followed
  through every state. The check reports the largest slide along the skin and the change of the gap (PASS ≤ 0.5 mm,
  PARTIAL ≤ 1.5 mm; estimates). It adds one row to every detail report; heads without the profile read 0.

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
