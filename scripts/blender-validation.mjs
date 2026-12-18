#!/usr/bin/env node
/**
 * Blender-dependent validation at the checked-out commit (docs/production/BLENDER_VALIDATION.md). Run it with tsx,
 * because it reads the production rule of C10 and the e2e appearance rule from the TypeScript sources:
 *
 *   npx tsx scripts/blender-validation.mjs [--only <item|step>,…] [--reuse] [--write-c10] [--threads N]
 *
 * In order: the environment (Blender per role, MakeHuman assets, hardware); the artefacts the gated tests and measures
 * read, made in this run in this checkout's git-ignored output/ (16 generated bodies, three dressed e2e characters,
 * their dressed exports, 16 rig exports); V1 the gated vitest files with the JSON reporter, where a skipped test is
 * `not-run`; V3 the 25 PoC adapter tests; V4 the authoritative C10 measure with the default stack on the 16 bodies;
 * V5 the stacks measured so far only in the TypeScript mirror, on the three e2e bodies; V6 the Part V detail tools
 * on one dressed e2e character. Each item ends pass, fail or not-run with its reason, its log and whether Blender ran
 * it; the report is output/_blender-validation/<run>/report.json. Exit 0: all passed; 1: an item failed; 2: an item
 * did not run (scripts/lib/blender-validation.mjs, tests/blender-validation.test.ts).
 *
 * One Blender process at a time; it never runs a production, a render of a project or anything on ARCHIVE 001–003.
 * The only tracked file it may change is docs/deformation/benchmarks/c10.json, and only with --write-c10: the end
 * guard compares `git status --porcelain` with the start. Paths outside the checkout are not written to the report.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as B from './lib/blender-validation.mjs';
import { endGuard, porcelainEntries, vitestAudit, vitestRunArgs } from './lib/verify-steps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const C10_FILE = 'docs/deformation/benchmarks/c10.json';

let opts;
try {
  opts = B.parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`${e.message}\n${B.USAGE}`);
  process.exit(64);
}
if (opts.help) {
  console.log(B.USAGE);
  process.exit(0);
}

// The production rule (c10Checks), the e2e appearance rule and Blender discovery come from the TypeScript sources.
let TS;
try {
  TS = {
    generation: await import('../src/engines/character/system/generation.js'),
    character: await import('../src/engines/character/index.js'),
    e2e: await import('../src/pipeline/character-e2e.js'),
    cycles: await import('../src/engines/cycles/index.js'),
    config: await import('../src/core/config.js'),
  };
} catch (e) {
  console.error(`blender-validation: run it with tsx (npx tsx scripts/blender-validation.mjs): ${e.message}`);
  process.exit(64);
}

// trimEnd: a leading space is part of the first porcelain entry (" M file")
const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trimEnd();
const commit = git('rev-parse', 'HEAD');
const statusStart = porcelainEntries(git('status', '--porcelain'));
const run = B.runName(new Date(), commit);
const DIR = path.join(ROOT, 'output', '_blender-validation', run);
fs.mkdirSync(path.join(DIR, 'logs'), { recursive: true });
const rel = (p) => (path.resolve(p).startsWith(ROOT + path.sep) ? path.relative(ROOT, p) : path.basename(p));
const TSX = path.join(ROOT, 'node_modules', '.bin', 'tsx');
const VITEST = path.join(ROOT, 'node_modules', '.bin', 'vitest');
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR || path.join(ROOT, 'assets', 'cache', 'makehuman');
const ENV = { ...process.env, NODE_NO_WARNINGS: '1', EGL_PLATFORM: process.env.EGL_PLATFORM || 'surfaceless', FAE_MAKEHUMAN_DIR: MAKEHUMAN };
const load = () => fs.readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');

/** Run a command in the checkout, its output to `<item>.log`; never throws. */
function exec(item, cmd, args, { env = ENV, timeout = 3_600_000, append = false } = {}) {
  const log = path.join(DIR, 'logs', `${item}.log`);
  fs[append ? 'appendFileSync' : 'writeFileSync'](log, `$ ${[rel(cmd), ...args.map((a) => (path.isAbsolute(a) ? rel(a) : a))].join(' ')}\n`);
  const fd = fs.openSync(log, 'a');
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, env, stdio: ['ignore', fd, fd], timeout });
  fs.closeSync(fd);
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  fs.appendFileSync(log, `\n[exit ${r.status ?? r.signal ?? r.error?.message}, ${seconds} s, load ${load()}]\n`);
  return { code: r.status, signal: r.signal, error: r.error?.message, seconds, text: fs.readFileSync(log, 'utf8'), log: rel(log) };
}

