# Topology, UV and deformation readiness

Internal Stage 2 Part III (global stage 3). Static geometry that looks right is not proof that it will animate,
subdivide or take a texture well. This document covers how each generated body and dressed character is measured for
later rigging, animation and rendering work.

**How to run it.** The measurements run with every visual benchmark ([VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md)).
`measure=1` gives the numbers alone, in about 2 s per character.

**Where it is in the code:**

- measurement: `visual_benchmark.py` (`readiness`), on each mesh in its rest state;
- rules: `src/engines/character/system/readiness.ts`, which is pure (`readinessFindings`, `readinessSummary`).

**Results.** Each area gets a status: READY, READY WITH LIMITATIONS or NOT READY. Every finding says what it means for
later work. All thresholds are new; none was tuned to make a character pass.

**Measure the source file.** A GLB is triangulated and split at UV seams, so its open edges and poles are artefacts of
the format. Topology is measured on the `.blend`:

- `body.blend` from the body generator;
- `dressed.blend` from the appearance stage.

## What is measured

| Area | Measure | Rule |
|---|---|---|
| integrity | non-manifold edges, loose vertices, duplicate faces, edges with inconsistent winding | error |
| integrity | coincident vertices | error on the body, limitation on garments |
| integrity | zero-area faces | limitation |
| closure | open (boundary) edges | error on the body; garments, hair cards and eye parts are open by design |
| polygon type | quads, triangles, n-gons | n-gons are a limitation (unpredictable when deformed); triangles only marks a triangulated export |
| edge flow | vertices of valence 3, 5 and 6+ (poles) | reported |
| density | mean edge length in regions weighted > 0.5 to shoulder, elbow, wrist and hand, hip, knee, neck and face bones, against the body without face and hands | a joint region coarser than 1.5× is a limitation |
| materials | material slots, faces without a material, normal map, texture sizes | faces without a material are an error; a body with no material yet is noted |
| UV | UV layer present | error if missing |
| UV | UVs outside 0–1 | limitation |
| UV | flipped and zero-area UV triangles; overlap on a 512² raster | shared or mirrored UVs are a limitation (fine for the pack's textures, not for painting unique detail) |
| UV | texel density p5…p95 | a spread above 4 stops is a limitation |
| skinning | armature binding, unweighted vertices | error |
| skinning | influences per vertex | more than 4 is a limitation: GLB and Three.js keep 4 |
| skinning | weight sums | reported; Blender's armature normalises them |
| skinning | dual-quaternion mode | reported: every exchange format loses it |

The other readiness evidence already exists elsewhere:

- **Geometry intersections and deformation:** C4 (integrity in P0 and in the bind pose) and C10 (the six poses).
- **Garments:** the appearance stage's per-pose poke-through and layer checks.
- **Attachment points:** sockets measured on the outer surface ([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)).

## Generated body (bench-03, `mh-skeletal` 1.3.0)

| Area | Status | Findings |
|---|---|---|
| topology | READY WITH LIMITATIONS | Closed, all quads (13,378). No duplicates, degenerate faces or winding errors. Poles: 164 of valence 3, 156 of valence 5, none above. Mean edge 11.8 mm outside face and hands. Shoulder 1.67×, hip 2.04× and knee 2.03× coarser (limitations); elbow 1.42×, neck 0.92×; face 0.33× and hands 0.38× are dense |
| UV | READY | One layer, nothing outside 0–1, no flipped or overlapping UVs, 62% of the UV square used, texel density spread 3.6 stops (the head gets more). No material yet |
| deformation | READY WITH LIMITATIONS | Bound to a 163-bone rig, 139 deforming groups, no unweighted vertex. 1,859 vertices have more than 4 influences (max 9), dual-quaternion skinning |

**What the coarse joints mean.** C10's remaining failures are contact and folding in the sit and reach poses at the
shoulder and hip ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)). Those are the regions that
have the fewest edge loops relative to the rest of the body. The base mesh is MakeHuman's (CC0). Adding loops there
would change its topology, which is shared by every proxy, garment and target. That is outside Part III and is listed
as a dependency for Stage III (global stage 4):

- corrective shapes;
- or a re-topologised base with its own adapter.

## Dressed character

The bench-03 dressed GLB (worksuit, sportsuit, shoes, hair, fedora), measured before `dressed.blend` was saved, shows
what the asset pack brings:

| Mesh | UV observation |
|---|---|
| shoes (`shoes02`) | every triangle overlaps its mirror: one texture serves both shoes |
| teeth, eyes, lashes | mirrored UVs (half the triangles flipped) |
| worksuit | 2% overlap, texel density spread 5.5 stops (limitation) |
| all garments | bound, no unweighted vertex, ≤ 4 influences (fitted with the skin's top-4 weights) |

The dressed characters of the end-to-end runs are measured from their `dressed.blend`. Their results are in their
reports.

## Not covered

- **Tangents and normal-map conventions.** In `dressed.blend` the garments, shoes and hair use MakeHuman's normal
  maps (e2e-01: `male_casualsuit02_normal.png` 4096², `shoes01_normal.png`, `short02_normal.png`). The body, eyes,
  teeth and tongue have none. The exported GLB carries base colour only, so it reports `normalMap: false` on every
  material (an earlier version of this page took that for the pack). Not checked yet:
  - MikkTSpace tangents, which both Blender and Three.js use;
  - the green-channel convention of the pack's maps (OpenGL, Y+), which matters once the GLB carries them.
- **Texture resolution.** Texture sizes are listed, but no rule ties pixels to on-screen size yet.
- **Material behaviour across renderers** is the exchange matrix's material rows plus the visual benchmark's GLB
  finding: the GLB carries base colour only.
- **No topology was changed.** This is measurement only. Corrective shapes and re-topology are global stage 4.
