# Head and face generation (§7)

The head is part of the generated body: the same CC0 base mesh, shaped by targets, scaled by the skeletal solve.
This file says which face controls exist, how they reach the geometry, what was generated to check them, and what is
still missing.

**State in one line:** the face controls change the generated head measurably and deterministically. The head has no
eyes, teeth or brows yet, so faces are **not judged**: close-up quality (C11) cannot be reviewed yet, and no face has a human review (C15).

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
| bench-03 (base) | 0.170 | 0.212 | 0.225 | pass | pass |
| ctrl-face-long-narrow | 0.126 (−26 %) | 0.182 (−14 %) | 0.230 (+2 %) | pass | pass |
| ctrl-face-broad-strong | 0.207 (+22 %) | 0.230 (+9 %) | 0.222 (−1 %) | pass | **fail** (below) |

Stature, eye height and every body segment are the same in all three (C1 passes on each): the face controls change
the head's shape without moving the skeleton. Each was built twice in separate processes with identical geometry
hashes.

**`ctrl-face-broad-strong` fails C4.** The built body has one self-intersecting triangle pair more than its
unproportioned reference (168 against 167), at the lips (bones `oris01`, `oris05`). The reference carries the same face
targets, so this pair comes from the skeletal proportioning. The reference itself has 167 pairs against bench-03's
56: the strong face targets (lip fullness +1.5, jaw width +2, chin +1.5 among them) add intersections on their own. The verdict stands
as measured; the threshold was not changed and the control body was not edited to pass.

What this shows:
- C4 works on the face: it found and located a one-pair change.
- **A limit of C4:** it compares against a reference that already has the face targets, so intersections that the
  targets cause on their own (the 111 extra pairs here) are not judged. Where those pairs are was not recorded.
  Strong combined mouth controls can close the lips into each other; a lip-separation check is the next step
  ([PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md)).

![Head views: benchmark 03 and the two face control bodies, front and three-quarter](benchmark/controls-heads.jpg)

The sheet is a geometry reference in clay. Read it for shape only: the eye sockets are empty (below).

## What is missing, and why faces are not judged

- **Eyes, teeth, tongue, brows, lashes, hair.** The CC0 asset set has them as separate proxy meshes. The generator
  does not fit them to the generated head yet, so the views show empty eye sockets. A face without eyes cannot be
  judged for structure or detail.
- **Close-up quality (C11) is not reviewable yet.** Nothing here is a statement that a face looks right. The measurements show the
  controls work; a person judges faces once the eyes and brows are fitted.
- **No expression or face rig.** The base rig's face bones are carried and not posed.
- **No soft-tissue asymmetry** beyond the four paired targets.
- **Range:** each control reaches at most its full target at ±2.5 SD. A face beyond the targets' range needs new
  targets, which were not downloaded.

Next step: [PART2_IMPLEMENTATION_ROADMAP.md](PART2_IMPLEMENTATION_ROADMAP.md) item 2.
