# Future Archive — Visual Bible

> The enforceable twin of this document is `src/core/style.ts`. When the two disagree, fix one of them in the
> same change. New sections are welcome; keep each rule concrete enough that a shot can be checked against it.

## 1. Identity in one sentence

**A recovered archive file**: stylized, well-crafted 3D shot like a restrained documentary — real light, real
lenses, patient camera, analog institutions confronting something that should not exist.

| We are | We are not |
|---|---|
| Stylized-realistic 3D: simplified forms, physically lit, honest materials (concrete, painted steel, paper, rubber) | Roblox / mobile-game look, toy proportions, saturated plastic |
| Cinematic framing, motivated light, 1–2 light sources per idea | Random effects, lens-flare showers, glow on everything |
| Documentary presentation: captions, archive labels, timestamps, file stamps | Cyberpunk neon, hologram UI, sci-fi HUDs |
| Calm, deliberate motion that escalates | Chaotic animation, whip-pans for their own sake |
| One consistent cast per file, same faces and wardrobe in every shot | Characters that change between shots |

## 2. Colour — every hue carries meaning

| Token | Hex | Meaning / use |
|---|---|---|
| graphite / basalt | `#1a1d21` / `#2a2f35` | Shadows, machinery, night interiors |
| concrete / concreteLight | `#6e6f6b` / `#9c9a92` | Walls, floors, institutional world |
| institutionalGreen | `#4f5d52` | Lower wall paint (two-tone corridors of the 1970s–80s) |
| paperWhite | `#d9d2c3` | Aged paper, upper wall paint, label text |
| expeditionOrange | `#b5562b` | Station modules, parkas — faded, never neon |
| parkaOlive | `#4a4b3a` | Secondary wardrobe |
| **sodiumAmber** | `#ffb35c` | **Human practical light** — lamps, windows, safety lights; accent for numbers in captions |
| **phosphorGreen** | `#9dffb0` | **Instruments, measurement, the known** — CRT traces, terminals |
| **coldMoon** | `#7d9bc4` | **Exterior, isolation, night** |
| **alarmRed** | `#ff3b2f` | **Danger** — alarms, beacons, the REC dot in the archive header |
| **anomalyViolet** | `#c9b8ff` | **The impossible. Only ever used for the anomaly itself.** If it appears, the audience should feel it |

Rules:
- A frame has one dominant temperature and at most one accent hue.
- Violet never appears before the anomaly is introduced and never on props that are "normal".
- The climax may break the palette (white flash) — once per film.

## 3. Light

- **Motivated sources only**: ceiling fixtures, desk lamps, CRT screens, flashlights, the device, moonlight,
  windows. If a light cannot be pointed at in the set, it does not exist (exception: a weak hemisphere fill
  that keeps blacks readable on phone screens).
- **Lighting presets** tell the story arc: `dormant` (emergency only) → `flashlights` (human intrusion) →
  `work` (power restored) → `anomaly` (flicker, device dominant) → `aftermath` (dust, partial power).
  Exterior: `night`, `storm`.
- Haze cones are subtle (they fade along their axis); they suggest air, not fog machines.
- Exposure is set per preset; shots inside a scene must match within ±0.3 stops unless the story changes light.
- **Low-key, never unreadable.** The film is dark by design: ARCHIVE 001's darkest readable shots average a luma
  of ~14/255, with a lit subject or a practical in frame. QC measures every shot (`imageQc` in `style.ts`, three
  samples per shot, flashes and fades excluded):

  | Verdict | Condition | QC result |
  |---|---|---|
  | effectively black | mean < 6 and p99 < 40 | FAIL |
  | dark | mean < 11 with no highlight above 150 | WARN |
  | crushed | > 75 % of pixels at ≤ 4 | WARN |
  | blown | > 8 % of pixels at ≥ 252 outside a flash | WARN |
  | flat | p95 − p5 < 22 | WARN |

  A dark frame with a bright screen or practical in it reads on a phone. A dark frame with nothing bright in it
  does not.
