# C4 (age) and C10 (deformation): root causes, corrections and results

Internal Stage 2 Part III (global stage 3), phase 2. Generator `mh-skeletal@1.3.0`
(`src/engines/character/generation/blender/body_gen.py`), judged by `c1Checks`, `c4Checks` and `c10Checks` in
`src/engines/character/system/generation.ts`. No threshold was changed: `GEOMETRY_TOLERANCE` and `DEFORMATION_TOLERANCE`
are the Part II values. The Part II baseline is in [DEFORMATION.md](DEFORMATION.md) and
[PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md); it is kept there.

## Summary

| Gate | Generator 1.2.0 (Part II) | Generator 1.3.0 (Part III) |
|---|---|---|
| C1 | 9/9 benchmark and control bodies pass | 9/9 pass; the two testbed bodies also pass (11/11) |
| C4 | 7/9: bench-04 and bench-06 fail (age) | **9/9**; testbed bodies 2/2 (11/11) |
| C10 | 1/9 pass | 1/9 pass (2/11 with the testbed bodies); the failures are smaller for 4 bodies, unchanged for 4, one trade-off (below) |
| Repeatability | identical geometry hashes on repeat | identical on repeat for all 11 bodies (`character generate --repeat`) |

C4 is resolved. C10 is materially improved where the generator caused the difference (bench-04's seat and inner
thigh). The remaining C10 failures are a few percent above the unproportioned reference and come from the base
asset's skinning in contact poses; they need pose-space correctives, which belong to Stage III (global stage 4; below).

## C4: why age failed

Part II recorded two age failures: bench-04 (55 years) compressed four seat edges to 0.43 (limit 0.6), and bench-06
(63 years) stretched 28 neck edges to 1.75 (limit 1.6), with its teeth cutting the skin in 3 new pairs.

The generator proportions the body with linear blend skinning in the rest pose: each vertex moves by the weighted
sum of its bones' proportioning transforms. Along an edge from vertex *a* to *b*, the change of the edge is

    Δe = Σ w_i(a) T_i(a) − Σ w_i(b) T_i(b) ≈ (Σ w̄_i T_i) e + Σ (w_i(a) − w_i(b)) T_i x

The first term scales the edge with the bones; the second is the **weight gradient times the difference between the
bones' transforms**. Where the weights change from one bone to another over one or two edges, and the two bones get
different transforms, the second term dominates and the edge stretches or collapses. That was measured with a
worst-edge diagnostic (`diag.py`, scratch): every failing edge lay where the published MakeHuman weights jump

- from `neck01–03` to `head`/`jaw` (bench-06: the head is scaled differently from the neck, and the old-age target
  thins the neck, so the edges there are short and the jump is steep);
- from `pelvis.L/R` to `upperleg01.L/R` at the seat (bench-04: a heavy body with short legs, so the pelvis and the
  thigh get very different transforms over the buttock crease).

Age is not the cause; it makes the transition zones shorter (old-age target) or more loaded (heavy, short legs),
so the existing weight jump shows. The teeth failure had the same cause: the teeth follow the neck/head weights of
the vertices they are fitted to.

## C4: the correction (1.3.0)

`REST_SMOOTHING` smooths the weights used **for proportioning only** (`Skeleton.Wd`) in two transition zones; the
skin weights the rig poses with are not touched by it:

| Zone | Vertices that change | Region | Iterations, α | Metric |
|---|---|---|---|---|
| neck | dominant bone in neck01–03, head, jaw, spine01 and carrying a neck weight | fixed boundary | 20, 0.5 | inverse edge length |
| seat | dominant bone in spine04–05, pelvis, upperleg01, root and carrying a pelvis or upperleg01 weight | fixed boundary | 20, 0.5 | inverse edge length |

The **inverse-length metric** weights each neighbour by 1/edge length on the shaped base, so vertices millimetres
apart get almost the same weights and the gradient term vanishes where the edges are short. A uniform average left
the short seat edges where they were. Every vertex outside the two zones keeps the published weights exactly, and
the result records which zones were smoothed and how many vertices changed (`result.json` → `restWeights`).

Variants measured on bench-04 and bench-06 (scratch runs with `FAE_GEN_EXPERIMENT`, the same override the result
records under `experiment`):

| Variant | bench-04 C4 (edge min) | bench-06 C4 (edge max, teeth new, normal turn) | Kept |
|---|---|---|---|
| none (1.2.0) | FAIL 0.427 | FAIL 1.747, 3, 27.9° | — |
| neck, uniform | FAIL 0.427 | pass 1.584, 0, **53.0°** | no: normal turn near the 60° limit |
| neck, uniform, zone grown 3 rings | FAIL 0.427 | pass 1.514, 0, 53.0°; C10 reach +295 new pairs | no |
| seat, uniform | FAIL 0.449 | FAIL 1.747, 3 | no |
| seat, uniform, grown 3 rings | FAIL 0.452 | FAIL 1.747, 3 | no |
| teeth and tongue rigid (mean weight) | FAIL 0.427 | FAIL 1.747, 3 | no |
| seat, inverse length | **pass 0.850** | FAIL 1.747, 3 | part of 1.3.0 |
| neck, inverse length | FAIL 0.427 | **pass 1.535, 0, 27.9°** | part of 1.3.0 |
| both, inverse length (1.3.0) | **pass 0.850** | **pass 1.535, 0, 27.9°** | **yes** |

