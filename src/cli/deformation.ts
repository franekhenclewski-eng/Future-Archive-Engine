/**
 * Deformation engine command line (Stage III Part III, global stage 4; opt-in, nothing here touches a production or a
 * character's files).
 *
 *   npm run deformation -- export <character dir>…                 (needs Blender)
 *   npm run deformation -- run <id>… [--mode validation|preview] [--skinning linear|dual-quaternion|hybrid]
 *                                    [--correctives default|none|<id,id>] [--psd <model.json>] [--no-cache]
 *   npm run deformation -- measure <id>… [--run <run dir>]            (needs Blender)
 *   npm run deformation -- bench <id>… [--write docs/deformation/benchmarks/skinning.json]
 *   npm run deformation -- temporal <id>… [--frames 24] [--seed 1] [--correctives …] [--psd <model.json>] [--write docs/deformation/benchmarks/temporal.json]
 *   npm run deformation -- jumps <id>:<from|bind>:<to>:<frame>|<id>:random:<seed>:<frame>… [--frames 24] [--sub 8] [--write docs/deformation/benchmarks/temporal-jumps.json]
 *   npm run deformation -- perf <id>… [--repeats 3] [--write docs/deformation/benchmarks/performance.json]
 *   npm run deformation -- joints <id>… [--write docs/deformation/benchmarks/joint-volume-part4.json]
 *   npm run deformation -- psd <id> [--write docs/deformation/benchmarks/pose-space.json]
 *   npm run deformation -- part2 <dressed.json>… [--correctives default|none] [--write docs/deformation/benchmarks/part2-gate.json]
 *   npm run deformation -- diagnose <id>… [--run <run dir>] [--write <file>]
 *   npm run deformation -- track <id>… [--correctives …] [--options <json>] [--temporal per-pose|path-envelope|key-blend] [--every 1] [--limit N] [--pairs] [--output-pairs] [--output-contact] [--watch v,v…] [--write <file>]
 *   npm run deformation -- bisect <id>:<frame>… [--t0 0] [--t1 1] [--halvings 24] [--correctives …] [--options <json>] [--write <file>]
 *   npm run deformation -- substep <id>:<frame>… [--t0 0] [--t1 1] [--k 16] [--correctives …] [--options <json>] [--write <file>]
 *   npm run deformation -- gain <id>:<frame>:<t>… [--delta 1e-3] [--correctives …] [--options <json>] [--write <file>]
 *   npm run deformation -- h1 <id>:<frame>… [--correctives …] [--options <json>] [--write <file>]
 *
 * export   rebuilds the generated body and its unproportioned reference in Blender from the character's request.json
 *          and result.json and writes the rig export to output/_deformation/<id>/rig/ (read-only on the character).
 * run      deforms the generated body in the six C10 poses and compares the C10 mirror (TypeScript) with the
 *          reference body as Blender deformed it; writes output/_deformation/<id>/runs/<mode>-<fingerprint>/. Without --mode
 *          the mode comes from FAE_DEFORMATION and is `disabled` by default: then nothing runs.
 * measure  the authoritative C10: body_gen.deformation in Blender on the engine's positions of a run (default: the
 *          latest run of either mode, latest-run.txt), the unproportioned reference measured in the same Blender session; prints the 24
 *          C10 checks with the production rule (c10Checks) before and after.
 * bench    skinning benchmark: LBS, DQS, hybrid and per-part hybrid on the C10 measures, with and without the
 *          correctives, against the Blender DQS reference; timings.
 * temporal deforms interpolated sequences (bind → pose, pose → pose, and a seeded random path through blends of the
 *          C10 poses) and reports frame-to-frame continuity of the corrections (jumps), and repeatability. Takes the
 *          corrective flags of run (--correctives, --psd).
 * jumps    splits one frame step of a sequence into sub-steps and deforms it with the stack and with each corrective
 *          alone: where the largest correction change happens, against the vertex's own motion, and which corrective
 *          decision changed (a switch, not a fast motion, keeps its size however small the sub-step).
 * perf     timing and memory per body: preparation, skinning per mode, corrective stacks of growing size per pose,
 *          and one level of subdivision for mesh-density scaling.
 * psd      trains the pose-space corrective on a procedural pose grid (never on the C10 poses) from the solver
 *          correctives and measures it on the C10 poses it did not see.
 * part2    the Stage III Part II regression gate with corrected skin: the engine's correction (deformed − skinned) is
 *          added to the body of each dressed export (output/_physics/dressed/, bind pose unchanged), the garment engine
 *          runs in validation mode into output/_deformation/part2/ (never the physics default path), and every C5
 *          check and every garment QC check (G01–G13, equipment G10/G11 included) is compared per id with
 *          docs/physics/benchmarks/garment-regressions.json; the largest correction per body part is recorded (feet and
 *          head should stay at zero). With --correctives none the bodies are unchanged and every fingerprint and state
 *          hash must equal the registry.
 * diagnose where each pose's C10 measures come from (mirror): new intersecting pairs by bone pair and by kind of
 *          contact, folded faces by bone, and the extreme edges, for the reference, the generated body as Blender
 *          skinned it, and (if the body has a run) the engine's positions of the latest run or --run.
 * track    (Part V, H1) deforms every frame of the motion engine's reference cup track, built on the body's own rig
 *          export with the root at identity (the correctives are geometric, so a rigid placement changes nothing):
 *          per-step correction change against the skin's motion, per-region maxima (head = the Part V safe boundary),
 *          trajectories of --watch vertices and, with --pairs, the history of intersecting pairs on the skinned input.
 *          --output-pairs and --output-contact measure the corrected skin itself: new pairs, contact depth, folded faces.
 * bisect   halves one frame step of that track (frame f = poses f−1 → f) where the correction changes most:
 *          continuous (shrinks with the interval) or jump.
 * substep  splits one frame step into k sub-steps: per-sub-step maxima and the correction's path against its net change.
 * gain     finite-difference gain of the correction at time t within a frame step.
 *
 * h1       the H1 criterion (docs/deformation/TEMPORAL.md §10.1) at the named frame steps.
 *
 * --temporal says how the correction behaves in time on a track (track, bisect, substep, gain, h1): per-pose (default)
 * solves it at every instant, path-envelope solves it at whole frames and keeps its change from frame to frame inside a budget
 * of the skin's own motion, key-blend solves it at whole frames and blends those.
 * --correctives takes ids or id@version (e.g. tension-relax,skin-contact@3.0.0); --options is a JSON object
 * {"<id>": {…options}} merged into the named correctives' options.
 */
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { loadRenderConfig } from '../core/config.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { characterSystem } from '../engines/character/index.js';
import {
  H1_CRITERION,
  POSE_SPACE_VERSION,
  SKINNING_MODES,
  benchSkinning,
  bisectStep,
  h1Step,
  correctionGain,
  correctiveSpecFromArg,
  deformTrack,
  interpolatePose,
  jointBench,
  partMask,
  subStepPath,
  bodyFromExport,
  c10Topology,
  deformPose,
  deformationConfig,
  diagnoseC10Pose,
  jumpProbe,
  measureC10Pose,
  partOfBone,
  perfScaling,
  poseSpaceModelFromJson,
  poseSpaceModelToJson,
  prepareBody,
  psdExperiment,
  readRigExport,
  resolveDeformationMode,
  runDeformation,
  skinPose,
  temporalSequence,
  type C10PoseDiagnosis,
  type CorrectionSample,
  TEMPORAL_MODES,
  trackCorrectionAt,
  trackDeformer,
  type PoseTrack,
  type ProbeFrame,
  type C10PoseMeasure,
  type DeformationConfig,
  type DeformationConfigInput,
  type PoseSpaceModel,
  type RigExport,
  type SkinningMode,
} from '../engines/deformation/index.js';
import { readDressed, runDressed } from '../engines/physics/index.js';
import { MAKEHUMAN_MAPPING, buildSkeleton, cupScenario, poseMatrices, referenceCupSpec, trackHash, type MotionPose } from '../engines/motion/index.js';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string): boolean => args.includes(name);
const valued = new Set([
  '--mode',
  '--skinning',
  '--correctives',
  '--options',
  '--temporal',
  '--psd',
  '--run',
  '--write',
  '--frames',
  '--seed',
  '--repeats',
  '--sub',
  '--every',
  '--limit',
  '--watch',
  '--t0',
  '--t1',
  '--halvings',
  '--k',
  '--delta',
]);
const positional = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !valued.has(all[i - 1] ?? ''));