- **Intentional darkness is declared, not guessed.** `shots[n].lighting.intent` says what the shot is meant to be
  (`lightingQc` in `style.ts`):

  | Intent | Effect in QC |
  |---|---|
  | omitted / `normal` | the table above; a dark shot whose subject reads is still WARN, with a hint to declare intent |
  | `low-key` | dark / crushed accepted (`low-key`) **only while the subject reads**: in a window around the subject's head and upper body, the 98th percentile reaches 36 and contrast (that minus p5) reaches 18 — a rim light against black passes, a murky figure (`unreadable`) is WARN; without a character, a practical or real contrast must be in frame. Black is FAIL whatever the intent |
  | `high-key` | up to 20 % clipped white before `blown` |

  Insert shots (documents, screens, plates) must keep their detail: more than 4 % of the centre area (60 % of
  width and height) at ≥ 248 is `clipped` (WARN). A low-key insert shot is a validator warning.
  `npm run fae -- exposure <id> [--shot S07]` renders three draft stills per shot and judges them the same way,
  without a film render.
- **Stable from frame to frame (Part 4, shot QC).** `shotQc` in `style.ts` sets the limits of the shot detectors.
  The report is for review only, not a production gate ([SHOT_QC.md](SHOT_QC.md)):
  - no brightness jump over 0.3 stops between consecutive frames outside a flash or fade;
  - no shimmer over 1.5 code values (RMS) in smooth areas;
  - no single-frame pop of a region over 8;
  - no more than 40 fireflies per megapixel;
  - no grain over 2.5 (RMS) in smooth areas;
  - no colour shift over 2.5 a\*b\* between frames;
  - something in every frame sharp (Laplacian variance ≥ 12 in the sharpest tile);
  - a figure separates from its background (contrast ≥ 0.12 across its matte edge).
- **Reference scenes do not drift unnoticed (Part 4).** `referenceQc` in `style.ts`: a re-render of a reference
  scene that moves a region's mean luminance by more than 5 % or its mean colour by more than 2 ΔE is a change to
  record, not noise ([REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md)).
- **Faces are visible where the shot is about a face.** Close and reaction shots must show an unoccluded face.
  The runtime projects every character at 25/50/75 % of the shot, and QC blocks production when no face is
  visible.

## 4. Grade (applied to every frame in `post.ts`)

ACES filmic tone mapping → bloom (strength 0.32, radius 0.42, threshold 0.9) → **ArchiveGrade**:
saturation 0.86, contrast 1.06, split tone (cool shadows `0.93/1.00/1.08`, warm highlights `1.05/1.00/0.94`),
vignette 0.32, film grain 0.055, chromatic aberration 0.0012. Flash, glitch and fade are story controls
(`post.flash`, `post.glitch`, `post.fade`), not decoration.

## 5. Camera & lenses

Full-frame-equivalent focal lengths on a vertical 9:16 sensor (see [docs/CAMERA.md](CAMERA.md)).

| Shot size | Lens range | Typical use |
|---|---|---|
| extreme-wide | 14–28 mm | Establishing the station, aftermath tableau |
| wide | 18–35 mm | Entering a room, geography |
| medium-wide / medium | 24–50 mm | People at work, two-shots |
| medium-close / close | 35–85 mm | Reactions, discovery |
| extreme-close / insert | 40–120 mm | Instruments, serial plates, notes — the evidence |
| pov | 18–32 mm | Rarely; a character's look |

- Moves are slow and motivated: dolly-in for discovery, crane for revelation, orbit for "something is wrong
  here", track to follow a person. Handheld 0.15–0.4 for documentary presence; raise it with tension.
- Dutch roll only from escalation onwards (≤ 5°).
- Vertical composition: subject in the upper-middle third; keep the bottom 22% for captions and platform UI.
- **No jump inside a shot.** `cameraQc` in `style.ts` sets the limits of `cameraContinuity`
  (`src/engines/qc/camera-continuity.ts`), which reads the camera the runtime samples frame by frame. A step is a
  jump when it is faster than its floor **and** more than 4 × its reference, the larger of the shot's median step
  and the median of the 5 steps on either side; a jump that comes back on the next frame is a one-frame spike. Floors:
  1.5 m/s of position, 30 °/s of rotation, 3 °/s of field of view (5 cm, 1° and 0.1° at 30 fps); each unit of
  `camera.handheld` adds 0.1 m/s and 5 °/s, each unit of `post.shake` adds 1.5 m/s and 50 °/s on the frames it
  shakes. Measured on the testbeds: the largest dolly step is 0.25 m/s and 1.4 °/s, handheld 1 adds at most
  0.03 m/s and 1.6 °/s, `post.shake` 1 at most 0.73 m/s and 24 °/s. Report-only, not a QC gate
  ([production/VISUAL_QC.md](production/VISUAL_QC.md)).

