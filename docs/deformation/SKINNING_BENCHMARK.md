# Skinning benchmark (Stage III Part III)

Stage III Part III is work inside global stage 4.

Which skinning should the engine's correctives be built on? Four skinning variants, with and without the default
corrective stack, on the three e2e bodies, judged by the C10 measures (TypeScript mirror), the distance from what
Blender itself deforms, per-joint volume and time. Nothing here changes production skinning; the decision is in
[ADR-016](adr/ADR-016-skinning.md).

- Command: `npm run deformation -- bench e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite --write docs/deformation/benchmarks/skinning.json`
- Code: `benchSkinning()` in `src/engines/deformation/experiments.ts`; skinning in `src/engines/deformation/skinning.ts`.
- Data: `docs/deformation/benchmarks/skinning.json` (per body, variant and pose: the four C10 measures, the whole-body
  volume change, the per-joint volume change, and timings).
- Reference for C10: each body's unproportioned reference as Blender deformed it (the production C10 reference).

Recorded with skinning 1.0.0 (Part III). With 2.0.0 the DQS positions differ from these by at most 0.023 mm and from
Blender's by 0.0021 to 0.0227 mm on the three e2e bodies, and no C10 check of the mirror changes on them for the variants
measured again (LBS, DQS, the 0.5 hybrid, DQS with the Part IV default stack): [ADR-016](adr/ADR-016-skinning.md),
amendment.

## Variants

| variant | what it is |
| --- | --- |
| `linear` | linear blend skinning (LBS) over all weights (up to 9 per vertex), normalised as Blender normalises them |
| `dual-quaternion` | dual quaternion skinning (DQS) over all weights, as Blender's "preserve volume" option, scale and shear included |
| `hybrid-0.5` | per vertex 0.5 × LBS + 0.5 × DQS |
| `hybrid-by-part` | DQS everywhere, LBS on hands and feet (`hybridByPart: {hand.*: 0, foot.*: 0}`) |
| `…+correctives` | the variant followed by the default stack, `tension-relax` then `skin-contact` |

All weights are used in every variant (`weightSet: all`). Three.js's own 4-influence skinning is not one of these
variants; it was measured in internal Stage 2 (global stage 3;
[../character-system/SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md)).

## C10 and agreement with Blender

C10 checks passed out of 24 (mirror), and the largest per-vertex distance from Blender's own DQS deformation of the
same body over the six poses.

| variant | e2e-01 | e2e-02 | e2e-03 | max distance from Blender DQS |
| --- | --- | --- | --- | --- |
| `linear` | 15 | 17 | 15 | 51.9 / 69.2 / 35.0 mm |
| `dual-quaternion` | 18 | 20 | 18 | ≤ 0.001 mm (float32 rounding) |
| `hybrid-0.5` | 15 | 18 | 15 | 26.0 / 34.6 / 17.5 mm |
| `hybrid-by-part` | 18 | 20 | 18 | 4.4 / 5.2 / 3.2 mm |
| `linear+correctives` | 22 | 22 | 21 | as `linear` before correction |
| `dual-quaternion+correctives` | **24** | **24** | **24** | as `dual-quaternion` before correction |
| `hybrid-by-part+correctives` | **24** | **24** | **24** | as `hybrid-by-part` before correction |

- The engine's DQS reproduces Blender's to float32 rounding, so its "before" is the production C10 "before".
- LBS loses three checks per body against DQS. The correctives do not recover them: LBS with correctives still
  fails two or three checks per body.
- The 0.5 hybrid is between LBS and DQS on distance and no better than DQS on C10.
- The per-part hybrid scores like DQS but moves the hands and feet 3–5 mm away from what Blender renders, for no C10
  gain.

## Joint volume

Per joint, the signed volume of the joint's skin patch (the faces whose dominant bone belongs to the joint) about the
head of the joint's centre bone, relative to bind (`jointPatches()` and `patchVolume()` in `experiments.ts`). It is
unchanged by rigid motion of the patch and drops when the patch collapses (both are unit-tested). Worst value per
joint over the six poses, both sides:

