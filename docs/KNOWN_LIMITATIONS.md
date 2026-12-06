# Known limitations (rendering, look library, animation)

Open items after Part 2, with where they are measured. Items marked **approval** need a decision by the owner
because they change delivered films.

## Colour and delivery

- **Approval — delivery colour matrix.** Delivery MP4s are tagged BT.709 but converted with swscale's default BT.601
  matrix: saturated colours shift on players that honour the tag (ΔE*ab 10.4 on a green test patch; greys are not
  affected). Part 3 adds the fix as the opt-in pipeline `delivery.color: "bt709@1.0.0"` (measured: saturated patches
  from up to 18.7 to ≤ 2.5 ΔE). It is not the default and the validator refuses it in ARCHIVE 001–003; making it the
  default for new productions is the owner's decision ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)).
- Legacy Three.js (ACES Filmic) and legacy Cycles (AgX Medium High Contrast) keep different view transforms and
  legacy Cycles frames carry no grade. Only look shots use one curve and one grade in both.
- Per-frame post controls (`post.flash`, `post.glitch`, `post.fade`) are not applied to Cycles frames.

## Lighting

- The Three.js ambient is unoccluded; a rig's `threejsOcclusion` is a single number, while the real occlusion depends
  on the set (closed lab ≈ 0.07 measured, open exterior ≈ 1). Rigs 1.0.0 are not calibrated per set
  ([LIGHTING.md](LIGHTING.md)).
- No bounce light in Three.js; GTAO only at final quality.
- The sets' additive haze cones and glow sprites are Three.js only.
- Looks 1.0.0 keep UnrealBloom in Three.js, several times stronger than the Cycles Glare; use 1.1.0 (`excess`).
- After the bloom calibration the remaining gaps are scene-specific: closed rooms without characters (S03, S06:
  Cycles 0.5–0.6×), smoke absorbing the key (S05: 0.48×), steam in-scattering of strong rims (S08: Cycles 2.15×), bounce
  light in shadow (S09, S10) ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)).
- Rect lights cannot shadow in Three.js.

## Materials and atmosphere

- Three.js glass has no refraction of objects behind other glass and no caustics.
- No subsurface scattering in either path (glTF has none): organic materials use sheen.
- Particles are Three.js only; light shafts are additive, unshadowed cones in Three.js.
- Fog in Three.js attenuates only between surface and camera, not along the light path: dense media (smoke, steam)
  differ most between the renderers. Atmosphere profiles 1.0.0 are not calibrated per medium.

## Camera

- No motion blur in Three.js; Cycles uses the camera profile's shutter.
- Composition presets place a camera for a standing figure; seated or crouched subjects need the shot's own values.

## Characters and animation

- Contact model 3 (`animation.contact: 3`) is opt-in and not used by any film. The walk lock leaves up to 9 mm in
  the last frames of a stance where the leg runs out of reach (the heel rises); stops settle with one step over 0.5 s.
  Kneel moves the body forward by the length of the kneeling leg's travel in the clip (root motion), so a kneel
  ends about 0.27 m further forward than in models 1 and 2. Kneel and crouch keep the clip's foot heights in every
  model; the joint measure cannot rule out the boot mesh dipping below the floor (no floor clamp yet)
  ([FOOT_CONTACT.md](FOOT_CONTACT.md)).
- Cycles production acting (`acting.py`, `locomotion.py`) is a separate animation implementation with its own foot
  lock; only parity renders draw the Three.js pose.
- Tablet grips: in Three.js, explicit grips are fitted to the drawn hand (Part 3): all fingers touch, nothing
  penetrates, the carry thumb is on the front face. The legacy Three.js grip (no `grip`, ARCHIVE 001–003) is unchanged
  and lets fingers into the board by up to 6 mm. The Cycles `read` grip leaves the little finger 18.6 mm and the palm
  13.6 mm under the board ([TABLET_GRIP.md](TABLET_GRIP.md)).

## Performance

- Cycles preview frames of the reference scenes take 22–75 s to render plus 2–85 s of scene build each on 4 vCPU (CPU
  only), 1.05–2.57 GB peak RSS; a per-light diagnostic run of one shot is 5–7 Cycles renders
  ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)). `lookref --reuse-cycles` skips Cycles when only Three.js changed.