const root = (id: string): string => path.join(paths.output, '_deformation', id);
const rigDir = (id: string): string => path.join(root(id), 'rig');

function loadExport(id: string): RigExport {
  const dir = rigDir(id);
  if (!fs.existsSync(path.join(dir, 'rig.json'))) throw new Error(`no rig export for ${id} at ${dir}: run "npm run deformation -- export <character dir>" first`);
  return readRigExport(dir);
}

const C10_ORDER = ['P0', 'stand', 'walk', 'sit', 'reach', 'overhead'];

type Measures = Record<string, { foldedFaces: number; newIntersections: number; edgeStretch: { min: number; max: number } }>;

function checksOf(generated: Measures, reference: Measures): ReturnType<typeof characterSystem.c10Checks> {
  return characterSystem.c10Checks({ generated, reference } as unknown as characterSystem.GeneratedDeformation);
}

function printChecks(label: string, before: ReturnType<typeof characterSystem.c10Checks>, after: ReturnType<typeof characterSystem.c10Checks>): void {
  const pass = (l: typeof before) => l.filter((c) => c.pass).length;
  console.log(`${label}: ${pass(before)}/${before.length} before, ${pass(after)}/${after.length} after`);
  for (let i = 0; i < after.length; i++) {
    const b = before[i],
      a = after[i];
    const mark = b.pass === a.pass ? (a.pass ? '  ' : 'xx') : a.pass ? '+ ' : '- ';
    if (!a.pass || !b.pass) console.log(`  ${mark} ${a.id.padEnd(22)} ${String(b.measured).padStart(8)} → ${String(a.measured).padStart(8)}  ${a.limit}`);
  }
}

