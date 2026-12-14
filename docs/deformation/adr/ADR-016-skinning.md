# ADR-016. Skinning: dual quaternion as the corrective base, no production change

**Status.** Accepted for the deformation engine only (experimental base for its correctives). No production
skinning changes: the Blender generator keeps `use_deform_preserve_volume = True`; Three.js keeps linear blend
skinning by default (`DEFAULT_SKINNING_MODE = 'linear'`, `src/engines/character/runtime/dq-skinning.ts`); DQS is not enabled
globally anywhere.

## Problem

Correctives are authored against one skinning result. The brief asks for a benchmark of linear blend skinning (LBS),
dual quaternion skinning (DQS), a hybrid and a per-region choice, forbids switching DQS on globally or changing the
production default without the owner's approval, and lets Part III choose the experimental approach for correctives.

## Alternatives

| variant | what it is |
| --- | --- |
| `linear` | LBS over all weights (Blender normalises un-normalised weights at evaluation; the engine does too) |
| `dual-quaternion` | Blender's preserve-volume DQS, including its scale path, over all weights |
| `hybrid-0.5` | per-vertex blend 0.5·LBS + 0.5·DQS |
| `hybrid-by-part` | DQS everywhere, LBS on hands and feet |

## Decision

The engine's default skinning is `dual-quaternion`, because it is what the C10 measure and Cycles already use for
generated bodies. Correctives are computed on top of it. `linear` and `hybrid` remain selectable for experiments
(`--skinning`). No production path changes.

## Reasons and evidence

[SKINNING_BENCHMARK.md](../SKINNING_BENCHMARK.md), `docs/deformation/benchmarks/skinning.json`: on the three e2e
bodies, DQS is the best skinning-only variant on C10 and is exact against Blender's own deformation (0.00 mm),
LBS loses three C10 checks per body and deviates from Blender's result by 35–69 mm, the 0.5 hybrid scores between
LBS and DQS (15, 18, 15 of 24 against DQS's 18, 20, 18), and the per-part hybrid equals DQS on C10 while moving hands
and feet 3–5 mm away from what Blender renders. Correctives on LBS do not recover what correctives on DQS reach (22,
22, 21 against 24, 24, 24). Per-joint volume: LBS collapses the raised shoulder by about 63 % and the flexed hip by
10–22 %; DQS halves the shoulder loss (35–43 %, still the largest joint defect) and keeps the hip within ±10 %.

## Limitations

- The benchmark judges C10 and the difference from Blender; it does not measure renderer appearance in Three.js,
  which draws LBS by default. Corrected positions computed on DQS would be wrong for an LBS renderer by the
  skinning difference above; any renderer integration (Part VI) must use the same skinning the corrections were
  computed for.
- Candy-wrapper and bulging artefacts of DQS at the elbow and wrist are not part of C10 and were not measured.

## Consequences

- Correctives and their fingerprints record the skinning mode and version (`SKINNING_VERSION`); changing it
  invalidates every stored result.
- The owner's decision on production skinning (Part I ADR-004 point 2) is still open; this ADR does not make it, and
  no approval for a production change was requested or given in Part III. The recommendation is DQS as the corrective
  base, with any renderer that draws corrected positions using the same skinning.