## 6. Sets & props

- Analog research world, circa 1970–1990: concrete, two-tone paint, racks, tape, CRTs, teleprinters, cables
  on the floor, labels, stopped clocks. Wear and dirt are procedural and seeded.
- The anomalous device is clean, machined and quiet — it is the only object that looks *newer* than the room.
- Evidence must be readable: serial plates, notes and screens are framed as inserts with ≥ 40 mm lenses.

## 7. Characters

- Adult professionals in expedition gear; stylized-realistic proportions derived from height (no big heads,
  no toy hands). Muted, believable skin tones and wardrobe from the palette.
- Same character definition in every shot (`src/engines/character/characters.ts`). Wardrobe changes need a story reason.
- Acting is restrained: walk, work, look, stare, recoil. Never cartoon timing.
- **No frontal face close-ups of uncovered faces.** The procedural faces read at medium distance and in profile,
  not as a frontal close-up. Close, extreme-close and medium-close shots keep the camera more than 60° off the face
  direction (`characterStyle` in `style.ts`; validator warning). Reactions are shot as a **lost profile**: beside
  and slightly behind the shoulder, head on a third, looking room toward the source, its glow on the face edge.
  Sealed visors (`helmet-visor`) cover the face and are exempt; helmets, hoods, headsets and hard hats help
  silhouettes read but do not cover the face.

## 8. Typography & graphics

| Element | Font | Size @1080w | Position |
|---|---|---|---|
| Captions | Inter SemiBold, `#F2EEE6`, 4 px outline | 64 px, ≤ 2 lines, ≤ 818 px wide | Bottom-centre, baseline y≈1415 |
| Archive header | JetBrains Mono Bold + red ● | 30 px | Top-left of safe area |
| Timestamp | JetBrains Mono | 30 px | Top-right of safe area |
| Location / title card | JetBrains Mono Bold + amber rule | 64 / 30 px | Centre-low |
| File stamp | JetBrains Mono on dark plate | 26 px | Top-centre |
| End card | JetBrains Mono Bold, red sub-line | 64 / 30 px | Centre |

Numbers and years inside captions are accented in sodium amber. **Safe area**: x 72–930, y 200–1490 — QC
fails a film if any caption or graphic leaves it.

## 9. Motion & pacing

Shots 1.2–7 s; hook ≤ 3 s of setup before the first line; at least 4 different shot sizes per film; cuts by
default, dissolves for time/place changes, one white flash at the climax, slow fade at the end.

## 10. Versioned style components (look library, Part 2)

Everything above is the **ARCHIVE house style**: the tokens in `src/core/style.ts`, applied to every film by default.
Part 2 adds a library of reusable, versioned style components for future productions
([LOOK_LIBRARY.md](LOOK_LIBRARY.md)): lighting rigs ([LIGHTING.md](LIGHTING.md)), PBR materials
([MATERIALS.md](MATERIALS.md)), atmospheres ([ATMOSPHERE.md](ATMOSPHERE.md)), camera profiles and compositions
([CAMERA.md](CAMERA.md)), grades ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)) and look presets that combine them.

- A component is addressed as `id@MAJOR.MINOR.PATCH` and never changes once published (snapshot test); a change is a
  new version. A production opts in with `look` in its spec (production-wide or per shot).
- The house grade of §4 is published as the stable component `archive-legacy@1.0.0` (bit-for-bit the style.ts
  values, tested), so a production can combine the ARCHIVE tone with other components.
- Every other component is `experimental`. The validator refuses experimental components in ARCHIVE productions,
  and ARCHIVE 001–003 use no look: their frames, hashes and approvals are unchanged.
- Look shots use the same view transform (AgX or Khronos PBR Neutral) and the same grade in both renderers.
- The style tokens of §1–§9 stay in `style.ts`; the look library holds only its own components and refers to
  `style.ts` for the archive grade.

