/**
 * Physics engine command line (Stage III Parts I–II, global stage 4; opt-in, nothing here touches a production).
 *
 *   npm run physics -- bench [scenario ids…] [--solver rapier|jolt] [--write docs/physics/benchmarks/results.json]
 *   npm run physics -- run <world.json> [--solver rapier|jolt] [--no-cache]
 *   npm run physics -- character <body dir>… [--write docs/physics/benchmarks/character.json]
 *   npm run physics -- dressed <appearance dir> <out.json>
 *   npm run physics -- garment <dressed.json>… [--mode validation|preview] [--poses a,b] [--repeat] [--no-cache]
 *                                               [--images] [--write docs/physics/benchmarks/garment-regressions.json]
 *   npm run physics -- garment-bench <dir of dressed exports> [--write docs/physics/benchmarks/garment.json]
 *   npm run physics -- feet <body dir>… [--write docs/physics/benchmarks/feet.json] [--dump-world <dir>]
 *
 * bench      runs the benchmark scenarios (src/engines/physics/scenarios.ts) with their analytic checks and the
 *            physical QC P01–P15; exit code 1 if any scenario fails. A scenario the chosen solver refuses before its
 *            first step (a capability it does not have) is REFUSED: listed with the reasons, neither a pass nor a
 *            failure.
 * run        simulates a PhysicsWorldSpec JSON file (cached by input fingerprint under output/_physics/) and writes
 *            result.json, qc.json, contacts.txt and SVG plots next to it.
 * --solver   the solver adapter of bench and run (src/engines/physics/solvers.ts): rapier, the default, or jolt, an
 *            optional second rigid-body solver (docs/physics/JOLT_ADAPTER.md). The other commands always use Rapier.
 * character  builds physical proxies of a generated body (character engine output: body.glb + report.json), checks
 *            static balance and simulates a passive and a pose-holding ragdoll.
 * dressed    exports a dressed character (appearance directory with dressed.blend) in its reference poses for the
 *            garment engine (needs Blender; read-only on the character).
 * garment    runs the garment contact engine on dressed exports: the fit with layers and worn parts, the
 *            internal Stage 2 (global stage 3) measurements before and after, garment QC G01–G13. Without --mode
 *            the mode comes from FAE_GARMENT_PHYSICS and is `disabled` by default: then nothing runs. --images
 *            writes before/after pictures and cross-sections under output/_physics/garment/<character>/diagnostics/.
 * garment-bench  the nine garment benchmarks (one garment, layers, equipment, combined, several characters, four
 *            motions) on the exports e2e-01, e2e-01-field, e2e-01-helmet, e2e-02, e2e-03 of the given directory.
 * feet       simulates the pose-holding ragdoll of generated bodies as it is and with foot anchors and reports P02
 *            and P10 for both; also the loaded-foot and the release cases, and, on a body with a rig fixture
 *            (tests/fixtures/motion), a 1.2 m walk of the motion engine on its ragdoll with a part on the belt.
 * --write    stores a compact JSON (no per-sample data) for docs; output/ is never committed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { loadRenderConfig } from '../core/config.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { writeRgbPng } from '../lib/media/image.js';
import {
  GAITS,
  MAKEHUMAN_MAPPING,
  buildSkeleton,
  footSoles,
  neutralStance,
  partDrift,
  planFootsteps,
  ragdollWalk,
  stanceParams,
  synthesizeLocomotion,
  type MotionRig,
} from '../engines/motion/index.js';
import {
  GARMENT_QC_THRESHOLDS,
  LOADED_FEET,
  blendedSequence,
  contactMarkers,
  dressedLayers,
  footAnchorComparison,
  footChecks,
  footPlots,
  footStepCase,
  frameOf,
  garmentDir,
  loadCharacter,
  loadedFeetWorld,
  ragdollWorld,
  rasterLayers,
  readDressed,
  resolveGarmentMode,
  runBenchCase,
  runDressed,
  runSummary,
  sideBySide,
  sliceSvg,
  withSurfacePart,
  manifest,
  type BenchCase,
  type DiagFrame,
  type DressedPoses,
  type FootComparison,
  type GarmentRun,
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
  refusalsOf,
  solverAdapter,
  RIGID_MATERIALS,
  type SolverAdapter,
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
/** `--solver <name>`: Rapier when the option is absent; the option without a name is an error, never the default */
const chosenSolver = (): SolverAdapter => {
  const named = rest.includes('--solver');
  const id = opt('solver');
  if (named && (id === undefined || id.startsWith('--'))) throw new Error('--solver needs a name: rapier or jolt');
  return solverAdapter(id);
};
const environment = async (adapter: SolverAdapter = rapierAdapter) => ({
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  cpus: (await import('node:os')).cpus().length,
  solver: adapter.identity,
});

