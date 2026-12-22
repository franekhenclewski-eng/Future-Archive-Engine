# Architecture reviews (internal Stage 1, internal Stage 2, Stage III) and the cross-stage weakness register

Stage III Part VI (global stage 4), brief §17.1 and §17.2: each stage of FAE reviewed on its own, the weaknesses of the
whole system found, classified and tracked. Written at the integration head `a776401` (2026-12-18); every number below
was measured there with the commands at the end of this page.

| Document | What it is for |
|---|---|
| [STAGE_I_REVIEW.md](STAGE_I_REVIEW.md) | Internal Stage 1: the foundation (runtime, story, audio, editing, QC, the production run, look library, Cycles backend) |
| [STAGE_II_REVIEW.md](STAGE_II_REVIEW.md) | Internal Stage 2: the universal character system (specification, generation, appearance, artefact record) |
| [STAGE_III_REVIEW.md](STAGE_III_REVIEW.md) | Stage III Parts I–VI: physics, deformation, motion, character detail (validation only) and the Part VI production modules |
| [CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md) | the register: weaknesses W1–W33 with class, severity, evidence, decision, fix and test; the fifteen classes of §17.2 mapped to rows; deferred items DF1–DF10; open findings handed over by the Part VI packages |
| [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md) | brief §17.6: the unified overview of the three stages as one system, in the brief's twelve sections, with the generated map's diagram |
| [architecture-map.json](architecture-map.json) | the generated map: units of `src` and their stages, imports between them, engines and their activation, what a production loads, the browser bundle, the data formats. Regenerate with `npx tsx src/cli/architecture-map.ts --write`; `tests/architecture-map.test.ts` fails when it is out of date |
| [data-formats.json](data-formats.json) | the data-format registry: every `fae.<area>[.<name>]/<n>` id with its owner, writers and readers, and the other version conventions; held to the code by `tests/data-formats.test.ts` |
| [CROSS_STAGE_ACCEPTANCE.md](CROSS_STAGE_ACCEPTANCE.md) | brief §17.7: one row per criterion of A–E with its evidence (E1–E8), command, head, output and verdict |

## How this folder relates to the other architecture documents

- [../ARCHITECTURE.md](../ARCHITECTURE.md) is the **module reference**: layout, engines, data flow, determinism, caching.
  It describes what the code is. This folder judges it, stage by stage, and keeps the list of what is wrong with it.
  Where the two disagree, the reviews cite the line of `docs/ARCHITECTURE.md` that is stale (register row W30); the
  module reference itself is changed only by the documentation package of Part VI.
- [../engine-evaluation/ARCHITECTURE_AUDIT.md](../engine-evaluation/ARCHITECTURE_AUDIT.md) is the **Part 3 audit** of
  2026-12-06, measured on 29 k lines and 48 test files. It stays as history; [STAGE_I_REVIEW.md](STAGE_I_REVIEW.md)
  re-checks its seven findings at the head.
- The unified architecture overview of brief §17.6 ([FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), with its generated
  map) and the cross-stage acceptance record of §17.7 ([CROSS_STAGE_ACCEPTANCE.md](CROSS_STAGE_ACCEPTANCE.md)) are
  written last in Part VI (X20) and completed on the final repository state: each names the head it describes. Rows of
  the reviews that depended on Part VI packages were completed by X20 for X16, X17 and X18 at `7beda4a`; rows still
  marked "pending" name the package that completes them.

## Stages

The brief's "Stage I", "Stage II" and "Stage III" are the repository's internal stages
([../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md), "Mapping: global stages and internal work"). This folder writes them
internal Stage 1 (global stages 1 and 2), internal Stage 2 (global stage 3) and Stage III (global stage 4); its tables
write them I, II and III, as the brief does:

| Stage | Internal work | Code |
|---|---|---|
| I | releases v0.1–v0.3 and internal Stage 1 (look library, colour pipeline, quality tiers, shot QC, Cycles backend, hybrid architecture) | `src/core`, `src/lib/media`, `src/integrations/models`, `src/engines/render`, `src/engines/story`, `src/engines/audio`, `src/engines/editing`, `src/engines/qc`, `src/engines/cycles`, the runtime half of `src/engines/character` (`src/engines/character/runtime`, the rig, locomotion, foot contact), the production run in `src/pipeline` (internal Stage 1 part), `src/cli` |
| II | internal Stage 2 Parts I–V: the universal human character system | `src/engines/character/system`, `src/engines/character/generation`, `src/core/generation`, eleven harness modules in `src/pipeline` (STAGE_II_REVIEW.md lists them) |
| III | internal Stage III Parts I–VI | `src/engines/physics`, `src/engines/deformation`, `src/engines/motion`, `src/engines/character-detail` (validation only), and Part VI's production modules in `src/pipeline` and `src/lib/media` |

## Evidence labels

Every statement in the reviews carries one of three labels, the ones the engine evaluation already uses:

- **measured** — a command printed below (M1–M14) or in the row, run at `a776401`; the number is its output.
- **read** — a file and line (`src/<file>.ts`:12) read at `a776401`, or a committed record (a test, an ADR, a
  register) named by path.
- **judgement** — an assessment by the reviewer, said so. A judgement never stands in for a measurement.