function mirrorMeasures(ex: RigExport, which: 'generated' | 'reference', positions: (pose: string) => ArrayLike<number>): Record<string, C10PoseMeasure> {
  const b = ex[which];
  const topo = c10Topology(b.faces, ex.labels, b.bind);
  const index = new Map(b.rig.bones.map((n, i) => [n, i] as [string, number]));
  return Object.fromEntries(C10_ORDER.map((p) => [p, measureC10Pose(topo, positions(p), b.rig.rest, b.poses[p].boneMatrices, index)]));
}

function configFromArgs(): DeformationConfigInput {
  const skinning = (flag('--skinning') ?? 'dual-quaternion') as SkinningMode;
  if (!(SKINNING_MODES as readonly string[]).includes(skinning)) throw new Error(`--skinning: one of ${SKINNING_MODES.join(', ')}`);
  const c = flag('--correctives') ?? 'default';
  const input: DeformationConfigInput = { skinning };
  const temporal = flag('--temporal');
  if (temporal !== undefined) {
    const mode = TEMPORAL_MODES.find((m) => m === temporal);
    if (!mode) throw new Error(`--temporal: one of ${TEMPORAL_MODES.join(', ')}`);
    input.temporal = mode;
  }
  if (c === 'none') input.correctives = [];
  else if (c !== 'default') input.correctives = c.split(',').map((arg) => correctiveSpecFromArg(arg));
  const extra = flag('--options');
  if (extra) {
    const parsed = JSON.parse(extra) as Record<string, Record<string, unknown>>;
    const list = input.correctives ?? deformationConfig({}).correctives.map((s) => ({ ...s, options: { ...s.options } }));
    for (const [id, o] of Object.entries(parsed)) {
      const [spec, second] = list.filter((s) => s.id === id);
      if (!spec) throw new Error(`--options: corrective ${id} is not in the stack`);
      if (second) throw new Error(`--options: the stack has more than one ${id}; name the stack with --correctives`);
      spec.options = { ...spec.options, ...o };
    }
    input.correctives = list;
  }
  const psd = flag('--psd');
  if (psd) input.correctives = [...(input.correctives ?? []), { id: 'pose-space', version: POSE_SPACE_VERSION, enabled: true, options: { model: path.basename(psd) } }];
  return input;
}

/** The pose-space model named by --psd, keyed as configFromArgs() names it. */
function modelsFromArgs(): Record<string, PoseSpaceModel> {
  const psd = flag('--psd');
  return psd ? { [path.basename(psd)]: poseSpaceModelFromJson(JSON.parse(fs.readFileSync(psd, 'utf8')), psd) } : {};
}

async function exportCmd(): Promise<void> {
  const blender = findBlender(loadRenderConfig()).install;
  if (!blender) throw new Error('export needs Blender (scripts/setup-blender.sh)');
  const script = path.join(paths.root, 'src/engines/deformation/blender/rig_tool.py');
  for (const dir of positional) {
    const request = path.resolve(dir, 'request.json');
    const result = path.resolve(dir, 'result.json');
    if (!fs.existsSync(request) || !fs.existsSync(result)) throw new Error(`${dir}: request.json and result.json are needed`);
    const id = JSON.parse(fs.readFileSync(request, 'utf8')).id as string;
    const out = rigDir(id);
    const r = await runBlender(blender.path, script, ['export', request, result, out], { onLine: (l) => l.startsWith('EXPORT_OK') && console.log(l) });
    if (r.code !== 0) throw new Error(`export of ${id} failed (Blender exit ${r.code})`);
    fs.writeFileSync(path.join(out, 'source.json'), JSON.stringify({ character: path.resolve(dir), request, result }, null, 1));
  }
}

function runCmd(): void {
  const mode = resolveDeformationMode({ requested: flag('--mode') });
  if (!mode.runs) {
    console.log(`deformation: mode ${mode.mode} (${mode.source}); nothing runs. Use --mode validation or FAE_DEFORMATION=validation.`);
    return;
  }
  for (const id of positional) {
    const ex = loadExport(id);
    const config = deformationConfig(configFromArgs());
    const models = modelsFromArgs();
    const poses = C10_ORDER.map((p) => ({ name: p, boneMatrices: ex.generated.poses[p].boneMatrices }));
    const t0 = performance.now();
    const run = runDeformation(bodyFromExport(ex), config, poses, { dir: (fp) => path.join(root(id), 'runs', `${mode.mode}-${fp}`), cache: !has('--no-cache'), models, source: `${id} ${mode.mode}` });
    const dir = run.dir as string;
    const ms = performance.now() - t0;
    const deformed = new Map(run.poses.map((p) => [p.pose, p.positions]));
    const ref = mirrorMeasures(ex, 'reference', (p) => ex.reference.poses[p].blenderDqs);
    const before = mirrorMeasures(ex, 'generated', (p) => ex.generated.poses[p].blenderDqs);
    const after = mirrorMeasures(ex, 'generated', (p) => deformed.get(p) as Float64Array);
    printChecks(`${id} C10 mirror (${config.skinning}; ${config.correctives.map((c) => c.id).join(' + ') || 'no correctives'})`, checksOf(before, ref), checksOf(after, ref));
    for (const p of run.poses)
      console.log(
        `  ${p.pose.padEnd(9)} max correction ${(p.maxCorrection * 1000).toFixed(1)} mm  ${p.correctives.map((c) => `${c.id}: ${c.movedVertices} v, max ${(c.maxDisplacement * 1000).toFixed(1)} mm, ${Math.round(c.ms)} ms`).join('; ')}${p.outOfRange.length ? `  OUT OF RANGE ${p.outOfRange.join(', ')}` : ''}`,
      );
    console.log(`  ${run.cached ? 'cached' : 'computed'} in ${(ms / 1000).toFixed(1)} s → ${path.relative(paths.root, dir)}`);
    fs.writeFileSync(path.join(root(id), 'latest-run.txt'), dir);
  }
}

