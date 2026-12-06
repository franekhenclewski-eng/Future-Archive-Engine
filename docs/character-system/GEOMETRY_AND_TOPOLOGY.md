# Geometry and topology

## The mesh

Every generated body uses one topology: the MakeHuman CC0 base mesh's body group.
- 13,380 vertices and 13,378 quads (26,756 triangles).
- It is closed except at the eyes and the mouth.
- The eyeballs, teeth, tongue and eyebrows are separate proxies in the asset set and are **not** included yet (the
  views show empty eye sockets; [PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md)).

Generation never adds or removes a vertex or a face; it only moves vertices:
1. target morphs (macro grid, shape, face, fingers): linear displacement per vertex;
2. uniform scale to the stature;
3. skeletal proportioning by linear blend skinning.

So every body shares vertex order, UVs and skin weights. A texture, a garment fitted to the topology or a weight
fix works for every body.

## Topology integrity (§9): criterion C4

`integrity()` in `body_gen.py` compares the generated body with the **reference**: the same shaped base without
skeletal proportioning, in the same pose. The table lists what C4 checks (`c4Checks`, tolerances in
`GEOMETRY_TOLERANCE`).

| Check | Limit | Why |
|---|---|---|
| non-manifold edges | 0 | an edge with > 2 faces breaks shading and boolean/cloth tools |
| loose vertices | 0 | |
| degenerate faces (area < 1e-9 m²) | 0 | collapsed geometry |
| flipped faces (normal turned > 90°) | 0 | inside-out surface |
| largest normal turn | ≤ 60° | a fold or a crease the proportioning made |
| edge stretch (length ratio to the reference) | 0.6 … 1.6 | local over-compression or tearing |
| self-intersecting triangle pairs added | ≤ 0 | the surface passing through itself where the reference did not |

Each result also lists the six most extreme edges and normals by the dominant bone of their vertices, so a failure
names its region (e.g. `upperarm02.L`).

The gate uses the net count (`added` = generated − reference). Since generator 1.1.1 the result also has the pairs
that are **new** against the reference and those **removed**, with the bones of the first new ones (`newAt`),
because a net count could hide a new intersection behind a removed one. In the bind pose it does not: every body
has `new` = `added` and `removed` = 0. In P0 it would: bench-01 has a net −258, but 32 new pairs and 290 removed.

### Where C4 is measured: the bind pose

C4 judges what the generator does to the geometry, so it is measured in the **bind (rest) pose**, where the
proportioning acts. The same check in P0 is kept in every result as `integrity.poseP0`, a diagnostic.

How this was decided (Part II, recorded so it is not mistaken for a loosened gate):
- **The first run measured C4 in P0 and failed 4 of 6 bodies.** The failures were edge ratios 0.34 and 2.65, a 97°
  normal turn, 2 flipped faces and up to 288 added intersecting pairs.
- **All failures were in the upper arm (`upperarm02`) and the armpit.** P0 aims the arm bones straight down. Linear
  blend skinning with the default weights then pushes the inner upper arm into the torso side. The unproportioned
  reference body already has 412–1,696 intersecting pairs in P0. How much the arm sinks depends on shoulder width,
  so the difference between two bodies is a pose artefact, not damage from proportioning.
- **In the bind pose the same six bodies pass every check.** Their geometry hashes are unchanged: the bodies are the
  same, only the place of measurement moved.

| Body | bind: stretch | bind: normal turn | bind: added intersections | P0: stretch | P0: normal turn | P0: flipped |
|---|---|---|---|---|---|---|
| 01 athletic tall | 0.77 … 1.39 | 28.1° | 0 | 0.34 … 1.80 | 96.8° | 2 |
| 02 petite slim | 0.75 … 1.16 | 8.1° | 0 | 0.72 … 1.25 | 61.9° | 0 |
| 03 average | 0.89 … 1.13 | 3.4° | 0 | 0.93 … 1.13 | 6.7° | 0 |
| 04 heavy | 0.73 … 1.21 | 22.1° | 0 | 0.73 … 1.13 | 28.6° | 0 |
| 05 muscular female | 0.89 … 1.25 | 7.9° | 0 | 0.72 … 1.25 | 11.2° | 0 |
| 06 tall lean asymmetric | 0.71 … 1.47 | 32.3° | 0 | 0.60 … 2.65 | 27.2° | 0 |

The table above is generator 1.1.1.

**The P0 artefact came from the published shoulder weights, and 1.2.0 reduces it.** The arms sank into the torso
when posed straight down, because the published weights change from upper arm to trunk over one or two edges.
Generator 1.2.0 smooths the shoulder-zone weights over the surface (`SKIN_SMOOTHING`, [DEFORMATION.md](DEFORMATION.md)).

On bench-01 in P0, the shoulder region changed:

- minimum edge ratio 0.13 → 0.24;
- folded faces 8 → 0;
- new self-intersections 28 → 0.

The net new bind-to-P0 pairs went from 26 to 0. P0 is still used for measurement, because joint centres do not
depend on skinning.

**1.2.0 bind-pose C4, two failures, both with the age targets.**

- **bench-04 (age 55):** four seat edges of 1.2–3.5 mm are compressed to 0.43–0.56 at `spine05`.
- **bench-06 (age 63):** 28 neck edges are stretched from ~9 mm to ~16 mm (up to 1.75). The neck is lengthened 34 % on
  geometry the old targets have already changed.

Without age both bodies are back inside the limits for edges (DEFORMATION.md).

## Fingerprints

A result carries `geometryHash`: the SHA-256 of the vertex positions in P0 (rounded to 0.01 mm), the faces and the
rig's bone names, heads and tails. The Blender version is recorded next to it (and is part of the generation cache
key), not hashed. Two versions that build the same geometry usually give the same hash, but not always: bench-03 built in
Blender 4.5.17 and 5.0.1 has different hashes (`d4d9d5e9155e8fba`, `7f9a18d88f8a239e`). The vertices were dumped
from both builds: the P0 positions differ by at most 1.5 × 10⁻⁸ m (float32 rounding in the posing), and 4 of the
40,140 coordinates fall on the other side of a 0.01 mm rounding step. The bind-pose GLBs are identical (0.0 mm
nearest-vertex distance both ways), and so are all the measurements. A hash that rounds cannot be stable for every
float difference; a version change must be compared by distance, not by hash. `report.json` adds the spec fingerprints (anatomy, identity, wardrobe
layers), the request hash and the provider. Reproducibility is checked by `generate --repeat`: a second build in a
new Blender process must give the same geometry hash. All nine benchmark and control bodies were identical.
