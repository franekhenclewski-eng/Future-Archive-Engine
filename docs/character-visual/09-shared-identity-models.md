# 9. Shared identity models, cross-renderer parity, postures, set export audit

Legend as in document 07: **done+verified** (implemented, run, output inspected), **implemented, not verified**,
**proposed**, **blocked**. Nothing here changes ARCHIVE 001–003 as creative productions: every render below is a
testbed (`testbeds/`) or a byte-identity check at preview quality.

## 9.1 One model per cinematic identity — done+verified

`identity_asset.py` (Blender, ~25 s per identity) builds each cinematic identity once (MakeHuman CC0 body + rig,
costume, helmet) into `output/_assets/identities/<id>-<identityHash16>-<sourceHash12>/`:

- `model.glb`: skinned body, costume and helmet, every material replaced by its **shared material
  specification** (`materials.spec_material`, MATERIAL_SPEC_VERSION 1: base colour × albedoScale, roughness,
  metallic, transmission, IOR, coat, sheen, specular, emission);
- `measurements.json`: the reference pose P0 (§9.3), bone list, the specification of every material, and the front of the
  bent knee, which the pipeline reads from the finished model (`identity-knee.ts`).

The source hash covers the Python files the asset depends on (`IDENTITY_SOURCES`), so any change to them rebuilds
the assets; superseded versions are pruned after a build, **always keeping the one just built**
(`pruneSuperseded`; regression: a pruning that recomputed the name from sources edited during the build deleted
the model the same run then requested).

Three.js draws an identity from this model when `FAE_CINEMATIC_IDENTITIES=1` (render config
`threejs.cinematicIdentities`, off by default): the procedural rig is still animated and hidden, and its pose is
retargeted onto the model (`SkinnedIdentity`, `src/engines/character/runtime/skinned.ts`): bone rotations relative
to P0, the pelvis translation, two-bone IK for the legs (ankles where the procedural ankles are) and for arms with
contact. Bone names go through `boneKey` (GLTFLoader sanitises `wrist.L` → `wristL`).

**Fixed in this phase:** the two-bone IK bent knees and elbows the wrong way (bend axis orientation). It showed as a
kneeling character when seated (§9.4); `solveTwoBone` is now a pure function with a regression test
(`tests/two-bone-ik.test.ts`).

## 9.2 Material specification and the parity suite

### Tooling — done+verified

`npx tsx src/cli/parity.ts [project=testbed-material-parity] [quality=preview] [S01:1 …]` renders each shot of the
testbed (one identity standing, front lit, static camera) five ways and writes
`output/<project>/parity/<run>/` (one directory per run): `cycles` (procedural materials), `cycles-spec` (Cycles
with exactly the shared specification, `FAE_CYCLES_SPEC_MATERIALS=1`), `threejs` (shared model) and a plate per
renderer (same frame, no character). All images are **raw** (tone mapping only: no bloom, no grade), because post
effects spread a bright suit over the set and the mask would measure it as silhouette.

`src/engines/qc/parity.ts` compares two renders, each against its own plate (the character mask is the
frame/plate difference, shadow-like pixels removed near the feet only, holes filled, specks dropped):
silhouette IoU, luminance ratio, colour ΔE (Lab), detail ratio (Laplacian), highlight and shadow deltas, and the
same for the head (top 14 % of the mask). Three comparisons per shot: **material** (cycles vs cycles-spec: what
the specification loses), **renderer** (cycles-spec vs threejs: what the renderer changes) and **total**. The
limits (`PARITY_LIMITS`) are **provisional**: set from first runs, not from a perceptual study.

### Results (preview, frame 30)

| Run | Comparison | IoU | luminance | ΔE | verdict |
|---|---|---|---|---|---|
| raw, before probe light (2026-12-04 18:35), S01/S02/S03 | material | 0.997 / 0.995 / 0.984 | 0.88 / 0.93 / 0.91 | 2.4 / 1.1 / 1.5 | specification ≈ procedural material |
| same | renderer | 0.66 / 0.66 / 0.65 | 1.55 / 1.86 / 2.04 | 8.9 / 9.6 / 11.0 | **fail** |
| + probe light in Cycles (18:42), S02 | renderer | 0.73 | 1.58 | 7.2 | **fail** |
| + sheen fix + IK fix (§9.2.1) | renderer | see §9.2.2 | | | |

What the numbers say: the shared specification reproduces the procedural Cycles look closely (material
comparison, all three identities); the gap is the renderer. The sheets show why: Three.js drew the dark suits
light grey.

### 9.2.1 Causes found and fixed

1. **Ambient light** (done+verified, partial effect): Three.js lights everything with an image-based ambient
   (RoomEnvironment probe) that Cycles did not have. The runtime now measures that probe's diffuse term once (white
   rough sphere, float target) and the scene contract carries it per frame (`FrameSample.ambientProbe`, contract
   1.1.0); Cycles adds it to the world colour. S02 renderer luminance 1.86 → 1.58, ΔE 9.6 → 7.2.
2. **Sheen** (implemented, numbers in §9.2.2): Blender 4.5's glTF exporter writes the fabric's Sheen Tint (white)
   as `sheenColorFactor` and drops Sheen Weight (0.35). glTF has no sheen weight — the colour *is* the weight — so
   every fabric got a full white sheen and Three.js drew it as a light-grey suit. The asset export now patches the
   GLB (`identity_asset.sheen_from_spec`: colour = tint × weight; asset version 2).
3. **Bloom** (done+verified): the shared grade's bloom (`style.ts grade.bloom`) reaches Cycles through the scene
   contract (`post.bloom`, compositor Glare/Bloom node); excluded from parity by design (raw images).

### 9.2.2 Parity after the sheen fix

**Done+verified** (preview, frame 30, run `20261205-050159`; limits unchanged, silhouette IoU ≥ 0.85).

