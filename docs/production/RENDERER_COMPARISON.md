# Renderer comparison suite (Cycles and Three.js)

One command runs the existing comparison tools and summarises their reports against the eighteen visual properties
of the brief (§4.4). It renders nothing itself, changes no limit and decides no verdict of its own: it reads what the
tools wrote. The properties, their class and their measures are data in `src/pipeline/renderer-comparison.ts`
(`RENDERER_PROPERTIES`); the command is `src/cli/renderer-compare.ts`; the tests are `tests/renderer-comparison.test.ts`.
The measured values and the renderer record belong to the renderer evaluation of Part VI (its own document, written by
a later package); this page describes the instrument.

## Running it

```bash
npx tsx src/cli/renderer-compare.ts --quick                # default
npx tsx src/cli/renderer-compare.ts --full
npx tsx src/cli/renderer-compare.ts --quick --reuse=output/testbed-hybrid-control/parity/<run>,output/testbed-cinematic-reference/lookref/<run>
npx tsx src/cli/renderer-compare.ts --dry-run              # print the steps
```

| Step | Tool | Quick | Full |
|---|---|---|---|
| parity-hybrid | `src/cli/parity.ts` | `testbed-hybrid-control preview S01:1 S02:1 S03:2.2 --lighting` (the frames of the recorded hybrid baseline, docs/BENCHMARKING.md, so its known gaps stay comparable) | the same |
| parity-material | `src/cli/parity.ts` | `testbed-material-parity preview` (every shot) | the same |
| lookref | `src/cli/lookref.ts` | `testbed-cinematic-reference preview --lights=S01,S05,S09` | per-light runs of every shot |
| reference-check | `src/cli/reference-library.ts` | `check <lookref run>` | the same |
| baseline | `src/cli/baseline.ts` | `testbed-reference-suite preview --frames 3` | the same |
| cycles-temporal | `src/cli/cycles-temporal.ts` | — | `testbed-temporal-reference` |
| colorcheck | `src/cli/colorcheck.ts` | — | the look frames of the lookref run |

- The tools run one after another as child processes, so there is one Blender process at a time. They inherit the
  environment: renders of scratch copies use `FAE_PROJECTS_DIR` and `FAE_OUTPUT_DIR`. ARCHIVE films are never a step.
- `--reuse` reads earlier runs instead of rendering them again (repeatable; a parity, lookref or baseline run directory,
  `output/_bench/temporal/<run>`, `output/_color/<run>`). The reference check and colorcheck still run on a reused
  lookref run; they render nothing.
- A reused parity run carries the verdict parity wrote when it ran, against `config/parity-known.json` as it was
  then; the suite does not classify it again. When the known gaps have changed since, run
  `npx tsx src/cli/parity.ts --verdict=<run dir>` to see the current classification, or run parity again.
- Output: `$FAE_OUTPUT_DIR/_renderers/<run>/summary.json` and `summary.md`, and each step's console output in
  `<step>.log`. Each step records its duration and the load average before and after it; the summary also records the
  machine, software and fingerprints of `src/pipeline/bench-meta.ts`, which now include the load average.
- Unless `--no-history`, one `renderer-compare` line (run ids, step statuses, one status per property, exit code; no
  local paths) is appended to `docs/benchmarks/history.jsonl`, besides the tools' own lines. `--no-history` is passed
  on to the tools.

**Exit code.** 0: every step reported and every verdict passed. 1: parity's own verdict is not acceptable (a
regression or a new failure of the total pair, or a comparison error), or the reference check found a CHANGED scene.
2: incomplete: a step wrote no report, a report lacks a shot the step asked for, the lookref run lacks a region of a
recorded reference (`not measured`), a tool exited non-zero or was ended
by a signal although its report looks complete, or the suite itself failed (a `--reuse` directory that is not a run
of a comparison tool, or a run of another testbed). A failure outranks incompleteness.

## How a property's status is read

Each measure of a property reads one tool's report:

- **parity** values carry the category parity itself gave them (`pass`, `known`, `resolved`, `regression`, `new`;
  `src/engines/qc/parity-verdict.ts`, `config/parity-known.json`). As in parity, only the total pair decides the exit
  code; the renderer and material pairs are classified and shown, and the pose pair (Cycles' own acting against the
  shared pose) is reported without a class.
- **lookref** values (Cycles against Three.js per region: luminance ratio, ΔE, EV difference) have no cross-renderer
  limit and are reported (`measured`). Properties that concern particular scenes (volumetrics, transparency) take the
  shots whose reference-library entry covers the named category (`testbeds/reference-library.json`).
