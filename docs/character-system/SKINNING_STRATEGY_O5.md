# Skinning strategy across renderers (owner decision O5)

Internal Stage 2 Part IV (global stage 3). **This is a recommendation only.** The production skinning architecture is
unchanged and must not be changed without the owner's explicit approval. Measurements:
[COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md) (Three.js section) and
[END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md).

## The difference

| | Cycles (production) | Three.js (runtime) |
| --- | --- | --- |
| source | `body.blend` | GLB exported from the same `.blend` |
| skinning | dual quaternion ("preserve volume") | linear blend |
| influences per vertex | all (up to 9) | 4 (glTF / Three.js limit; the exporter keeps the 4 largest and renormalises) |

Measured on the same pose:

- **Bench bodies.** Three.js against Blender's dual-quaternion pose: p99 5.0 mm, max 12.7 mm. Against Blender's
  linear pose: p99 1.1 mm, max 12.6 mm. The truncation to 4 influences accounts for the second figure.
- **e2e.** p99 6.5 mm, max 17.4 mm.

The largest errors are at the shoulder and elbow. In productions the sealed suit covers the body. In a visible-skin
close-up, a 1–2 cm difference at a bent elbow would be visible as a different silhouette.

## Options

| | A. Keep DQS, adapt exports | B. Linear + 4 influences everywhere (common denominator) | C. Renderer-specific skinning from one canonical source |
| --- | --- | --- | --- |
| What changes | Cycles stays DQS. Each export gets corrective data that brings linear skinning close to DQS: baked pose-space corrective shapes, or extra helper bones (twist bones at upper arm and forearm). | The generator writes 4 normalised influences and turns DQS off. Cycles and Three.js then compute the same deformation. | The canonical source is the generator's full weights plus the rig. Each renderer gets its best skinning: DQS in Cycles, a DQS shader in Three.js (custom `skinning_vertex` chunk). Influences stay limited to 4 in Three.js. |
| Parity | approximate (what the correctives cover) | exact up to float precision | DQS on both sides; 4-influence truncation remains (p99 ~1 mm, max ~12.6 mm) |
| Visual quality | best in Cycles; good in Three.js where correctives exist | candy-wrapper collapse at twisted wrists and shoulders, and volume loss at bent elbows, in **both** renderers | best in both |
| Cost | corrective authoring per region; exports grow; needs a corrective generator (global stage 4 animation work) | a new generator version: every body's deformation changes, so C10 is re-measured, references are re-baselined and productions are re-approved | runtime shader work. Every skinned character in Three.js changes, including the internal Stage 1 (global stages 1 and 2) identities, so their parity is re-measured. |
| Risk | correctives drift from the source if not regenerated with it (the artefact index can track this) | quality regression where DQS was hiding linear-skinning artefacts | shader maintenance across Three.js versions. DQS has its own artefact (bulging at some joint angles). |

## Recommendation

**Option C, staged, with B's 4-influence limit applied to the canonical source for Three.js only.**

Steps, each requiring approval:

1. Implement DQS skinning in the Three.js runtime behind a flag. Measure against Blender's DQS pose with the exchange
   test that produced the figures above. The goal is p99 ≤ 1.5 mm, leaving only the truncation.
2. If step 1 holds, switch the Three.js path to it. Re-measure internal Stage 1 identity parity (silhouette IoU ≥ 0.85).
3. Revisit the 4-influence truncation only if close-ups need better than ~1 mm.

Why not B: it makes both renderers equally worse. The generator's C10 deformation checks were tuned on DQS, so B
would move every body's deformation for a parity gain only Three.js needs.

Why not A: correctives are animation-stage work (global stage 4). They also add an artefact that can go stale.

## Status

