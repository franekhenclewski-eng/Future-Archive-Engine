# Part II technology evaluation: body generation

Question: what generates a human body from a character spec, so that proportions are controlled, measured and
reproducible? It must run headless on a 4 vCPU container with no GPU, under licences FAE can verify.

## Candidates

| Candidate | What it is | Licence | Tried here | Verdict |
|---|---|---|---|---|
| **MakeHuman CC0 asset set** (base mesh, morph targets, default skeleton and weights) | data: one base mesh (body: 13,380 vertices, 13,378 quads), morph targets (68 pinned for generation), `default.mhskel`, `default_weights.mhw` | CC0-1.0 (released 2020; licence files committed with the pins, `scripts/fetch-makehuman.sh`) | yes: it is the generator's input | **adopted** as the asset layer |
| **FAE generator in Blender** (`mh-skeletal`, our code) | reads the CC0 data, applies macro and surface targets, proportions the skeleton, measures, exports | FAE code | yes: six benchmark bodies, three control bodies | **adopted** as the default provider |
| **MPFB 2** (MakeHuman plugin for Blender) | Blender extension with its own UI and Python API over the same assets | GPL-3.0-or-later code (assets CC0) | yes (2026-12-06, owner-approved): MPFB 2.0.18 behind the adapter, bench-03 | **comparison provider** (`--provider=mpfb`); fails C1 without per-segment control ([MPFB_ADAPTER.md](MPFB_ADAPTER.md)) |
| **MakeHuman 1.x application** | standalone Qt application with a scripting plug-in | AGPL-3.0 code (assets CC0) | no | **not adopted**: a desktop application, the AGPL obligations, no benefit over reading the same data |
| Hand-modelled base bodies | a fixed set of finished characters | — | no | rejected by the brief: bodies must be generated |
| Parametric statistical models (SMPL family, etc.) | learned body models | research/commercial licences | no | rejected: licence not compatible with the asset policy |

## Why our own generator over MPFB

- **Licence.** MPFB's code is GPL-3.0. Running it as a separate tool would be possible. Importing it into FAE's
  Blender scripts is a licence-sensitive dependency, and §15 of the brief requires approval for that. The assets we
  need are CC0 without it.
- **Control.** FAE needs measured, solved proportions: joint-centre lengths within 2 %, stature within 5 mm. MPFB
  applies targets and a skeleton, but does not solve segment lengths against a target and does not measure the
  result. That is the part we had to write anyway.
- **Determinism and versioning.** The generator is ~750 lines of Python we control. Its version is part of every artefact.
  A plug-in update cannot change a body.
- **Headless.** The generator needs only `bpy` and numpy, both bundled with Blender. MPFB also runs headless
  (`blender -b`, extension enabled from a pinned install), and is deterministic.
- **Measured (2026-12-06).** On bench-03, MPFB missed C1 by 4.6 % at the shoulders, 3.0 % at the hips and 6.3 % in
  the foot, because it has no per-segment control. Its own weights fold more faces but cut through the body less in
  walk and sit ([MPFB_ADAPTER.md](MPFB_ADAPTER.md)). The decision stands: `mh-skeletal` for production, MPFB for
  comparison.

## The adapter

Providers are adapters (`BODY_PROVIDERS` in `src/engines/character/system/generation.ts`). Each declares:
- its id and version;
- the Blender role it runs under;
- its script;
- its capabilities (`macro`, `skeleton`, `shape`, `face`, `hands`, `asymmetry`);
- its licence.

A request that needs a capability the provider lacks is refused. An MPFB adapter would be a second entry that turns
the same `BodyRequest` into MPFB calls and returns the same result document. C1/C4 judging and the fingerprints are
provider-independent. It was written after the owner approved the dependency on 2026-12-06
(`src/engines/character/generation/blender/mpfb_gen.py`, adapter 1.0.0). MPFB is installed outside the repository by
`scripts/setup-mpfb.sh` (pinned SHA-256) and is never imported unless `--provider=mpfb` is given.

## Blender version

The generator runs under the `generation` role, Blender 5.0.1 ([../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)).
It uses no 5.0-only API. Since 2026-12-06 production rendering also uses 5.0.1; 4.5.17 stays installed for
comparison.

## Cost (measured, 4 vCPU, CPU only)

| Stage | Time per body |
|---|---|
| shape (targets on the base mesh, lip resolver) | 0.5–1.2 s |
| skeletal solve (6 builds) | 2–3 s |
| measurement + integrity + C10 poses (incl. a reference build) | 14–16 s |
| GLB export | 0.3 s |
| six Cycles views (24 samples) | 20–26 s |
| **total** | 38–44 s (generator 1.2.0) |

Peak RSS is ~1,000 MB per Blender process with views. Generator 1.1.1 took 23–26 s (5 s of measurement, no C10). Per-body figures: [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).