Two steps closed the silhouette gap (renderer IoU 0.70–0.75 at first):

1. *Shadow plates* in both backends (frame minus a plate where the character casts shadows but is invisible to
   the camera; Cycles hides the rig, everything parented to it at any depth and every skinned mesh — boot soles
   were missed before). Renderer IoU 0.78–0.81: the plates then matched exactly and what remained was the pose.
2. *One authoritative pose.* Measured on the masks: the Cycles stance was ~36 cm between the feet against ~21 cm
   in Three.js, the pelvis shifted (contrapposto) and the mask centroid 5–7 px off — two animation systems, not
   two renderers. The Three.js model's bone matrices at the frame now drive every Cycles parity pass
   (`pose_source.py`; mapping exact: 163/163 bones, per-bone frame correction 0.00°, P0 positions 0.0 mm, heads
   0.01 mm after posing). The animation difference is measured separately as the `pose` pair.

| Shot | material IoU | renderer IoU | total IoU | renderer luminance | total luminance | pose IoU (diagnostic) |
|---|---|---|---|---|---|---|
| S01 researcher | 0.983 | **0.954** | **0.952** | 1.321 (FAIL, > 1.25) | 1.135 | 0.796 |
| S02 operator | 0.964 | **0.922** | **0.942** | 1.100 | 0.995 | 0.812 |
| S03 security | 0.951 | **0.913** | **0.931** | 1.184 | 1.021 | 0.817 |

Sheet: `docs/character-visual/parity-shared-pose.jpg` (rows S01–S03; columns Cycles procedural, Cycles with the
shared specification, Three.js — all in the shared pose).

Every *total* comparison passes all limits (exit code 0). One *renderer* metric still fails: S01 luminance 1.321
(1.253 with the old pose). The sheet shows matching poses and the light-grey researcher suit brighter in Three.js:
ACES (Three.js) and AgX (Cycles) compress a near-white material differently. Not fixed here: matching the tone
curves changes the look of every Cycles shot, which is a creative/grade decision (§9.2.3). The `pose` pair
(0.80–0.82) is the size of the animation difference Blender's acting adds over the shared pose in production
Cycles shots; it is reported, not judged.

### 9.2.4 Hybrid testbed (`testbed-hybrid-control`) — run, measured; S02 renderer limits not met

Run `20261205-061714` (preview; S02 frame 30: the researcher walking with a tablet; S03 frame 66: the operator
pressing a key 0.38 m away, the security officer pointing). Same limits as §9.2.2.

**Defect found and fixed first.** The first run (`20261205-052259`) reported the pose mapping at K up to 180° and
P0 positions 83–106 mm off (163/163 bones matched, heads 0.01 mm): the tablet came out vertical at the
researcher's side in Cycles and flat in front in Three.js. Cause: `identity_asset._palm_across` measured the palm
twist of P0 in *world* space, so on a rig turned in its scene (these characters face the camera, yaw 180°) the
reference palms came out turned 180° and K with them. It now works in armature space; `test_identity_reference_pose`
also poses a rig turned 180° and requires the same P0 (the old code fails it with exactly 180.0°, 105.2 mm).
Identity assets are built unturned, so GLBs and measurements are unchanged. After the fix: K 0.00°, P0 0.0 mm,
heads ≤ 0.01 mm for all three characters.

| Shot | material IoU | renderer IoU | total IoU | renderer luminance | total luminance | pose IoU (diagnostic) |
|---|---|---|---|---|---|---|
| S02 researcher, walk + tablet | 0.932 | 0.812 (FAIL) | 0.832 (FAIL) | 1.350 (FAIL) | 1.212 | 0.304 |
| S03 operator + security, press + point | 0.986 | **0.960** | **0.969** | 1.585 (FAIL) | 1.449 (FAIL) | 0.746 |

(First run, wrong K: S02 renderer IoU 0.717, S03 0.965.)

Sheet: `docs/character-visual/parity-hybrid.jpg` — top: S02 Cycles / Cycles-spec / Three.js and the S02 mask
overlay (grey both, green Three.js only, red Cycles only); bottom: S03 and, right, Blender's own acting pose for S03.

What the frames and masks show:

- **Pose, hands and objects agree.** S02: arm, hand and tablet angle are the same in both backends. S03: the
  operator bends over the key and the security officer points along the same line in both. Blender's own pointing
  in this shot: index finger 0.3° off the target, arm extension 0.86 (Cycles report `pointing`, §9.8).
- **S02 silhouette 0.812 is a mask-contrast limit, not a shape difference.** The outlines coincide (254 px are in
  the Cycles mask only, against 12 267 in both); the 2 581 Three.js-only pixels are *holes inside* the Cycles
  figure — visor, collar, gloves, knee pads — where the dark costume in a dim corner of the set differs from the
  plate by fewer than 10 levels. The masks come from frame-minus-plate differences (§9.2.2), so a dark figure on a
  dark background loses pixels. The threshold and the 0.85 limit are unchanged. Done in Part 1: object-ID mattes
  in both renderers give 0.945 (§9.2.5).
- **Luminance 1.35–1.59 (Three.js brighter) is lighting, not material** (material pairs 0.89–0.91). This set has
  62 lights; Three.js lets 1 cast shadows, Cycles shadows all of them, so in Cycles the characters are occluded
  from most fixtures. Also visible: a green cast in Cycles from the console screens' emission, which Three.js does
  not bounce. Options (decision needed, they change the Cycles look): shadowless fill lights in the scene contract
  (`castShadow` honoured by Cycles), or accept the difference as a backend property.
- **Animation (pose pair, diagnostic).** S02 0.304: Blender's walk is at a different phase and stride position at
  frame 30 than the Three.js walk (both start from the same mark). S03 0.746: with the press fix (§9.10) Blender's
  own acting now bends the operator over the key as Three.js does; the officer's pointing arm is bent more in
  Blender. The two animation systems remain two systems (§9.2.3).

