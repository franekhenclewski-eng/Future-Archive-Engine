# Part II implementation roadmap: done, and what comes next

Internal Stage 2 Part II (global stage 3). Part I's roadmap ([IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md))
planned Part II as "body generation from the representation". This file records what Part II delivered against that
plan and the order of the next steps.

## Done in Part II

| Plan item (Part I roadmap) | Delivered |
|---|---|
| 1. Blender adapter: proportions → macros + per-segment rig scaling | `mh-skeletal@1.1.1`, now 1.2.0 ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)): macro grid, shape, face and finger targets, an iterative skeletal solve (limbs, hands, feet, girdles, spine, neck, head), per-side asymmetry |
| 2. P0 measurement, C1 on built geometry | `measure_body`, `c1Checks` (40 checks) ([ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md)) |
| 3. Integrity checks, C4 | `integrity`, `c4Checks` (8 checks, bind pose; P0 diagnostic) ([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)) |
| 4. Six benchmark bodies, P0 sheet | six generated bodies across the axes plus three control bodies; bind-pose sheets ([BENCHMARK_BODIES.md](BENCHMARK_BODIES.md)) |
| 5. Three.js procedural body scaled to the same proportions | done differently (follow-up, below): a generated body is drawn through the shared identity model, not by rescaling the procedural body |
| (new) | foundation `fae-anthro@1.1.0` (barefoot), spec 1.1.0 (shape, asymmetry, face and hand parameters), the description interpreter, the Blender environment with roles, internal Stage 1 decisions D1–D6 (global stages 1 and 2) |

Extra MakeHuman targets, which Part I said would need approval: the Part II brief asks for body, head and face
controls. 68 CC0 targets were pinned by commit and checksum in `scripts/fetch-makehuman.sh` (GENPINS). They come
from the repository the existing assets already come from, and the download is 3.4 MB. This is not a large
download, not a new source and not a licence-sensitive dependency (§15).

## Follow-up on 2026-12-06 (still Part II)

The owner approved the items that needed approval: the production Blender move to 5.x, the MPFB adapter, a
production spec field for generated bodies, any production using one, and the D3 look change. The first three
"next" items of the earlier version of this file were done:

| Item | Delivered |
|---|---|
| C10 and the P0 armpit artefact | shoulder skin smoothing; six reference poses judged against the unproportioned reference ([DEFORMATION.md](DEFORMATION.md)) |
| Eyes, teeth, brows | eyes, brows, lashes, teeth, tongue fitted to every head and checked in C4; the lip resolver; close-ups ([HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md)) |
| Generated bodies in the runtime | `cast[].body`, `castCharacter`, `ensureGeneratedBodies`, `body.blend` in the Cycles builder, the shared identity model in Three.js, `testbed-generated-body` ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)) |
| (approved) MPFB adapter | `--provider=mpfb`, compared on bench-03; `mh-skeletal` stays the production provider ([MPFB_ADAPTER.md](MPFB_ADAPTER.md)) |
| (approved) Blender 5.x for production | production role 5.0.1 ([../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)) |
| (approved) D3 | option G of `new-production@1.1.0` ([../engine-evaluation/STAGE1_DECISIONS.md](../engine-evaluation/STAGE1_DECISIONS.md)) |
| (new) age | the young/old age blend of the macro targets |

## Next, in dependency order

1. **Hip, thigh and seat deformation (C10).** Compare MPFB's hip weights with the published weights, then add
   corrective shapes for sit and walk. This addresses most remaining C10 failures and bench-04's seat edges.
2. **Age with proxies.** Fit the mouth proxies and constrain small seat edges for old ages, so bench-04 and bench-06
   pass C4 without changing the gates.
3. **Head proxies in the cinematic build**, for characters without a sealed hood (unmasked faces).
4. **Garments from the body** (Part I roadmap, Part III): derived from the generated mesh, inheriting its weights.
   A wardrobe change never changes the anatomy hash, so bodies can be cached under clothing.
5. **Skin, hair and materials** (Part V of the Part I roadmap): skin presets as internal Stage 1 materials, then parity
   on characters (C12, C13).
6. **A wider calibration** of the foundation: more identity bodies across skeletal form and stature.
7. **Posture** in the acting library (global stage 4), not in the body.

The owner's visual review (C11, C15) of the sheets is open and gates any claim about appearance.