async function bench(): Promise<number> {
  const write = opt('write');
  const adapter = chosenSolver();
  const only = rest;
  const unknown = only.filter((id) => !SCENARIOS.some((s) => s.id === id));
  if (unknown.length) throw new Error(`unknown scenario(s): ${unknown.join(', ')}; known: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  const reports = [];
  const refused: Array<{ id: string; reasons: string[] }> = [];
  let failed = 0;
  for (const s of SCENARIOS.filter((x) => !only.length || only.includes(x.id))) {
    const reasons = refusalsOf(adapter, parseWorld(s.spec));
    if (reasons.length) {
      refused.push({ id: s.id, reasons });
      console.log(`REFUSED ${s.id}  (${adapter.identity.id} cannot run it)`);
      for (const r of reasons) console.log(`   ${r}`);
      continue;
    }
    const { report } = await runScenario(s, { adapter });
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
  console.log(`\n${reports.length - failed}/${reports.length} scenarios pass${refused.length ? `; ${refused.length} refused by ${adapter.identity.id}: ${refused.map((r) => r.id).join(', ')}` : ''}`);
  if (write)
    writeJson(write, {
      schema: 'fae.physics.benchmarks/1',
      environment: await environment(adapter),
      thresholds: QC_THRESHOLDS,
      scenarios: reports,
      ...(refused.length ? { refused } : {}),
    });
  return failed ? 1 : 0;
}

async function run(): Promise<number> {
  const noCache = flag('no-cache');
  const adapter = chosenSolver();
  const file = rest[0];
  if (!file) throw new Error('usage: physics run <world.json> [--solver rapier|jolt] [--no-cache]');
  const spec = parseWorld(JSON.parse(fs.readFileSync(file, 'utf8')));
  const { result, dir, reused } = await simulateCached(spec, { cache: !noCache, adapter });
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

/* ---------------------------------------------------------------- Part II */

async function dressed(): Promise<number> {
  const [dir, out] = rest;
  if (!dir || !out) throw new Error('usage: physics dressed <appearance dir> <out.json>');
  const blend = path.join(dir, 'dressed.blend');
  if (!fs.existsSync(blend)) throw new Error(`no dressed.blend in ${dir}`);
  const blender = findBlender(loadRenderConfig()).install;
  if (!blender) throw new Error('Blender not found (scripts/setup-blender.sh)');
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const script = path.join(paths.root, 'src', 'engines', 'physics', 'blender', 'export_dressed.py');
  const r = await runBlender(blender.path, script, [path.resolve(blend), path.resolve(out)], { onLine: (l) => l.startsWith('dressed') && console.log(l) });
  if (r.code !== 0) throw new Error(`Blender exited with ${r.code}:\n${r.lines.slice(-12).join('\n')}`);
  const d = readDressed(out);
  console.log(`wrote ${out}: ${d.appearance}, ${d.poses.length} poses, ${Object.keys(d.items).length} garments, ${Object.keys(d.equipment).length} parts`);
  return 0;
}

/** Before/after pictures (one framing) and layer cross-sections of every pose of a run. */
async function garmentImages(d: DressedPoses, run: GarmentRun): Promise<string> {
  const dir = path.join(garmentDir(d.appearance), 'diagnostics');
  fs.mkdirSync(dir, { recursive: true });
  for (const p of run.poses) {
    const r = p.result;
    const fitted = Object.fromEntries(Object.entries(r.garments).map(([id, g]) => [id, g.positions]));
    const seated = Object.fromEntries(Object.entries(r.equipment).map(([id, e]) => [id, e.positions]));
    const frame: DiagFrame = frameOf(dressedLayers(d, r.pose, { skin: 'all' }));
    let before = dressedLayers(d, r.pose, { order: run.system.layerOrder });
    let after = dressedLayers(d, r.pose, { items: fitted, equipment: seated, order: run.system.layerOrder });
    // what a renderer draws (skin under clothes masked), and all the skin (skin under the tolerance through a coarse face shows too)
    for (const skin of ['rendered', 'all'] as const) {
      before = dressedLayers(d, r.pose, { order: run.system.layerOrder, skin });
      after = dressedLayers(d, r.pose, { items: fitted, equipment: seated, order: run.system.layerOrder, skin });
      const panels = (['front', 'back'] as const).flatMap((view) => [
        rasterLayers(before, view, frame, 720, contactMarkers(d, r.pose, r.contact.before)),
        rasterLayers(after, view, frame, 720, contactMarkers(d, r.pose, r.contact.after, fitted)),
      ]);
      await writeRgbPng(sideBySide(panels), path.join(dir, `${r.pose}-before-after${skin === 'all' ? '-all-skin' : ''}.png`));
    }
    // cross-sections at the hips, the waist and the chest (fractions of the body's height in this pose)
    const zs = [0.52, 0.62, 0.74].map((f) => frame.min[2] + (frame.max[2] - frame.min[2]) * f);
    zs.forEach((z, k) =>
      fs.writeFileSync(
        path.join(dir, `${r.pose}-slice-${['hips', 'waist', 'chest'][k]}.svg`),
        sliceSvg(
          `${d.appearance} ${r.pose}`,
          [
            { label: 'before', layers: before },
            { label: 'after', layers: after },
          ],
          z,
        ),
      ),
    );
  }
  return dir;
}

async function garment(): Promise<number> {
  const write = opt('write');
  const mode = opt('mode');
  const poses = opt('poses')?.split(',');
  const repeat = flag('repeat');
  const noCache = flag('no-cache');
  const images = flag('images');
  if (!rest.length) throw new Error('usage: physics garment <dressed.json>… [--mode validation|preview] [--poses a,b] [--repeat] [--no-cache] [--images]');
  const resolved = resolveGarmentMode(mode !== undefined ? { requested: mode } : {});
  if (!resolved.solves) {
    console.log(`garment physics is ${resolved.mode} (${resolved.source}): nothing was run. Ask for a mode with --mode validation or FAE_GARMENT_PHYSICS=validation.`);
    return 0;
  }
  const out = [];
  let failed = 0;
  for (const file of rest) {
    const d = readDressed(file);
    const run = runDressed(d, { mode: mode !== undefined ? { requested: mode } : {}, ...(poses ? { poses } : {}), repeat, cache: !noCache });
    if (!run) continue;
    const rows = runSummary(run);
    console.log(
      `${run.character} (${run.mode}): layers ${run.system.layerOrder.join(' < ')}; materials ${Object.entries(run.system.materials)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
    );
    for (const i of run.system.layerIssues) console.log(`   layer issue (${i.kind}): ${i.message}`);
    for (const r of rows) {
      console.log(
        `   ${r.pose.padEnd(9)} ${r.reused ? 'reused' : 'solved'} ${String(r.ms).padStart(6)} ms  ${r.particles} particles ${r.contacts} contacts ${r.sweeps} sweeps  C5 failed ${r.c5FailedBefore.length} → ${r.c5FailedAfter.length}${
          r.c5FailedAfter.length ? ` (${r.c5FailedAfter.join(', ')})` : ''
        }  QC ${r.qc.pass} pass ${r.qc.fail} fail ${r.qc.experimental} experimental ${r.qc.notMeasured} not measured${r.qc.failed.length ? ` [${r.qc.failed.join(',')}]` : ''}`,
      );
      if (r.qc.fail) failed++;
    }
    if (images) console.log(`   pictures → ${path.relative(paths.root, await garmentImages(d, run))}`);
    out.push({
      character: run.character,
      system: run.system,
      poses: run.poses.map((p) => ({
        pose: p.result.pose,
        fingerprint: p.result.fingerprint,
        stateHash: p.result.stateHash,
        stats: {
          particles: p.result.stats.particles,
          contacts: p.result.stats.contacts,
          sweeps: p.result.stats.sweeps,
          converged: p.result.stats.converged,
          ms: Math.round(p.result.stats.ms),
          garments: p.result.stats.garments,
        },
        c5: p.result.c5,
        contact: {
          before: Object.fromEntries(Object.entries(p.result.contact.before.items).map(([id, c]) => [id, compact(c)])),
          after: Object.fromEntries(Object.entries(p.result.contact.after.items).map(([id, c]) => [id, compact(c)])),
          equipmentBefore: p.result.contact.before.equipment,
          equipmentAfter: p.result.contact.after.equipment,
        },
        seats: p.result.seats,
        qc: p.result.qc.map((q) => ({ id: q.id, status: q.status, measured: q.measured })),
      })),
    });
  }
  if (write) {
    // one line per pose: the file stays small enough to read in a diff
    const head = { schema: 'fae.physics.garment-regressions/1', engine: manifest.version, environment: await environment(), thresholds: GARMENT_QC_THRESHOLDS };
    const runs = out.map((r) => `  {"character":${JSON.stringify(r.character)},"system":${JSON.stringify(r.system)},"poses":[\n${r.poses.map((p) => `    ${JSON.stringify(p)}`).join(',\n')}\n  ]}`);
    fs.mkdirSync(path.dirname(path.resolve(write)), { recursive: true });
    fs.writeFileSync(write, `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "runs": [\n${runs.join(',\n')}\n ]\n}\n`);
    console.log(`wrote ${write}`);
  }
  return failed ? 1 : 0;
}

