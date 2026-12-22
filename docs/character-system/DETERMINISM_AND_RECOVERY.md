# Determinism and recovery

Internal Stage 2 Part III (global stage 3). This document covers how a character result is reproduced, how a repeat is
checked, and what happens when a run is interrupted or a stage fails. It describes what exists; nothing here is planned
work.

## What makes a result reproducible

| Input | Where it is fixed |
|---|---|
| the character | the spec file: `identity.version`, `generation.seed` and `generation.generator`. The seed fills in everything the spec leaves open, in TypeScript, before Blender runs |
| the body | the body request (`cs.bodyRequest`): every resolved number the provider receives. Its `requestHash` names the output directory `output/_characters/<id>/<requestHash>/` |
| the provider | `BODY_PROVIDERS` id and version (`mh-skeletal@1.5.0`, which must equal `GENERATOR_VERSION` in `body_gen.py`); the MakeHuman assets are pinned by `scripts/fetch-makehuman.sh` |
| Blender | the role pin in `config/blender.json` (generation: 5.0.1). Another Blender is never used silently; an explicit `FAE_BLENDER` that is missing or unusable is an error (since Part III) |
| the appearance | the appearance request: item ids, layers, skin, eyes, and the body's geometry hash. A new body is a new appearance |
| a grip | the object's version and fingerprint, and the hand fingerprints measured on the body |
| the benchmark | fixed cameras, lights and sample counts in `visual_benchmark.py` (benchmark `1.0.0`); Cycles seed 0 with denoising |

## What a repeat must give

| Repeat | Required | Evidence |
|---|---|---|
| body, built again from scratch | identical geometry hash and head-proxy hash (`generationDrift`) | `character generate --repeat`: identical for all 11 Part II bodies ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)) |
| appearance, built again | identical per-item geometry hashes | bench-03 `e2e-layered`, two runs ([ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)) |
| a variant's body | identical to its base's body when only variant layers changed | step 9 of the end-to-end run ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md)) |
| benchmark renders | each shot within `REGRESSION_TOLERANCE` of the earlier run | quick benchmark of bench-03 run twice: 15 of 15 unchanged ([VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md)) |
| grips | the same solution for the same object and hand fingerprints | pure TypeScript; `tests/grasp.test.ts` |

Geometry is compared by hash, so "identical" means bit-identical vertex positions after rounding in the generator. The
renders are compared by statistics, because Cycles output is only reproducible within noise across processes.

Reproducibility is measured on one machine (4 vCPU, Blender 5.0.1 CPU Cycles). Across machines it is not measured.

## Caching

A stage reuses its earlier result only when every input that could change it is unchanged:

- **Body:** same request hash, provider version, Blender version, and the views it needs; the same generator sources
  (`source.key`) and the same MakeHuman files and add-on version (`assets.key`)
  ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md), "Versions"). A production uses a body by this rule
  too, and what it makes from a body (identity models, scene builds, shots) carries both keys
  ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)).
- **Appearance:** same request hash (which covers the body geometry), appearance version and Blender version; the same
  generator sources (`source.key`) and asset files (`assets.key`) ([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)).
- **Benchmark:** never cached; each run renders again.

`--force` rebuilds. A cached result is reported as cached in every report (`cached: true`).

## Recovery

- **The container is lost.** `output/` does not survive it. Running the same command again rebuilds everything from
  the spec. Results are deterministic, so the rebuild has the same hashes. The committed evidence (contact sheets in
  `docs/`, numbers in the docs) is what survives.
- **A run is interrupted.** A stage writes the keys of its result only when it has finished; a result without them, whole
  or cut short, is not reused. Running the command again redoes that stage and reuses the finished ones.
- **Two runs need the same body or appearance.** One builds it while it holds the directory's lock; the other waits and
  then uses what it left. The lock of a run that was killed is taken over by the next one. An identity model has no
  lock: two runs that need the same one may both build it, each in its own directory, and the one finished first stays.
- **A stage fails.** The end-to-end run records the failure in that step and goes on with the steps that do not
  depend on it, so one report shows every problem. A stage whose input is missing fails with the reason.
- **A change has to be undone.** `character.ts history --record` keeps each version of a spec. `character.ts
  rollback` writes a recorded version back exactly, and refuses if the history was edited
  ([CHARACTER_IDENTITY_VARIANTS.md](CHARACTER_IDENTITY_VARIANTS.md)).
- **An accepted reference.** The benchmark refuses to write into the reference run it compares with. Nothing
  overwrites an approval: `approvalStatus` compares the stored fingerprint with the current one.

## Controlled failures

`character.ts e2e-failures <spec>` runs each failure and checks the message names the cause. Each one stops before any
Blender work:

| Case | Error |
|---|---|
| invalid spec (stature 2.4 m) | `body.height: Too big: expected number to be <=2.1` |
| invalid spec (no seed) | `generation.seed: Invalid input: expected number, received undefined` |
| unavailable provider | `unknown body provider unreal-metahuman` |
| missing dependency: Blender | `no Blender 5.0.1 for role generation (scripts/setup-blender.sh): /nonexistent/blender (FAE_BLENDER): does not exist` |
| missing dependency: garment assets | `clothes/male_casualsuit02/male_casualsuit02.mhclo: male_casualsuit02: missing (scripts/fetch-makehuman.sh --appearance)` |
| incompatible assets: two pairs of shoes | `appearance probe: more than one pair of shoes` |
| incompatible assets: two garments on one layer | `appearance probe: two garments on layer mid: male_casualsuit02, female_casualsuit01` |
| an asset outside the catalogue | `appearance probe: unknown item downloaded_jacket` |
| an object the hand cannot hold | `infeasible: R: wrap over 60 mm is 0.46 hand lengths, outside 0.1–0.4; …` |

Tested in `tests/character-e2e.test.ts`. There, the missing-Blender case found a fault: an explicit `FAE_BLENDER` that
did not exist was skipped, and the pinned Blender was used without a word. It now fails with the reason, and the test
covers it.

**Not reproduced here:** a corrupted asset file (wrong content under the right name). Asset validation checks paths,
presence and licences, and records the SHA-256 of each file it reads. It does not compare the hashes with a pinned
list, so a changed file shows up as a new hash in the provenance record and as another `assets.key`: what was built from
the file before is built again, not refused.
