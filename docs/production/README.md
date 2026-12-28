# Production integration (Stage III Part VI)

Stage III Part VI (global stage 4) joins the engines into one production run, from the spec to a film the person it
is for can retrieve and play: stage modules, a run lifecycle with completion evidence, jobs on a scheduler, kept frames,
a preflight, encode presets and video validation, an output catalogue of immutable versions, resources and cleanup,
quality modes with recorded downgrades, delivery transports, and the character, scene, continuity and visual QC
records of the X packages. How the modules fit together is in [../ARCHITECTURE.md](../ARCHITECTURE.md) (the
`src/pipeline` section); the architecture of FAE across all stages is in
[../architecture/FAE_ARCHITECTURE.md](../architecture/FAE_ARCHITECTURE.md).

## Decision records

ADR-035 to ADR-050, all **Accepted (draft)**: [adr/README.md](adr/README.md). ADR-034 (the Jolt Physics adoption) is a
Part VI record of the physics engine and lives with its records
([../physics/adr/ADR-034-jolt-adoption.md](../physics/adr/ADR-034-jolt-adoption.md)).

## Documents

| Document | What it is for | Package |
|---|---|---|
| [CHARACTER_PIPELINE.md](CHARACTER_PIPELINE.md) | the character production contract and the unified character preparation; visibility and level of detail | X2 (ADR-045), X13, X17 |
| [SCENES_AND_SHOTS.md](SCENES_AND_SHOTS.md) | the production plan: scenes derived from the shots, shots explicit | X5 (ADR-047) |
| [CONTINUITY.md](CONTINUITY.md) | continuity across shots: invariants that fail loudly and changes listed with both values | X12 |
| [VISUAL_QC.md](VISUAL_QC.md) | visual QC coverage of the brief's failure list, camera continuity, transparency, the visual evidence register | X6 |
| [RENDERERS.md](RENDERERS.md) | the renderer record: Three.js and Cycles on Blender 5.0.1, what each is for, what must match, cost | X14 |
| [RENDERER_COMPARISON.md](RENDERER_COMPARISON.md) | the renderer comparison suite over the existing comparison tools | X3 |
| [BLENDER_VALIDATION.md](BLENDER_VALIDATION.md) | Blender-dependent validation at the head: C10 and the gated tests | X4 |
| [CHARACTER_CARRYOVER.md](CHARACTER_CARRYOVER.md) | the Part V carryover items measured again at the Part VI head, and whether a production reaches them | X10 |
| [SCENARIO_H.md](SCENARIO_H.md) | scenario H: a film retrieved and played by the person it is delivered to | WP10 (ADR-041) |
| [SCENARIOS.md](SCENARIOS.md) | scenarios A–F: the evidence runs R0–R4 on scratch copies of seven testbeds, verdicts, numbers, what the sheets show, limits and handovers | X19 |
| [evidence/part6-visual-evidence.json](evidence/part6-visual-evidence.json) | the visual evidence register: each committed sheet of Part VI with its kind, finding and verdict (agent inspection, never the owner's acceptance) | X6 (format), X19 |

The scenario evidence of Part VI is in [SCENARIOS.md](SCENARIOS.md) (scenarios A–F, package X19) and
[SCENARIO_H.md](SCENARIO_H.md) (scenario H); the evidence of each package is also in its own record above and in its
decision record.

Images in this folder are small committed JPEGs, each shown by the document that explains it: the sheets under
`renderers/` by [RENDERERS.md](RENDERERS.md), the sheets under `scenarios/` by [SCENARIOS.md](SCENARIOS.md), and
[character-hood-sequence.jpg](character-hood-sequence.jpg) by [CHARACTER_CARRYOVER.md](CHARACTER_CARRYOVER.md). Every one
of them is registered in [evidence/part6-visual-evidence.json](evidence/part6-visual-evidence.json).

## Open owner decisions

Three decisions of Part VI belong to the owner. P6-O1 and P6-O3 are **open (owner)**; until each is taken, the code
keeps the behaviour named here, and nothing records them as answered. P6-O2 was taken on 2026-12-22 as recommended, by
the working session under the owner's instruction of that day, not by the owner itself. Each is recorded with the
question, the plan's recommendation (which is not a decision) and what waits on it in
[../engine-evaluation/PART6_DECISIONS.md](../engine-evaluation/PART6_DECISIONS.md), with the security owner actions O5
and O8 (films in public CI artifacts).

| id | question | plan's recommendation | until it is decided, or the decision |
|---|---|---|---|
| P6-O1 | GPL encoders used as separate executables, and HEVC | confirm the policy; keep HEVC opt-in after it | `hevc@1.0.0` is refused (`encodePreset` throws; ADR-039, ADR-042); libx264 stays the H.264 encoder, run as a separate ffmpeg process |
| P6-O2 | derived files, `fae_*` tags and a committed catalogue for the protected productions (ARCHIVE 001–003) | derived files yes, outside git; tags no, a sidecar only; a committed catalogue once a final is approved | decided 2026-12-22 as recommended ([PART6_DECISIONS.md](../engine-evaluation/PART6_DECISIONS.md)): their versions stay in the untracked `output/<id>/catalogue.local.json`; an approved final is also written to `projects/<id>/catalogue.json` (ADR-040) |
| P6-O3 | the default frame retention at final quality | `until-shot-verified` | `frames.retain` is `until-shot-verified` in `config/render.json`, and since 2026-12-21 `frames.persist` is `png` for every tier, final included (the WP11 activation), so a final shot's frames are kept while it renders and released once its encode is verified (ADR-037, ADR-043) |

## Related records

- [../architecture/CROSS_STAGE_WEAKNESSES.md](../architecture/CROSS_STAGE_WEAKNESSES.md): the weaknesses the Part VI
  packages fixed, deferred or carry, with their status.
- [../architecture/CROSS_STAGE_ACCEPTANCE.md](../architecture/CROSS_STAGE_ACCEPTANCE.md): the cross-stage acceptance
  record.
- [../physics/ROADMAP.md](../physics/ROADMAP.md): the plan of internal Stage III, Parts I–VI.
- [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md): the open limitations of the production pipeline.
