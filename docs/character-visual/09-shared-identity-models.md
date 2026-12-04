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
- `measurements.json`: the reference pose P0 (§9.3), bone list, the specification of every material.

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

Run in progress at the time of writing; this section is completed with the measured numbers in the same change
set or the next one. **Not yet verified.**

### 9.2.3 Known remaining differences (not fixed)

- Cycles renders have no ArchiveGradeShader (grain, vignette, tint): a graded Three.js film and a Cycles film differ
  by the grade, independently of the characters (proposed: apply the same grade as a compositor pass or in ffmpeg).
- Contact shadows: Cycles shows the character's floor shadow under these lights, Three.js a weaker one
  (shadowDelta 0.025 on S02).
- The haze light cones are a Three.js shader (fake volumetrics) and are left out of Cycles by design (§9.5).

## 9.3 Reference measurements (neutral pose P0) — done+verified

P0 = the Three.js rig's rest pose: standing, arms straight down, palms towards the thighs, fingers and legs
straight. `npm run fae -- characters measure` builds (or reuses) the identity assets and writes
`src/engines/character/measurements.json` (committed): height, shoulder height/half-width/forward offset, upper
arm, forearm, hand, reach to the index tip, hip height and half-width, thigh, shin, knee and ankle heights, eye
height. `fae characters check` reports measurements whose asset hash no longer matches (stale). Consumers: the
staging/reach validator (`measuredBody`, `legChain`), the seated posture (§9.4); animation and composition tools
can read the same file (`referenceMeasurements(def)`).

## 9.4 Seated posture (`sit`) — done+verified in both backends (testbed)

Shared geometry, no THREE (`src/engines/character/posture.ts`); the Blender acting library has the same formulas
(`acting.seated_legs`, `acting.sit`) and both are pinned by the same golden values (`tests/posture.test.ts`,
`poc/character-visual/blender/tests.py test_seated_legs`):

- hip joint `HIP_ABOVE_SEAT·H` (0.048 H) above the sitting surface;
- thigh pitch θ = asin((hipY − ankle − shin)/thigh), clamped to [−0.35, 0.6] rad; shins vertical when that puts the
  feet on the floor, otherwise tilted (β);
- reported, not drawn: a seat so high that the feet hang, or so low that the shins tilt past 0.9 rad (a squat).

Spec: `{ "clip": "sit", "start": 0, "target": <seat point> }`; `at` is the floor point under the seat. Sitting is a
**state**, not a transition: sitting down and standing up are not animated (the validator warns when a sit starts or
ends inside a shot). Seats in the catalog declare their sitting surface (`seatHeight`: stool 0.65 m, office chair
0.51 m). Staging (`src/pipeline/staging.ts`) uses the seated shoulder for reach and checks: legs vs seat height,
sit target vs the seat prop under it, `at` under the seat, sit without target, sit + walk in one shot.

Evidence: `docs/character-visual/seated-posture.jpg` — top row Cycles (testbed-seated-posture S01 operator on the
console stool typing, S02 researcher and S03 security officer on the office chair), bottom row Three.js drawing
the shared identity model (after the IK fix). The Cycles S01 frame is from the run before the stool was moved to the
keyboard's z (−0.25); the Three.js frame shows the current staging. Torso stays upright when seated; a forward
lean for far targets comes from the spine only.

Not done: a leaning posture against a surface (a hip on a desk edge), sitting down/standing up transitions,
feet on a footrest, seated walking (chairs that roll).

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

Sources: [Quaternius UAL](https://quaternius.itch.io/universal-animation-library),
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