async function measureCmd(): Promise<void> {
  const blender = findBlender(loadRenderConfig()).install;
  if (!blender) throw new Error('measure needs Blender (scripts/setup-blender.sh)');
  const script = path.join(paths.root, 'src/engines/deformation/blender/rig_tool.py');
  for (const id of positional) {
    const source = JSON.parse(fs.readFileSync(path.join(rigDir(id), 'source.json'), 'utf8')) as { request: string; result: string };
    const run = flag('--run') ?? fs.readFileSync(path.join(root(id), 'latest-run.txt'), 'utf8').trim();
    const out = path.join(run, 'c10-blender.json');
    const r = await runBlender(blender.path, script, ['measure', source.request, source.result, path.join(run, 'positions.json'), out], {
      onLine: (l) => l.startsWith('MEASURE_OK') && console.log(l),
    });
    if (r.code !== 0) throw new Error(`measure of ${id} failed (Blender exit ${r.code})`);
    const m = JSON.parse(fs.readFileSync(out, 'utf8')) as { reference: Measures; generated: Measures; corrected: Measures };
    const stored = JSON.parse(fs.readFileSync(source.result, 'utf8')) as { deformation: { generated: Measures; reference: Measures } };
    // values compared, not key order: body_gen writes the stored result's poses in another key order
    const same = (a: Measures, b: Measures) => C10_ORDER.every((p) => isDeepStrictEqual(a[p], b[p]));
    console.log(`${id}: Blender re-measure equals result.json — generated ${same(m.generated, stored.deformation.generated)}, reference ${same(m.reference, stored.deformation.reference)}`);
    printChecks(`${id} C10 (Blender, body_gen.deformation)`, checksOf(m.generated, m.reference), checksOf(m.corrected, m.reference));
  }
}

const DRESSED_TO_C10: Record<string, string> = { stand: 'stand', walk: 'walk', sit: 'sit', reach: 'reach', overhead: 'overhead', present: 'P0' };

/**
 * The rig export whose generated bind pose is the dressed export's body (same vertex count, within the export rounding).
 * An export that cannot be read (older than the format, cut short) belongs to some body of the output directory, not
 * necessarily to this one: it is passed over, and named if no other export matches.
 */
function rigForBind(bind: number[]): { id: string; ex: RigExport } {
  const base = path.join(paths.output, '_deformation');
  const unreadable: string[] = [];
  for (const id of fs.existsSync(base) ? fs.readdirSync(base).sort() : []) {
    if (!fs.existsSync(path.join(base, id, 'rig', 'rig.json'))) continue;
    let ex: RigExport;
    try {
      ex = readRigExport(path.join(base, id, 'rig'));
    } catch {
      unreadable.push(id);
      continue;
    }
    const b = ex.generated.bind;
    if (b.length !== bind.length) continue;
    let worst = 0;
    for (let i = 0; i < b.length; i++) worst = Math.max(worst, Math.abs(b[i] - bind[i]));
    if (worst < 2e-5) return { id, ex };
  }
  throw new Error(`no rig export matches this dressed body: export its character first${unreadable.length ? ` (passed over, not readable: ${unreadable.join(', ')})` : ''}`);
}

interface RegistryPose {
  pose: string;
  fingerprint: string;
  stateHash: string;
  c5: { after: Array<{ id: string; measured: number; pass: boolean }> };
  qc: Array<{ id: string; status: string }>;
}