- **Decision D3 (Part V): implemented as an opt-in flag, off by default.** See
  [D3: the opt-in dual-quaternion path](#d3-the-opt-in-dual-quaternion-path).
- No production character is skinned with dual quaternions. The default stays linear until the comparison on the
  reference scenes is accepted.

## Part V evaluation: what dual quaternions in Three.js would leave over

Internal Stage 2 Part V. **Evaluation only: nothing was implemented or switched on.** The question: if the Three.js
runtime skinned with dual quaternions (4 influences, the glTF limit), how far would it still be from Cycles?

Script: `src/engines/character/generation/blender/skinning_compare.py` (read-only). On a dressed character it
deforms the body and each garment three ways in Blender and compares each with the production deformation (dual
quaternions, every weight), vertex by vertex:

- **DQS-4**: dual quaternions, the 4 largest weights renormalised (what a 4-influence DQS shader would draw);
- **LBS-4**: linear, 4 influences (what Three.js draws today; Blender's linear skinning stands in for Three.js, which
  matched it to float precision in Part IV apart from the truncation);
- **LBS-all**: linear, every weight (separates the blending from the truncation).

Distances from production, in mm (p99 / max), on e2e-01 (appearance 0.4.1) and e2e-02:

| Character, object | Pose | DQS-4 | LBS-4 (Three.js today) | LBS-all |
| --- | --- | --- | --- | --- |
| e2e-01 body (13 380 vertices, up to 9 influences) | stand | 0.48 / 7.5 | 2.5 / 7.5 | 2.3 / 4.2 |
| | walk | 1.1 / 8.6 | 3.6 / 8.6 | 3.4 / 5.2 |
| | sit | 3.0 / 16.4 | 13.8 / 22.4 | 13.8 / 21.7 |
| | reach | 0.20 / 19.5 | 13.1 / 24.8 | 13.0 / 24.8 |
| | overhead | 0.20 / 25.1 | 19.7 / 51.9 | 19.7 / 51.9 |
| | P0 | 1.1 / 9.1 | 3.9 / 9.1 | 3.7 / 6.2 |
| e2e-01 casualsuit02 (2 136 vertices, 4 influences) | stand / walk / P0 | 0 / 0 | 3.9–5.6 / 4.4–6.4 | same as LBS-4 |
| | sit / reach / overhead | 0 / 0 | 20.3–42.6 / 25.3–54.5 | same as LBS-4 |
| e2e-02 body | stand | 0.55 / 10.0 | 3.6 / 10.0 | 3.3 / 6.0 |
| | walk | 1.3 / 11.2 | 4.9 / 11.2 | 4.7 / 7.2 |
| | sit | 3.6 / 19.5 | 15.0 / 25.1 | 15.0 / 24.1 |
| | reach | 0.24 / 24.0 | 15.8 / 30.4 | 15.5 / 30.4 |
| | overhead | 0.24 / 30.5 | 24.5 / 69.2 | 24.4 / 69.2 |
| | P0 | 1.4 / 11.9 | 5.2 / 11.9 | 5.1 / 8.7 |
| e2e-02 sportsuit01 and worksuit01 | stand / walk / P0 | 0 / 0 | 5.2–7.6 / 6.1–9.2 | same as LBS-4 |
| | sit / reach / overhead | 0 / 0 | 20.4–53.4 / 26.3–70.4 | same as LBS-4 |

Reading the table:

- **Today the renderers disagree by centimetres in bent poses.** In sit, reach and overhead, linear skinning is
  13–25 mm off at p99 on the body and 20–53 mm on the garments, up to 70 mm at the shoulder overhead. The Part IV
  figures (p99 5–6.5 mm) were taken near the rest pose; they understate the difference in action poses.
- **Almost all of it is the blending, not the truncation.** LBS-all is as far off as LBS-4.
- **DQS-4 would bring garments to exact parity** (their weights already have 4 influences) **and the body to p99
  0.2–3.6 mm.** The residual is the truncation: a few vertices at the shoulder and hip, up to 16–31 mm in sit, reach
  and overhead. Garments cover most of them on these characters.
- **Evaluation cost in Blender** (CPU, per pose: 0.05–0.10 s for the body in every variant) says nothing about the GPU.
  On the GPU, DQS replaces a 4-matrix blend with a 4-dual-quaternion blend, a normalisation and a conversion per
  vertex: comparable cost for these vertex counts (13 380 body vertices, about 2 000–3 800 per garment). The bone
  data per frame becomes smaller (8 floats per bone instead of 16).

Risks of the DQS shader option (C):

- three.js has no dual-quaternion skinning. A custom `skinning_vertex` and `skinnormal_vertex` chunk is needed. It is
  tied to three.js's shader chunks, so every three.js upgrade needs a check.
- Dual quaternions do not carry bone scale. The generated rigs pose by rotation only today; a scaled bone would need
  a fallback.
- Every skinned character in Three.js changes, including the internal Stage 1 identities: their parity is re-measured.
- DQS bulges at some joint angles (the "joint bulge"); Cycles already shows it, so parity is kept, but it is not
  removed.

**Status: unchanged.** No skinning path was changed and DQS was not enabled anywhere. The evaluation supports the
existing recommendation (option C, behind a flag, with approval). The data show it would remove almost the whole
difference on clothed characters. Decision D3 in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions).

