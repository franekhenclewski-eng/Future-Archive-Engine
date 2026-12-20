# Implementation roadmap

Internal Stage 2 (global stage 3) is divided by dependency, not into a fixed number of Parts. Each Part ends with
measured evidence and a review sheet. Nothing becomes a default for productions without the owner's approval.

## Part I — architecture and foundations (this Part, done)

- Audit and architecture ([ARCHITECTURE.md](ARCHITECTURE.md)).
- Spec schema 1.0.0, proportions (`fae-anthro@1.0.0`), building-block registry, layered fingerprints, approvals and
  variants, lossless legacy bridge, prop and hold model with contact measurement on any shape, asset policy,
  character gate, CLI (`src/cli/character.ts`). 36 tests.
- Nothing renders differently, and no production uses the new modules.

## Part II — body generation from the representation (next; independent of internal Stage 1 decisions)

Goal: a new body from a spec, in Blender, measured against its representation.

1. Blender adapter: proportions → MakeHuman macro values + per-segment scaling of the rig (leg, arm, neck, head,
   hand, foot), for a body of any stature, skeletal form, frame and variation. Legacy identities keep their pinned
   macros (bit-identical builds, tested through the existing identity-asset cache).
2. P0 measurement of every generated body (`identity_asset.py` already measures P0). Gate C1 on built geometry:
   measured joints within tolerance of `proportions()`.
3. Geometry integrity checks (C4) on the built mesh.
4. A first slice of the benchmark library: 6 bodies across the axes, both skeletal forms, P0 sheet (small JPEG).
5. Three.js: the procedural body scaled to the same proportions, behind an opt-in field. Legacy characters
   unchanged.

Inputs needing approval: none for 1–4. Fetching the additional MakeHuman CC0 measure targets (small, sha-pinned)
needs approval if the existing macro targets prove insufficient for segment variation.

## Part III — garments and equipment from the body

1. Garment generator: the costume technique (derive from the body mesh, inherit weights), parameterised:
   - garment type (coverall, coat, jacket, trousers, sealed suit);
   - length, fit, closure, panels;
   - one layer over another, with fit measured per layer.
2. Footwear, gloves and helmets sized to the body (head size, hand, foot).
3. Equipment on sockets, sized to them.
4. Gates C5 and C6 on built geometry: penetration and gap in reference poses.

## Part IV — heads, faces and hair

- Face structure from the spec (CC0 targets or procedural) and hair.
- Visible-face close-ups need the owner's decision on the Visual Bible §7 rule for new productions.

## Part V — materials and renderer consistency (after internal Stage 1 acceptance)

- Character material presets (skin, hair, fabrics, coatings, visors) as internal Stage 1 (global stage 1) materials.
- Parity suite and the reference scenes on characters (C12, C13).
- The glossy visor flicker in Three.js must be resolved first (internal Stage 1 open item).

## Part VI — hand-prop interaction in the runtime

- Prop builders per backend from `PropDefinition`, the generalised grip fit (SDF), and per-frame contact measurement
  for every prop (C9).
- Coordinate with global stage 4 for reach and IK.

## Wiring into productions (needs approval)

An optional cast field naming a character spec (`spec: "config/characters/<id>.json"` or a library id@version),
converted through the representation. Legacy casts unchanged. This is a production-spec schema change; it is proposed
here and not implemented.