function part2Cmd(): void {
  const registry = JSON.parse(fs.readFileSync(path.join(paths.root, 'docs/physics/benchmarks/garment-regressions.json'), 'utf8')) as { runs: Array<{ character: string; poses: RegistryPose[] }> };
  const input = configFromArgs();
  const config = deformationConfig(input);
  const root = path.join(paths.output, '_deformation', 'part2', config.correctives.length ? 'corrected' : 'identity');
  const report: Array<Record<string, unknown>> = [];
  let failing = 0,
    total = 0,
    broke = 0,
    fixed = 0,
    g07 = 0,
    g13 = 0,
    mismatched = 0,
    poses = 0;
  const qcWorse: string[] = [];
  for (const file of positional) {
    const d = readDressed(file);
    const { id, ex } = rigForBind(d.body.positions.bind);
    const prepared = prepareBody(bodyFromExport(ex));
    const positions: Record<string, number[]> = { ...d.body.positions };
    const corrections: Record<string, number> = {};
    const byPart: Record<string, Record<string, number>> = {};
    const parts = ex.labels.map(partOfBone);
    for (const [dp, cp] of Object.entries(DRESSED_TO_C10)) {
      if (!positions[dp]) continue;
      const bones = ex.generated.poses[cp].boneMatrices;
      const { skinned } = skinPose(prepared, config, bones);
      const X = deformPose(prepared, config, { name: cp, boneMatrices: bones }).positions;
      let worst = 0;
      positions[dp] = positions[dp].map((x, i) => {
        const delta = X[i] - skinned[i];
        if (delta === 0) return x;
        worst = Math.max(worst, Math.abs(delta));
        return Math.round((x + delta) * 1e5) / 1e5;
      });
      corrections[dp] = +(worst * 1000).toFixed(2);
      // the largest correction per body part (feet and head must stay at zero: foot anchoring and the face read them)
      const part: Record<string, number> = {};
      for (let v = 0; v < parts.length; v++) {
        const d = Math.hypot(X[v * 3] - skinned[v * 3], X[v * 3 + 1] - skinned[v * 3 + 1], X[v * 3 + 2] - skinned[v * 3 + 2]);
        part[parts[v]] = Math.max(part[parts[v]] ?? 0, +(d * 1000).toFixed(2));
      }
      byPart[dp] = part;
    }
    const derived = { ...d, body: { ...d.body, positions } };
    const run = runDressed(derived, { mode: { requested: 'validation' }, root, cache: false, repeat: true });
    if (!run) throw new Error('garment engine did not run');
    const reg = registry.runs.find((r) => r.character === d.appearance);
    if (!reg) throw new Error(`no registry entry for ${d.appearance}`);
    for (const p of run.poses) {
      const r = p.result;
      const c = reg.poses.find((x) => x.pose === r.pose);
      if (!c) throw new Error(`no registry pose ${d.appearance} ${r.pose}`);
      poses++;
      const same = r.fingerprint === c.fingerprint && r.stateHash === c.stateHash;
      if (!same) mismatched++;
      const checks = r.c5.after.map((k) => {
        const before = c.c5.after.find((x) => x.id === k.id);
        total++;
        if (!k.pass) failing++;
        if (before?.pass && !k.pass) broke++;
        if (before && !before.pass && k.pass) fixed++;
        return { id: k.id, before: before?.measured ?? null, after: k.measured, passBefore: before?.pass ?? null, pass: k.pass };
      });
      const status = (id: string) => r.qc.find((q) => q.id === id)?.status;
      if (status('G07') !== 'pass') g07++;
      if (status('G13') !== 'pass') g13++;
      // every garment QC check (G01–G13, equipment G10/G11 included) that passed in the registry must still pass
      const qc = Object.fromEntries(r.qc.map((q) => [q.id, q.status]));
      for (const q of c.qc) if (q.status === 'pass' && qc[q.id] !== 'pass') qcWorse.push(`${d.appearance} ${r.pose} ${q.id} pass → ${qc[q.id]}`);
      const changed = checks.filter((k) => !k.pass || k.passBefore === false || k.before !== k.after);
      for (const k of changed)
        console.log(
          `  ${d.appearance} ${r.pose.padEnd(9)} ${k.id.padEnd(48)} ${String(k.before).padStart(8)} → ${String(k.after).padStart(8)} ${k.pass ? 'pass' : 'FAIL'}${k.passBefore && !k.pass ? '  (was passing)' : ''}`,
        );
      report.push({
        character: d.appearance,
        body: id,
        pose: r.pose,
        correctionMm: corrections[r.pose] ?? 0,
        correctionByPartMm: byPart[r.pose] ?? {},
        sameFingerprintAsRegistry: same,
        g07: status('G07'),
        g13: status('G13'),
        qc,
        c5: checks,
      });
    }
  }
  for (const w of qcWorse) console.log(`  QC ${w}`);
  console.log(
    `C5 ${total - failing}/${total} pass (${failing} failing; ${broke} broke, ${fixed} fixed vs registry); G07 failing in ${g07} poses, G13 in ${g13}; garment QC checks no longer passing: ${qcWorse.length}; fingerprint/state equal to registry in ${poses - mismatched}/${poses} poses`,
  );
  writeJson(flag('--write'), {
    correctives: config.correctives.map((c) => `${c.id}@${c.version}`),
    summary: { c5Checks: total, c5Failing: failing, broke, fixed, g07FailingPoses: g07, g13FailingPoses: g13, qcNoLongerPassing: qcWorse, poses, sameFingerprint: poses - mismatched },
    poses: report,
  });
}