### 9.2.5 Object-ID mattes: the silhouette measured on geometry — done+verified

**The old problem (§9.2.4).** The silhouette masks were frame-minus-plate differences. A dark part of the figure
in front of a dark wall differs from the plate by fewer than 10 levels, so it drops out of the mask. On S02 this
gave a renderer IoU of 0.812 against the 0.85 limit, although the outlines coincide.

**The solution.** Both renderers draw a matte, a third image per frame next to the frame and the plate, under the
same classification rule:

| Element | In the matte |
|---|---|
| Character meshes and lines, transparent visors included | Flat white |
| Opaque set surfaces | Flat black: occluders, so the set still hides what it covers |
| See-through set surfaces (opacity < 0.98, transmission > 0.5, custom shaders such as the haze cones) | Not drawn |
| Points, sprites and set lines | Not drawn |
| Fog, world, lights and post | None |

The two implementations:

- **Three.js:** `src/engines/render/runtime/matte.ts`. It swaps materials for one draw and restores them.
- **Cycles:** `src/engines/cycles/blender/parity.py`. It uses flat emission materials as object-linked slot
  overrides (shared mesh data stays untouched), hides lights and fog, and sets a black world, Standard view, no
  denoising, 0 bounces and no DOF. Every change is undone after the pass.

`compareRenders` measures the silhouette on the mattes whenever both sides have one (`method: 'matte'`). It keeps
the plate mask as a diagnosis, which names one of three causes:

| Cause | Meaning |
|---|---|
| `segmentation` | The plate mask disagrees but the mattes agree: the mask lost pixels |
| `geometry` | The mattes differ: shape, pose or a held object |
| `shading` | Luminance or colour outside the limits on the same pixels: material or lighting |

The 0.85 limit is unchanged.

**One Blender process per shot.** All own- and shared-pose passes (frame, plate, matte) now come from one Blender
process. The cycles-spec materials still need a second process, because they are a build-time choice. Before, the
parity check ran five processes.

`test_parity_passes_restore` (Blender suite) renders a frame, then a plate, a matte and every lighting experiment,
then the frame again. The two frames are pixel-identical. The matte classifies a see-through visor as white, an
opaque box in front as black and a glass pane in front as not drawn.

Measured cost (hybrid S02 / S03, preview):

| Shot | Process with 1 pass (cycles-spec) | Process with 6 passes (one build) | Same 6 passes as 6 processes (estimate from the 1-pass process) |
|---|---|---|---|
| S02 | 138 s | 209 s | ~830 s |
| S03 | 187 s | 317 s | ~1120 s |

The parity tool's results are not part of production. `parity.py` is imported only when `FAE_PARITY_PASSES` is set,
and the production cache key is the static import closure of `render_contract.py`, so editing `parity.py` cannot
invalidate production renders (`tests/cycles.test.ts`).

**Results, run `20261205-074034`** (hybrid testbed, preview, shared pose):

| Shot | Renderer IoU, matte (plate mask) | Total IoU, matte (plate mask) | Material IoU | Diagnosis |
|---|---|---|---|---|
| S02 researcher, walk + tablet | **0.945** (0.813) | **0.945** (0.833) | 1.000 | segmentation: the plate mask recovers 77 % / 92 % of the figures; shading: luminance |
| S03 operator + security | **0.964** (0.960) | **0.964** (0.969) | 1.000 | shading: luminance |

S02 now passes the unchanged silhouette limit: the old 0.812 was the mask, not the shape. Most of the remaining
5.5 % is the tablet, which the two renderers hold differently (§9.2.7, green in the overlay). S03 was already
measured correctly and stays valid.

Luminance still fails. Three.js is brighter: S02 renderer 1.436, S03 1.591. §9.2.6 isolates the causes (run `20261205-083450` reproduces the IoU values above). The
luminance values differ from §9.2.4 (S02 1.350) because they are now averaged over the matte's pixels. Those include
the dark visor and gloves that the plate mask had dropped.

### 9.2.6 Lighting and colour: causes isolated (`parity --lighting`)

**The question.** With the shared pose and shared materials, Three.js draws the figures brighter than Cycles and
with a different colour. On S02 the figure is 1.44× brighter and the head 2.08×. On S03 the figure is 1.59×
brighter, with ΔE 9.7. Which parts of lighting and colour cause this?

**Method.** Each experiment changes one cause on one side and is compared with the unchanged other side. Every
experiment keeps:
- the renderer pair: Cycles with the specification materials against Three.js with the shared model;
- the shared pose and the same frame;
- the same matte for the figure pixels.

The Cycles experiments are modifiers applied for one pass in the same Blender process (`parity.py`). Each is undone
afterwards, and `test_parity_passes_restore` asserts that the scene restores pixel-exactly. Besides the ratios, the
table gives each renderer's own mean linear luminance of figure and set (`regionLuminance`), so every change can be
traced to the side that moved.

```bash
npx tsx src/cli/parity.ts testbed-hybrid-control preview S02:1 S03:2.2 --lighting
```

| Experiment | Side | What changes |
|---|---|---|
| `shadows` | Cycles | Only lights with `castShadow` in the contract cast shadows, as in Three.js. Cycles shadows every light by default. |
| `direct` | Cycles | Diffuse and glossy bounces set to 0: no indirect light |
| `noemit` | Cycles | Emissive set surfaces (screens, LED strips, console glow) do not light other objects |
| `neutral` | both | Khronos PBR Neutral view in both renderers at the same exposure E; Cycles' keyed AgX exposure is muted for the pass |
| `noambient` | Three.js | Hemisphere lights and the environment probe at 0 |
| `all` | both | `shadows`, `direct`, `noemit` and `neutral` together |