- **reference check** results are `pass` per scene, or `changed` for each deviation in the property's regions and
  metrics (limits: `referenceQc` in `src/core/style.ts`), or `not-run` for a region of the reference that the run did
  not measure. A scene whose recorded reference has none of the property's
  regions (a scene without a character has no figure or set region) checked nothing for it and is left out, not
  counted as a pass.
- **cycles-temporal** and **colorcheck** values are reported (`measured`).
- **tests** that enforce a relationship are listed and never counted: the suite does not run them.

A property's status is the worst of its measures, in this order: regression, new, changed, error, not-run, known,
resolved, pass, measured. A report that is missing, or a shot left out, is **not-run**, never a pass. A
`not-compared` property keeps that status whatever its single-backend measures show.

## The eighteen properties

`must-match`: the backends are meant to agree, and a parity limit, a reference-check limit or a test catches a
departure. `may-differ`: they may differ for a documented cause; the difference is measured, and the reference check
catches a change against the recorded difference. `not-compared`: not compared between the backends, for the stated
reason.

| Property | Class | Measured by |
|---|---|---|
| Geometry | must-match | parity silhouette IoU on the object-ID mattes |
| Character proportions | must-match | parity silhouette IoU (same shared model, same pose) |
| Skinning | must-match | parity silhouette IoU (shared bone matrices); pose pair reported |
| Materials | must-match | parity colour ΔE (total, renderer, material pairs) |
| Textures | must-match | parity detail ratio only (no dedicated texture measure; the suit materials are procedural) |
| Lighting | must-match | parity figure and head luminance ratios (known gaps recorded with causes); lookref figure and set; reference check |
| Shadows | must-match | parity shadow difference |
| Reflections | may-differ | lookref reflective region; reference check |
| Roughness | must-match | parity highlight difference |
| Transparency | must-match | parity head metrics (see-through visor); lookref and reference check of the glass scene |
| Volumetrics | may-differ | lookref frame and set of the smoke, steam and deep-atmosphere scenes; reference check |
| Hair | not-compared | drawn by neither production renderer |
| Denoising | not-compared | Cycles only (cycles-temporal PSNR against a high-sample reference) |
| Color management | must-match | lookref frame ΔE; reference check; `tests/look.test.ts` (shared post stage) |
| Exposure | must-match | lookref frame EV difference; reference check |
| Tone mapping | must-match | lookref frame ΔE of look shots; legacy shots reported (different curves by decision); reference check |
| Output color space | not-compared | one encode path for both; colorcheck; `tests/delivery-color.test.ts` |
| Image stability | not-compared | each backend against itself (shot QC; cycles-temporal) |

The causes, reasons and notes of each row are in `RENDERER_PROPERTIES`, with the document that explains them. The
test checks that this table lists every property with its class.

## Changing the table or a limit

- A class, cause or measure is a statement about the renderer relationship: change it in `RENDERER_PROPERTIES` with
  the document that explains it, and this page.
- `PARITY_LIMITS`, `PARITY_DRIFT` and `referenceQc` are frozen by `tests/renderer-comparison.test.ts`. A limit
  changes only with a stated reason in the same commit (docs/BENCHMARKING.md rule 6), and that test changes with it.
  A failure the suite reports is investigated to a cause, never absorbed by a limit.
- A new known parity gap goes into `config/parity-known.json` with its measured value, run and document, as before.

## The other comparison changes of this package

- `src/cli/parity.ts` appends one `parity` line per finished run to `docs/benchmarks/history.jsonl` (metrics of every
  pair and the verdict counts; `--no-history` turns it off) and records the reproducibility metadata in its report.
  Before, parity results had no history line (lookref, baseline and cycles-temporal had one; the reference check and
  colorcheck still have none).
- `src/cli/bench-render.ts` takes `--project <id>` (default unchanged: ARCHIVE 001, which agents never run), `--shots`
  and `--variants`. Besides the five variants it always had (`base`: the tier with ambient occlusion, depth of field
  and environment reflections off; `envMap`, `ao`, `dof`, `all`), it varies `samples`, `shadowMapSize` and
  `textureSize` one at a time from the base, and writes `output/_bench/render/<run>/report.json`: per variant the
  median ms per frame and the difference of each still to the base still (PSNR on luma, mean ΔE): an effect's cost
  and its visual contribution (brief §4.5). A still identical to the base has an infinite PSNR, which JSON cannot hold:
  it is written as `"psnr": null` with ΔE 0, counted in `toBase.identicalStills` and left out of `toBase.psnrMean`.
  An unknown or repeated option, an option without a value or a third positional argument is refused before any spec
  is read.
