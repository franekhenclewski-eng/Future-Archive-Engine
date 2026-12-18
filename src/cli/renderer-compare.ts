/**
 * Renderer comparison suite: one entry point over the existing comparison tools (src/pipeline/renderer-comparison.ts,
 * docs/production/RENDERER_COMPARISON.md).
 *
 *   npx tsx src/cli/renderer-compare.ts [--quick | --full] [--no-history] [--reuse=<run dir>[,<run dir>…]] [--dry-run]
 *
 *   --quick      (default) parity of testbed-hybrid-control (S01:1 S02:1 S03:2.2 --lighting) and of
 *                testbed-material-parity, lookref of testbed-cinematic-reference (--lights=S01,S05,S09), the
 *                reference-library check of that lookref run, baseline of testbed-reference-suite (--frames 3)
 *   --full       the same over every shot (per-light runs of every reference shot), plus cycles-temporal of
 *                testbed-temporal-reference and colorcheck of the lookref look frames
 *   --reuse      read these earlier runs instead of rendering them again (repeatable; a parity, lookref or baseline run
 *                directory, output/_bench/temporal/<run>, output/_color/<run>); the reference check and colorcheck
 *                still run on a reused lookref run (they render nothing)
 *   --no-history no line in docs/benchmarks/history.jsonl, from this command or from the tools it runs
 *   --dry-run    print the steps and exit
 *
 * The tools run one after another as child processes (one Blender process at a time), with this process's
 * environment: use FAE_PROJECTS_DIR and FAE_OUTPUT_DIR for scratch copies. Each step's output is kept in
 * <step>.log next to the summary, with its duration and the load average before and after it.
 *
 * Output: $FAE_OUTPUT_DIR/_renderers/<run>/summary.json and summary.md; one `renderer-compare` line in
 * docs/benchmarks/history.jsonl unless --no-history. Exit code 0: every step reported and every verdict passed;
 * 1: parity's own verdict is not acceptable (a regression or new failure of the total pair, or an error) or the
 * reference check found a CHANGED scene; 2: incomplete (a step wrote no report, left out a shot, or its tool exited
 * non-zero or was ended by a signal). The suite reads the tools' own verdicts and changes no limit. An error of the
 * suite itself (a --reuse directory that is not a comparison run) exits 2.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { paths, projectDir } from '../core/paths.js';
import { loadRenderConfig } from '../core/config.js';
import { parseProductionSpec } from '../core/schema.js';
import { findBlender } from '../engines/cycles/index.js';
import { benchMeta, loadAverage as load } from '../pipeline/bench-meta.js';
import { loadLibrary } from '../pipeline/reference-library.js';
import {
  TOOL_SCRIPTS,
  expectedShots,
  identifyRun,
  suiteHistoryLine,
  suiteSteps,
  summarise,
  summaryMarkdown,
  type StepRun,
  type SuiteMode,
  type SuiteStep,
  type SuiteTool,
} from '../pipeline/renderer-comparison.js';

const argv = process.argv.slice(2);
const flag = (name: string) => argv.find((a) => a === name || a.startsWith(`${name}=`));
const unknown = argv.filter((a) => !/^--(quick|full|no-history|dry-run|reuse=.+)$/.test(a));
if (unknown.length) {
  console.error(`renderer-compare: unknown argument(s) ${unknown.join(' ')}\nusage: renderer-compare [--quick | --full] [--no-history] [--reuse=<run dir>[,…]] [--dry-run]`);
  process.exit(64);
}
if (flag('--quick') && flag('--full')) {
  console.error('renderer-compare: --quick and --full exclude each other');
  process.exit(64);
}
const MODE: SuiteMode = flag('--full') ? 'full' : 'quick';
const HISTORY = !flag('--no-history');
const DRY = !!flag('--dry-run');
// every --reuse counts (a second one must not be dropped: its step would be rendered again)
const REUSE = argv
  .filter((a) => a.startsWith('--reuse='))
  .flatMap((a) => a.slice('--reuse='.length).split(','))
  .filter(Boolean)
  .map((d) => path.resolve(d));

/** Shot ids of a testbed, from the spec the tools will read (FAE_PROJECTS_DIR when set). */
function shotsOf(project: string): string[] {
  const file = path.join(projectDir(project), 'project.json');
  return parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8'))).shots.map((s) => s.id);
}