| body, variant | shoulder | elbow | wrist | spine | hip | knee | ankle |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 `linear` | −62.7 % (overhead) | +16.0 % | +3.9 % | +5.3 % | −18.1 % (sit) | −3.3 % | 0 |
| e2e-01 `dual-quaternion` | −34.7 % (overhead) | +9.7 % | +4.8 % | +4.8 % | −2.5 % (sit) | +1.1 % | 0 |
| e2e-01 DQS + correctives | −34.7 % | +9.7 % | +4.9 % | +4.8 % | −2.7 % | +1.1 % | 0 |
| e2e-02 `linear` | −63.4 % (overhead) | +17.9 % | +3.8 % | +5.1 % | −22.3 % (sit) | −2.9 % | 0 |
| e2e-02 `dual-quaternion` | −34.6 % (overhead) | +13.4 % | +4.7 % | +4.4 % | −8.2 % (sit) | +1.7 % | 0 |
| e2e-02 DQS + correctives | −34.6 % | +13.4 % | +4.8 % | +4.4 % | −11.2 % | +1.7 % | 0 |
| e2e-03 `linear` | −64.2 % (overhead) | +9.3 % | +3.5 % | +6.3 % | −10.1 % (sit) | −3.7 % | 0 |
| e2e-03 `dual-quaternion` | −42.6 % (overhead) | +5.1 % | +4.5 % | +5.2 % | +10.2 % (sit) | +0.9 % | 0 |
| e2e-03 DQS + correctives | −42.6 % | +5.1 % | +4.6 % | +4.8 % | +10.2 % | −0.2 % | 0 |

- LBS collapses the raised shoulder (about −63 %) and the flexed hip (−10 to −22 %); DQS roughly halves the shoulder
  loss and keeps the hip within ±10 %.
- **The raised shoulder still loses 35–43 % under DQS**, and no corrective acts at the shoulder; this is the largest
  measured joint defect left ([ADR-022](adr/ADR-022-anatomy-and-soft-tissue.md)).
- The correctives barely change joint volume, with one exception: on the heavy e2e-02 the hip in `sit` goes from
  −8.2 % to −11.2 %, because `skin-contact` flattens the thigh and the belly where they pressed into each other.
- No C10 pose bends the ankle, so the ankle row is zero by construction, not a result.

## Time

Mean milliseconds per pose for the whole 13,380-vertex body, single thread, from the same run. The benchmark shared
the 4 vCPU machine with other jobs, so these are indicative; [PERFORMANCE.md](PERFORMANCE.md) has the controlled
measurement.

| | e2e-01 | e2e-02 | e2e-03 |
| --- | --- | --- | --- |
| skinning, any variant | 3.5–7.8 ms | 4.2–11.9 ms | 3.9–6.9 ms |
| default correctives on DQS | 5,226 ms | 4,277 ms | 3,264 ms |

Skinning is negligible next to the correctives; almost all corrective time is `skin-contact`'s intersection tests.

## Recommendation and approval status

- **Engine:** build correctives on DQS (`dual-quaternion`, the engine default). It is what Blender and Cycles already
  use for generated bodies and what C10 measures, and it gives the best C10 and joint volume before and after
  correction. Selected for the engine; benchmarked alternatives (`linear`, `hybrid-0.5`, `hybrid-by-part`) are not
  selected.
- **Production:** no change. DQS is not enabled globally; Three.js keeps LBS by default and its opt-in DQS (D3) stays
  opt-in. Whether a renderer should draw corrected positions, and with which skinning, is the owner's decision (Part I
  ADR-004 point 2); **no approval for a production skinning change was requested or given in Part III.**
- Any renderer that draws corrected positions must use the skinning they were computed on: positions corrected on
  DQS are off by up to 35–69 mm (`overhead`) for an LBS renderer.

## Renders

![Corrected bodies: before and after the default stack](corrected-bodies.jpg)

Five bodies and poses, front view, before (Blender's own DQS positions from the rig export) and after (the engine's
positions from the latest validation run, default stack on DQS). Vertex colour shows the correction: red at 10 mm and
more. Cycles on CPU, 24 samples, 520 px per image, grey Principled material, framed on the corrected region; the sheet
is reduced to 260 px per image (`docs/deformation/corrected-bodies.jpg`, 54 KB). The OBJ export and render scripts were
session scratch files and are not in the repository, so the sheet is an illustration, not a reproducible benchmark.

What the renders show, looked at image by image:

- `sit` (e2e-01, e2e-02): the correction sits in the crease where the thigh meets the belly and the crotch (up to 22
  and 25 mm). The thigh tops are rounder where they pressed into the belly; the silhouette is unchanged.
- `P0` and `stand` (e2e-03): a narrow band at the side of the chest under the arm, where the upper arm pressed into the
  ribcage; invisible from the front except as the red band.
- `P0` (e2e-01): small spots at the hands (finger contacts); nothing else.
- No spike, hole, crease or folded polygon is visible at this distance in any of the five.

Not verified by these renders: close-ups, side and low views, the production skin material, motion, and Three.js
(which draws LBS by default and would need corrections computed on its own skinning).

## Limitations

- The judge is C10 and the distance from Blender; Three.js appearance was not rendered for these variants.
- Candy-wrapper twisting and DQS bulging at the elbow and wrist are not part of C10 and were not measured (the elbow
  patch gains 5–13 % under DQS in `overhead`).
- Three bodies, six poses. Joint volume is a patch measure about a bone head, not an anatomical volume.