/** The positions of every pose of a run directory (positions.json + positions.bin). */
function readRunPositions(dir: string): Map<string, Float64Array> {
  const layout = JSON.parse(fs.readFileSync(path.join(dir, 'positions.json'), 'utf8')) as { vertexCount: number; poses: string[] };
  const buf = fs.readFileSync(path.join(dir, 'positions.bin'));
  const all = new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const n = layout.vertexCount * 3;
  return new Map(layout.poses.map((p, i) => [p, all.slice(i * n, (i + 1) * n)]));
}

function diagnoseCmd(): unknown[] {
  return positional.map((id) => {
    const ex = loadExport(id);
    const latest = path.join(root(id), 'latest-run.txt');
    const runDir = flag('--run') ?? (fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : undefined);
    const after = runDir ? readRunPositions(runDir) : undefined;
    const index = new Map(ex.generated.rig.bones.map((n, i) => [n, i] as [string, number]));
    const topo = { generated: c10Topology(ex.generated.faces, ex.labels, ex.generated.bind), reference: c10Topology(ex.reference.faces, ex.labels, ex.reference.bind) };
    const diag = (which: 'generated' | 'reference', pose: string, X: ArrayLike<number>): C10PoseDiagnosis => {
      const b = ex[which];
      return diagnoseC10Pose(topo[which], measureC10Pose(topo[which], X, b.rig.rest, b.poses[pose].boneMatrices, index), ex.labels);
    };
    const mm = (x: number) => (x * 1000).toFixed(2);
    console.log(`${id}${runDir ? ` (after: ${path.relative(paths.root, runDir)})` : ' (no run: before and reference only)'}`);
    const poses = C10_ORDER.map((pose) => {
      const reference = diag('reference', pose, ex.reference.poses[pose].blenderDqs);
      const before = diag('generated', pose, ex.generated.poses[pose].blenderDqs);
      const corrected = after?.get(pose) ? diag('generated', pose, after.get(pose) as Float64Array) : undefined;
      const kinds = (d: C10PoseDiagnosis) =>
        Object.entries(d.pairsByKind)
          .filter(([, n]) => n > 0)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ') || 'none';
      console.log(`  ${pose}`);
      console.log(`    new pairs by kind  reference: ${kinds(reference)} | before: ${kinds(before)}${corrected ? ` | after: ${kinds(corrected)}` : ''}`);
      const keys = [...new Set([...Object.keys(before.pairsByBone), ...Object.keys(reference.pairsByBone)])];
      const diff = keys
        .map((k) => [k, before.pairsByBone[k] ?? 0, reference.pairsByBone[k] ?? 0] as const)
        .filter(([, g, r]) => g !== r)
        .sort((a, b) => b[1] - b[2] - (a[1] - a[2]));
      for (const [k, g, r] of diff.slice(0, 6)) console.log(`    pairs ${k.padEnd(34)} generated ${g}, reference ${r}${corrected ? `, after ${corrected.pairsByBone[k] ?? 0}` : ''}`);
      const fk = [...new Set([...Object.keys(before.foldedByBone), ...Object.keys(reference.foldedByBone)])].filter((k) => before.foldedByBone[k] !== reference.foldedByBone[k]);
      for (const k of fk)
        console.log(`    folded ${k.padEnd(33)} generated ${before.foldedByBone[k] ?? 0}, reference ${reference.foldedByBone[k] ?? 0}${corrected ? `, after ${corrected.foldedByBone[k] ?? 0}` : ''}`);
      for (const [label, g, r, c] of [
        ['min', before.minEdges[0], reference.minEdges[0], corrected?.minEdges[0]],
        ['max', before.maxEdges[0], reference.maxEdges[0], corrected?.maxEdges[0]],
      ] as const)
        console.log(
          `    edge ${label}  generated ${g.ratio.toFixed(4)} at ${g.bones.join('/')} (bind ${mm(g.bindLength)} mm), reference ${r.ratio.toFixed(4)} at ${r.bones.join('/')} (bind ${mm(r.bindLength)} mm)${c ? `, after ${c.ratio.toFixed(4)} at ${c.bones.join('/')}` : ''}`,
        );
      return { pose, reference, before, after: corrected };
    });
    return { id, run: runDir ? path.basename(runDir) : null, poses };
  });
}

/** The motion engine's reference cup track on a body's own rig export, root at identity, as probe frames. */
function motionFrames(id: string): { ex: RigExport; frames: ProbeFrame[]; track: PoseTrack; trackHash: string; stagesOk: boolean; failedRequired: string[] } {
  const ex = loadExport(id);
  const G = ex.generated;
  let ground = Infinity;
  for (let i = 2; i < G.bind.length; i += 3) ground = Math.min(ground, G.bind[i]);
  const skel = buildSkeleton({ bones: G.rig.bones, parents: G.rig.parents, rest: G.rig.rest }, MAKEHUMAN_MAPPING);
  const r = cupScenario(skel, ground, referenceCupSpec());
  const recovered = r.recovered;
  const stageAt = (f: number): string => {
    let s = '';
    for (const st of recovered.stages) if (st.frames && f >= st.frames[0] && f <= st.frames[1]) s = st.name;
    return s;
  };
  const frames = recovered.frames.map((p, f) => ({
    name: `f${f}`,
    t: f,
    stage: stageAt(f),
    boneMatrices: poseMatrices(skel, { ...p, root: { q: [1, 0, 0, 0], t: [0, 0, 0] } } as MotionPose),
  }));
  const last = frames.length - 1;
  // between two frames the poses are interpolated bone by bone, as the probes of sections 9 and 10 always did
  const bonesAt = (t: number): ArrayLike<number> => {
    const f = Math.min(Math.max(Math.floor(t), 0), last),
      u = Math.min(Math.max(t, 0), last) - f;
    return u === 0 ? frames[f].boneMatrices : interpolatePose(G.rig, frames[f].boneMatrices, frames[f + 1].boneMatrices, u);
  };
  return { ex, frames, track: { first: 0, last, bonesAt }, trackHash: trackHash(recovered), stagesOk: r.verdict.ok, failedRequired: r.verdict.failedRequired };
}