const items = B.plan();
const selected = B.select(items, opts.only);
const results = new Map();
const state = { bodies: {}, dressed: {}, blender: {}, c10: [] };

/** Record one item's result (and print it). */
function record(item, r) {
  const out = { id: item.id, step: item.step, title: item.title, status: r.status, reason: r.reason, blender: item.blender, ...r };
  out.blenderExecuted = B.blenderExecuted(item, out);
  results.set(item.id, out);
  console.log(`${out.status.padEnd(7)} ${item.id}${out.seconds !== undefined ? ` (${out.seconds} s)` : ''}: ${String(out.reason).split('\n')[0]}`);
  return out;
}

/** Run every selected item of a step whose prerequisites passed. */
async function step(name, fn) {
  for (const item of items.filter((i) => i.step === name)) {
    if (!selected.has(item.id)) {
      record(item, { status: 'not-run', reason: 'not selected (--only)', ran: false });
      continue;
    }
    const blocked = B.blockedBy(item, results);
    if (blocked) {
      record(item, { status: 'not-run', reason: blocked, ran: false });
      continue;
    }
    try {
      record(item, { loadStart: load(), ...(await fn(item)) });
    } catch (e) {
      record(item, { status: 'fail', reason: `runner error: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
}

const started = new Date();
console.log(`blender-validation ${run} at ${commit.slice(0, 12)}: ${selected.size} of ${items.length} items; load ${load()}`);

/* ------------------------------------------------------------------ V2 environment */
await step('env', async (item) => {
  const cfg = TS.config.loadRenderConfig();
  const problems = [];
  for (const role of ['production', 'generation']) {
    const f = TS.cycles.findBlender(cfg, process.env, role);
    state.blender[role] = { pinned: f.pinned, version: f.install?.version ?? null, path: f.install?.path ?? null, tried: f.tried };
    if (!f.install) problems.push(`no Blender for role ${role} (pinned ${f.pinned}): ${f.tried.join('; ')}`);
    else if (f.install.version !== f.pinned) problems.push(`role ${role} runs ${f.install.version}, pinned ${f.pinned} (FAE_BLENDER or cycles.blender overrides it)`);
  }
  const mh = { dir: process.env.FAE_MAKEHUMAN_DIR ? '$FAE_MAKEHUMAN_DIR' : 'assets/cache/makehuman', files: {} };
  for (const f of ['base.obj', 'default.mhskel']) mh.files[f] = fs.existsSync(path.join(MAKEHUMAN, f));
  mh.repositoryPath = fs.existsSync(path.join(ROOT, 'assets', 'cache', 'makehuman', 'base.obj'));
  if (!Object.values(mh.files).every(Boolean)) problems.push(`MakeHuman assets missing in ${mh.dir} (scripts/fetch-makehuman.sh, or FAE_MAKEHUMAN_DIR)`);
  const hw = exec(item.id, TSX, ['src/cli/main.ts', 'hardware'], { timeout: 180_000 });
  const device = /device:\s+(\S+) → (\S+)/.exec(hw.text);
  if (hw.code !== 0) problems.push(`fae hardware exit ${hw.code}`);
  const env = {
    node: process.version,
    cpus: os.cpus().length,
    blender: Object.fromEntries(Object.entries(state.blender).map(([k, v]) => [k, { pinned: v.pinned, version: v.version, path: v.path?.startsWith('/opt/') ? v.path : v.path && rel(v.path) }])),
    makehuman: mh,
    hardware: { device: device ? `${device[1]} → ${device[2]}` : null, gpus: /gpus:\s+(.*)/.exec(hw.text)?.[1] ?? null },
  };
  state.env = env;
  return problems.length
    ? { status: 'fail', reason: problems.join('; '), evidence: env, log: hw.log, seconds: hw.seconds }
    : {
        status: 'pass',
        reason: `Blender ${state.blender.production.version} (production), ${state.blender.generation.version} (generation); device ${env.hardware.device}`,
        evidence: env,
        log: hw.log,
        seconds: hw.seconds,
      };
});

/* ------------------------------------------------------------------ artefacts */
await step('artefacts', async (item) => {
  const [kind, id] = [item.id.split('.')[0], item.id.slice(item.id.indexOf('.') + 1)];
  if (kind === 'generate') {
    const spec = B.BODY_SPECS.find((s) => B.bodyId(s) === id);
    const specId = JSON.parse(fs.readFileSync(path.join(ROOT, spec), 'utf8')).identity?.id;
    if (specId !== id) return { status: 'fail', reason: `${spec} names identity ${specId}, not ${id}` };
    const r = exec(item.id, TSX, ['src/cli/character.ts', 'generate', spec, '--no-index', '--no-views', ...(opts.reuse ? [] : ['--force'])]);
    const m = new RegExp(`^${id}: request ([0-9a-f]{16}), geometry ([0-9a-f]+), Blender (\\S+)( \\(cached\\))?`, 'm').exec(r.text);
    const dir = m && path.join(ROOT, 'output', '_characters', id, m[1]);
    // exit 1 also when the generator's own C1/C4/C10 gate fails: the body is made; the gate lines are evidence
    if (!m || !fs.existsSync(path.join(dir, 'result.json')) || !fs.existsSync(path.join(dir, 'body.blend')))
      return { status: 'fail', reason: `no body (exit ${r.code ?? r.signal}): ${r.text.trim().split('\n').slice(-3).join(' | ')}`, log: r.log, seconds: r.seconds };
    const gates = /^\s+C1 .*$/m.exec(r.text)?.[0].trim() ?? '';
    state.bodies[id] = dir;
    return {
      status: 'pass',
      reason: `${rel(dir)}: geometry ${m[2]}, Blender ${m[3]}${m[4] ? ' (cached, --reuse)' : ''}; generator gates: ${gates}`,
      evidence: { dir: rel(dir), requestHash: m[1], geometryHash: m[2], blender: m[3], cached: !!m[4], gates, exitCode: r.code },
      log: r.log,
      seconds: r.seconds,
    };
  }
  if (kind === 'dress') {
    const d = B.DRESSED_RUNS.find((x) => B.runId(x.run) === id);
    const e2eRun = TS.e2e.loadE2ERun(path.join(ROOT, d.run));
    const spec = TS.character.characterSystem.parseCharacterSpec(JSON.parse(fs.readFileSync(path.join(ROOT, e2eRun.spec), 'utf8')));
    if (e2eRun.id !== id || spec.identity.id !== d.body) return { status: 'fail', reason: `${d.run}: run ${e2eRun.id} on ${spec.identity.id}, expected ${id} on ${d.body}` };
    const appearance = TS.e2e.e2eAppearance(e2eRun.appearance, spec);
    const file = path.join(DIR, 'appearance', `${id}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(appearance, null, 1));
    const bodyDir = state.bodies[d.body];
    const r = exec(item.id, TSX, ['src/cli/character.ts', 'dress', bodyDir, file, '--no-index', ...(opts.reuse ? [] : ['--force'])]);
    const m = new RegExp(`^${id}: body (\\S+), appearance ([0-9a-f]+), Blender (\\S+)( \\(cached\\))?`, 'm').exec(r.text);
    const base = path.join(bodyDir, 'appearance');
    const dir =
      m &&
      (fs.existsSync(base) ? fs.readdirSync(base) : [])
        .filter((n) => n.startsWith(`${id}-`))
        .map((n) => path.join(base, n))
        .find((p) => fs.existsSync(path.join(p, 'report.json')) && JSON.parse(fs.readFileSync(path.join(p, 'report.json'), 'utf8')).fingerprint === m[2]);
    if (!dir || !fs.existsSync(path.join(dir, 'dressed.glb')) || !fs.existsSync(path.join(dir, 'dressed.blend')))
      return { status: 'fail', reason: `no dressed character (exit ${r.code ?? r.signal}): ${r.text.trim().split('\n').slice(-3).join(' | ')}`, log: r.log, seconds: r.seconds };
    state.dressed[id] = dir;
    const checks = /^\s+(\d+\/\d+) checks pass/m.exec(r.text)?.[1] ?? '?';
    return {
      status: 'pass',
      reason: `${rel(dir)}: appearance ${m[2]}, Blender ${m[3]}${m[4] ? ' (cached, --reuse)' : ''}; appearance checks ${checks} pass`,
      evidence: { dir: rel(dir), fingerprint: m[2], blender: m[3], cached: !!m[4], checks, exitCode: r.code },
      log: r.log,
      seconds: r.seconds,
    };
  }
  if (kind === 'physics') {
    const out = path.join(ROOT, 'output', '_physics', 'dressed', `${id}.json`);
    const r = exec(item.id, TSX, ['src/cli/physics.ts', 'dressed', state.dressed[id], out]);
    if (r.code !== 0 || !fs.existsSync(out)) return { status: 'fail', reason: `exit ${r.code ?? r.signal}: ${r.text.trim().split('\n').slice(-3).join(' | ')}`, log: r.log, seconds: r.seconds };
    const line = /^wrote .*$/m.exec(r.text)?.[0] ?? '';
    return { status: 'pass', reason: line.replace(ROOT + path.sep, ''), evidence: { file: rel(out) }, log: r.log, seconds: r.seconds };
  }
  if (kind === 'rig') {
    const r = exec(item.id, TSX, ['src/cli/deformation.ts', 'export', state.bodies[id]]);
    const rig = path.join(ROOT, 'output', '_deformation', id, 'rig', 'rig.json');
    if (r.code !== 0 || !fs.existsSync(rig)) return { status: 'fail', reason: `exit ${r.code ?? r.signal}: ${r.text.trim().split('\n').slice(-3).join(' | ')}`, log: r.log, seconds: r.seconds };
    return { status: 'pass', reason: (/^EXPORT_OK.*$/m.exec(r.text)?.[0] ?? `${rel(rig)} written`).slice(0, 200), evidence: { rig: rel(path.dirname(rig)) }, log: r.log, seconds: r.seconds };
  }
  return { status: 'fail', reason: `unknown artefact item ${item.id}` };
});

/* ------------------------------------------------------------------ V1 gated vitest files */
{
  const v1 = items.filter((i) => i.step === 'V1');
  const runnable = v1.filter((i) => selected.has(i.id) && !B.blockedBy(i, results));
  let audit = null;
  let tests = [];
  let vr = null;
  if (runnable.length) {
    const out = path.join(DIR, 'vitest.json');
    const files = runnable.map((i) => i.files[0]);
    const { args, env, errorsFile } = vitestRunArgs(ROOT, out, ['--maxWorkers=1', ...files]);
    vr = exec('V1', VITEST, args, { env: { ...ENV, ...env, FAE_TEST_TIER: 'full' }, timeout: 7_200_000 });
    if (fs.existsSync(out)) {
      const report = JSON.parse(fs.readFileSync(out, 'utf8'));
      const runErrors = fs.existsSync(errorsFile) ? JSON.parse(fs.readFileSync(errorsFile, 'utf8')) : null;
      audit = vitestAudit(report, ROOT, runErrors);
      for (const f of report.testResults ?? [])
        for (const a of f.assertionResults ?? []) tests.push({ file: path.relative(ROOT, f.name), name: [...(a.ancestorTitles ?? []), a.title].join(' › '), status: a.status });
    }
  }
  await step('V1', async (item) => {
    const gated = B.GATED_FILES.find((g) => B.gatedId(g.file) === item.id);
    if (!audit) return { status: 'fail', reason: `no vitest JSON report (vitest exit ${vr?.code ?? vr?.signal})`, log: vr?.log, ran: false };
    const s = B.gatedFileStatus(gated, audit, tests);
    return { ...s, ran: s.status !== 'not-run', tests: tests.filter((t) => t.file === gated.file), log: vr.log, seconds: vr.seconds };
  });
}

/* ------------------------------------------------------------------ V3 PoC adapter tests */
await step('V3', async (item) => {
  // test_assets_match_manifest reads the manifest's repository paths, not FAE_MAKEHUMAN_DIR
  if (!fs.existsSync(path.join(ROOT, 'assets', 'cache', 'makehuman', 'base.obj')))
    return {
      status: 'not-run',
      ran: false,
      reason: 'assets/cache/makehuman is missing in this checkout: test_assets_match_manifest checks the manifest paths there (in a worktree: ln -s <main checkout>/assets/cache assets/cache)',
    };
  const r = exec(item.id, state.blender.production.path, [
    '-b',
    '--factory-startup',
    '--python-exit-code',
    '1',
    '--python-expr',
    'import sys; sys.dont_write_bytecode = True',
    '--python',
    B.POC_TESTS,
  ]);
  const res = B.pocResult(r.text, r.code);
  return { status: res.status, reason: res.reason, tests: res.tests, log: r.log, seconds: r.seconds };
});

/* ------------------------------------------------------------------ V4, V5 C10 in Blender */
async function c10(item, stack, id) {
  const args = ['src/cli/deformation.ts', 'run', id, '--mode', 'validation', '--no-cache', '--correctives', stack.correctives];
  if (stack.options) args.push('--options', JSON.stringify(stack.options));
  const r = exec(item.id, TSX, args);
  const mirror = B.mirrorCounts(r.text);
  const latest = path.join(ROOT, 'output', '_deformation', id, 'latest-run.txt');
  if (r.code !== 0 || !mirror || !fs.existsSync(latest))
    return { status: 'fail', reason: `run: exit ${r.code ?? r.signal}: ${r.text.trim().split('\n').slice(-2).join(' | ')}`, log: r.log, seconds: r.seconds };
  const runDir = fs.readFileSync(latest, 'utf8').trim();
  const m = exec(item.id, TSX, ['src/cli/deformation.ts', 'measure', id, '--run', runDir], { append: true });
  const file = path.join(runDir, 'c10-blender.json');
  const seconds = Math.round((r.seconds + m.seconds) * 10) / 10;
  if (m.code !== 0 || !fs.existsSync(file)) return { status: 'fail', reason: `measure: exit ${m.code ?? m.signal}: ${m.text.trim().split('\n').slice(-2).join(' | ')}`, log: m.log, seconds };
  const measure = JSON.parse(fs.readFileSync(file, 'utf8'));
  const deformation = JSON.parse(fs.readFileSync(path.join(runDir, 'deformation.json'), 'utf8'));
  const request = JSON.parse(fs.readFileSync(path.join(ROOT, 'output', '_deformation', id, 'rig', 'source.json'), 'utf8')).request;
  const row = B.c10Row(
    {
      id,
      stack: stack.name,
      run: path.basename(runDir),
      fingerprint: deformation.fingerprint,
      correctives: deformation.correctives,
      options: stack.options,
      blender: measure.blender,
      commit: commit.slice(0, 12),
      generator: `${JSON.parse(fs.readFileSync(request, 'utf8')).provider}@${JSON.parse(fs.readFileSync(request, 'utf8')).providerVersion}`,
      measure,
    },
    TS.generation.c10Checks,
  );
  const remeasure = B.remeasureLine(m.text);
  state.c10.push(row);
  let v = B.c10Verdict(row);
  // the body was generated in this run, so the rig export rebuilds exactly the stored body
  if (!remeasure || !remeasure.generated || !remeasure.reference)
    v = { status: 'fail', reason: `Blender's re-measure of the stored body differs from its result.json (${JSON.stringify(remeasure)}); ${v.reason}` };
  return {
    status: v.status,
    reason: `${v.reason}; mirror ${mirror.passBefore}/${mirror.total} before, ${mirror.passAfter}/${mirror.total} after`,
    evidence: { mirror, blender: { passBefore: row.passBefore, passAfter: row.passAfter, failingAfter: row.checks.filter((c) => !c.passAfter).map((c) => c.id) }, remeasure, run: rel(runDir) },
    log: m.log,
    seconds,
  };
}
await step('V4', (item) => c10(item, B.STACKS[0], item.id.slice(3)));
await step('V5', (item) => {
  const [name, id] = item.id.slice(3).split(':');
  return c10(
    item,
    B.STACKS.find((s) => s.name === name),
    id,
  );
});

/* ------------------------------------------------------------------ V6 Part V detail tools */
await step('V6', async (item) => {
  const dressed = state.dressed[B.DETAIL_RUN];
  const name = path.basename(dressed);
  if (item.id === 'V6.head-export') {
    const r = exec(item.id, TSX, ['src/cli/detail.ts', 'head-export', dressed, '--mode', 'validation']);
    const out = path.join(ROOT, 'output', '_detail', 'head', `${name}.json`);
    if (r.code !== 0 || !fs.existsSync(out)) return { status: 'fail', reason: `exit ${r.code ?? r.signal}: ${r.text.trim().split('\n').slice(-2).join(' | ')}`, log: r.log, seconds: r.seconds };
    JSON.parse(fs.readFileSync(out, 'utf8'));
    return { status: 'pass', reason: `${rel(out)} written and parses`, evidence: { file: rel(out), bytes: fs.statSync(out).size }, log: r.log, seconds: r.seconds };
  }
  if (item.id === 'V6.check') {
    const write = path.join(DIR, 'detail-check.json');
    const r = exec(item.id, TSX, ['src/cli/detail.ts', 'check', name, '--write', write]);
    if (r.code !== 0 || !fs.existsSync(write)) return { status: 'fail', reason: `exit ${r.code ?? r.signal}: ${r.text.trim().split('\n').slice(-2).join(' | ')}`, log: r.log, seconds: r.seconds };
    const row = JSON.parse(fs.readFileSync(write, 'utf8')).rows[0];
    // statuses are upper case (PASS, FAIL, PARTIAL, NOT TESTED, SKIPPED)
    const failing = row.checks.filter((c) => c.status === 'FAIL').map((c) => c.id);
    const partial = row.checks.filter((c) => c.status === 'PARTIAL').map((c) => c.id);
    return {
      status: 'pass',
      reason: `checks ran: ${Object.entries(row.counts)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ')} (exporter ${row.exporter})`,
      evidence: { counts: row.counts, failing, partial, file: rel(write) },
      log: r.log,
      seconds: r.seconds,
    };
  }
  // views: the face key light, three-quarter, eyes under the key light, the mouth at jaw 15°, the hair from the back
  const plan = {
    samples: 32,
    width: 512,
    height: 512,
    shots: [
      { id: 'face-key', target: 'head', azimuth: 0, elevation: 5, distance: 0.75, lens: 85, light: 'key' },
      { id: 'face-34-key', target: 'head', azimuth: 35, elevation: 5, distance: 0.75, lens: 85, light: 'key' },
      { id: 'eyes-key', target: 'eyes', azimuth: 0, elevation: 0, distance: 0.35, lens: 85, light: 'key' },
      { id: 'mouth-jaw15', state: { jaw: 15 }, target: 'mouth', azimuth: 0, elevation: 0, distance: 0.4, lens: 85, light: 'flat' },
      { id: 'hair-back', target: 'head', azimuth: 180, elevation: 15, distance: 0.8, lens: 85, light: 'flat' },
    ],
  };
  const planFile = path.join(DIR, 'views-plan.json');
  fs.writeFileSync(planFile, JSON.stringify(plan, null, 1));
  const out = path.join(DIR, 'views');
  const r = exec(item.id, TSX, ['src/cli/detail.ts', 'views', dressed, planFile, out, '--mode', 'validation', '--threads', String(opts.threads)]);
  const pngs = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith('.png')) : [];
  if (r.code !== 0 || pngs.length !== plan.shots.length)
    return {
      status: 'fail',
      reason: `exit ${r.code ?? r.signal}, ${pngs.length} of ${plan.shots.length} pictures: ${r.text.trim().split('\n').slice(-2).join(' | ')}`,
      log: r.log,
      seconds: r.seconds,
    };
  return {
    status: 'pass',
    reason: `${pngs.length} pictures in ${rel(out)} (to be opened and described: a picture is not judged here)`,
    evidence: { dir: rel(out), pictures: pngs.sort(), plan: rel(planFile) },
    log: r.log,
    seconds: r.seconds,
  };
});

