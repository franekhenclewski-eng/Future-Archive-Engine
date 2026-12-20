# Hair and character appearance

Internal Stage 2 Part III (global stage 3), part of the appearance stage
([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md): same code, same command, opt-in). Skin, eyes, expressions and
attachment points: [SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md).

## Hair items

There are six CC0 MakeHuman hairstyles, all card-based meshes with an alpha texture, pinned by sha256 in
`scripts/fetch-makehuman.sh --appearance`:

| Item | Character | Vertices |
|---|---|---|
| short02 | short, layered | 1755 |
| bob01 | chin-length bob with a fringe over one eye | 5203 |
| ponytail01 | tied back | 3718 |
| afro01 | short afro | 2196 |
| long01 | long, straight, to the shoulder blades | 3239 |
| braid01 | single braid | 4493 |

Hair is fitted like clothing, on the final body, and keeps the skin weights of its reference vertices (scalp
vertices move rigidly with the head). The material is the asset's diffuse texture, with its alpha as Principled
alpha, roughness 0.45 (afro 0.55, estimates). No strands, no groom, no simulation.

## Hair and headwear

Hair is placed before anything else and is never "under" a garment. When a hat is present:

1. The hat is resolved against the skin, not against the hair cards. Resolved against the hair, the fedora was
   deformed by the cards in the first render.
2. Seen from the middle of the head (the head bone's midpoint), every hair vertex beyond the hat surface is pulled in
   under it: the hat compresses the hair. On bench-03, 494 short02 vertices went under the fedora01.
3. Whatever the compression pushes into the head is caught by the clipping check below.

## Measures and gates

| Measure | Definition | Gate |
|---|---|---|
| scalp coverage | fraction of scalp vertices (the head bone's skin above the eyes + 3 cm) from which a ray along the vertex normal hits hair | ≥ 0.6 |
| clipping (bind) | hair vertices more than 1 mm inside the head after fitting | reported |
| clipping (per pose) | hair vertices more than 2 mm inside the head in stand, walk, sit, reach and overhead | ≤ 1 % of the hair |

## Results (2026-12-07, Blender 5.0.1, generator 1.3.0 bodies)

| Body | Hair | Scalp coverage | Clipping, bind | Clipping per pose (max) | Hair checks |
|---|---|---|---|---|---|
| bench-03 average, under fedora01 | short02 | 0.996 | 41 | 0 | pass |
| bench-04 heavy | short02 | 1.000 | 0 | 0 | pass |
| bench-02 petite | ponytail01 | 0.721 | 0 | 0 | pass |
| bench-05 muscular | afro01 | 0.777 | 0 | 0 | pass |
| bench-06 tall | long01 | 0.865 | 10 | 31 (reach, 0.96 %) | pass |
| bench-01 athletic | bob01 | 0.992 | 21 | 21 (0.40 %) | pass |
| ctrl-face-broad-strong | braid01 | 0.958 | 1 | 2 | pass |

Reading it:

- **Coverage below 0.8 has a reason.** The ponytail and the afro leave scalp uncovered because they are drawn back
  or sit high. The renders show no bald patch: the uncovered scalp is under the hair's volume, which rays along the
  normal can miss.
- **Visual (renders on the sheet):**
  - The short styles, the bob, the ponytail and the braid read as hair.
  - afro01 reads as a striped cap at close range: its cards are a regular grid with little variation. This is an
    asset limit, not a fitting one.
  - long01 falls over the shoulders with no collision against the garment under it. The cards pass in front of the
    shoulder strap on bench-06.
- **Clipping in poses is small.** It is at most 31 vertices (long01 in the reach pose, where the raised arm and
  shoulder move into the hair), within the 1 % gate.

## Not done (and why)

- **Strand hair, grooming and simulation.** Blender's hair curves and geometry nodes could groom strands, but they
  need their own render settings and a Three.js representation. That decision belongs with the
  Stage III (global stage 4) animation and rendering work.
- **Hair–garment collision.** Long hair against shoulders and collars is not resolved; hair–hat is.
- **Facial hair.** The CC0 pack has eyebrows and eyelashes (fitted since Part II), but no beards or moustaches.
  Candidates are listed in [ASSET_DISCOVERY.md](ASSET_DISCOVERY.md).
- **Colour variation.** Each item uses its own texture: changing a hair colour is a texture or material change.
  Nothing parametric exists yet.
- **Three.js.** Card hair with alpha needs alpha-to-coverage or sorting in the runtime; not done.
