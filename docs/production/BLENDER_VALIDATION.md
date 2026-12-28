# Blender-dependent validation at head (C10 and the gated tests)

Stage III Part VI (global stage 4), package X4. Every test, harness and measure that needs Blender runs on the pinned
Blender 5.0.1 (`config/blender.json`, roles `production` and `generation`) against artefacts made **in the same run at
the same commit**: the bodies, dressed characters, dressed exports and rig exports are generated first, then the gated
tests and measures read them. Nothing older is reused, so a result says something about the checked-out code, not about
a body or a run directory from an earlier container.

The runner is `scripts/blender-validation.mjs`; the list of what it validates is data in
`scripts/lib/blender-validation.mjs`; its pure rules (classification, exit code, the C10 rows, the list naming only
tracked files) are tested in `tests/blender-validation.test.ts` without Blender.

What the two renderers draw on the same Blender 5.0.1, what they cost and how they compare is the renderer record,
[RENDERERS.md](RENDERERS.md) (X14); this page is about the tests and measures that need Blender.

## Inventory: what needs Blender

| Step | What | Blender | Needs |
| --- | --- | --- | --- |
| V2 `env` | Blender per role equals the pin; MakeHuman assets; `fae hardware` | runs (version probe) | Blender 5.0.1, MakeHuman assets |
| artefacts | `generate` the 16 bodies of the C10 regression; `dress` the e2e runs e2e-01-field, e2e-02, e2e-03; their dressed exports (`physics dressed`); the 16 rig exports (`deformation export`) | runs | V2 |
| V1 | the vitest files with Blender- or artefact-gated tests, 41 gated tests, **0 skipped** | runs or reads | the artefacts above |
| V3 | the 24 PoC adapter tests, `poc/character-visual/blender/tests.py`: `RESULT 24/24` (25 until the locomotion plan took over the seat and `test_seated_legs` went with `acting.seated_legs`) | runs | MakeHuman assets at the repository path |
| V4 | C10 with the default corrective stack on the 16 bodies: the TypeScript mirror (`deformation run --mode validation`) and the authoritative Blender measure (`deformation measure`) | runs | the rig exports |
| V5 | C10 in Blender of the stacks measured so far only in the mirror, on the three e2e bodies | runs | the rig exports |
| V6 | the Part V detail tools on the dressed e2e-03: `detail head-export`, `detail check`, `detail views` | runs | the dressed e2e-03 |

The twelve gated vitest files (step V1) and what each gated test needs:

| File | Gated tests | Blender | Needs |
| --- | --- | --- | --- |
| `tests/cycles-blender5.test.ts` | 4 | runs (production) | Blender; two tests also the MakeHuman assets |
| `tests/face-corrections-blender.test.ts` | 1 | runs (generation) | Blender |
| `tests/cycles-abort-blender.test.ts` | 1 | runs (production) | Blender, the MakeHuman assets, ffmpeg |
| `tests/character-production-blender.test.ts` | 2 | runs (generation) | Blender, the MakeHuman assets |
| `tests/character-sequence-blender.test.ts` | 2 | runs (production) | Blender; the heavy test also Chromium and the MakeHuman assets |
| `tests/appearance-delete-verts.test.ts` | 1 | runs (generation) | Blender, the MakeHuman assets with the shoes06 item |
| `tests/cycles-acting-blender.test.ts` | 1 | runs (production) | Blender, the MakeHuman assets |
| `tests/cycles-locomotion-blender.test.ts` | 17 | runs (production) | Blender, the MakeHuman assets |
| `tests/interaction.test.ts` | 1 | none | the MakeHuman skeleton |
| `tests/deformation-c10.test.ts` | 4 | reads | the rig exports of bench-01-athletic-tall and e2e-03-senior-petite |
| `tests/physics-garment-regressions.test.ts` | 6 | reads | the dressed exports of e2e-01-field, e2e-02, e2e-03 |
| `tests/gltf-import.test.ts` | 1 | reads | a dressed e2e-03 GLB under `output/_characters` |

