# Character physics

`src/engines/physics/character.ts`, `skeleton.ts`, `character-run.ts`.

It reads a generated body: the character engine's `body.glb` and `report.json` in
`output/_characters/<id>/<hash>/`. Nothing is written back.

```bash
npm run physics -- character output/_characters/e2e-01-standard/<hash>
```

## Model

- **Skeleton.**
  - Joint world positions come from the GLB node hierarchy: the MakeHuman default rig, 163 joints.
  - The body faces +Z.
  - Read through the character engine's glTF reader.
- **Mass.**
  - Volume of the body mesh (the largest skinned mesh, signed volume) × 1030 kg/m³.
  - 1030 kg/m³ is a whole-body density with normal lung volume.
  - e2e-01: 0.0643 m³ → 66.2 kg.
- **Segments.** 16 proxies, with masses from de Leva (1996) Table 4. Each mass is interpolated between the male and
  female tables by the generator's gender macro.
  - Limbs: thigh, shank, upper arm, forearm and hand are capsules between joints. The radius is sized so the capsule
    has the segment mass at 1060 kg/m³. The COM sits at the de Leva longitudinal fraction.
  - Trunk: pelvis, abdomen and thorax are boxes sized from the measured hip, waist and chest girths.
  - Head: a sphere.
  - Feet: boxes on the ground, heel to toe tip, as high as the ankle.
- **Support and balance.**
  - The support polygon is the convex hull of the foot corners on the ground.
  - The balance margin is the signed distance from the COM ground projection to the polygon edge. P09 fails below 0.
- **Ragdoll.**
  - The proxies become bodies. They are joined by spherical joints at the lumbar, thoracic and neck joints, the hips,
    the shoulders and the wrists.
  - The knees, ankles and elbows are hinges, with anatomical limits:
    - knee 0–140° and elbow 0–145°, flexion only;
    - ankle ±30°.
  - Non-adjacent segments do not collide: proxies of an A-pose overlap at the start.

## Two ragdolls

1. **Passive (implemented).**
   - The body is limp, with passive joint damping of 0.3 N·m·s/rad (measured human values are 0.1–1).
   - Without that damping the head kept spinning on the neck twist after 5 s: P06 failed at 189 mm/s.
2. **Pose holding (experimental).**
   - Each joint has a force-based PD motor towards the initial pose.
   - Stiffness = 30 × the gravity torque of the load the joint holds (load mass × g × lever), so the worst-case sag
     is about 1/30 rad.
   - Damping is critical.
   - Measured on e2e-01, in order:
     - acceleration-based motors (stiffness scaled by the two joined bodies only) let the figure fold whatever the gain;
     - with load-based gains, 8 solver iterations at 240 Hz still tipped it over at the ankles after about 1.5 s;
     - 16 iterations hold it;
     - 32 iterations also halve the planted-foot creep (18.3 → 8.7 mm in 4 s).
   - Reduced (multibody) coordinates are refused for pose holding: the solver binding has no motors for them.

## Results (4 generated bodies)

[benchmarks/character.json](benchmarks/character.json). e2e-01-standard-field has the same body as e2e-01-standard:
only the wardrobe differs, so the numbers are identical.

| body | mass | COM height | balance margin (P09) | support area | passive collapse QC | pose holding: COM after 4 s | pose holding QC |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01-standard | 66.2 kg | 1.003 m | 68.2 mm (pass) | 1381 cm² | all pass (rest 0.26 mm/s, joint gap 0.28 mm) | 0.997 m | **P02 fail** 5.16 mm resting; P10 pass 8.7 mm |
| e2e-01-standard-field | 66.2 kg | 1.003 m | 68.2 mm (pass) | 1381 cm² | all pass | 0.997 m | **P02 fail** 5.16 mm; P10 pass 8.7 mm |
| e2e-02-tall-heavy | 106.3 kg | 1.107 m | 79.8 mm (pass) | 1626 cm² | all pass (rest 2.8 mm/s) | 1.100 m | **P02 fail** 5.16 mm; P10 pass 7.6 mm |
| e2e-03-senior-petite | 38.9 kg | 0.864 m | 65.5 mm (pass) | 985 cm² | all pass | 0.857 m | P02 pass 4.52 mm; **P10 fail** 12.5 mm |

Cost: 0.15–0.4 ms per step (0.035–0.1 wall s per simulated s).

## Known limits of pose holding

**Feet sink about 5 mm at rest.** The value is independent of contact stiffness (60 and 120 Hz give the same),
body mass (66 vs 106 kg give the same), sole restitution (rubber vs leather) and step rate. It moves only a little
with 480 Hz steps. The working hypothesis is the stiff ankle motor pressing one edge of the light foot box into the
ground. **Not resolved.**

**Planted feet creep 2–3 mm/s.** The creep halves when the iterations double; contact stiffness and motor gain do
not change it. It is the velocity-level friction of an iterative solver, which does not hold static friction
exactly.

**Remedy (Part II).** Lock a planted foot to the ground (a contact anchor), the same idea as the stance lock of
contact model 3 in the Three.js controller, and add contact-aware ankle control. Until then the P02 and P10
failures stay reported. No threshold was changed.

## Not in this part

- **Balance control.** There is no stepping, ankle or hip strategy.
- **Biomechanical muscles.** Not modelled.
- **Motion capture.**
- **Driving the ragdoll from an animation.** The motor targets are the rest pose only.

These are in [ROADMAP.md](ROADMAP.md). The C5 and C10 gates are unchanged ([PHYSICAL_QC.md](PHYSICAL_QC.md)).