/* ------------------------------------------------------------------ report */
if (opts.writeC10 && state.c10.length) {
  const file = path.join(ROOT, C10_FILE);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const old = doc.blender.filter((r) => !r.stack);
  doc.blender = [...old, ...state.c10];
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 1)}\n`);
  console.log(`${C10_FILE}: ${old.length} earlier rows kept, ${state.c10.length} rows of this run written`);
}
const statusEnd = porcelainEntries(git('status', '--porcelain'));
const allowed = opts.writeC10 ? statusEnd.filter((l) => !(l.endsWith(` ${C10_FILE}`) && !statusStart.includes(l))) : statusEnd;
const guard = endGuard(statusStart, allowed);
const list = items.map((i) => results.get(i.id)).filter(Boolean);
if (guard.status !== 'pass') list.push({ id: 'end-guard', step: 'report', title: 'the run changed no tracked file but c10.json', status: 'fail', reason: guard.reason, blenderExecuted: false });
const report = {
  schema: B.SCHEMA,
  run,
  commit,
  // tracked changes only: an untracked entry (such as the assets/cache link of a worktree) is listed, not dirt
  dirty: statusStart.some((l) => !l.startsWith('??')),
  workingTree: statusStart,
  started: started.toISOString(),
  finished: new Date().toISOString(),
  options: opts,
  environment: state.env ?? null,
  load: { start: results.get('env')?.loadStart ?? null, end: load() },
  items: list,
  c10: state.c10,
  counts: B.countsOf(list),
  exitCode: B.exitCodeOf(list),
};
fs.writeFileSync(path.join(DIR, 'report.json'), `${JSON.stringify(report, null, 1)}\n`);
fs.writeFileSync(path.join(DIR, 'report.txt'), `${B.table(report)}\n`);
console.log(`\n${B.table(report)}\nreport: ${rel(path.join(DIR, 'report.json'))}`);
process.exit(report.exitCode);