/** a contact measurement without its vertex lists */
const compact = (c: GarmentRun['poses'][number]['result']['contact']['before']['items'][string]) => ({
  covered: c.covered,
  pokeThrough: { vertices: c.pokeThrough.vertices, maxMm: c.pokeThrough.maxMm, regions: c.pokeThrough.regions },
  ownCover: { vertices: c.ownCover.vertices, maxMm: c.ownCover.maxMm },
  layerPoke: Object.fromEntries(Object.entries(c.layerPoke).map(([k, v]) => [k, { vertices: v.vertices, covered: v.covered, maxMm: v.maxMm }])),
  contactInside: { vertices: c.contactInside.vertices, maxMm: c.contactInside.maxMm, p90Mm: c.contactInside.p90Mm, regions: c.contactInside.regions },
  skinCrossing: { pairs: c.skinCrossing.pairs, covered: c.skinCrossing.covered, regions: c.skinCrossing.regions },
});

async function garmentBench(): Promise<number> {
  const write = opt('write');
  const dir = rest[0];
  if (!dir) throw new Error('usage: physics garment-bench <dir with e2e-01.json, e2e-01-field.json, e2e-01-helmet.json, e2e-02.json, e2e-03.json>');
  const load = (n: string) => readDressed(path.join(dir, `${n}.json`));
  const single = load('e2e-01');
  const field = load('e2e-01-field');
  const layered = load('e2e-02');
  const loose = load('e2e-03');
  // a radio-sized box on the hip of the two-layer character, pushed 3 mm into the outer garment
  const hip = (d: DressedPoses): [number, number, number] => {
    const P = d.body.positions.bind;
    let zMax = -Infinity,
      xMax = -Infinity;
    for (let i = 0; i < P.length; i += 3) zMax = Math.max(zMax, P[i + 2]);
    const z = zMax * 0.56;
    let at: [number, number, number] = [0, 0, z];
    for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i + 2] - z) < 0.01 && Math.abs(P[i + 1]) < 0.05 && P[i] > xMax) [xMax, at] = [P[i], [P[i], P[i + 1], P[i + 2]]];
    return at;
  };
  const combined = withSurfacePart(layered, { id: 'hip-box', at: hip(layered), sizeM: [0.06, 0.1, 0.03], sinkM: 0.003 });
  const cases: BenchCase[] = [
    { id: 'g1-one-garment', title: 'one character, one garment (and shoes)', inputs: [{ d: single }] },
    { id: 'g2-layers', title: 'one character, two garment layers', inputs: [{ d: layered }] },
    { id: 'g3-equipment', title: 'one character, one garment, four worn parts', inputs: [{ d: field }] },
    { id: 'g4-combined', title: 'two layers and a part on the outer layer', inputs: [{ d: combined, parts: { 'hip-box': { region: 'hip.L' } } }] },
    { id: 'g5-characters', title: 'five characters', inputs: [single, field, load('e2e-01-helmet'), layered, loose].map((d) => ({ d })) },
    {
      id: 'g6-sequence',
      title: 'pose sequence: 9 frames blended stand → walk → reach (large change per frame)',
      inputs: [{ d: blendedSequence(single, ['stand', 'walk', 'reach'], 4) }],
      sequence: true,
    },
    // the same on the garments whose poses are furthest apart: a loose collar and sleeve, and two layers at a bent hip
    {
      id: 'g7-sequence-loose',
      title: 'pose sequence: 17 frames blended stand → walk → reach, loose garment',
      inputs: [{ d: blendedSequence(loose, ['stand', 'walk', 'reach'], 8) }],
      sequence: true,
    },
    {
      id: 'g8-sequence-layers',
      title: 'pose sequence: 9 frames blended stand → sit, two garment layers',
      inputs: [{ d: blendedSequence(layered, ['stand', 'sit'], 8) }],
      sequence: true,
    },
    {
      id: 'g9-sequence-second',
      title: 'pose sequence: the 25 frames of a second at 24 frames per second, stand → sit, two garment layers',
      inputs: [{ d: blendedSequence(layered, ['stand', 'sit'], 24) }],
      sequence: true,
    },
  ];
  const reports = [];
  for (const c of cases) {
    const { report } = runBenchCase(c);
    reports.push(report);
    console.log(
      `${c.id}: ${report.poses} poses, ${report.particles.mean} particles, ${report.contacts.mean} contacts, ${report.sweeps.mean} sweeps, ${report.rounds.mean} rounds; ms mean ${report.ms.mean} median ${report.ms.median} p95 ${report.ms.p95}; rss ${report.memory.peakRssMB} MB; cache ${(report.cache.hitRate * 100).toFixed(0)} % (${report.cache.meanHitMs} ms); converged ${report.stability.converged}/${report.stability.of} settled ${report.stability.settled}/${report.stability.of} repeatable ${report.stability.repeatable}/${report.stability.of}; QC fail ${report.qc.fail}${report.qc.failed.length ? ` [${report.qc.failed.join(', ')}]` : ''}${report.stepM !== undefined ? `; largest step from the input ${(report.stepM * 1000).toFixed(2)} mm, pop ${(report.popM! * 1000).toFixed(2)} mm, there and back over 2 mm ${report.back!.count} times` : ''}`,
    );
  }
  if (write) writeJson(write, { schema: 'fae.physics.garment-benchmarks/1', engine: manifest.version, environment: await environment(), thresholds: GARMENT_QC_THRESHOLDS, cases: reports });
  return 0;
}