The numbers are those of the files: `tests/blender-validation.test.ts` counts the gated tests in the code of each file and
fails when this table, the total above, `docs/TESTING.md` or `GATED_FILES` says another number.

`tests/gltf-import.test.ts` used to name one dressed directory by its hashes (an appearance made by an older generator
and appearance version), so it skipped on every checkout that had not kept that exact directory. It now finds the
dressed e2e-03 export by the pattern `output/_characters/e2e-03-senior-petite/*/appearance/*/dressed.glb`, names the
pattern in its title when nothing matches, and derives the hair material it checks from the appearance request
(`fae_<hair item>`) instead of a hard-coded hair item. `tests/blender-validation.test.ts` fails if a gated test names
an `output/_characters` directory by hash again.

The four files from `tests/cycles-abort-blender.test.ts` to `tests/appearance-delete-verts.test.ts` joined the runner's
list (`GATED_FILES` in `scripts/lib/blender-validation.mjs`) on 2026-12-22; the runs below were made with the other six
files and their 12 gated tests. A test file that looks for a Blender must be in this list and in the `blender` gate of
`verify` step F7 (`GATES` in `scripts/lib/verify-steps.mjs`), which refuses a local pass when the code such a test
exercises changed and the test was skipped: `tests/blender-validation.test.ts` finds these files by their code, which
uses `findBlender` or a name a module of `tests/` makes of it, whatever their skip condition looks like, and fails when
one is missing from either. The one file that uses it and needs no Blender, `tests/character-e2e.test.ts`, is named
there with the reason.

## How to run