## D3: the opt-in dual-quaternion path

Decision D3: dual-quaternion skinning in Three.js as an opt-in flag, **off for productions** until it has been compared
on the reference scenes.

Code: `src/engines/character/runtime/dq-skinning.ts`; tests in `tests/dq-skinning.test.ts`.

- `DEFAULT_SKINNING_MODE = 'linear'`. `applySkinningMode(root)` with the default changes nothing. Nothing in the
  production runtime calls it with `'dual-quaternion'`.
- `useDualQuaternionSkinning(material)` patches the vertex shader chunks `skinbase_vertex`, `skinnormal_vertex` and
  `skinning_vertex`, and keys the program (`fae-dq`).
  - Each bone matrix (bone world × inverse bind) becomes a unit dual quaternion.
  - The four influences are blended with their signs aligned to the first, normalised, and applied in bind space.
  - Normals are rotated by the blended real part.
- `skinnedLocalPositions(mesh, mode)` is the same arithmetic on the CPU, for measurement and tests.
- Dual quaternions do not carry scale. `rigidity(mesh)` measures the largest bone-scale deviation; the CPU path refuses a
  skeleton that is not rigid (`RIGID_TOLERANCE` 1e-3). The generated rigs pose by rotation only.
- The exchange probe (`npx tsx src/cli/character.ts exchange <body-dir>`, `exchange-probe.ts`) now reports the dual-quaternion result next to the
  linear one (`posedErrorMmDualQuaternion`, `boneScaleDeviation`).

### Measurement

Three.js against Blender with dual quaternions on every weight (production), on the Part V exchange files of the three
e2e characters, posed. Values are p99 / max in mm.

| Character | Three.js linear (today) | Three.js dual quaternion (D3, opt-in) |
| --- | --- | --- |
| e2e-01 | 5.11 / 13.5 | 1.11 / 13.5 |
| e2e-02 | 6.45 / 17.4 | 1.31 / 16.7 |
| e2e-03 | 3.93 / 10.8 | 1.01 / 10.8 |

- The p99 falls four- to fivefold, close to what the Blender evaluation above predicted for DQS-4 (1.0–1.4 mm).
- The max is unchanged: it is the 4-influence truncation at the shoulder and hip, which dual quaternions do not remove.
- The GPU shader and the CPU path agree: on all three characters the rendered silhouettes match (IoU 1, no differing
  pixel). The dual-quaternion silhouette differs from the linear one, so the patch is active.

### Before switching it on for a production

1. Compare linear and dual quaternion on the reference scenes (the storyboard frames and the internal Stage 1
   identities), with the frames looked at.
2. Re-measure the internal Stage 1 parity (C12).
3. Record the decision. Only then change the default or call `applySkinningMode(root, 'dual-quaternion')` in the
   production runtime.

Until then the flag is for comparisons only.