Some rows rest on what a Part VI package found ("the X9 record", "the X4 review", "the integration note of
`a776401`"). Those package records and review notes are kept with the Part VI coordination, outside the repository,
until the stage report; in the repository each package is one merge commit whose message summarises its record. A row
that cites one says so, and it is never the only evidence of a FIXED row (each of those names its fix commit and test).

| Cited as | Merge commit on the integration branch |
|---|---|
| Q1 | `a0ac43b` |
| X1 | `a8f0e70` |
| X2 | `a66d7da` |
| X3 | `6b3552a` |
| X4 | `8c85a8c` |
| X7 | `b7bfbb7` |
| X8 | `6b1130f` |
| X9 | `bb5e975` |
| X10 | `85656bf` |
| X11 | `809c719` |
| the A1 integration | `809c719` (X1, Q1, X8, X5, X6, X11) |
| the A2 integration | `a66d7da`, review fix `ae673a2` (X9, X10, X4, X3, X7, X2) |
| X5 | `809c719` (in the A1 integration) |
| X12 | `ef43873` |
| X13 | `7c44451` |
| X15 | `3ab4cfd` |
| X16 | `c59ebb8` |
| X17 | `a9322ab` |
| X18 | `6194be8` |
| WP9 | `95670ca` |
| WP10 | `e6789af` |
| the Jolt evaluation | `c66c438` |
| the integration note of `a776401` | `a776401` (main merged after pull request 7; the note holds the full check and the `--only V1,V6` Blender validation run at that commit) |

Register rows use the six verdict words only where a test or a run is reported (PASS, PARTIAL, FAIL, NOT TESTED,
SKIPPED, BLOCKED); weakness rows have a status of their own (CROSS_STAGE_WEAKNESSES.md, "Status words"). Nothing in
this folder was rendered: no film, no Blender run and no ARCHIVE production was started for it.

## Measurement commands (M1–M14)

Run from the repository root of a checkout at `a776401` with `node_modules` installed. Outputs are quoted in the
reviews where they are used.

**M1 — size per area** (tracked TypeScript files and lines; Python files and lines; test files):

```sh
for d in src/core src/lib/media src/integrations/models src/engines/render src/engines/story src/engines/audio \
  src/engines/editing src/engines/qc src/engines/cycles src/engines/character src/engines/character/runtime \
  src/engines/character/system src/engines/physics src/engines/deformation src/engines/motion \
  src/engines/character-detail src/pipeline src/pipeline/stages src/cli; do
  echo "$d $(git ls-files "$d" | grep -c '\.ts$') $(git ls-files "$d" | grep '\.ts$' | xargs cat | wc -l)"
done
echo "src total $(git ls-files src | grep -c '\.ts$') $(git ls-files src | grep '\.ts$' | xargs cat | wc -l)"
for d in src/engines/cycles/blender src/engines/character/generation src/engines/character-detail \
  src/engines/deformation src/engines/motion src/engines/physics; do
  echo "py $d $(git ls-files "$d" | grep -c '\.py$') $(git ls-files "$d" | grep '\.py$' | xargs cat | wc -l)"
done
git ls-files 'tests/*.test.ts' | wc -l
```

Output at `a776401`: core 33 files / 5,053 lines; lib/media 7 / 1,981; integrations/models 4 / 453; render 40 / 9,017;
story 16 / 3,322; audio 15 / 2,349; editing 5 / 516; qc 15 / 4,308; cycles 11 / 1,272; character 54 / 13,052 (of
which runtime 15 / 3,921 and system 27 / 7,606); physics 40 / 9,097; deformation 27 / 7,916; motion 20 / 7,485;
character-detail 33 / 16,868; pipeline 56 / 16,805 (of which `stages/` 7 / 1,125); cli 45 / 8,525; all of `src` 421 /
108,019. Python: cycles 16 / 5,179; character generation 17 / 6,656; character-detail 3 / 1,229; deformation 1 / 202;
motion 1 / 189; physics 1 / 157 (39 files, 13,612 lines). 221 test files.

**M2 — import graph, production closure, tests per area.** The import pattern is the one of
`tests/architecture.test.ts`; the closure follows value imports (type-only imports are erased) from the production
entry points `src/cli/main.ts` and `src/cli/commands/*.ts`:

```sh
node --input-type=module <<'EOF'
import fs from 'node:fs';
import path from 'node:path';
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk('src').filter((f) => f.endsWith('.ts'));
const re = /(?:import|export)\s+(type\s+)?[^'"]*?from\s+(?:'|")(\.[^'"]+)(?:'|")|import\(\s*(?:'|")(\.[^'"]+)(?:'|")\s*\)|^\s*import\s+(?:'|")(\.[^'"]+)(?:'|")/gm;
const area = (f) => { const p = f.split('/'); return ['engines', 'integrations', 'lib'].includes(p[1]) ? p[1] + '/' + p[2] : p[1]; };
const g = Object.fromEntries(files.map((f) => [f, [...fs.readFileSync(f, 'utf8').matchAll(re)].map((m) => ({ to: path.join(path.dirname(f), (m[2] ?? m[3] ?? m[4]).replace(/\.js$/, '.ts')), type: Boolean(m[1]) }))]));
console.log('# import edges between areas: from -> to, value imports, type-only imports');
const edges = {};
for (const [f, es] of Object.entries(g)) for (const x of es) if (area(f) !== area(x.to)) (edges[area(f) + ' -> ' + area(x.to)] ??= [0, 0])[x.type ? 1 : 0]++;
for (const [k, [v, t]] of Object.entries(edges).sort()) console.log(k, v, t);
console.log('# production closure: value imports reached from src/cli/main.ts and src/cli/commands/*.ts');
const seen = new Set();
const queue = ['src/cli/main.ts', ...fs.readdirSync('src/cli/commands').map((f) => 'src/cli/commands/' + f)];
while (queue.length) { const f = queue.pop(); if (seen.has(f) || !g[f]) continue; seen.add(f); for (const x of g[f]) if (!x.type) queue.push(x.to); }
const by = {};
for (const f of seen) (by[area(f)] ??= []).push(f);
for (const [a, l] of Object.entries(by).sort()) console.log(a, l.length, a.startsWith('engines/') && l.length < 3 ? l.join(' ') : '');
console.log('pipeline modules not reached:', files.filter((f) => area(f) === 'pipeline' && !seen.has(f)).map((f) => path.basename(f)).sort().join(' '));
const sub = {};
for (const f of seen) if (f.startsWith('src/engines/character/')) { const p = f.split('/'); sub[p.length > 4 ? p[3] : '(engine root)'] = (sub[p.length > 4 ? p[3] : '(engine root)'] ?? 0) + 1; }
console.log('character engine files reached, by folder:', JSON.stringify(sub));
console.log('# test files by the source areas they import');
const t = {};
for (const f of fs.readdirSync('tests').filter((x) => x.endsWith('.test.ts'))) {
  const areas = new Set([...fs.readFileSync('tests/' + f, 'utf8').matchAll(/from\s+['"]\.\.\/(src\/[^'"]+)['"]/g)].map((m) => area(m[1])));
  for (const a of areas.size ? areas : ['(no src import)']) t[a] = (t[a] ?? 0) + 1;
}
for (const [a, n] of Object.entries(t).sort()) console.log(a, n);
EOF
```

Output at `a776401` (edges with fewer than three imports, value and type-only together, left out here; 45 of the 71
edge lines of the full output are listed):

- Edges (value / type-only): cli → core 107/1, cli → pipeline 82/1, cli → render 38/1, cli → lib/media 26/0, cli →
  cycles 16/0, cli → character 8/0, cli → qc 7/1, cli → story 7/0, cli → motion 4/0, cli → character-detail 4/0, cli →
  models 3/0; pipeline → core 96/43, pipeline → lib/media 25/2, pipeline → render 23/6, pipeline → character 19/1,
  pipeline → cycles 18/0, pipeline → qc 10/3, pipeline → story 7/0, pipeline → audio 3/1, pipeline → editing 3/1;
  render → core 51/16, render → character 4/3,
  render → lib/media 4/0; character → core 20/8, character → render 4/2; story → core 19/12, story → render 6/0, story
  → character 3/0; qc → core 12/9, qc → lib/media 6/0, qc → models 3/0; cycles → core 10/11, cycles → lib/media 6/0,
  cycles → render 3/2; audio → core 8/9, audio → lib/media 4/0; editing → core 3/5; physics → core 8/1; deformation →
  core 6/1; motion → core 5/1, motion → character 5/0; character-detail → core 10/1, character-detail → character
  4/0; lib/media → core 4/2; models → core 2/1.
- Production closure: cli 17 files, core 30, pipeline 43, lib/media 6, story 16, render 10, character 39 (engine root
  12, `system` 27, `runtime` 0), cycles 11, audio 14, editing 5, qc 15, models 4; physics, deformation, motion and
  character-detail 1 file each, their `manifest.ts`. Pipeline modules not reached: `appearance-compare`, `bench-meta`,
  `character-e2e`, `character-production`, `exchange`, `grasp-render`, `production-plan`, `reference-library`,
  `renderer-comparison`, `storyboard-test`, `visual-benchmark`, `visual-evidence`, `visual-quality`.
- Test files by the areas they import: core 105, pipeline 74, character 50, render 38, lib/media 30, qc 27, cycles 25,
  character-detail 22, story 18, deformation 15, motion 14, cli 13, physics 11, editing 9, audio 7, models 2; 14 import
  no source file (docs, CI, repository and script checks).

**M3 — engine surfaces** (exported names of each manifest's entry, counted by the TypeScript checker, and the
`export *` lines that let a surface grow without its entry file changing):

```sh
node --input-type=module <<'EOF'
import fs from 'node:fs';
import ts from 'typescript';
const manifests = [...fs.readdirSync('src/engines').map((e) => 'src/engines/' + e + '/manifest.ts'), 'src/integrations/models/manifest.ts'].filter((f) => fs.existsSync(f));
const entries = manifests.map((m) => /entry: '([^']+)'/.exec(fs.readFileSync(m, 'utf8'))[1]);
const program = ts.createProgram(entries, { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, noEmit: true, skipLibCheck: true });
const checker = program.getTypeChecker();
for (const e of entries) {
  const names = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(e))).length;
  const stars = fs.readFileSync(e, 'utf8').split('\n').filter((l) => l.startsWith('export *')).length;
  console.log(e, names, 'exported names,', stars, 'export-star lines');
}
EOF
```

Output at `a776401` (names / `export *` lines): audio 20/0, character 78/1 (the `characterSystem` namespace adds the
155 names of `src/engines/character/system/index.ts`), character-detail 714/21, cycles 45/0, deformation 229/0,
editing 13/0, motion 377/18, physics 306/2, qc 125/0, render 30/0, story 29/0, models 18/0.

**M4 — data-format ids** (`fae.<area>.<name>/<n>` strings; distinct ids in TypeScript, in Python, and those only
Python names):

```sh
git grep -ohE "fae\.[a-z0-9-]+(\.[a-z0-9-]+)*/[0-9]+" -- 'src/*.ts' | sort -u | wc -l
git grep -ohE "fae\.[a-z0-9-]+(\.[a-z0-9-]+)*/[0-9]+" -- 'src/*.py' | sort -u | wc -l
comm -13 <(git grep -ohE "fae\.[a-z0-9-]+(\.[a-z0-9-]+)*/[0-9]+" -- 'src/*.ts' | sort -u) \
         <(git grep -ohE "fae\.[a-z0-9-]+(\.[a-z0-9-]+)*/[0-9]+" -- 'src/*.py' | sort -u)
```

Output: 35, 5, and `fae.deformation.c10-measure/1` (written by `src/engines/deformation/blender/rig_tool.py`:143, named by
no TypeScript file).

**M5 — error classes and retry classification:**

```sh
git grep -nE "class [A-Za-z]+ extends [A-Za-z]*Error" -- 'src/*.ts'
git grep -lE "instanceof PermanentError" -- src
```

Output: 25 error classes: pipeline 18 (catalogue 4, lifecycle 3, runner 3, scheduler 2, and one each in cache,
character-production, dir-lock, jobs, production-plan, visual-evidence), lib/media 3 (`frames.ts`), character-detail 3,
cycles 1; none in core or in the internal Stage 1 engines render, story, audio, editing, qc. `PermanentError`
(`src/pipeline/cache.ts`:140) is tested with `instanceof` in `src/pipeline/cache.ts`, `src/pipeline/scheduler.ts`,
`src/pipeline/runner.ts`, `src/pipeline/stages/render.ts` and `src/cli/commands/queue.ts`.

**M6 — duplication counts** (W1, W5, W15):

```sh
wc -l src/core/run-mode.ts src/engines/motion/modes.ts src/engines/deformation/modes.ts \
  src/engines/character-detail/modes.ts src/engines/physics/garment/modes.ts
git grep -l "createHash(" -- src | wc -l
for n in cross dot clamp lerp; do echo "$n $(git grep -nE "^(export )?(const|function) $n\b" -- 'src/*.ts' | wc -l) $(git grep -nE "^\s*(export )?(const|function) $n\b" -- 'src/*.ts' | wc -l)"; done
```

Output: run-mode 81 lines, the four `modes.ts` 43, 45, 47 and 58 lines; `createHash(` in 32 files; definitions at the
top level / at any indentation: `cross` 15/19, `dot` 13/17, `clamp` 4/5, `lerp` 5/6.

**M7 — environment variables** (the registry `ENV_VARS` against the names the code reads through an environment API;
the second command is a heuristic: a `FAE_*` name on a line that mentions an environment):

```sh
sed -n '/^export const ENV_VARS/,/^};/p' src/core/config.ts | grep -oE "^\s+FAE_[A-Z0-9_]+" | sort -u | wc -l
{ git grep -hE "FAE_[A-Z0-9_]+" -- 'src/*.ts' | grep -E "env|ENV"; git grep -hE "environ" -- 'src/*.py'; } | grep -oE "FAE_[A-Z0-9_]+" | sort -u
```

Output: 15 registered; 27 read. Not registered: `FAE_BUILD_CACHE`, `FAE_CHARACTER_DETAIL`, `FAE_CHAR_ITER`,
`FAE_CYCLES_SPEC_MATERIALS`, `FAE_DEFORMATION`, `FAE_GARMENT_PHYSICS`, `FAE_GEN_EXPERIMENT`, `FAE_MAKEHUMAN_DIR`,
`FAE_MOTION`, `FAE_PARITY_PASSES`, `FAE_PHYSICS_CACHE`, `FAE_POSE_FILE` (12). Since X18 (`6194be8`) the rule is a
test, `tests/env-registry.test.ts`: a read that is neither registered nor in one of its tables (with the reason) fails.

**M8 — activation and compatibility:** `npm run -s fae -- engines`. Output: twelve engines, "compatibility: OK", exit
0; activation `always` for story, render, character, audio, editing, qc; `render-config` for cycles (now off);
`run-mode` for physics, deformation, motion, character-detail (now disabled, production consumer: no);
`engines-config` for models; the feature `production-appearance` of character (now off, production consumer: no).

**M9 — Python edges across engine folders:** `git grep -nE "sys\.path\.(insert|append)" -- 'src/*.py'`. Output: 19
lines; those that cross an engine folder: `src/engines/character/generation/blender/body_gen.py`:51,
`calibrate_foundation.py`:22, `quality_views.py`:33 and `c5_sleeve_contact.py`:27 (character → cycles),
`src/engines/deformation/blender/rig_tool.py`:32 (deformation → character), `src/engines/physics/blender/export_dressed.py`:26-27
(physics → character and cycles), `src/engines/character-detail/blender/head_export.py`:61-62 (character-detail →
character).

**M10 — gated tests:**

```sh
git grep -lE "(describe|it|test)\.(skipIf|runIf)" -- tests | wc -l
git grep -ohE "(describe|it|test)\.(skipIf|runIf)\([^)]*" -- tests | sed -E 's/^[a-z]+\.(skipIf|runIf)\(//' | sort | uniq -c
```

Output: 34 test files gate some of their tests, at 58 gate call sites (the second command's counts add up to 58).
Grouped by hand, each call site once: ffmpeg 15 (`!HAS_FFMPEG` 13, with Chromium 2), Python 7 (one of them Blender's
own Python), Blender 5 (`!blender` 3, with the MakeHuman assets 2), Chromium 5 (2 of them with Flite or ffmpeg),
MakeHuman assets 4 (2 alone, 2 with Blender and ffmpeg or Chromium), local exports or cached models 7, operating-system
features 15 (POSIX, Linux, process namespaces, `/proc`; one of them with ffmpeg).

**M11 — verdict and severity unions:**
`rg -o --no-filename "'(pass|fail|warn|warning|error|info|PASS|FAIL|WARN)'( \| '[A-Za-z-]+')+" src -g '*.ts' | sort -u | wc -l`.
Output: 23 distinct unions.

**M12 — command-line dispatch:**

```sh
ls src/cli/commands | grep -vc '^_'; grep -cE "^\s+case '" src/cli/main.ts; wc -l < src/cli/main.ts; ls src/cli/*.ts | wc -l
```

Output: 13 command modules, 20 inline `case` branches in a 498-line `src/cli/main.ts`, 31 files in `src/cli`.

**M13 — backend names in orchestration, production flags, artefact index users:**

```sh
git grep -c "'cycles'" -- src/pipeline/backends.ts src/pipeline/jobs.ts src/pipeline/shot-render.ts src/pipeline/scheduler.ts src/pipeline/stages
git grep -nE "PRODUCTION_(STAGES_USE_[A-Z_]+|RENDERERS_DRAW_APPEARANCE) =" -- src
git grep -l "recordInIndexFile" -- src
```

Output: `'cycles'` in `backends.ts` 7 times, `jobs.ts` 4, `shot-render.ts` 5, `stages/render.ts` 2, `stages/register.ts`
1, `scheduler.ts` 0; the five production flags are read from the manifests (`runModeActivation(manifest).production`,
`featureFlag(manifest, 'production-appearance')`), all `false` (`tests/engine-contracts.test.ts`); the artefact index is
written by `src/pipeline/appearance.ts`, `src/pipeline/artifact-index.ts` and `src/pipeline/body-generation.ts` only.

**M14 — logging channels:** `git grep -c "console\.\(log\|error\|warn\)" -- src/core src/lib src/engines src/pipeline src/integrations`
prints nothing (no use outside `src/cli`); `git grep -l "console\.\(log\|error\|warn\)" -- src/cli | wc -l` prints 40.

**Test run timing (measured, not repeated for this folder).** `env VITEST_MAX_WORKERS=2 npm run check` at `a776401`,
2026-12-18 18:41–18:55 UTC, load average 1.06 at the start and about 2.2 at the end, 4 vCPU: exit 0; 221 test files
(218 passed, 3 skipped), 2,755 tests (2,739 passed, 16 skipped: environment gates, named in the integration record);
629 s.
