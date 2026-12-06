# Part II implementation roadmap: done, and what comes next

Part I's roadmap ([IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md)) planned Part II as "body generation from the
representation". This file records what Part II delivered against that plan and the order of the next steps.

## Done in Part II

| Plan item (Part I roadmap) | Delivered |
|---|---|
| 1. Blender adapter: proportions → macros + per-segment rig scaling | `mh-skeletal@1.1.1` ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)): macro grid, shape, face and finger targets, an iterative skeletal solve (limbs, hands, feet, girdles, spine, neck, head), per-side asymmetry |
| 2. P0 measurement, C1 on built geometry | `measure_body`, `c1Checks` (40 checks) ([ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md)) |
| 3. Integrity checks, C4 | `integrity`, `c4Checks` (8 checks, bind pose; P0 diagnostic) ([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)) |
| 4. Six benchmark bodies, P0 sheet | six generated bodies across the axes plus three control bodies; bind-pose sheets ([BENCHMARK_BODIES.md](BENCHMARK_BODIES.md)) |
| 5. Three.js procedural body scaled to the same proportions | **not done**: the generated GLB is skinned and could replace it; wiring into the runtime is the next step (below) |
| (new) | foundation `fae-anthro@1.1.0` (barefoot), spec 1.1.0 (shape, asymmetry, face and hand parameters), the description interpreter, the Blender environment with roles, Stage 1 decisions D1–D6 |

Extra MakeHuman targets, which Part I said would need approval: the Part II brief asks for body, head and face
controls. 68 CC0 targets were pinned by commit and checksum in `scripts/fetch-makehuman.sh` (GENPINS). They come
from the repository the existing assets already come from, and the download is 3.4 MB. This is not a large
download, not a new source and not a licence-sensitive dependency (§15).

## Next, in dependency order

1. **Deformation in reference poses (C10, pose compatibility).** Fix the P0 armpit artefact first: better shoulder and upper-arm
   weights, or corrective shapes. Then measure deformation in the walk, sit and reach poses.
2. **Eyes, teeth, brows from the CC0 proxies**, fitted to the generated head. Then head close-ups can be judged
   (C11 close-up quality, C15 human review) and the face controls are visible in full.
3. **Generated bodies in the runtime.** An optional cast field naming a character spec, drawn from the generated
   GLB in both renderers through the shared identity-asset path. This is a production-spec change and needs
   approval; legacy casts stay unchanged.
4. **Garments from the body** (Part I roadmap, Part III): derived from the generated mesh, inheriting its weights.
   A wardrobe change never changes the anatomy hash, so bodies can be cached under clothing.
5. **Skin and materials** (Part V of the Part I roadmap): skin presets as Stage 1 materials, then parity on
   characters (C12, C13).
6. **A wider calibration** of the foundation: more identity bodies across skeletal form and stature.

Items needing the owner's approval: 3 (production-spec change), any MPFB adapter (GPL-3.0 dependency), and any
production adopting a generated body.
