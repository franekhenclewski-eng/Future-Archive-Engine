# C5 — the remaining upper-arm failures (internal Stage 2 Part V, F3; global stage 3)

After decision D1 (P0 v2), C5 (no skin poking through a garment in any test pose) still fails on four runs:
e2e-01-helmet (male_worksuit01), e2e-02 (male_worksuit01, female_sportsuit01) and e2e-03 (female_casualsuit01).
The counted vertices are mostly at `upperarm02`, with a few at the neck. They fail in every pose except bind,
`stand` and `walk` included. This note records why. **The C5 definition, `pokeTolerance` (2 mm) and the cover
rule (`coverLateral` 2 mm) are unchanged. C5 still fails on these runs.**

Diagnostic: `src/engines/character/generation/blender/c5_sleeve_contact.py`. It is read-only and measures a saved
`dressed.blend`:

```bash
/opt/blender-5.0.1-linux-x64/blender -b <appearance dir>/dressed.blend \
  --python src/engines/character/generation/blender/c5_sleeve_contact.py -- out.json stand
```

## What C5 measures

C5 starts from the covered skin vertices. A vertex is covered when, in bind, it lies within 4 cm inside the garment
and on the normal of a garment point. C5 then counts the visible ones whose signed distance to the **nearest**
surface of the posed garment is above 2 mm.

The sign is taken from the nearest surface. When two sheets of the same garment come within the skin's depth of each
other, the nearest sheet can be the wrong one. This happens when the torso side panel and the sleeve meet as the
arm hangs against the torso.

## Three measurements per counted vertex

The diagnostic measures each vertex that C5 counts in three ways:

- **own cover:** the vertex against the garment point it lay under in bind (same face, same barycentric
  coordinates), measured along that point's posed normal. A positive value means the skin has left the patch of
  cloth that covered it.
- **weights:** the L1 difference between the vertex's skin weights and the garment weights at that point. A defect
  in weight transfer would show as a large difference on visible skin.
- **garment inside skin:** garment vertices inside the posed skin, i.e. cloth that has sunk into the body.

## Results (stand, generator 1.5.0, appearance 0.5.0)

The two "nearest" columns use different sets of skin:

- "C5 counts" uses visible covered skin only, from `appearance.json`;
- "nearest (all covered)" uses all covered skin, hidden included, and is the diagnostic's own count.

| run / garment | C5 counts (visible) | nearest (all covered) | own cover left | of those, visible upper arm | upper-arm weight L1 mean / p90 | garment verts inside skin |
|---|---|---|---|---|---|---|
| e2e-02 female_sportsuit01 | 7 (5.64 mm) | 34 | 6 (5 hidden torso, 1 neck01 at the collar) | 0 | 0.018 / 0.041 | 74 |
| e2e-02 male_worksuit01 | 12 (20.95 mm) | 43 | 8 (all hidden) | 0 | 0.023 / 0.043 | 33 |
| e2e-03 female_casualsuit01 | 8 (5.8 mm) | 32 | 5 (all hidden) | 0 | 0.013 / 0.022 | 212 |
| e2e-01-helmet male_worksuit01 | 12 (13.6 mm) | 48 | 1 (hidden) | 0 | 0.024 / 0.045 | 45 |

On e2e-02, `walk` gives the same picture: 27 and 39 nearest, 7 and 8 own-cover, none of them on the visible upper
arm.

Consider the counted upper-arm vertices of e2e-02's work suit (rows in the diagnostic output):

- they lie 11–24 mm under their own sleeve in bind;
- they move 1–12 mm relative to that sleeve point in stand;
- their weights match the sleeve's to within L1 0.006–0.13.

They are still under their own sleeve. They are counted because the torso panel of the same suit is now nearer, on
their outer side.

## Diagnosis

1. **Weight transfer is not the cause.** On covered upper-arm skin the garment weights at the matching point
   differ from the skin's by L1 0.013–0.024 on average (p90 ≤ 0.045).
2. **No visible upper-arm skin leaves its own sleeve** in stand or walk, on any of the four runs. The visible
   vertices C5 counts at `upperarm02` are under their sleeve. The torso side panel of the same garment has sunk
   into the hanging arm (33–212 garment vertices inside the skin), so it is the nearest surface and its outward
   normal faces the skin.
3. **One small real poke:** one `neck01` vertex at the sports suit collar of e2e-02. It lies 0.18 mm under the
   collar in bind and leaves it in stand by about 2 mm.
4. **The visible defect is cloth on cloth.** In the close-ups the sleeves cover the upper arm on all three
   characters. What shows is the inner sports suit coming through the work suit at the armpit of e2e-02 (green
   patches). `layerPoke` reports 39 vertices for that pair in stand.

Close-ups (Workbench, stand; skin red, outer suit blue, inner or single suit green; views front, side, under the
arm, back), top to bottom e2e-02, e2e-03, e2e-01-helmet:
![C5 sleeve close-ups](benchmark/c5-sleeve-closeups.jpg)

## Classification and what is not done

- The garment's own sheets (sleeve and torso panel) interpenetrate when an arm hangs against the torso. Without
  collision this cannot be fixed by fitting, weights or clearance: each sheet follows its own bones correctly.
  Garment-to-garment and garment-to-body collision in a pose is cloth simulation or corrective shapes, i.e.
  **Stage III** (global stage 4; S3-2 body–garment contact and S3-3 garment layer collision in
  `STAGE3_DEPENDENCIES.md`). The same holds for the inner layer showing through the work suit at the armpit
  (`layerPoke`).
- **Not done, on purpose:**
  - the stand pose was not changed (arms further out would hide the contact);
  - the tolerance was not raised;
  - nearest-surface was not replaced by the own-cover measure.
- **Proposal for the user (not applied; it changes the authoritative definition of C5):** keep the nearest-surface
  count and add the own-cover measure for visible skin as a second figure. Judge C5 on visible skin that left its
  own cover, and report garment-sheet interpenetration as its own item instead of as skin poke-through. Under that
  definition the four runs would have 0 (e2e-02 work suit, e2e-03, helmet) and 1 (e2e-02 sports suit collar)
  vertex. The interpenetration (`garmentVertsInsideSkin`, `layerPoke`) would stay a reported Stage III defect.
