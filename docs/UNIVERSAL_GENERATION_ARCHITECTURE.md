# Universal generation architecture

Internal Stage 2 Part III (global stage 3). FAE generates many kinds of things from a specification: bodies,
garments, grips, lights, sets, sounds, stories. This document describes the part of the architecture they share, what
each domain has today, and what is only planned.

Code: `src/core/generation/` (`artifact.ts`, `graph.ts`, `domains.ts`), `src/engines/character/system/artifacts.ts`
(character adapters), `src/engines/character/system/asset-registry.ts` (external assets). Tests:
`tests/universal-generation.test.ts`, `tests/character-artifacts.test.ts`, `tests/asset-registry.test.ts`.

Related: integrity rules in [GENERATION_INTEGRITY_ADAPTATION.md](GENERATION_INTEGRITY_ADAPTATION.md), stage ownership
in [CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md).

## What is implemented

| Piece | Status | Where |
|---|---|---|
| Artefact record (`ArtifactRecord`): key, generator, inputs, dependencies, fingerprint, provenance, physical values, gates, lifecycle | implemented, tested | `core/generation/artifact.ts` |
| Dependency-aware fingerprint | implemented, tested | `artifactFingerprint` |
| Dependency graph: order, staleness, regeneration plan, cycles, missing dependencies | implemented, tested | `core/generation/graph.ts` (`ArtifactGraph`) |
| Sourced physical values (`PhysicalValue`) and `artifactIssues` | implemented, tested | `artifact.ts`; used by skin optics and layer clearances |
| Domain audit as data, checked against the code | implemented, tested | `core/generation/domains.ts` |
| Character adapters: body, appearance and grip results as records | implemented, tested; body and appearance reports carry `artifact` | `character/system/artifacts.ts` |
| External asset registry (lifecycle, providers, invalidation) | implemented, tested | `character/system/asset-registry.ts` ([ASSET_ADAPTER_ARCHITECTURE.md](character-system/ASSET_ADAPTER_ARCHITECTURE.md)) |
| A persistent graph across runs, or a scheduler that regenerates from a plan | **not implemented** | each runner still uses its own request-hash cache |
| Records for non-character domains | **not implemented** | they keep their own versions and caches (table below) |

`src/core` imports nothing outside core (tested); engines depend on core, never the reverse.

## Artefact record

```
key           domain/id@version            character-body/bench-03-average-intermediate@3a89e1a751e1f257
generator     id + version                 mh-skeletal 1.3.0
inputs        named fingerprints           request, geometry (a garment: request + each item's geometry hash)
dependencies  keys of upstream artefacts   a dressed body → its body; a grip → the body whose hand it uses
fingerprint   hash(generator, inputs, dependencies' fingerprints)
provenance    generated | imported | authored, and the assets used with their licences
values        PhysicalValue[]              each with unit, source and basis
gates         GateRecord[]                 pass | fail | warn | not-run | awaiting-review
lifecycle     one of the 13 states below
detail        domain data; shared code never reads it
```

Real example (bench-03, 2026-12-07):

- **Body record:** gates C1 40/40 pass, C4 13/13 pass, C10 20/24 fail (the known contact failures).
- **Dressed-body record:** depends on that body. Gate 24/37 fail. Its physical values list six estimates: four
  layer clearances, the skin's subsurface weight and roughness. The scattering radii and IOR are literature values.

## Lifecycle (13 steps)

| # | State | Meaning | Who moves it |
|---|---|---|---|
| 1 | requested | something asks for it (a spec, a shot) | spec |
| 2 | specified | the request is resolved into a complete specification | resolver (`bodyRequest`, `appearanceRequest`) |
| 3 | validated | schema and domain rules pass, or it is refused with a reason | validator |
| 4 | resolved | dependencies exist and are current | graph |
| 5 | generated | the generator ran | runner |
| 6 | measured | what was made is measured, not what was asked | generator (measurements in the result) |
| 7 | checked | integrity gates ran on the measurements | judge (`c1Checks`, `appearanceChecks`, grasp verdict) |
| 8 | registered | recorded with fingerprints and provenance | adapter |
| 9 | reviewed | a person looked at the evidence | owner |
| 10 | approved | a person accepted it for a purpose | owner |
| 11 | in-use | a production uses it | production |
| 12 | stale | something upstream changed; regenerate before further use | graph (`markStale`) |
| 13 | retired | superseded, kept for history | owner |