## C10: before and after (all 9 benchmark and control bodies)

Failing checks only; "ref" is the unproportioned reference body in the same pose. Generator 1.2.0 numbers are the
Part II baseline ([DEFORMATION.md](DEFORMATION.md)); 1.3.0 numbers are from the regeneration on 2026-12-07 (Blender
5.0.1, `--repeat`, identical hashes).

| Body | 1.2.0 | 1.3.0 |
|---|---|---|
| bench-01 | sit folded 17 (ref 11), new 310 (306) | sit folded **13** (11), new 314 (306) |
| bench-02 | P0 new 1808 (1488); stand 337 (295); sit folded 13 (11), new 351 (349) | unchanged |
| bench-03 | new pairs stand 291 (279), sit 367 (355), reach 235 (229), overhead 235 (229) | unchanged |
| bench-04 | edge max P0 4.66 (3.23), walk 8.19 (3.96), sit 12.41 (6.73); sit edge min 0.060 (0.101) | **P0 passes**; walk **4.65** (3.96), sit **8.03** (6.73); sit edge min 0.061 (0.101) |
| bench-05 | sit folded 13 (11) | unchanged |
| bench-06 | sit folded 10 (8), reach folded 2 (0) | sit folded **passes**; sit new 363 (357) **new failure**; reach folded 2 (0) |
| ctrl-face-broad-strong | new stand 303, sit 381, reach 241, overhead 241 | sit 379; otherwise unchanged |
| ctrl-face-long-narrow | pass | pass |
| ctrl-hands-feet-large | new stand 423, sit 499, reach 362, overhead 362; sit folded 11 (9) | sit folded **passes**; the intersections unchanged |

Reading it:

- **bench-04**, the largest generator-caused difference in Part II, is roughly halved: walk 8.19 → 4.65 against a
  reference of 3.96, sit 12.41 → 8.03 against 6.73, and P0 now passes. It still fails by 17–19 %.
- **Folded faces in the deep sit** are fewer on bench-01, bench-06 and ctrl-hands-feet-large.
- **One trade-off:** bench-06's sit gains 6 intersecting pairs over its reference (363 against 357; 1.2.0 was
  within the reference). The seat smoothing moves the buttock skin a little more evenly with the pelvis, so the deep
  sit brings the thighs and the abdomen into slightly more contact. It is reported, not hidden; the C4 gain on the
  same body (from failing to passing) outweighs it.
- **Unchanged failures** (bench-02, bench-03, the two controls): new intersections 2–14 % above the reference in the
  arms-down and sit poses, where the upper arm meets the torso and the curled fingers meet each other. Neither zone
  is touched by the rest smoothing.

## Why the rest is a Stage III dependency

The remaining failures are **contact** (skin of two body parts meeting) in poses the base asset itself handles badly
(the reference also has 229–1488 new pairs in these poses). They do not come from proportioning breaking the rig;
they come from linear blend skinning without volume correction:

- a body with broader shoulders, larger hands or a fuller seat has more surface to bring into contact, so it fails
  "≤ reference" by a few percent even when its skinning is as good as the reference's;
- the cure is **pose-space corrective shapes** (or a muscle/volume system) driven by the joint angles: shoulder down,
  hip flexed, fingers curled. Those are part of the animation system (global stage 4): they need the pose library, the
  driver set and the per-pose validation that Stage III builds;
- a **contact-aware C10** (a skin-to-skin contact zone that is allowed where two parts press together, as real skin
  does) is also a Stage III decision: it changes what the gate accepts, so it is not done here.

What Part III did on the generator side is all that rest-pose weights can do without changing the posed skinning:
the generator no longer creates the steep weight transitions that broke C4, and it no longer doubles the seat
stretch.

## Reproducing

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-04-heavy.json --repeat
```

The report lists every failing check with its reference. An experiment can be run without changing the generator:
`FAE_GEN_EXPERIMENT='{"restSmoothing": [...]}'` overrides `REST_SMOOTHING`, and the result records it under
`experiment`, so an experimental body can never be mistaken for a 1.3.0 body.

## Testbed bodies

The testbed bodies (`config/characters/testbed/*.json`) were regenerated with 1.3.0 and pass C1 and C4. Their
geometry hashes changed (1.2.0 → 1.3.0), so the testbed render made with 1.2.0 bodies is a 1.2.0 result. ARCHIVE
001–003 do not use generated bodies and are unaffected.
