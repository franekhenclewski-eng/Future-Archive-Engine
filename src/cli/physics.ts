/**
 * Physics engine command line (Stage III Part I; opt-in, nothing here touches a production).
 *
 *   npm run physics -- bench [scenario ids…] [--write docs/physics/benchmarks/results.json]
 *   npm run physics -- run <world.json> [--no-cache]
 *   npm run physics -- character <body dir>… [--write docs/physics/benchmarks/character.json]
 *
 * bench      runs the benchmark scenarios (src/engines/physics/scenarios.ts) with their analytic checks and the
 *            physical QC P01–P15; exit code 1 if any scenario fails.
 * run        simulates a PhysicsWorldSpec JSON file (cached by input fingerprint under output/_physics/) and writes
 *            result.json, qc.json, contacts.txt and SVG plots next to it.
 * character  builds physical proxies of a generated body (character engine output: body.glb + report.json), checks
 *            static balance and simulates a passive and a pose-holding ragdoll.
 * --write    stores a compact JSON (no per-sample data) for docs; output/ is never committed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import {
  characterPhysicsRun,
  contactTable,
  resultPlots,
  parseWorld,
  physicalQc,
  qcSummary,
  QC_THRESHOLDS,
  type QcCheck,
  SCENARIOS,
  runScenario,
  simulateCached,
  rapierAdapter,
  RIGID_MATERIALS,
} from '../engines/physics/index.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = rest[i + 1];
  rest.splice(i, 2);
  return v;
};
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  if (i >= 0) rest.splice(i, 1);
  return i >= 0;
};
const writeJson = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
  console.log(`wrote ${file}`);
};
const qcLines = (qc: QcCheck[], indent = '   ') => qc.filter((q) => q.status !== 'n/a').map((q) => `${indent}${q.id} ${q.status.padEnd(4)} ${q.name}: ${q.measured}`);
const environment = async () => ({ node: process.version, platform: `${process.platform}-${process.arch}`, cpus: (await import('node:os')).cpus().length, solver: rapierAdapter.identity });

async function bench(): Promise<number> {
  const write = opt('write');
  const only = rest;
  const unknown = only.filter((id) => !SCENARIOS.some((s) => s.id === id));
  if (unknown.length) throw new Error(`unknown scenario(s): ${unknown.join(', ')}; known: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  const reports = [];
  let failed = 0;
  for (const s of SCENARIOS.filter((x) => !only.length || only.includes(x.id))) {
    const { report } = await runScenario(s);
    reports.push(report);
    if (!report.pass) failed++;
    console.log(`${report.pass ? 'PASS' : 'FAIL'} ${s.id}  (${report.perf.wallMs} ms, ${report.perf.msPerStep.toFixed(3)} ms/step)`);
    for (const m of report.measurements)
      console.log(
        `   ${m.pass ? 'ok ' : 'BAD'} ${m.name}: ${m.measured.toPrecision(6)} ${m.unit}${m.expected !== undefined ? ` (expected ${m.expected.toPrecision(6)})` : ''}${m.note ? ` — ${m.note}` : ''}`,
      );
    for (const l of qcLines(report.qc)) console.log(l);
    for (const w of report.warnings) console.log(`   warning: ${w}`);
  }
  console.log(`\n${reports.length - failed}/${reports.length} scenarios pass`);
  if (write) writeJson(write, { schema: 'fae.physics.benchmarks/1', environment: await environment(), thresholds: QC_THRESHOLDS, scenarios: reports });
  return failed ? 1 : 0;
}

async function run(): Promise<number> {
  const noCache = flag('no-cache');
  const file = rest[0];
  if (!file) throw new Error('usage: physics run <world.json> [--no-cache]');
  const spec = parseWorld(JSON.parse(fs.readFileSync(file, 'utf8')));
  const { result, dir, reused } = await simulateCached(spec, { cache: !noCache });
  const qc = physicalQc(spec, result);
  fs.writeFileSync(path.join(dir, 'qc.json'), JSON.stringify({ checks: qc, summary: qcSummary(qc) }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'contacts.txt'), contactTable(result));
  for (const [name, svg] of Object.entries(resultPlots(result, { strainLimit: QC_THRESHOLDS.clothStrain }))) fs.writeFileSync(path.join(dir, name), svg);
  console.log(`${spec.id}: ${reused ? 'reused' : 'simulated'} ${result.fingerprint} → ${path.relative(paths.root, dir)}`);
  for (const l of qcLines(qc)) console.log(l);
  for (const w of result.warnings) console.log(`   warning: ${w}`);
  return qc.some((q) => q.status === 'fail') ? 1 : 0;
}

async function character(): Promise<number> {
  const write = opt('write');
  if (!rest.length) throw new Error('usage: physics character <body dir>… (a directory with body.glb and report.json)');
  const out = [];
  let failed = 0;
  for (const dir of rest) {
    const { report, passive, hold } = await characterPhysicsRun(dir);
    out.push(report);
    const target = path.join(paths.output, '_physics', 'character', report.id);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    for (const [name, svg] of Object.entries(resultPlots(passive))) fs.writeFileSync(path.join(target, `passive-${name}`), svg);
    for (const [name, svg] of Object.entries(resultPlots(hold))) fs.writeFileSync(path.join(target, `hold-${name}`), svg);
    const all = [...report.staticQc, ...report.passive.qc, ...report.hold.qc];
    if (all.some((q) => q.status === 'fail')) failed++;
    console.log(
      `${report.id}: ${report.massKg.toFixed(1)} kg (mesh ${report.meshVolumeM3.toFixed(4)} m³ × ${1030} kg/m³), ${report.segments.length} proxies, COM height ${report.com[1].toFixed(3)} m`,
    );
    console.log(
      `   balance margin ${(report.balanceMargin * 1000).toFixed(1)} mm, support ${(report.supportAreaM2 * 1e4).toFixed(0)} cm², foot clearance L ${(report.footClearance.L * 1000).toFixed(1)} R ${(report.footClearance.R * 1000).toFixed(1)} mm`,
    );
    for (const l of qcLines(report.staticQc)) console.log(l);
    for (const [name, r] of [
      ['passive ragdoll (5 s)', report.passive],
      ['pose-holding ragdoll (4 s)', report.hold],
    ] as const) {
      console.log(
        `   ${name}: COM height ${r.comHeight.start.toFixed(3)} → ${r.comHeight.end.toFixed(3)} m, travel ${(r.comTravel * 1000).toFixed(1)} mm, ${r.wallMs} ms (${r.msPerStep.toFixed(2)} ms/step)`,
      );
      for (const l of qcLines(r.qc, '      ')) console.log(l);
      for (const w of r.warnings) console.log(`      warning: ${w}`);
    }
    console.log(`   → ${path.relative(paths.root, target)}`);
  }
  if (write) writeJson(write, { schema: 'fae.physics.character-runs/1', environment: await environment(), bodyDensityKgM3: 1030, materials: RIGID_MATERIALS.length, runs: out });
  return failed ? 1 : 0;
}

const commands: Record<string, () => Promise<number>> = { bench, run, character };
const fn = cmd ? commands[cmd] : undefined;
if (!fn) {
  console.error('usage: physics bench|run|character … (see the header of src/cli/physics.ts)');
  process.exit(2);
}
fn().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(2);
  },
);
