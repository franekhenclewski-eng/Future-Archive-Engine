# Camera system

## Lens model

`camera.lens` is a full-frame-equivalent focal length measured on the **vertical** axis of the 9:16 frame
(36 mm sensor height in portrait): `fovY = 2·atan(18 / lens)`. 24 mm ≈ 74° vertical, 50 mm ≈ 40°, 85 mm ≈ 24°.
The lens grammar per shot size lives in `style.ts` (`lensGrammar`) and is checked by the validator.

## Rigs (`camera.rig.type`)

| Rig | Parameters | Use |
|---|---|---|
| `static` | `position`, `target` | Evidence inserts, tableaux |
| `dolly` | `from {position,target}`, `to {...}`, `easing` | Push-ins on discovery, slides along sets |
| `crane` | like dolly (default easing `easeInOutSine`) | Establishing, "rise to reveal" |
| `orbit` | `center`, `radius`, `height`, `fromAngle`, `toAngle`, `targetHeight`, `easing` | Unease; circling the anomaly |
| `track` | `subject` (cast id), `offset`, `targetOffset`, `lag` | Following a walking character (the root of the locomotion plan the character is drawn on; in a pinned production the legacy root path) |
| `pov` | `subject`, `lookAt` | A character's look |

Points can be vectors, set anchors (`"console"`, `"platform"`) or targets (`"@unit7.core"`, `"@lead.head"`).

## Texture

- `handheld 0–1`: seeded multi-octave noise on position and rotation (breathing operator, not shake).
- `roll` degrees: static Dutch angle (escalation only).
- `post.shake` track: impact shake on top of handheld (climax).

## Grammar we use

Hook: extreme close on an instrument. Setup: wide/extreme-wide establishing + medium entering. Development:
over-the-shoulder, low crane along cables, orbit. Escalation: insert of evidence, handheld rising, roll.
Climax: medium-close with shake and flash. Resolution: extreme-wide static tableau, slow push-in on the last
piece of evidence, fade.

## Camera profiles and compositions (look library)

`src/core/look/camera.ts`, see [LOOK_LIBRARY.md](LOOK_LIBRARY.md). A **camera profile** is the "body and lens" of a
production and fills only what a shot does not say:

| Profile | Sensor (mm) | Default f-stop | Vignette | Distortion | CA | Shutter |
|---|---|---|---|---|---|---|
| `documentary-s35` | 24.9 × 18.7 | size default | 0.18 | 0 | 0.0006 | 180° |
| `cinema-ff-prime` | 36 × 24 | f/2 | 0.32 | 0.02 | 0.001 | 180° |
| `vintage-anamorphic-look` | 24.9 × 18.7 | f/2.8 | 0.45 | 0.045 | 0.002 | 180° |
| `clean-reference` | 36 × 24 | size default | 0 | 0 | 0 | 0 |

- **Lens and sensor:** `camera.lens` stays the full-frame vertical equivalent (framing never changes with the
  profile). The sensor only scales depth of field: the effective f-stop is `fStop × 36 / max(sensor)`, so a Super 35
  body at the same framing has more depth of field than full frame.
- **Aperture and focus:** `camera.fStop` (shot) wins over the profile's default, which wins over the size-based
  default of `runtime/optics.ts`. Focus targets (`camera.focus`) are unchanged.
- **Vignette, distortion, chromatic aberration:** lens character, applied by the shared post stage (`gradeImage`,
  the same math in the Three.js shader and on Cycles frames), so it is identical in both renderers.
- **Motion blur:** `shutter` (fraction of the frame interval) drives Cycles motion blur. Three.js has none.

**Composition presets** (`composeCamera(preset, {subject, height, heading, azimuth, towards})`) place a camera for a
standard size with a lens inside `style.ts` `lensGrammar`: `wide` 24 mm, `medium` 40 mm, `close-up` 65 mm,
`extreme-close-up` 100 mm, `over-the-shoulder` 50 mm, `detail` 60 mm, `moving` 32 mm (returns a track-rig offset).
They return ordinary spec values (`position`, `target`, `lens`, `offset`): a shot stays fully adjustable, and the
reference suite and future story templates use them to block consistent sizes. Movement uses the existing rigs above.