/** t ∈ [0, 1] within frame step f (poses f−1 → f) of a body's motion track. */
function stepEvaluator(id: string, frame: number): { at: (t: number) => CorrectionSample; trackHash: string } {
  const m = motionFrames(id);
  if (!(frame >= 1 && frame < m.frames.length)) throw new Error(`${id}: frame must be in 1..${m.frames.length - 1}, got ${frame}`);
  const prepared = prepareBody(bodyFromExport(m.ex));
  const deformer = trackDeformer(prepared, deformationConfig(configFromArgs()), m.track, modelsFromArgs());
  return { at: (t) => trackCorrectionAt(deformer, frame - 1 + t), trackHash: m.trackHash };
}

/** What a probe record says of the configuration it was made with. */
function configRecord(): { correctives: string[]; temporal: DeformationConfig['temporal'] } {
  const config = deformationConfig(configFromArgs());
  return { correctives: config.correctives.map((c) => `${c.id}@${c.version}`), temporal: config.temporal };
}

function trackCmd(): unknown[] {
  return positional.map((id) => {
    const m = motionFrames(id);
    const prepared = prepareBody(bodyFromExport(m.ex));
    const config = deformationConfig(configFromArgs());
    const every = Number(flag('--every') ?? 1),
      limit = Number(flag('--limit') ?? m.frames.length);
    const frames = m.frames.filter((_, f) => f % every === 0 && f < limit);
    const watch = (flag('--watch') ?? '').split(',').filter(Boolean).map(Number);
    const regions = {
      head: partMask(prepared, ['head']),
      hands: partMask(prepared, ['hand.L', 'hand.R']),
      legs: partMask(prepared, ['leg.L', 'leg.R']),
      feet: partMask(prepared, ['foot.L', 'foot.R']),
    };
    console.log(`${id}: ${frames.length} frames (track ${m.trackHash}), ${config.correctives.map((c) => `${c.id}@${c.version}`).join(' + ') || 'no correctives'}, ${config.temporal}`);
    const r = deformTrack(prepared, config, frames, {
      watch,
      regions,
      pairs: has('--pairs'),
      outputPairs: has('--output-pairs'),
      outputContact: has('--output-contact'),
      track: m.track,
      models: modelsFromArgs(),
      onStep: (s) => {
        if (s.changeMm > 2) console.log(`  f${s.frame} ${s.stage}: change ${s.changeMm} mm at v${s.vertex} (own motion ${s.vertexMotionMm} mm, skin ${s.skinMotionMm} mm)`);
      },
    });
    console.log(
      `  ${JSON.stringify(r.summary)}  regions ${JSON.stringify(r.regions)}  ${r.msPerFrame} ms/frame${r.outputPairsMean ? `  output pairs ${JSON.stringify(r.outputPairsMean)}` : ''}${r.outputContactSummary ? `  output contact ${JSON.stringify(r.outputContactSummary)}` : ''}`,
    );
    return {
      schema: 'fae.deformation.motion-track/2',
      body: id,
      correctives: config.correctives.map((c) => ({ id: c.id, version: c.version, options: c.options })),
      temporal: config.temporal,
      trackHash: m.trackHash,
      stagesOk: m.stagesOk,
      failedRequired: m.failedRequired,
      every,
      ...r,
      worst: [...r.steps].sort((a, b) => b.changeMm - a.changeMm).slice(0, 8),
    };
  });
}

function stepSpec(spec: string, parts: number): string[] {
  const p = spec.split(':');
  if (p.length !== parts || p.some((x) => !x)) throw new Error(`${cmd}: expected ${parts === 2 ? '<id>:<frame>' : '<id>:<frame>:<t>'}, got ${spec}`);
  return p;
}

