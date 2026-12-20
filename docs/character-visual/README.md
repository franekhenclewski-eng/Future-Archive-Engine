# Character visual work: documents 01–09

The character work of internal Stage 1 (global stages 1 and 2; written on 2026-12-04; document 09 extended until
2026-12-06): why the original characters read as mannequins, the technology evaluation, the Blender proof of concept,
the hybrid Cycles backend and the shared identity models. The universal character system of internal Stage 2
(global stage 3) ([../character-system/README.md](../character-system/README.md)) generalises the architecture of
document 04. Nothing here is moved or rewritten; each document keeps its own status line.

## History (01–05)

Records of the first proof-of-concept iteration. They describe the state at the time and are not updated.

| Document | Contents |
|---|---|
| [01-diagnosis.md](01-diagnosis.md) | why the characters of engine 2.1.0 read as mannequins, measured on three benchmark scenes |
| [02-technology-evaluation.md](02-technology-evaluation.md) | hardware report and the technology evaluation for characters (measured in the cloud container) |
| [03-poc-results.md](03-poc-results.md) | proof-of-concept results: comparison and motion sheets |
| [04-architecture-and-migration.md](04-architecture-and-migration.md) | the recommended architecture, character system and staged migration (state after iteration 1) |
| [05-acceptance-and-scoring.md](05-acceptance-and-scoring.md) | visual acceptance criteria and scoring (state after iteration 1) |

## Design records still cited (06–09)

These documents explain behaviour that code still has. Code comments and configuration cite 06, 07 and 09 as the
reference; 08 is cited by the global roadmap for the layout data in use. Read them as design records with their own
status lines, not as current specifications.

| Document | Contents | Cited by |
|---|---|---|
| [06-iteration-2.md](06-iteration-2.md) | second PoC iteration: hands, clothing, helmets, locomotion, interaction, render cost | `src/engines/cycles/blender/acting.py` (§6.6), `tests/encode.test.ts` (§6.10), `config/render-benchmarks.json` (§6.9) |
| [07-production-integration.md](07-production-integration.md) | the Cycles backend behind a feature flag, shared characters, the hybrid testbed | `src/engines/cycles/blender/render_contract.py`, `src/engines/character/runtime/skinned.ts` (§7.4.6), `config/render.json` |
| [08-reusable-environments.md](08-reusable-environments.md) | reusable modular environments: current state and proposal; the parts marked done (set versions, the lab-interior layout data) are in use, the rest is proposed | [../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md) (global stage 5) |
| [09-shared-identity-models.md](09-shared-identity-models.md) | shared identity models, cross-renderer parity, postures, set export audit | `src/engines/cycles/blender/secondary.py` (§9.9), `src/engines/qc/parity-verdict.ts`, `src/pipeline/staging.ts`, `config/parity-known.json`, `.claude/skills/character-animation/SKILL.md` |

The proof-of-concept scripts that produced these documents' frames are in `poc/character-visual/`, now a look-dev lab
with the Blender-side tests ([poc/README.md](../../poc/README.md)). The sheets in this
folder are small JPEGs shown by the documents above; full-resolution frames were written to `output/` and are not in
git.