const footRow = (c: FootComparison) =>
  [c.original, c.anchored].map((r) => ({
    label: r.label,
    anchors: r.anchors,
    P02: { status: r.p02.status, measured: r.p02.measured, threshold: r.p02.threshold },
    P10: { status: r.p10.status, measured: r.p10.measured, threshold: r.p10.threshold },
    failed: r.failed,
    feet: r.feet,
    fingerprint: r.fingerprint,
    stateHash: r.stateHash,
    wallMs: r.wallMs,
  }));

/** The motion engine's walk (1.2 m, three or four steps) on a pose-holding ragdoll, when the body has a rig fixture. */
function walkOn(id: string, hold: ReturnType<typeof ragdollWorld>) {
  const file = path.join(paths.root, 'tests', 'fixtures', 'motion', `${id === 'e2e-01-standard' ? 'makehuman' : id}-rig.json`);
  if (!fs.existsSync(file)) return undefined;
  const rig = JSON.parse(fs.readFileSync(file, 'utf8')) as MotionRig & { ground: number };
  const skel = buildSkeleton(rig, MAKEHUMAN_MAPPING);
  const sp = stanceParams(skel, rig.ground);
  const soles = footSoles(skel, rig.ground);
  const stand = neutralStance(skel, sp, { x: 0, y: 0, heading: 0 });
  const plan = planFootsteps(sp, stand.feet, { x: 0, y: -1.2, heading: 0 }, GAITS.walk);
  const fps = 60;
  return { steps: plan.steps.length, ...ragdollWalk(skel, rig.ground, soles, synthesizeLocomotion(skel, sp, plan, soles, { fps, base: stand.pose }), hold, { fps, id: `${id}-walk` }) };
}