/** Where a tool puts its runs. */
function runsRoot(tool: SuiteTool, project?: string): string | null {
  if (tool === 'cycles-temporal') return path.join(paths.output, '_bench', 'temporal');
  if (tool === 'colorcheck') return path.join(paths.output, '_color');
  if (tool === 'reference-library' || !project) return null;
  return path.join(paths.output, project, tool);
}

const REPORT_FILE: Record<SuiteTool, string> = {
  parity: 'report.json',
  lookref: 'report.json',
  baseline: 'baseline.json',
  'cycles-temporal': 'report.json',
  colorcheck: 'report.json',
  'reference-library': '',
};

const listDirs = (d: string | null) =>
  d && fs.existsSync(d)
    ? fs
        .readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];

function readReport(tool: SuiteTool, dir: string): { report?: unknown; error?: string } {
  const file = path.join(dir, REPORT_FILE[tool]);
  if (!fs.existsSync(file)) return { error: `no ${REPORT_FILE[tool]} in ${path.relative(paths.output, dir) || dir}` };
  try {
    return { report: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { error: `${REPORT_FILE[tool]} cannot be read: ${(e as Error).message}` };
  }
}

/** Run one tool; its output goes to the console and to <step>.log, stdout is also returned. */
function runTool(step: SuiteStep, args: string[], logFile: string): Promise<{ code: number | null; signal?: string; stdout: string }> {
  const script = path.join(paths.root, TOOL_SCRIPTS[step.tool]);
  const full = [...args, ...(!HISTORY && step.history ? ['--no-history'] : [])];
  const log = fs.createWriteStream(logFile);
  log.write(`$ npx tsx ${TOOL_SCRIPTS[step.tool]} ${full.join(' ')}\n`);
  console.log(`\n[renderer-compare] ${step.id}: npx tsx ${TOOL_SCRIPTS[step.tool]} ${full.join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, script, ...full], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    child.stdout.on('data', (b: Buffer) => {
      stdout += b.toString();
      process.stdout.write(b);
      log.write(b);
    });
    child.stderr.on('data', (b: Buffer) => {
      process.stderr.write(b);
      log.write(b);
    });
    child.on('error', (e) => {
      log.end(`\n${e.message}\n`);
      resolve({ code: null, stdout });
    });
    child.on('close', (code, signal) => {
      if (signal) log.end(`\nended by ${signal}\n`);
      else log.end();
      resolve({ code, ...(signal ? { signal } : {}), stdout });
    });
  });
}

async function main() {
  const steps = suiteSteps(MODE, shotsOf);
  if (DRY) {
    for (const s of steps) console.log(`${s.id.padEnd(16)} npx tsx ${[TOOL_SCRIPTS[s.tool], ...s.args, ...(s.after ? [`<${s.after} run>`] : [])].join(' ')}`);
    return;
  }
  const reused = REUSE.map((dir) => {
    const id = identifyRun(dir);
    if (!id) throw new Error(`--reuse: ${dir} is not a run directory of a comparison tool`);
    return { dir, ...id };
  });
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = path.join(paths.output, '_renderers', runId);
  fs.mkdirSync(out, { recursive: true });
  const blender = findBlender(loadRenderConfig()).install;
  const meta = benchMeta(blender?.version ?? null);
  const runs: StepRun[] = [];
  let lookrefDir: string | undefined;
  for (const step of steps) {
    const expected = expectedShots(step, shotsOf);
    const reuse = reused.find((r) => r.tool === step.tool && (!step.project || !r.project || r.project === step.project));
    if (reuse) {
      const { report, error } = readReport(step.tool, reuse.dir);
      const project = (report as { project?: string } | undefined)?.project;
      if (step.project && project && project !== step.project) throw new Error(`--reuse: ${reuse.dir} is a run of ${project}, not ${step.project}`);
      reused.splice(reused.indexOf(reuse), 1);
      runs.push({ step, dir: path.relative(paths.output, reuse.dir), runId: reuse.runId, report, error, exitCode: null, reused: true, expectedShots: expected });
      if (step.tool === 'lookref') lookrefDir = reuse.dir;
      console.log(`[renderer-compare] ${step.id}: reusing ${path.relative(paths.output, reuse.dir)}${error ? ` (${error})` : ''}`);
      continue;
    }
    let args = step.args;
    if (step.after === 'lookref') {
      if (!lookrefDir) {
        runs.push({ step, exitCode: null, reused: false, error: 'no lookref run to read', expectedShots: expected });
        continue;
      }
      args =
        step.tool === 'colorcheck'
          ? [
              ...args,
              ...fs
                .readdirSync(lookrefDir)
                .filter((d) => fs.existsSync(path.join(lookrefDir!, d, 'threejs-look.png')))
                .sort()
                .flatMap((d) => ['threejs-look.png', 'cycles-look.png'].map((f) => path.join(lookrefDir!, d, f)).filter((f) => fs.existsSync(f))),
            ]
          : [...args, lookrefDir];
    }
    const root = runsRoot(step.tool, step.project);
    const before = new Set(listDirs(root));
    const loadBefore = load();
    const t0 = Date.now();
    const { code, signal, stdout } = await runTool(step, args, path.join(out, `${step.id}.log`));
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const timing = { seconds, load: { before: loadBefore, after: load() }, ...(signal ? { signal } : {}) };
    if (step.tool === 'reference-library') {
      runs.push({ step, exitCode: code, reused: false, output: stdout, expectedShots: expected, ...timing });
      continue;
    }
    const fresh = listDirs(root)
      .filter((d) => !before.has(d))
      .sort();
    const dir = fresh.length ? path.join(root!, fresh.at(-1)!) : undefined;
    const { report, error } = dir ? readReport(step.tool, dir) : { report: undefined, error: `the tool created no run directory (exit code ${code})` };
    runs.push({ step, dir: dir && path.relative(paths.output, dir), runId: fresh.at(-1), report, error, exitCode: code, reused: false, expectedShots: expected, ...timing });
    if (step.tool === 'lookref' && dir) lookrefDir = dir;
  }
  if (reused.length) console.warn(`[renderer-compare] not used (no step of this mode reads them): ${reused.map((r) => r.dir).join(', ')}`);
  const coverage = loadLibrary().entries.map((e) => ({
    id: e.id,
    testbed: e.testbed,
    shot: e.shot,
    covers: e.covers,
    regions: [...new Set(Object.values(e.reference?.metrics ?? {}).flatMap((r) => Object.keys(r ?? {})))],
  }));
  const summary = summarise(runs, { coverage });
  const head = { runId, mode: MODE, commit: meta.software.commit };
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ ...head, ...meta, ...summary }, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'summary.md'), summaryMarkdown(summary, head));
  console.log(`\nrenderer comparison ${runId} (${MODE})`);
  for (const r of summary.rows) console.log(`  ${r.name.padEnd(22)} ${r.class.padEnd(13)} ${r.status}`);
  for (const f of summary.verdict.failures) console.log(`  FAIL ${f}`);
  for (const f of summary.verdict.incomplete) console.log(`  INCOMPLETE ${f}`);
  console.log(`summary: ${path.relative(process.cwd(), path.join(out, 'summary.md'))}`);
  if (HISTORY) {
    const line = suiteHistoryLine(summary, { ...head, machine: meta.machine, software: meta.software, fingerprints: meta.fingerprints });
    fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify(line) + '\n');
  }
  process.exitCode = summary.verdict.exitCode;
}

main().catch((e) => {
  console.error(e);
  process.exit(2); // nothing was decided: incomplete, not a failed verdict
});