**Results**, run `20261205-083450` (preview, hybrid testbed). Ratios are Three.js / Cycles. The limits are
0.8–1.25 for the figure and 0.6–1.6 for the head.

| Experiment | S02 figure | S02 head | S02 ΔE | S02 set | S03 figure | S03 head | S03 ΔE | S03 head ΔE | S03 set |
|---|---|---|---|---|---|---|---|---|---|
| baseline | 1.436 | 2.078 | 5.33 | 1.342 | 1.591 | 1.482 | 9.75 | 9.16 | 1.583 |
| shadows | **1.133** | 1.821 | **4.09** | 1.283 | **1.174** | 1.401 | **4.37** | 7.96 | **1.146** |
| direct | 1.634 | 2.289 | 6.60 | 1.389 | 1.695 | 1.514 | 10.82 | 9.62 | 1.714 |
| noemit | 1.536 | 2.320 | 6.00 | 1.362 | 1.616 | 1.503 | 10.01 | 9.46 | 1.598 |
| neutral | 1.626 | 2.502 | 6.72 | 2.859 | 2.299 | 2.243 | 14.76 | 15.92 | 2.498 |
| noambient | 0.472 | 0.264 | 8.43 | 0.866 | 1.377 | **1.215** | 6.78 | **4.45** | 1.298 |
| all | 1.541 | 2.753 | 6.79 | 2.814 | 1.945 | 2.240 | 12.12 | 15.87 | 1.979 |

Mean linear luminance of the figure, per renderer (the set behaves the same way):

| Experiment | S02 Cycles | S02 Three.js | S03 Cycles | S03 Three.js |
|---|---|---|---|---|
| baseline | 0.0288 | 0.0436 | 0.1028 | 0.1668 |
| shadows | 0.0365 | | 0.1395 | |
| direct | 0.0253 | | 0.0964 | |
| noemit | 0.0269 | | 0.1012 | |
| neutral | 0.0173 | 0.0295 | 0.0519 | 0.1221 |
| noambient | | 0.0139 | | 0.1444 |

The frames were inspected side by side (all variants of both shots) before these conclusions.

**Causes, in order of effect:**

1. **Which lights cast shadows (largest single cause, both shots).**
   - Three.js casts shadows from one light per set, the key, listed by `castShadow` in the contract. S03 has 8
     ceiling spots of intensity 33.6, and only one of them (L53) casts a shadow.
   - Cycles shadows every light. Desks, monitors and the figures themselves therefore block 7 of the 8 white spots
     that Three.js lets through.
   - Matching the shadow policy brings the S02 and S03 figure luminance inside the limit (1.13 and 1.17) and halves
     S03's colour difference (ΔE 9.7 → 4.4).
   - The same mechanism explains **S03's green figure in Cycles**. With the white spots blocked, the green and blue
     point lights of the consoles dominate: about 50 lights at 0.3, none of which casts shadows. In the `shadows`
     frame the operator turns grey, as in Three.js.