async function feet(): Promise<number> {
  const write = opt('write');
  const dump = opt('dump-world');
  const FEET = { L: 'foot.L', R: 'foot.R', ground: 'ground' };
  const out = [];
  let failed = 0;
  const print = (c: FootComparison) => {
    for (const r of [c.original, c.anchored])
      console.log(
        `   ${r.label.padEnd(9)} P02 ${r.p02.status.padEnd(4)} ${r.p02.measured} | P10 ${r.p10.status.padEnd(4)} ${r.p10.measured} | drift mm ${r.feet.map((f) => (f.maxDriftM * 1000).toFixed(2)).join(' / ')} | rate mm/s ${r.feet
          .map((f) => (f.driftRateMS * 1000).toFixed(2))
          .join(' / ')} | failed ${r.failed.join(',') || '—'} | ${r.wallMs} ms`,
      );
  };
  for (const dir of rest) {
    const { proxies, skeleton } = loadCharacter(dir);
    const world = ragdollWorld(proxies, skeleton, { holdPose: true, durationS: 4 });
    if (dump) writeJson(path.join(dump, `ragdoll-hold-${proxies.id}.json`), world);
    const c = await footAnchorComparison(world, FEET);
    console.log(`${proxies.id}: ${c.intervals.length} planted intervals`);
    print(c);
    const target = path.join(paths.output, '_physics', 'feet', proxies.id);
    fs.mkdirSync(target, { recursive: true });
    for (const [name, svg] of Object.entries(footPlots(world, c, FEET, { penetrationM: QC_THRESHOLDS.restingPenetration, slideM: QC_THRESHOLDS.footSlide })))
      fs.writeFileSync(path.join(target, name), svg);
    if (c.anchored.failed.includes('P02') || c.anchored.failed.includes('P10')) failed++;
    out.push({ id: proxies.id, source: 'pose-holding ragdoll of the generated body, 4 s', intervals: c.intervals, runs: footRow(c) });

    const walk = walkOn(proxies.id, world);
    if (!walk) continue;
    const w = await footAnchorComparison(walk.world, walk.feet, { tracks: walk.tracks });
    console.log(`${proxies.id}, ${walk.steps} steps of a walk: planted ${w.intervals.map((i) => `${i.foot} ${i.fromS.toFixed(2)}–${i.untilS?.toFixed(2) ?? 'end'} s`).join(', ')}`);
    print(w);
    const runs = footRow(w).map((row, i) => {
      const run = [w.original, w.anchored][i];
      const checks = footChecks(w.world, run, walk.feet, walk.tracks);
      const partDriftM = partDrift(walk.part, run.result.samples);
      console.log(`   ${run.label.padEnd(9)} ${checks.map((k) => `${k.id} ${k.status} ${k.measured}`).join(' | ')} | part on the belt drifts ${(partDriftM * 1000).toFixed(3)} mm`);
      if (i === 1 && (checks.some((k) => k.status === 'fail') || run.p02.status === 'fail' || partDriftM > 0.001)) failed++;
      return { ...row, checks, partDriftM };
    });
    out.push({
      id: `${proxies.id}-walk`,
      source: `${walk.steps} steps of the motion engine's walk (1.2 m), the pelvis and legs kinematic, the feet, the body above and a 0.25 kg part on the belt simulated`,
      intervals: w.intervals,
      runs,
    });
  }
  // the mechanism, isolated: a light foot under a heavy load, and a heavy foot under the same load
  for (const [id, o] of [
    ['loaded-feet-0.9kg-under-32kg', { footMassKg: 0.9, loadKg: 32 }],
    ['loaded-feet-8kg-under-32kg', { footMassKg: 8, loadKg: 32 }],
  ] as const) {
    const world = loadedFeetWorld({ ...o, id });
    const c = await footAnchorComparison(world, LOADED_FEET);
    console.log(`${id}:`);
    print(c);
    out.push({ id, source: 'two box feet, each rigidly under a load of its own, 2 s', intervals: c.intervals, runs: footRow(c) });
  }
  // release: a step. The anchors follow the animation's track; `never released` is the same step with the foot said to be planted throughout.
  const step = footStepCase();
  for (const [id, tracks] of [
    ['foot-step', step.tracks],
    ['foot-step-never-released', step.never],
  ] as const) {
    const c = await footAnchorComparison({ ...step.world, id }, LOADED_FEET, { tracks });
    console.log(`${id}: planted ${c.intervals.map((i) => `${i.foot} ${i.fromS.toFixed(2)}–${i.untilS?.toFixed(2) ?? 'end'} s`).join(', ')}`);
    print(c);
    const last = c.anchored.result.samples[c.anchored.result.samples.length - 1].bodies['foot.L'].p;
    const checks = footChecks(c.world, c.anchored, LOADED_FEET, step.tracks);
    for (const k of checks) console.log(`   ${k.id} ${k.status.padEnd(4)} ${k.name}: ${k.measured} (${k.threshold})`);
    console.log(`   left foot ends at z = ${(last[2] * 1000).toFixed(1)} mm (the leg at 300 mm)`);
    out.push({
      id,
      source: 'left foot lifted, carried 0.3 m forward and set down by a kinematic leg, 2.6 s',
      intervals: c.intervals,
      leftFootEndZM: last[2],
      checksAnchored: checks,
      runs: footRow(c),
    });
  }
  if (write)
    writeJson(write, {
      schema: 'fae.physics.foot-anchoring/1',
      engine: manifest.version,
      environment: await environment(),
      thresholds: { restingPenetrationM: QC_THRESHOLDS.restingPenetration, footSlideM: QC_THRESHOLDS.footSlide },
      // each case names its engine: a merge of two records keeps one header and the cases of both
      cases: out.map(({ id, ...c }) => ({ id, engine: manifest.version, ...c })),
    });
  return failed ? 1 : 0;
}

const commands: Record<string, () => Promise<number>> = { bench, run, character, dressed, garment, 'garment-bench': garmentBench, feet };
const fn = cmd ? commands[cmd] : undefined;
if (!fn) {
  console.error('usage: physics bench|run|character|dressed|garment|garment-bench|feet … (see the header of src/cli/physics.ts)');
  process.exit(2);
}
fn().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(2);
  },
);