What is enforced in code:

- `artifactIssues` refuses an `approved` or `in-use` record that fails a gate, and an `approved` record with a gate
  awaiting review.
- `markStale` and `refresh` move records between `stale` and `registered`.
- The character adapters produce `registered` records.

Steps 9–11 are recorded by people: no code approves anything. In particular C11 and C15 stay awaiting the owner.

## Dependency-aware fingerprints and partial regeneration

A record's fingerprint hashes its generator, its inputs and the fingerprints of its dependencies. Changing a body
therefore changes the fingerprint its dressed body and grips should have. `ArtifactGraph.stale()` lists exactly
those, and `regenerationPlan(changed)` returns them dependencies first, with everything else marked as reused.
Tested on synthetic graphs (body ← garment ← appearance, body + object ← grip, independent lighting) and with the
character adapters (`tests/character-artifacts.test.ts`):

- a new body geometry makes its appearance and grip stale;
- a changed garment geometry makes only the appearance stale.

## Domain audit (A–D)

A = implemented and verified; B = partly implemented; C = planned (design or contract, no generator); D = blocked.
The data is `DOMAIN_AUDIT`. A test checks that every path it cites exists and that no C/D domain claims a
generator. The next stage is the global stage of [GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md) that owns the domain's next
step. `DOMAIN_AUDIT` (`next`) gives the same global number, and a test checks that this table matches it. Until
2026-12-20 both used the older numbering of [CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md),
one lower (2 there is global stage 3).

| Domain | Class | Has | Missing | Next global stage | Shared record |
|---|---|---|---|---|---|
| character-body | A | generated bodies, measured, C1/C4/C10, reproducible by hash | soft tissue, a second topology, posture | 3 | yes |
| character-appearance | B | CC0 garments, hair, skin fitted by the experimental stage, measured | production use, cloth simulation, approved looks | 3 | yes |
| garment | B | legacy outfit blocks, sealed suit, MakeHuman garments | FAE-designed garments, tailoring parameters, simulation | 3 | no |
| hair | B | MakeHuman card hair fitted to the head | strands, grooming, dynamics | 3 | no |
| prop | B | prop library with grip sites; interaction objects | generated prop geometry | 5 | no |
| grip | B | static grasp per hand and object, measured, registry | drawing solved grasps in the renderers, reach IK | 4 | yes (adapter) |
| material | A | PBR presets shared by both renderers | character look presets (owner review) | 3 | no |
| geometry | B | procedural set modules and floors | a generator with measured output and gates | 5 | no |
| environment | B | six authored environments, exported to Cycles | layout-as-data, generated environments | 5 | no |
| location | C | story worlds name locations | location generation, continuity | 5 | no |
| lighting | A | unified lighting model, rigs, falloff contract | lighting generated from a location | 5 | no |
| camera | A | camera and lens profiles, framing rules | camera from blocking | 7 | no |
| animation | B | procedural locomotion, poses, foot contact, tablet grip | motion for generated bodies, grasp approach and release | 4 | no |
| physics | C | masses with sources, grasp load limits (estimates) | any simulation | 4 | no |
| audio | A | procedural ambience, SFX, music, mix with loudness QC | sound from scene physics | 6 | no |
| effect | B | atmosphere profiles | particles, destruction, fluids | 6 | no |
| story | A | structures, worlds, composition, critique, validation | story driving generated characters | 7 | no |
| post | A | grade, composition, subtitles, delivery, shot QC | post driven by generated metadata | 8 | no |

"Class A" means the domain's current scope works and is verified. It does not mean the domain is generated in the
sense of this document. Lighting and camera, for example, are authored profiles.

## Domain interface

A domain joins the shared architecture by providing:

1. a **request resolver** (spec → complete, hashable request), with validation that refuses rather than guesses;
2. a **generator** with a version, run through a runner that caches by request hash;
3. **measurements** of the output and **gates** on them (thresholds in one place, never lowered to pass);
4. an **adapter** to `ArtifactRecord` that names its dependencies and its physical values with sources.

The character domains have all four. Every other domain has 1–3 in its own form and no adapter. Adding one is
listed per stage in [CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md).
