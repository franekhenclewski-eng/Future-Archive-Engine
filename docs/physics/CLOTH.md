# Cloth and soft bodies

## Cloth

**Status.** Implemented for sheets:
- pinned particles;
- particles attached to bodies;
- collision with rigid bodies;
- self-collision.

**Garments on characters** are not simulated by this cloth. Part II corrects skinned garments per pose with a
quasi-static contact solve instead (opt-in, disabled by default): [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)
and the Part II section below.

A cloth is a rectangular grid in the world spec:
- `origin`, `u`, `v`, `nu`, `nv`;
- a cloth material;
- pinned particles (index `i + j·nu`);
- attachments;
- `selfCollision`;
- `extraIterations` (default 4).

The Rapier adapter builds an anisotropic mass-spring sheet:

- **Stretch.** Warp and weft moduli (N/m) become spring natural frequencies f = √(k/m) / 2π for the particle mass m
  (areal density × area / particle count).
- **Cap.** Frequencies above twice the step rate are capped there. Measured: 480 Hz springs are stable at a 240 Hz
  step. The cap is a warning in the result.
- **Shear floor.** Shear springs are floored at half the weaker stretch frequency. A woven sheet shears easily, but in a
  mass-spring lattice soft diagonals let the structural edges stretch too: 11 % vs 3 % on the hanging sheet. The
  floor is a warning in the result.
- **Bend.** Bending stiffness becomes a spring frequency from bendNm / h².
- **Particle radius.** Half the fabric thickness, at least a fifth of the spacing; thinner sheets tunnel.
- **Particle order.** The particle ordering of the binding is not documented, so the adapter maps grid ↔ particle by
  position. It reports positions and strain edges in grid order.

## Measured

| run | particles | max strain after 0.5 s | other | wall time per simulated s |
| --- | --- | --- | --- | --- |
| e1 hang, cotton, 1 m, pinned corners | 625 | 4.68 % | — | 1.5 s |
| e2 drape on a 0.3 m sphere | 625 | 2.34 % | min clearance 8.3 mm, no particle inside (P13) | 2.2 s |
| f2 flag, ripstop, 13 × 9, vertical | 117 | 0.2 % | stretch capped at 480 Hz (warning) | — |
| audit: solver default softness | 625 | up to 47 % | — | — |
| Blender 5.0.1 cloth, same hang (audit) | 625 | 2–16 % | repeat run identical | 0.5 s |

The P12 limit is 5 %. Woven cotton stretches less than 3 % under its own weight. The 4.68 % of e1 passes, but it is
above real cotton.

- **Cause (corrected in Part II).** Part I put the remaining stretch down to the frequency cap at a 240 Hz step. The
  Part II investigation on e1 found iteration-limited convergence of a long chain of soft constraints instead, not a
  frequency cap. More substeps or iterations cost up to 5.5× the time and gain little; a coarser 13 × 13 sheet helps
  most. The adapter's cloth settings and the P12 limit (5 %) are unchanged. The investigation's runs are not committed
  as a benchmark file or test ([MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md)).
- **Stiffer cloth** needs a higher step rate or more iterations. At 480 Hz the flag's strain halves (0.1 %).
- **Garments.** The Part II garment fit has no time step, so it states no step rate. A future dynamic garment solve
  must state its step rate and iterations from these measurements and from the Part II softness investigation.

## Soft bodies (FEM)

**Status.** Implemented.

- A box of tetrahedra with a corotational or neo-Hookean model.
- Its material is set by Young's modulus, Poisson ratio and density.
- Particles above `pinAboveY` are pinned.

| run | result | reference |
| --- | --- | --- |
| f1 soft rubber bar 0.1 × 0.5 × 0.1 m, E 2 MPa, hanging | −0.618 mm | −0.705 mm uniaxial ρgL²/2E (ν 0.48 shortens it); pass at ± 15 % |
| audit bar, E 0.1 and 1 MPa, corotational and neo-Hookean | 0.4–0.7 % from analytic | ρgL²/2E |

Soft-tissue deformation of characters is not built in this part. FEM tissue would need a tetrahedral body per
character, and the deformation plan ([adr/ADR-004-deformable-strategy.md](adr/ADR-004-deformable-strategy.md)) puts
pose-space correctives first.

## Part II

Part II adds garments on characters, but not as a dynamic simulation of this cloth.

- **Garment fit.** Skinned garments are corrected per pose by a quasi-static contact solve against the posed skin,
  one height per particle along its own skin's normal ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). It is
  opt-in and disabled by default. Failing C5 checks on five generated characters: 27 as exported, 2 after the fit;
  both remaining failures are recorded as FAIL.
- **Why not a dynamic Rapier solve.** This cloth is `SoftBodyDesc.clothAnisotropic` on a grid. Rapier trimesh soft
  bodies (`SoftBodyDesc.trimesh`) were tried for garment contact on a real two-layer character (e2e-02 `sit`) and
  rejected: 168 983 ms for 60 steps, and worse in three of four measures
  ([adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md)). These numbers come from the Part II session and are not
  in a committed benchmark file.
- **Layers.** Stated relations, then layer classes, never mesh positions
  ([MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md), [adr/ADR-011-layer-order.md](adr/ADR-011-layer-order.md)).
- **Materials.** Eight garment presets, calibrated approximations, and the softness investigation of e1
  ([MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md)).
- **Unchanged.** This cloth (the Rapier adapter's mass-spring sheet), its settings and the P12 and P13 limits. The
  [ADR-003](adr/ADR-003-cloth.md) consequence "garment meshes are not grids" still holds for dynamic cloth.
