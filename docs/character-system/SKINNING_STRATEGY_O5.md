# Skinning strategy across renderers (owner decision O5)

Stage 2 Part IV. **This is a recommendation only.** The production skinning architecture is unchanged and must not
be changed without the owner's explicit approval. Measurements: [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md)
(Three.js section) and [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md).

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
| Cost | corrective authoring per region; exports grow; needs a corrective generator (Stage 3 animation work) | a new generator version: every body's deformation changes, so C10 is re-measured, references are re-baselined and productions are re-approved | runtime shader work. Every skinned character in Three.js changes, including Stage 1 identities, so their parity is re-measured. |
| Risk | correctives drift from the source if not regenerated with it (the artefact index can track this) | quality regression where DQS was hiding linear-skinning artefacts | shader maintenance across Three.js versions. DQS has its own artefact (bulging at some joint angles). |

## Recommendation

**Option C, staged, with B's 4-influence limit applied to the canonical source for Three.js only.**

Steps, each requiring approval:

1. Implement DQS skinning in the Three.js runtime behind a flag. Measure against Blender's DQS pose with the exchange
   test that produced the figures above. The goal is p99 ≤ 1.5 mm, leaving only the truncation.
2. If step 1 holds, switch the Three.js path to it. Re-measure Stage 1 identity parity (silhouette IoU ≥ 0.85).
3. Revisit the 4-influence truncation only if close-ups need better than ~1 mm.

Why not B: it makes both renderers equally worse. The generator's C10 deformation checks were tuned on DQS, so B
would move every body's deformation for a parity gain only Three.js needs.

Why not A: correctives are animation-stage work (Stage 3). They also add an artefact that can go stale.

## Status

- Not applied.
- No code path in this repository changes skinning.
- Listed as O5 in the Part IV report for the owner.
