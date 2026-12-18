# Blender-dependent validation at head (C10 and the gated tests)

Stage III Part VI, package X4. Every test, harness and measure that needs Blender runs on the pinned Blender 5.0.1
(`config/blender.json`, roles `production` and `generation`) against artefacts made **in the same run at the same
commit**: the bodies, dressed characters, dressed exports and rig exports are generated first, then the gated tests and
measures read them. Nothing older is reused, so a result says something about the checked-out code, not about a body
or a run directory from an earlier container.

The runner is `scripts/blender-validation.mjs`; the list of what it validates is data in
`scripts/lib/blender-validation.mjs`; its pure rules (classification, exit code, the C10 rows, the list naming only
tracked files) are tested in `tests/blender-validation.test.ts` without Blender.

## Inventory: what needs Blender

| Step | What | Blender | Needs |
| --- | --- | --- | --- |
| V2 `env` | Blender per role equals the pin; MakeHuman assets; `fae hardware` | runs (version probe) | Blender 5.0.1, MakeHuman assets |
| artefacts | `generate` the 16 bodies of the C10 regression; `dress` the e2e runs e2e-01-field, e2e-02, e2e-03; their dressed exports (`physics dressed`); the 16 rig exports (`deformation export`) | runs | V2 |
| V1 | the vitest files with Blender- or artefact-gated tests, 12 gated tests, **0 skipped** | runs or reads | the artefacts above |
| V3 | the 25 PoC adapter tests, `poc/character-visual/blender/tests.py`: `RESULT 25/25` | runs | MakeHuman assets at the repository path |
| V4 | C10 with the default corrective stack on the 16 bodies: the TypeScript mirror (`deformation run --mode validation`) and the authoritative Blender measure (`deformation measure`) | runs | the rig exports |
| V5 | C10 in Blender of the stacks measured so far only in the mirror, on the three e2e bodies | runs | the rig exports |
| V6 | the Part V detail tools on the dressed e2e-03: `detail head-export`, `detail check`, `detail views` | runs | the dressed e2e-03 |

The six gated vitest files (step V1) and what each gated test needs:

| File | Gated tests | Blender | Needs |
| --- | --- | --- | --- |
| `tests/cycles-blender5.test.ts` | 3 | runs (production) | Blender; two tests also the MakeHuman assets |
| `tests/face-corrections-blender.test.ts` | 1 | runs (generation) | Blender |
| `tests/interaction.test.ts` | 1 | none | the MakeHuman skeleton |
| `tests/deformation-c10.test.ts` | 3 | reads | the rig export of bench-01-athletic-tall |
| `tests/physics-garment-regressions.test.ts` | 3 | reads | the dressed exports of e2e-01-field, e2e-02, e2e-03 |
| `tests/gltf-import.test.ts` | 1 | reads | a dressed e2e-03 GLB under `output/_characters` |

`tests/gltf-import.test.ts` used to name one dressed directory by its hashes (an appearance made by an older generator
and appearance version), so it skipped on every checkout that had not kept that exact directory. It now finds the
dressed e2e-03 export by the pattern `output/_characters/e2e-03-senior-petite/*/appearance/*/dressed.glb`, names the
pattern in its title when nothing matches, and derives the hair material it checks from the appearance request
(`fae_<hair item>`) instead of a hard-coded hair item. `tests/blender-validation.test.ts` fails if a gated test names
an `output/_characters` directory by hash again.

## How to run

```bash
npx tsx scripts/blender-validation.mjs                 # everything, about three hours on 4 vCPU
npx tsx scripts/blender-validation.mjs --only V4       # one step and what it needs (or item ids: V5.S4n1:e2e-01-standard)
npx tsx scripts/blender-validation.mjs --write-c10     # also append this run's Blender rows to docs/deformation/benchmarks/c10.json
npx tsx scripts/blender-validation.mjs --reuse         # reuse bodies and dressed characters this checkout already made
```

- Run it with `tsx`: it takes the production C10 rule (`c10Checks`), the e2e appearance rule and Blender discovery from
  the TypeScript sources, so the rows it writes are judged by the same code as production.
- One Blender process at a time; never a production, a render of a project, or anything on ARCHIVE 001–003. On a
  shared machine run it through the heavy-lane lock (`flock <heavy-lane.lock> npx tsx scripts/blender-validation.mjs`).
- MakeHuman assets: `FAE_MAKEHUMAN_DIR`, or `assets/cache/makehuman` (`scripts/fetch-makehuman.sh`). V3 additionally
  reads the asset manifest's repository paths, so in a git worktree without its own assets link the main checkout's
  cache first (`ln -s <main checkout>/assets/cache assets/cache`); without it V3 is `not-run` with that reason.
- Output: `output/_blender-validation/<run>/report.json` (schema `fae.blender-validation/1`), `report.txt` (the
  table), `logs/<item>.log` (every command with its exit, seconds and load average), the V6 pictures and the vitest
  JSON report. `output/` is git-ignored and does not survive a cloud container.
- Exit code: `0` every item passed; `1` an item failed; `2` an item did not run (not selected, its prerequisite
  failed, or a gated test was skipped). A skip is never a pass.
- The only tracked file it may change is `docs/deformation/benchmarks/c10.json`, and only with `--write-c10`; the end
  guard compares `git status --porcelain` with the start.

## The C10 rows in `docs/deformation/benchmarks/c10.json`

The brief asked for `deformation measure --write`. There is no `--write` on `measure`: the CLI writes the measure to
the run directory (`c10-blender.json`), and the three existing Blender rows were put together from `measure` and `run`
outside the CLI. The runner's `--write-c10` does that assembly: one row per measured body and stack, with the stack,
correctives and options, Blender version, generator, commit, run directory name and fingerprint, and per check the
limit, reference, before and after values and both verdicts, judged by `c10Checks` from
`src/engines/character/system/generation.ts`. The three earlier rows (corrective stack 1.0.0, no `stack` field) stay.

RESULTS_PLACEHOLDER

## Honest limits

- **No GPU.** This machine has none (`fae hardware`: device auto → cpu); every Blender step ran on the CPU. GPU
  Cycles is not validated here.
- **MPFB.** The MPFB comparison provider is outside production and is not part of this validation.
- **CI has no Blender.** GitHub Actions installs no Blender and no MakeHuman assets: there the gated tests are
  SKIPPED, by name, and the verify gate reports them as skipped with what they need (`scripts/lib/verify-steps.mjs`).
  This runner is the only place they run; a green CI run says nothing about them.
- **Artefacts do not persist.** Bodies, dressed characters and rig exports live in git-ignored `output/` and are lost
  with the container; the committed evidence is `c10.json` and this document. Re-running the command reproduces them.
- **One machine, one run.** Timings depend on the load of the shared machine (recorded with every item); the
  measures themselves are deterministic for a given commit and Blender version.