```bash
npx tsx scripts/blender-validation.mjs                 # everything: about 36 min on 4 vCPU (V3 alone 18 min; 25 min at load 7-10)
npx tsx scripts/blender-validation.mjs --only V4       # one step and what it needs (or item ids: V5.S4n1:e2e-01-standard)
npx tsx scripts/blender-validation.mjs --write-c10     # also write this run's Blender rows to docs/deformation/benchmarks/c10.json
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
- What makes an item pass, beyond its command's exit code: a rig export passes only when its `EXPORT_OK` line shows
  the rebuilt geometry hash equal to the stored one and both C10 re-measures equal to `result.json` (the CLI exits 0
  either way); a V1 file fails also when vitest reports an error it blames on no gated file (an unhandled rejection, a
  missing errors report) or exits non-zero with no failed test; a V4 or V5 item fails when Blender's re-measure of the
  stored body differs from its `result.json`, and its row is then not written to `c10.json`.
- The only tracked file it may change is `docs/deformation/benchmarks/c10.json`, and only with `--write-c10`; the end
  guard compares `git status --porcelain=v1 -z` (one entry per path) with the start.

## The C10 rows in `docs/deformation/benchmarks/c10.json`

There is no `--write` on `deformation measure`: the CLI writes the measure to the run directory (`c10-blender.json`),
and the three existing Blender rows were put together from `measure` and `run` outside the CLI. The runner's `--write-c10` does that assembly: one row per measured body and stack, with the stack,
correctives and options, Blender version, generator, commit, run directory name and fingerprint, and per check the
limit, reference, before and after values and both verdicts, judged by `c10Checks` from
`src/engines/character/system/generation.ts`. A row replaces the earlier row of the same body and stack; every other
row stays, so a run with `--only` drops nothing it did not measure. The three historical rows (corrective stack 1.0.0,
no `stack` field) stay.

## The run at head (2026-12-18)

Run `20261218T145223Z-e47043d`: commit e47043d (the code it measured, `src/`, `config/` and `poc/`, is unchanged up
to the branch head; later X4 commits touch only the runner, its test and this document), clean working tree, `--write-c10`,
Blender 5.0.1 for both roles (`/opt/blender-5.0.1-linux-x64`), node v22.23.5, 4 vCPU, no GPU (`fae hardware`: device
auto → cpu). Through the heavy-lane lock; 14:52:23 to 15:28:12 UTC, 35.8 min; load average (1 min) 1.60 at the start
and 2.26 at the end, 1.5 to 5.8 at the ends of the items (other agents shared the machine). Result: **66 pass,
3 fail, 8 not-run, exit 1**. The three failures are one defect (below); the eight not-run items are the ones that need
a dressed character.

Verdict at head: the C10 Blender-dependent validation is **PARTIAL**. Everything that does not need a dressed character
ran in Blender at head; the three dressings, their dressed exports, the two dressed-character test files of V1 and V6
are BLOCKED at head by the defect below (their evidence comes from a separately labelled run). An item's `pass` says
that the step ran and its result is consistent (for V4 on the three e2e bodies: the documented result was reproduced);
it does not say that C10 passed. After correction 378 of the 384 C10 checks pass, so C10 itself stays FAIL on
e2e-03-senior-petite, bench-02-petite-slim, bench-05-muscular-female and bench-06-tall-lean-asymmetric (table below),
and the generator's own C10 verdict is unchanged.

| Step | Result at head | Time |
| --- | --- | --- |
| V2 `env` | pass: Blender 5.0.1 (production), 5.0.1 (generation); device auto → cpu | 1.3 s |
| artefacts: 16 bodies | pass, 16 of 16 (generator mh-skeletal@1.5.0, 15.9–16.9 s each) | 4.4 min |
| artefacts: 16 rig exports | pass, 16 of 16; each `EXPORT_OK` with the rebuilt geometry hash equal to the stored one and `c10_same=True c10_ref_same=True` | 2.8 min |
| artefacts: dress e2e-01-field, e2e-02, e2e-03 | **fail**, 3 of 3: the appearance stage stops (defect below) | 10 s |
| artefacts: the three dressed exports | not-run (their dressing failed) | - |
| V1 | 4 of 6 files pass with 0 skipped: `cycles-blender5` 4/4, `face-corrections-blender` 1/1, `interaction` 6/6, `deformation-c10` 3/3 (8 of the 12 gated tests); `physics-garment-regressions` and `gltf-import` not-run (no dressed character) | 134 s |
| V3 | pass: `RESULT 25/25` (with the worktree's assets link; `test_assets_match_manifest` verified 217 files) | 17.6 min |
| V4 | pass, 16 of 16 (table below) | 5.1 min |
| V5 | pass, 12 of 12 measured (table below) | 3.5 min |
| V6 | not-run, 3 of 3 (they need the dressed e2e-03) | - |

### Defect found: dressing fails in Blender at head

Every e2e dressing stops with `FAE_APPEARANCE_ERROR RuntimeError: …/shoes06.mhclo: delete_verts range 13662 - 13837
outside 0..13379` (shoes01 and shoes02 for the other two runs). Commit 894a9b9 ("Fix code scanning alerts 1-7",
2026-12-15) bounded `read_delete_verts` in `src/engines/character/generation/blender/appearance_gen.py` by the body's
vertex count (13 380), but an mhclo's `delete_verts` index the whole MakeHuman base mesh, helpers included (19 158
vertices in `base.obj`); the TypeScript validation (`src/pipeline/appearance.ts`) already uses the base-mesh count.
Seven of the cached clothing items reach past the body (female_casualsuit01, female_elegantsuit01, female_sportsuit01,
male_casualsuit02, shoes01, shoes02, shoes06), so no e2e character can be dressed. CI cannot see it: it has no
Blender. X4 may not change `src/engines/character/**`. The fix (bound `delete_verts` by the base mesh `B`, not by the
body) and its regression test were made outside this package and are not in its base; until they are integrated,
dressing fails in Blender at this package's head.

*Update (2026-12-20, WP11):* the fix is integrated: commit 7079ba7 bounds `delete_verts` by the base mesh, with its
regression test `tests/appearance-delete-verts.test.ts`. At the integration head `a776401` (after 7079ba7),
`blender-validation --only V1,V6` passed: 21 checks, 0 fail (56 not selected); the three e2e characters dress again
(the integration note of `a776401`, register row CF14 of
[../architecture/CROSS_STAGE_WEAKNESSES.md](../architecture/CROSS_STAGE_WEAKNESSES.md)). V3, V4 and V5 were not run
again after the fix (NOT TESTED there); the tables of this record are still those of the X4 runs.

**Run with the fix applied, uncommitted** (`20261218T144543Z-9c6fa14`, its report marks the tree dirty and names the
changed file; evidence for the items above, not a result at head; with `--reuse`: the e2e-03 body came from the
generator cache of an earlier run in this checkout with the same generator code, the other two bodies and the three
dressings were made in that run): the three e2e characters dress to the directory
names of the committed garment registry (e2e-01-field-4fa8046887c417e4, e2e-02-de77c96eab3e0e46,
e2e-03-3a6bf166d5005bfd; appearance checks 34/34, 33/48 and 20/26 pass), their dressed exports are written, and
`physics-garment-regressions` (17/17, its three gated re-runs equal to the committed fingerprints and state hashes)
and `gltf-import` (52/52, the dressed e2e-03 GLB found by the pattern) pass with 0 skipped. V6 on that e2e-03:

- `detail head-export`: written and parses (exporter 1.3.0).
- `detail check`: 49 PASS, 17 FAIL, 10 PARTIAL, 1 NOT TESTED, 1 SKIPPED: the FAIL and PARTIAL counts that
  `docs/character-detail/adr/ADR-031-face-eye-oral-checks-and-rig-contracts.md` records for e2e-03 (48 PASS there; one
  PASS more now), and every FAIL has a recorded cause in `docs/character-detail/CARRYOVER.md`: eyeball radius,
  aperture and eye width, lid clearance, lookUp and lookDown (lids not driven on vertical gaze), the jaw-chain hair
  weights (`rig.scope.jaw15/22/30`), closed-bite occlusion, the tongue in every state, and teeth against skin from jaw
  22° (PARTIAL at 15° and closed). The other PARTIALs: `eyes.lookLeft`, `eyes.lookRight`, `eyes.lid-visible`, and
  the rig scopes of jaw 8° and the four gaze directions.
- `detail views`, five Cycles pictures (32 samples, 512 × 512), opened and described by the agent (agent inspection,
  not the owner's visual acceptance): *face-key* and *face-34-key* a
  senior woman with short white hair (short02) and blue eyes, skin wrinkles readable, no garment or hair through the
  face, ear and hairline clean in three-quarter; *eyes-key* blue irises with lashes and white brows, the lids sit on
  the eyes, no red band at the inner corners; *mouth-jaw15* upper and lower teeth visible in an open mouth, the
  interior pink and closed off, no tongue seen (it sits inside the teeth, as the check says), irises paler under the
  flat light; *hair-back* a grey, dense cap of hair with a clean edge at the nape, no scalp showing through.

### C10 with the default stack (V4), 16 bodies

Default stack `tension-relax` 2.0.0 + `skin-contact` 2.0.0. "Blender" is the authoritative measure (`measure`, Blender
5.0.1 `body_gen.deformation` on the engine positions); "mirror" is the TypeScript mirror of the same run. In all 28
measured rows (V4 and V5) Blender re-measured the stored generated and reference bodies equal to `result.json`.

| Body | Blender before → after (of 24) | Mirror after | Failing after (Blender) |
| --- | --- | --- | --- |
| bench-01-athletic-tall | 22 → 24 | 24 | |
| bench-02-petite-slim | 20 → 22 | 22 | `P0.newIntersections` (368, reference 365), `walk.edgeMin` |
| bench-03-average-intermediate | 19 → 24 | 24 | |
| bench-04-heavy | 20 → 24 | 24 | |
| bench-05-muscular-female | 23 → 23 | 23 | `reach.foldedFaces` (1, reference 0) |
| bench-06-tall-lean-asymmetric | 21 → 22 | 22 | `P0.newIntersections`, `reach.foldedFaces` |
| bench-07-senior-small-head | 18 → 24 | 24 | |
| ctrl-face-broad-strong | 19 → 24 | 24 | |
| ctrl-face-long-narrow | 24 → 24 | 24 | |
| ctrl-hands-feet-large | 19 → 24 | 24 | |
| e2e-01-standard | 18 → 24 | 24 | |
| e2e-01-standard-field | 18 → 24 | 24 | |
| e2e-02-tall-heavy | 20 → 24 | 24 | |
| e2e-03-senior-petite | 18 → 23 | 24 | `P0.newIntersections` (666 → 560, reference 559) |
| testbed-operator-athletic | 23 → 24 | 24 | |
| testbed-security-heavy | 24 → 24 | 24 | |
| **total** | **326 → 378 of 384** | **379** | |

- The documented Blender result of the default stack on the three e2e bodies, **71 of 72 with the one failure e2e-03
  `P0` by one finger pair (560 against 559), is reproduced** at head.
- The mirror tallies equal the committed mirror benchmark (`docs/deformation/benchmarks/c10-part4.json`, 379 of 384,
  the same failing checks per body). Blender and the mirror agree on 15 of the 16 bodies; they differ only at e2e-03
  `P0`, the documented finger pair.
- The 13 bodies besides the three e2e ones had no committed Blender C10 row before this run (the mirror covered them).
- Since deformation engine 0.6.0 the default stack is another one: 381 of 384 in Blender on the sixteen bodies, 72 of 72 on
  the three e2e bodies (`docs/deformation/benchmarks/c10-part6.json`), and with the stack of engine 0.7.0 the same
  (`docs/deformation/benchmarks/c10-part6b.json`). V4 checks against that. The table above is the run with
  the stack of engine 0.5.0, which V5 measures as `0.5.0`.

### C10 in Blender of the stacks measured only in the mirror until now (V5), three e2e bodies

| Stack | e2e-01 | e2e-02 | e2e-03 | Of 72 | Mirror | Failing after (Blender) |
| --- | --- | --- | --- | --- | --- | --- |
| `tension-relax` 2.0.0 + `skin-contact` 3.0.0 | 18 | 24 | 18 | 60 | 60 | e2e-01: `sit.foldedFaces` and five `newIntersections`; e2e-03: six `newIntersections` |
| S4n1: `tension-relax` 3.0.0 + `skin-contact` 4.1.0 | 24 | 24 | 23 | 71 | 72 | e2e-03 `P0.newIntersections` (560 / 559) |
| S4n2: the same, `normalSweeps` 2 | 24 | 24 | 23 | 71 | 72 | e2e-03 `P0.newIntersections` (560 / 559) |
| `tension-relax` 2.0.0 + `skin-contact` 2.1.0 | 24 | 24 | 23 | 71 | 72 | e2e-03 `P0.newIntersections` (560 / 559) |

The three experimental and opt-in stacks score in Blender what the default scores (71 of 72, the same finger pair);
`skin-contact` 3.0.0 confirms in Blender what the mirror said (it corrects much less, `docs/deformation/TEMPORAL.md`
§9.2). Nothing here changes a default or a threshold.

## Honest limits

- **No GPU.** This machine has none (`fae hardware`: device auto → cpu); every Blender step ran on the CPU. GPU
  Cycles is not validated here.
- **MPFB.** The MPFB comparison provider is outside production and is not part of this validation.
- **CI has no Blender.** GitHub Actions installs no Blender and no MakeHuman assets: there the gated tests are
  SKIPPED, by name, and the verify gate reports them as skipped with what they need (`scripts/lib/verify-steps.mjs`).
  This runner is the only place they run; a green CI run says nothing about them.
- **Artefacts do not persist.** Bodies, dressed characters and rig exports live in git-ignored `output/` and are lost
  with the container; the committed evidence is `c10.json` and this document. Re-running the command reproduces them.
- **One machine, one run.** Timings depend on the load of the shared machine (recorded with every item's log). The
  measures repeated what was stored: every rebuilt rig had the stored geometry hash, every Blender re-measure equalled
  `result.json`, and the mirror tallies equal the committed benchmark; a second run was not made.
- **Dressed characters at head.** Until the appearance-stage defect above is fixed, V1's two dressed-character files
  and V6 cannot run at head; their results here come from a run with the fix applied and are marked as such. (The fix
  is integrated since, commit 7079ba7; V1 and V6 passed at `a776401`, see the update above.)
