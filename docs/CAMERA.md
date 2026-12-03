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
| `track` | `subject` (cast id), `offset`, `targetOffset`, `lag` | Following a walking character (same locomotion solver as the rig) |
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