function writeJson(file: string | undefined, data: unknown): void {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`);
  console.log(`wrote ${file}`);
}

async function main(): Promise<void> {
  if (cmd === 'export') return exportCmd();
  if (cmd === 'run') return runCmd();
  if (cmd === 'measure') return measureCmd();
  if (cmd === 'part2') return part2Cmd();
  if (cmd === 'diagnose') return writeJson(flag('--write'), diagnoseCmd());
  if (cmd === 'bench')
    return writeJson(
      flag('--write'),
      positional.map((id) => benchSkinning(id, loadExport(id), (line) => console.log(line))),
    );
  if (cmd === 'joints')
    return writeJson(
      flag('--write'),
      positional.map((id) => jointBench(id, loadExport(id), (line) => console.log(line))),
    );
  if (cmd === 'perf')
    return writeJson(
      flag('--write'),
      positional.map((id) => perfScaling(id, loadExport(id), (line) => console.log(line), Number(flag('--repeats') ?? 3))),
    );
  if (cmd === 'temporal')
    return writeJson(
      flag('--write'),
      positional.map((id) => temporalSequence(id, loadExport(id), Number(flag('--frames') ?? 24), (line) => console.log(line), modelsFromArgs(), configFromArgs(), Number(flag('--seed') ?? 1))),
    );
  if (cmd === 'jumps')
    return writeJson(
      flag('--write'),
      positional.map((spec) => {
        const [id, from, to, frame] = spec.split(':');
        if (!id || !from || !to || !frame) throw new Error(`jumps: expected <id>:<from|bind>:<to>:<frame>, got ${spec}`);
        // <id>:random:<seed>:<frame> probes the seeded random sequence of `temporal` (frame counts over its whole length).
        const probe = from === 'random' ? { from: `random:${to}`, to: '', frame: Number(frame) } : { from, to, frame: Number(frame) };
        return jumpProbe(id, loadExport(id), probe, (line) => console.log(line), Number(flag('--frames') ?? 24), Number(flag('--sub') ?? 8), configFromArgs());
      }),
    );
  if (cmd === 'track') return writeJson(flag('--write'), trackCmd());
  if (cmd === 'bisect')
    return writeJson(
      flag('--write'),
      positional.map((spec) => {
        const [id, f] = stepSpec(spec, 2);
        const e = stepEvaluator(id, Number(f));
        const r = bisectStep(e.at, Number(flag('--t0') ?? 0), Number(flag('--t1') ?? 1), Number(flag('--halvings') ?? 24), 1e-3, (row) => console.log(`  ${JSON.stringify(row)}`));
        console.log(`${spec}: ${r.verdict}, final [${r.final.t0}, ${r.final.t1}]`);
        return { body: id, frame: Number(f), trackHash: e.trackHash, ...configRecord(), ...r };
      }),
    );
  if (cmd === 'substep')
    return writeJson(
      flag('--write'),
      positional.map((spec) => {
        const [id, f] = stepSpec(spec, 2);
        const e = stepEvaluator(id, Number(f));
        const r = subStepPath(e.at, Number(flag('--t0') ?? 0), Number(flag('--t1') ?? 1), Number(flag('--k') ?? 16));
        console.log(`${spec}: ${JSON.stringify(r)}`);
        return { body: id, frame: Number(f), trackHash: e.trackHash, ...configRecord(), ...r };
      }),
    );
  if (cmd === 'gain')
    return writeJson(
      flag('--write'),
      positional.map((spec) => {
        const [id, f, t] = stepSpec(spec, 3);
        const e = stepEvaluator(id, Number(f));
        const r = correctionGain(e.at, Number(t), Number(flag('--delta') ?? 1e-3));
        console.log(`${spec}: ${JSON.stringify(r)}`);
        return { body: id, frame: Number(f), trackHash: e.trackHash, ...configRecord(), ...r };
      }),
    );
  if (cmd === 'h1')
    return writeJson(
      flag('--write'),
      positional.map((spec) => {
        const [id, f] = stepSpec(spec, 2);
        const e = stepEvaluator(id, Number(f));
        const t0 = performance.now();
        const r = h1Step(e.at);
        const v = r.verdict;
        console.log(
          `${spec}: ${v.pass ? 'PASS' : `FAIL (${v.failed.join(', ')})`}  bisect ${r.bisect.verdict} (last ${r.bisect.rows[r.bisect.rows.length - 1].totalMm} mm)  share ${v.share}  path/net ${v.pathOverNet}  sub-step ratio ${v.subStepRatio}  gain ${v.relativeGain} (local ${v.maxLocalGain})  ${((performance.now() - t0) / 1000).toFixed(0)} s`,
        );
        const options = JSON.parse(flag('--options') ?? '{}') as Record<string, Record<string, unknown>>;
        return {
          body: id,
          frame: Number(f),
          trackHash: e.trackHash,
          ...configRecord(),
          options,
          criterion: H1_CRITERION,
          ...r,
        };
      }),
    );
  if (cmd === 'psd') {
    const id = positional[0];
    const r = psdExperiment(id, loadExport(id), (line) => console.log(line));
    fs.mkdirSync(root(id), { recursive: true });
    fs.writeFileSync(path.join(root(id), 'pose-space.json'), JSON.stringify(poseSpaceModelToJson(r.model)));
    console.log(`model → ${path.relative(paths.root, path.join(root(id), 'pose-space.json'))}`);
    return writeJson(flag('--write'), r.report);
  }
  console.log('usage: npm run deformation -- export|run|measure|bench|joints|temporal|jumps|psd|perf|part2|diagnose|track|bisect|substep|gain|h1 … (see src/cli/deformation.ts)');
  process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