2. **Ambient model (S02 above all; S03's head colour).**
   - Three.js adds the hemisphere light and the environment probe everywhere, with no occlusion. In Cycles the same
     light becomes world light (`ambientProbe` in the contract), and the room's walls and ceiling block it.
   - Without them, the Three.js figure keeps only 32 % of its light in S02 (0.0436 → 0.0139) and 87 % in S03. S02's
     walking figure is lit mostly by ambient in Three.js.
   - In S03, removing the blue-grey hemisphere tint halves the head colour difference (ΔE 9.2 → 4.5) and brings
     the head luminance to 1.22.
   - Cycles' own bounce light is no substitute. Bounces give 12 % of the figure's light in S02 and 6 % in S03
     (`direct`).

3. **Emissive bounce: small, and not the cause of the green.** Screens and LED strips contribute 7 % of the Cycles
   figure's light in S02 and 2 % in S03 (`noemit`). Removing them leaves S03's green tint in place.

4. **Tone mapping: not a cause of Three.js being brighter.** With the same Neutral view and exposure on both sides,
   the gap grows: figure 1.63 / 2.30, set 2.86 / 2.50.
   - Cycles' production view divides the exposure by 0.6 to match Three.js' ACES pre-scale (`render_contract.py`).
     Together with AgX it lifts Cycles' figure by 1.7–2.0× and its dark set by 2.3–3.6× relative to Neutral. ACES
     lifts Three.js' figure by 1.4–1.5× and its set by 1.5–1.7×.
   - The view transforms therefore already hide part of a difference that lies in scene-linear light (causes 1 and
     2).
   - `all` combines a cause that brightens Cycles (`shadows`) with three that darken it or brighten Three.js. It is
     not a target state.

**Not isolated here.**
- Distance fade: Three.js point and spot lights with a `distance` fade to zero there, Cycles lights do not. In S03
  this would make Cycles brighter, not darker.
- Per-light calibration (`GAIN` = 1 for every family).
- The head (visor) reflection, which in Three.js comes from the probe and in Cycles from the set.

**What this means.** The renderers differ mainly in two lighting policies, not in materials or tone mapping:
- which lights cast shadows;
- whether ambient fill is occluded.

Closing the gap is a lighting decision for one side or the other, and it changes the look of approved films if it
is made on the Three.js side. The options for Part 2 are:
- Cycles honours `castShadow` (makes Cycles match Three.js; Cycles loses physically correct shadows from fill
  lights);
- Three.js gets more shadowed lights and an occluded ambient, such as SSAO or a lower hemisphere (moves Three.js
  towards Cycles, and changes ARCHIVE 001–003);
- both stay as they are, and the parity limits are read with this table in mind.

Part 1 changes no production lighting and no tone mapping. All experiments are parity-only.

**Part 4: S01 measured for the first time, and the earlier shots repeated** (run `20261206-165007`, preview, hybrid
testbed, `parity.ts testbed-hybrid-control preview S01:1 S02:1 S03:2.2 --lighting`). Earlier hybrid runs covered
only S02 and S03. S01 is the testbed's Three.js shot: two seated operators with their backs to the camera, facing
bright consoles.
- S02 and S03 repeat the Part 3 values: S03 1.451 / 1.591 exactly, S02 within 0.002. There is no regression.
- S01 is outside the figure limit: total 1.961, renderer 2.112 (head 1.579 is inside its limit). Its lighting table:

| Experiment | Figure lum | Head lum | Figure ΔE | Head ΔE | Set lum | Cycles figure | Three.js figure |
|---|---|---|---|---|---|---|---|
| baseline | 2.112 | 1.579 | 10.25 | 8.76 | 0.882 | 0.0287 | 0.0581 |
| shadows | 1.354 | 1.496 | 5.42 | 7.85 | 0.838 | 0.0442 | |
| direct | 2.299 | 1.616 | 11.19 | 9.13 | 0.904 | 0.0264 | |
| noemit | 2.192 | 1.626 | 10.68 | 9.26 | 0.884 | 0.0276 | |
| neutral | 2.832 | 2.085 | 12.25 | 12.07 | 1.281 | 0.0149 | 0.0409 |
| noambient | **1.100** | 0.979 | **1.83** | 0.89 | 0.706 | | 0.0302 |
| all | 2.082 | 2.066 | 9.76 | 11.94 | 1.252 | 0.0201 | 0.0409 |

- The cause is the same as S02's: **unoccluded Three.js ambient**. Without the hemisphere lights and the probe the
  Three.js figure keeps 52 % of its light (0.0581 → 0.0302), and the pair falls inside the limit (1.10, ΔE 1.8).
  The figures' backs face away from every set light except the consoles, so in Three.js they are lit mostly by
  ambient. The shadow policy is the second cause (1.35).
- `noambient` is a diagnosis, not a fix: the set then falls to 0.71 of Cycles. The options are the ones listed above.
- The two S01 values outside a limit (total and renderer figure luminance) are recorded as known gaps in `config/parity-known.json` with this section as the
  explanation. The limits are unchanged, and nothing in the testbed or a production changed.

### 9.2.7 Tablet grip — the renderers differ by design (decision needed)

With the shared pose the hand bones coincide, but the tablet sits differently in the hand:

| | Three.js (`character.ts` held clipboard/tablet) | Cycles (`acting.hold_tablet`) |
|---|---|---|
| Grip | `GRIPS.flat`: the board lies on the open palm, which faces up | Pinch on the top edge, grip first: the fingers take the hold pose, the board is fitted to the pads and the thumb wraps over the edge |
| Arm, standing | Forearm forward and horizontal, palm up: reading posture | The arm's acting pose; the tablet hangs from the hand |
| Arm, walking | The same reading posture | Carried at the side, almost straight, swinging at 30 % (§7, locomotion.py) |

On the S02 matte overlay the Three.js tablet is a green slab, seen flat. The Cycles tablet is seen edge-on from the
same hand.

Neither is a bug: they are two carrying styles. Choosing one (reading in front, or carried at the side) and making
the other backend follow it is a creative decision, listed for approval before Part 2. Until then the parity check
reports the difference as geometry on held objects.

### 9.2.3 Known remaining differences (not fixed)

- Cycles renders have no ArchiveGradeShader (grain, vignette, tint): a graded Three.js film and a Cycles film differ
  by the grade, independently of the characters (proposed: apply the same grade as a compositor pass or in ffmpeg).
- Contact shadows: Cycles shows the character's floor shadow under these lights, Three.js a weaker one
  (shadowDelta 0.025 on S02).
- Tone mapping: Three.js ACESFilmic vs Cycles AgX (Medium High Contrast). Near-white materials come out brighter in
  Three.js (S01 renderer luminance 1.32). Options (proposed, need a decision): AgX in Three.js, an ACES-like view
  in Cycles, or a per-backend exposure calibration measured on the parity frames. Measured in Part 1 (§9.2.6): with
  the same Neutral view on both sides the luminance gap grows, so the view transforms are not why Three.js is
  brighter; the shadow policy and the unoccluded ambient are.
- Animation: in production Cycles shots Blender's acting library poses the characters, not the Three.js rig
  (parity `pose` IoU 0.80–0.82: stance width, pelvis). Parity measures rendering with one pose; the two animation
  systems are not yet one.
- The haze light cones are a Three.js shader (fake volumetrics) and are left out of Cycles by design (§9.5).

## 9.3 Reference measurements (neutral pose P0) — done+verified

P0 = the Three.js rig's rest pose: standing, arms straight down, palms towards the thighs, fingers and legs
straight. `npm run fae -- characters measure` builds (or reuses) the identity assets and writes
`src/engines/character/measurements.json` (committed): height, shoulder height/half-width/forward offset, upper
arm, forearm, hand, reach to the index tip, hip height and half-width, thigh, shin, knee and ankle heights, eye
height, the foot of the locomotion plan with the sole vertices that its measurement follows and the front of the bent knee.
`fae characters check` reports measurements whose asset hash no
longer matches (stale), which any change of an identity source brings, also one that comes in with a merge: measure again
and commit. Until then the locomotion plan marks these feet `estimated`, the validator warns, and no run draws the
cinematic bodies. Consumers: the
staging/reach validator (`measuredBody`, `legChain`), the seated posture (§9.4); animation and composition tools
can read the same file (`referenceMeasurements(def)`).

## 9.4 Seated posture (`sit`) — done+verified in both backends (testbed)

Shared geometry, no THREE (`src/engines/character/posture.ts`, golden values in `tests/posture.test.ts`). Since
locomotion 2.0.0 the locomotion plan rests the pelvis on the seat and puts both feet on seated footprints with it, and
both renderers draw that plan; Blender has no seated posture of its own any more (it had the same formulas on another
leg chain, and its soles sank 10 mm into the floor):

- hip joint `HIP_ABOVE_SEAT·H` (0.048 H) above the sitting surface;
- thigh pitch θ = asin((hipY − ankle − shin)/thigh), clamped to [−0.35, 0.6] rad; shins vertical when that puts the
  feet on the floor, otherwise tilted (β);
- reported, not drawn: a seat so high that the feet hang, or so low that the shins tilt past 0.9 rad (a squat).

Spec: `{ "clip": "sit", "start": 0, "target": <seat point> }`; `at` is the floor point under the seat, or in front of
it. A sit that starts or ends inside a shot is a planned movement since locomotion 2.0.0: both feet keep their footprints
while the pelvis goes between standing and the seat, and steps to and from the seat are planned steps
(`src/engines/character/gait/sitting.ts`). A production pinned to legacy locomotion cuts between the two poses, and the
validator warns about it. Seats in the catalog declare their sitting surface (`seatHeight`: stool 0.65 m, office chair
0.51 m). Staging (`src/pipeline/staging.ts`) uses the seated shoulder for reach and checks: legs vs seat height,
sit target vs the seat prop under it, sit without target. The plan refuses a sit without the room or the time for it.

Evidence: `docs/character-visual/seated-posture.jpg` — top row Cycles (testbed-seated-posture S01 operator on the
console stool typing, S02 researcher and S03 security officer on the office chair), bottom row Three.js drawing
the shared identity model (after the IK fix). The Cycles S01 frame is from the run before the stool was moved to the
keyboard's z (−0.25); the Three.js frame shows the current staging. Torso stays upright when seated; a forward
lean for far targets comes from the spine only.

Not done: a leaning posture against a surface (a hip on a desk edge), feet on a footrest, seated walking
(chairs that roll).

## 9.5 Set export audit (Three.js → Cycles) — done+verified

The Cycles backend imports the set the runtime built (GLB). Audit result:

| Element | Status |
|---|---|
| Desk LED strips | Instanced meshes, **exported** (document 07 had wrongly called them `Line` objects). Per-instance colours are lost — but Three.js does not show them either: `instanceColor` multiplies only the diffuse colour, never the emissive (three.js shader source), so the LED field's colours and blinking are invisible in Three.js too. Pre-existing; not changed (fixing it would change the films' look). |
| Haze light cones (custom shader) | Left out and reported (`environment.exportNotes`, `FAE_WARN`): they arrived as opaque white cones. Cycles uses its fog volume instead (review/production profiles). |
| Sky domes (custom shader) | Left out and reported; Cycles uses the contract's world colour. |
| Anomaly device core (custom shader) | Exported as an emissive substitute material (`userData.exportMaterial`, intensity from the shot's control). |
| Particles, sprites (dust) | Not exported (document 07 §7.5). |
| Screens (canvas textures) | Exported as emissive textured planes. |

## 9.6 Motion capture research — proposed (nothing downloaded)

Requirement: free, licence verifiable, commercial use allowed, CC0 first; sizes reported before any download.

| Source | Licence (as published) | Commercial use | Size | Fit |
|---|---|---|---|---|
| Quaternius Universal Animation Library (1 and 2) | CC0 | yes | Standard zips 13 MB and 9.7 MB (free tier); Source 30–47 MB (paid tier, not authorised) | Stylised game animations on Quaternius' own rig; needs retargeting to MakeHuman. Best licence. |
| CMU Graphics Lab Motion Capture Database (BVH conversion by B. Hahne) | CMU: free to use, may be included in commercial products, **may not be resold as data**; not CC0, wording differs between mirrors | yes, with the resale restriction | ~2,500 clips; full BVH set is large (size not verified here) | Real mocap (walks, sitting, gestures); noisy; needs cleanup and retargeting. Verify the official wording before use. |
| 100STYLE (I. Mason) | CC BY 4.0 (author's page) | yes, with attribution | ~4 M frames; archive size not verified (multi-GB expected) | Locomotion styles only. |
| Bandai Namco Research Motion Dataset | CC BY-NC 4.0 | **no** | — | Excluded. |
| AMASS, LaFAN1 | non-commercial | **no** | — | Excluded. |
| Mixamo | Adobe terms (account, no raw redistribution) | conditional | — | Not verifiable as a committed licence file; excluded. |

Recommendation (proposed): a small benchmark with the Quaternius CC0 Standard pack (13 MB, licence file committed
next to the clips per CLAUDE.md) — retarget one walk and one sit-down to the MakeHuman rig in Blender and compare
with the procedural gait on the S02 locomotion metrics (float, drift, over-stretch) and by eye. Requires the user's
go-ahead (download + new asset folder). CMU only after the official licence text is checked.

**Licence re-check before download (2026-12-04) — download not made.** The go-ahead was conditional on CC0 being
verified. The pack page (quaternius.com/packs/universalanimationlibrary.html) still says "License CC0" and links
the CC0 deed, but the site-wide licence page (quaternius.com/license.html) now publishes the *Quaternius Asset
License v1.0* (last updated 2026-08-28). It covers "the Assets … regardless of the specific site or platform through
which they were obtained", forbids redistributing the assets themselves "in original or modified form … whether for
free or for payment", and says the version in effect *when the assets are obtained* governs (§7). A copy obtained
today may therefore be under that licence, not CC0: commercial use in a film stays allowed, but committing the
clips (or retargeted derivatives) to this repository could count as redistribution. The two statements conflict,
so CC0 is **not verified** and nothing was downloaded. Decision needed from the user (or a written confirmation
from the author that UAL remains CC0); the evaluation plan above is unchanged and can run as soon as that is
settled. The itch.io download also requires a browser step (pay-what-you-want dialog), so it cannot be scripted
without that page. CMU remains the alternative with a verifiable (non-CC0) licence text to be checked.

Sources: [Quaternius UAL](https://quaternius.itch.io/universal-animation-library),
[UAL pack page](https://quaternius.com/packs/universalanimationlibrary.html),
[Quaternius Asset License](https://quaternius.com/license.html),
[UAL 2](https://quaternius.itch.io/universal-animation-library-2),
[CMU mocap](https://mocap.cs.cmu.edu/resources.php), [CMU BVH (cgspeed)](https://github.com/sfd158/cmu-mocap),
[100STYLE](https://ianxmason.github.io/100style), [AMASS licence](https://amass.is.tue.mpg.de/license.html).

## 9.7 Environment foundation and draft history

- **Set versions and surfaces** (done+verified; document 08 E5 and E2 on one set): every environment carries a
  semver `version`; the lab-interior console (desk, pedestals, keyboard) is layout data
  (`src/engines/render/library/layouts/lab-interior.ts`) that the set builder places and the catalog publishes as
  surfaces (`consoleKeyboard`, `consoleDeskEdge`, `consoleKneeSpace`), usable wherever an anchor is. ARCHIVE 001
  S04/S08 preview stills are byte-identical before and after. Other sets: layout still in code (E1 proposed).
- **Draft history** (done+verified by tests): every draft/preview run keeps its film, captions, QC report and
  contact sheet in `output/<id>/history/<quality>/<runId>/` with a manifest bound to the film's sha256 (newest 5
  per quality); finals are not archived (approval binds to the file; `fae deliver` copies it out). `fae status`
  lists them. Like all of `output/`, it does not survive the cloud container.

## 9.8 Hands: holding and pointing (Cycles backend)

### Tablet hold — implemented, measured (testbed and test suite)

Before: the tablet was placed from the hand's *rest* bones and parented rigidly, then every frame curled the
fingers on their own (`relax_hand`). Measured on operator OPS-11 in the carry pose (hand lab, pad surface to the
board's face): index 75.7 mm, middle 44.6, ring 17.8, little −6.2 (through the board), thumb 111 mm. The hand did
not hold the board at all (sheet: `docs/character-visual/hands-grip-point.jpg`, left column).

Then **grip first** (`acting.hold_tablet`, as it was until Part VI): the fingers take a holding pose; the board's plane is
fitted to their pads (least squares, then rolled about the finger axis to the support plane with the smallest total gap); each
finger flexes at its knuckle until its pad touches the back face (never through it); the top edge sits just
below the knuckle crease; the thumb wraps over the edge onto the front face (cyclic coordinate descent), and if a
thumb joint would pass through the board the edge moves below it. The board is parented to metacarpal3 in that
pose and the solved hand pose is returned and **re-applied on every frame** (`pose.apply_grip`, walk and idle), so
hand and board cannot drift apart. The free hand performs point/press/reach when the left hand holds the tablet.

Measured (same pose, `test_tablet_grip`): index 0.0 mm, middle 5.0, ring 7.6, little 0.5, thumb tip 0.0 on the
front face, no thumb joint inside the board, board-to-hand drift after re-applying the grip on another arm pose
< 0.1 mm. Limits of the result at the time: the middle and ring fingers stay 5–8 mm off the face (their knuckle flexion
reaches the 30° cap without closing the gap), and the glove pad thickness is a constant (9 mm), not measured from the
mesh. The Cycles report records the gaps per cast (`motion.<cast>.grip`).

**The hinge of the fingers** (Part VI, global stage 4). The two fingers did not close because they were bent about the
wrong axis: `mh.py` rolls every finger bone so that its **Z** is the normal of the plane the finger bends in, and the
adapter turned the fingers about **X**, which swings them sideways towards the thumb (the middle finger's tip goes 0.98
of its way along the line from the little to the index finger and 0.15 out of the palm). `pose.FINGER_BEND` is the hinge
that every hand uses now: the tablet grips, whose fingers meet the drawn board
([TABLET_GRIP.md](../TABLET_GRIP.md#part-vi-the-cycles-grips-on-the-drawn-hand)), the relaxed hand (`pose.relax_hand`),
and the hands of `press` and `point`. The curls of the two gestures were set for the wrong axis and added to whatever
curl the hand had; they are poses now (`PRESS_FLEX`, `POINT_FLEX`), to which the hand goes by the action's weight. In
the operator's gloves the pairs of triangles of two digits that cut each other go from 649 to 110 (relaxed), 864 to 350
(press) and 726 to 408 (point). `finger_hinge` in `tests/blender/acting_selftest.py` holds the axis: no finger leaves
the plane it bends in by more than 3°. The measured poses of the generated bodies use `relax_hand` too, on a body
without clothes: with the arms at the 0.13 of `pose.arms_down` the hanging hand lies in the thigh and 68 of the 72 C10
checks of the three e2e bodies pass, at 0.2 all 72.

**Where the hands hang** (Part VI). Bent about their hinge, the fingers of a hanging hand point at the thigh, and at the
arms' old 7° from plumb they went 34 to 79 mm into the suits (bent sideways: 0 to 59 mm). `acting.hang_width` measures the
drawn character once when it is built and holds its arms as far out as leaves 20 mm between the body and every vertex of
hands and forearms: 14.6° for the operator and the security officer, 18.8° for the researcher, whose hips are wider. The
idle, the walk and the carried board use it (`rig['hang']`). An arm that acts goes around the body on its way
(`acting.swing_out`), and the elbow of a press points out the more the lower its key is.

Three.js holds a tablet differently (palm up on the forearm, `character.ts`): the two backends do **not** stage a
held tablet the same way. Not changed here: the Three.js pose is what the ARCHIVE films show.

### Pointing — implemented, measured

Before: the wrist went to 0.93 of the arm's length along the shoulder–target line and the hand kept its rest
orientation: the index finger was 82.9° off the line to the target (the hand drooped; the gesture read as an arm
raised towards something, not pointing at it).

Now (`acting.point_at`): the wrist goes to 0.86 of the arm (`POINT_REACH`: extended, elbow visibly bent, never
locked) and the wrist bends so the index finger lies on the line from its knuckle to the target, at most 35° off the
forearm (`aim_index`; a wrist does not bend further). Measured on three targets (`test_pointing_reads`): error
0.0°, arm extension 0.86. The Cycles report records the worst error and extension of a shot (`pointing`).

Before/after renders (hand lab, Cycles): `docs/character-visual/hands-grip-point.jpg`.

## 9.9 Secondary motion — implemented, measured (Cycles backend only)

`src/engines/cycles/blender/secondary.py`: belt pouches hang from a hinge at their top edge and swing as a damped
spring-pendulum (4 Hz, damping ratio 0.4, clamped at 5°) driven by the hinge's own acceleration, measured from the
keyed animation (second differences of its world position, expressed in the hinge's frame). Nothing is random and
nothing depends on time of day: the same animation gives the same swing, frame for frame (`test_secondary_motion_deterministic`:
two builds identical; walk at 1.1 m/s peaks at ~4°, under the clamp). The shared identity asset (GLB) is not
changed by it, so Three.js draws the pouches rigid. Not done: hoses following the head, cloth simulation, costume
detail beyond the existing modules (no new costume geometry in this change — proposed: pouch flaps, seams on the
gloves, wear on the shell edges).

## 9.10 Reach lean — one rule in both backends and the validator

Until now only the Three.js rig leaned in towards a far target (`character.ts`, inline numbers); the Blender acting
library did not, and the reach validator assumed neither did. The rule is now one function,
`posture.ts reachLean(distance, height)` (none within 0.42·H horizontally, up to 0.32 rad over the next 0.25·H;
golden values in `tests/posture.test.ts` and `test_reach_lean` in the Blender suite):

- Three.js uses it with unchanged numbers (same expression order, so the ARCHIVE films do not change);
- Blender: `acting.reach_lean` + `acting.lean_torso` (standing: spine 0.6, chest 0.25, pelvis 0.35 of the lean;
  seated: spine 0.95, chest 0.25), applied for point/press/reach/type in `render_contract.use_hands`;
- staging measures from the leaned shoulders (`leanedShoulderOffset`) and says so in the warning ("leaning 14°").

**Calibrated by measurement (2026-12-05).** The first model pitched a rigid torso by the sum of the split
(1.2 × lean) about the hip: 0.177 m of shoulder travel at full lean. Measured at full lean (0.32 rad,
operator-ops11): Three.js 0.108 m forward / 0.024 m down (shared model, `FAE.poses`), Blender 0.115 m / 0.036 m
(`test_reach_lean`) — the two backends agree within 7 mm, the model was 60 % high. `TORSO_PITCH_PER_LEAN.standing`
is now the measured effective pitch, 0.75 × lean; `test_reach_lean` checks Blender against it within 20 mm (was a
60 mm tolerance against the wrong model). Seated is not measured and keeps 1.2. The validator is therefore less
optimistic about far targets (warnings only; nothing rendered changes).

**Found while measuring, not fixed (pre-existing, Three.js):** at full lean the procedural rig's hip flexion
(`hipL/hipR −0.35 × lean`) swings the legs: the left foot moves 0.134 m forward (0.009 m up) instead of staying
planted. Any shot that triggers a reach lean shows a foot slide while the lean ramps in. Fixing it changes Three.js
frames of every such shot, possibly ARCHIVE shots, so it needs the user's go-ahead (see the final report).

### Pressing a low key (Cycles backend) — fixed, tested

testbed-hybrid-control S03: the operator stands 0.38 m from a desk key 0.815 m high. Blender pressed with the arm
alone from an upright torso: the fingertip stopped 71–75 mm short ("out of reach by 1 cm") and the head looked
ahead, while Three.js bent over the key and looked at it. Now `render_contract.reach_leans` and `use_hands`, for
press/type/reach:

- bend the torso (`acting.lean_to_reach`, up to 35° more than the rule above gives) until the shoulder is within
  0.93 × (arm + hand) of the key. The lean is found once for the action, on the body as it stands, sits, kneels or crouches
  while the action holds, and comes and goes with the action's weight. (Found anew in every frame, against a crouch that was
  itself still coming, it went to its limit and back, and the head with it 40 to 89 mm in a frame.) The reach is that of the
  straight arm with the hand in line with it, in the hand shape of the action (`acting.tip_reach`);
- put the fingertip on the key in closed form (`acting.put_tip`), with the elbow in one plane: no steps towards the key, so
  the elbow does not change over from one frame to the next near a straight arm;
- in a lean deeper than the rule above gives, turn the trunk by up to 15° so that the shoulder of the reaching arm comes
  forward, and hold its elbow out: the arm passes under the helmet instead of through it, and reaches farther. An arm that
  cannot reach the key stays 5 % short of straight for the same reason;
- turn the head towards the key (+10 cm) with the action's weight, as the Three.js rig's gaze does. The neck makes up for
  the lean, by up to 60°, so the face stays on the key: bent along with the trunk it looked at the floor.

`test_press_reaches_low_key`: 71.1 mm before, 1.4 mm after; head 192 mm lower. The typing test
(`test_interaction_contact`, 1.1/1.8/1.6 mm) is unchanged. No ARCHIVE shot uses the Cycles backend, so no film
changes.

The lean is automatic (reach-driven), not a posture a spec can ask for. Not done: leaning *on* a surface (hip or
hands resting on a desk), which needs a contact pose of its own — proposed.
