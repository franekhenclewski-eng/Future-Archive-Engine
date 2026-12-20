/**
 * Motion engine command line (Stage III Part IV, global stage 4; validation only, nothing here touches a production or
 * a character).
 *
 *   npm run motion -- scenario [reference|moved|left]… [--mode validation|preview]
 *   npm run motion -- sheet [reference|moved|left]… [--mode validation|preview] [--frames 24] [--hand 16] [--res 360]   (needs Blender)
 *   both take [--body e2e-01-standard|e2e-02-tall-heavy|e2e-03-senior-petite] [--out <dir>]
 *
 * scenario runs the reference cup interaction (walk to a table, stop, plant, reach, adapt the hand, grip, lift, carry,
 *          place on another surface, release, return to neutral) on the CC0 fixture rig of tests/fixtures/motion and
 *          prints every stage with its measures, motion QC and recovery. `moved` is the same sequence with both
 *          surfaces moved, turned and at other heights; `left` uses the left hand. Writes
 *          output/_motion/<variant>/track.json (fae.motion.track/1) and report.json.
 * sheet    the same, then renders diagnostic frames in Blender's Workbench engine (headless; sticks for bones, collision
 *          shapes for the cup and surfaces) and tiles them with ffmpeg: sheet-overview.jpg (evenly spaced frames of
 *          the whole track over the working shoulder), sheet-hand.jpg (approach to release, close on the hand) and
 *          sheet-gait.jpg (the walk to the table from the side). The cameras follow the body's heading.
 *
 * --body picks another rig fixture of tests/fixtures/motion (default e2e-01-standard, the rig above); a run on another
 * body writes to <variant>-<body>/. --out replaces output/_motion as the folder the runs write to.
 *
 * Without --mode the mode comes from FAE_MOTION and is `disabled` by default: then nothing runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../core/paths.js';
import { ffmpegBin } from '../lib/media/ffmpeg.js';
import { loadRenderConfig } from '../core/config.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import {
  MAKEHUMAN_MAPPING,
  buildSkeleton,
  cupScenario,
  cupScenarioKey,
  jointBone,
  manifest,
  referenceCupSpec,
  resolveMotionMode,
  surfacePoint,
  tailPos,
  trackHash,
  worldTransforms,
  type CupScenarioResult,
  type CupScenarioSpec,
  type MotionRig,
  type Skeleton,
  type Surface,
  type V3,
} from '../engines/motion/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES: Record<string, string> = {
  'e2e-01-standard': 'makehuman-rig.json',
  'e2e-02-tall-heavy': 'e2e-02-tall-heavy-rig.json',
  'e2e-03-senior-petite': 'e2e-03-senior-petite-rig.json',
};
const DEFAULT_BODY = 'e2e-01-standard';
const SCRIPT = path.join(here, '..', 'engines', 'motion', 'blender', 'track_frames.py');

const VARIANTS: Record<string, () => CupScenarioSpec> = {
  reference: () => referenceCupSpec(),
  moved: () => {
    const a: Surface = { id: 'desk', kind: 'table', centre: [-0.8, -1.2], size: [1.0, 0.6], height: 0.76, yaw: 0.4 };
    const b: Surface = { id: 'shelf', kind: 'counter', centre: [0.9, 0.6], size: [0.5, 0.9], height: 0.95, yaw: -0.2 };
    return { id: 'moved', start: { x: 0.2, y: 0.2, heading: 2.0 }, pickFrom: a, cupAt: surfacePoint(a, [-0.15, 0.18]), cupYaw: -0.6, placeOn: b };
  },
  left: () => ({ ...referenceCupSpec('left'), hand: 'L' }),
};

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function fixture(body = DEFAULT_BODY): { skel: Skeleton; ground: number } {
  const file = FIXTURES[body];
  if (!file) throw new Error(`motion: unknown body "${body}" (${Object.keys(FIXTURES).join(', ')})`);
  const rig = JSON.parse(fs.readFileSync(path.join(paths.root, 'tests', 'fixtures', 'motion', file), 'utf8')) as MotionRig & { ground: number };
  return { skel: buildSkeleton(rig, MAKEHUMAN_MAPPING), ground: rig.ground };
}

function run(skel: Skeleton, ground: number, variant: string): { spec: CupScenarioSpec; r: CupScenarioResult; ms: number } {
  const make = VARIANTS[variant];
  if (!make) throw new Error(`motion: unknown variant "${variant}" (${Object.keys(VARIANTS).join(', ')})`);
  const spec = make();
  const t0 = performance.now();
  const r = cupScenario(skel, ground, spec);
  return { spec, r, ms: performance.now() - t0 };
}

function report(variant: string, ground: number, spec: CupScenarioSpec, r: CupScenarioResult, ms: number, where: { root: string; body: string }) {
  const key = cupScenarioKey(r.track.skeleton.fingerprint, ground, spec);
  const hash = trackHash(r.track);
  console.log(`\n${variant}: ${r.track.frames.length} frames at ${r.track.fps} fps, built in ${(ms / 1000).toFixed(1)} s; generator ${r.track.generator}; rig ${r.track.skeleton.fingerprint}`);
  console.log(`  input key ${key}; track hash ${hash}`);
  for (const s of r.track.stages) console.log(`  ${s.status.padEnd(7)} ${s.name.padEnd(16)} ${s.frames ? `[${s.frames[0]}, ${s.frames[1]}]` : '—'.padEnd(10)} ${s.reason}`);
  console.log(`  verdict ${r.verdict.ok ? 'ok' : 'FAILED'}${r.verdict.failedRequired.length ? `: ${r.verdict.failedRequired.join('; ')}` : ''}`);
  console.log(`  motion QC: ${r.qc.findings.length} finding(s)`);
  for (const f of r.qc.findings) console.log(`    ${f.severity} ${f.check} ${f.joint ?? f.object ?? ''} ${JSON.stringify(f.frames)} ${f.reason}`);
  if (r.recovery) console.log(`  recovery: ${r.recovery.actions.length} action(s); ${r.recovery.qc.findings.length} finding(s) remain`);
  const out = path.join(where.root, where.body === DEFAULT_BODY ? spec.id : `${spec.id}-${where.body}`);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'track.json'), JSON.stringify(r.track));
  fs.writeFileSync(
    path.join(out, 'report.json'),
    JSON.stringify(
      {
        variant,
        body: where.body,
        key,
        trackHash: hash,
        generator: r.track.generator,
        engine: manifest.version,
        spec,
        buildMs: Math.round(ms),
        stages: r.track.stages,
        verdict: r.verdict,
        qc: r.qc,
        recovery: r.recovery && { actions: r.recovery.actions, qc: r.recovery.qc },
        derived: r.derived,
      },
      null,
      1,
    ) + '\n',
  );
  console.log(`  wrote ${path.relative(paths.root, out)}/track.json, report.json`);
  return out;
}

/** Bones as stick segments (radius and colour group by body part), and the track's objects, at one frame. */
function frameGeometry(skel: Skeleton, r: CupScenarioResult, f: number) {
  const w = worldTransforms(skel, r.track.frames[f]);
  const segments: Array<[number, number, number, number, number, number, number, string]> = [];
  for (let b = 0; b < skel.bones.length; b++) {
    const name = skel.bones[b];
    // body chains only: the face rig (jaw, eyes, lids, lips, tongue, …) would read as a head thrust forward
    if (!/^(root|pelvis|spine|neck|head|clavicle|shoulder|upperarm|lowerarm|wrist|metacarpal|finger|upperleg|lowerleg|foot|toe)/.test(name)) continue;
    const h = w[b].t;
    const t = tailPos(skel, w, b);
    const hand = /^(finger|thumb|metacarpal|wrist)/.test(name);
    const foot = /^(toe|foot)/.test(name);
    const radius = hand ? 0.006 : foot ? 0.012 : 0.018;
    segments.push([h[0], h[1], h[2], t[0], t[1], t[2], radius, hand ? 'hand' : foot ? 'foot' : 'body']);
  }
  const objects = r.track.objects.map((o) => {
    const p = o.poses[f];
    const group = o.supportTop ? 'surface' : 'object';
    if (o.shape.kind === 'cylinder') {
      const axis: V3 = o.shape.axis === 'x' ? [1, 0, 0] : o.shape.axis === 'z' ? [0, 0, 1] : [0, 1, 0];
      return { kind: 'cylinder', size: [o.shape.radius, o.shape.length], axis, t: p.t, q: p.q, group };
    }
    return { kind: 'box', size: o.shape.size, t: p.t, q: p.q, group };
  });
  return { w, segments, objects };
}

const stageAt = (r: CupScenarioResult, f: number) => r.track.stages.find((s) => s.frames && s.frames[0] <= f && f <= s.frames[1])?.name ?? '';

async function sheet(skel: Skeleton, r: CupScenarioResult, out: string, opts: { frames: number; hand: number; res: number; side: 'L' | 'R' }) {
  const blender = findBlender(loadRenderConfig()).install;
  if (!blender) throw new Error('motion: Blender not found (scripts/setup.sh --blender)');
  const n = r.track.frames.length;
  // cameras follow the body: its heading from the hip joints (left hip − right hip points left), its centre the
  // mid-hip point; the working hand's side decides which side the cameras sit on
  const k = opts.side === 'R' ? 1 : -1;
  const body = (f: number) => {
    const w = worldTransforms(skel, r.track.frames[f]);
    const hl = w[jointBone(skel, 'thigh.L')].t,
      hr = w[jointBone(skel, 'thigh.R')].t;
    const h = Math.atan2(hl[1] - hr[1], hl[0] - hr[0]);
    const fwd: V3 = [Math.sin(h), -Math.cos(h), 0];
    const out: V3 = [-Math.cos(h) * k, -Math.sin(h) * k, 0];
    return { w, hip: [(hl[0] + hr[0]) / 2, (hl[1] + hr[1]) / 2, (hl[2] + hr[2]) / 2] as V3, fwd, out };
  };
  const at = (c: V3, ...terms: Array<[V3, number]>): number[] => terms.reduce((p, [v, s]) => [p[0] + v[0] * s, p[1] + v[1] * s, p[2] + v[2] * s], [...c]);
  const UP: V3 = [0, 0, 1];
  const pick = (count: number, from: number, to: number) => Array.from({ length: count }, (_, i) => Math.round(from + ((to - from) * i) / Math.max(1, count - 1)));
  const handBone = jointBone(skel, `hand.${opts.side}`);
  const stageFrames = (name: string) => r.track.stages.find((s) => s.name === name)!.frames!;
  const sets: Array<{ name: string; frames: number[]; cam: (f: number) => object }> = [
    // over the shoulder, behind and out to the working side: the body, its hand and the surface it faces
    {
      name: 'overview',
      frames: pick(opts.frames, 0, n - 1),
      cam: (f) => ((b) => ({ location: at(b.hip, [b.fwd, -2.1], [b.out, 1.7], [UP, 1.1]), target: at(b.hip, [b.fwd, 0.5], [UP, 0.1]), lens: 30 }))(body(f)),
    },
    // in front of the hand and out to its side, close: grip, contacts, release
    {
      name: 'hand',
      frames: pick(opts.hand, stageFrames('approach')[0], stageFrames('release')[1]),
      cam: (f) => ((b) => ((t) => ({ location: at(t, [b.fwd, 0.3], [b.out, 0.42], [UP, 0.28]), target: t, lens: 40 }))(b.w[handBone].t))(body(f)),
    },
    // from the side, level with the hips: the legs through the walk to the table (knees, heel-off, foot roll)
    {
      name: 'gait',
      frames: pick(opts.frames, stageFrames('walk-to-table')[0], stageFrames('walk-to-table')[1]),
      cam: (f) => ((b) => ({ location: at(b.hip, [b.out, 2.6], [UP, -0.2]), target: at(b.hip, [UP, -0.35]), lens: 35 }))(body(f)),
    },
  ];
  for (const set of sets) {
    const dir = path.join(out, `frames-${set.name}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const frames = set.frames.map((f) => {
      const g = frameGeometry(skel, r, f);
      return { label: `${f}  ${stageAt(r, f)}`, camera: set.cam(f), segments: g.segments, objects: g.objects };
    });
    const json = path.join(dir, 'frames.json');
    fs.writeFileSync(json, JSON.stringify({ resolution: opts.res, frames }));
    const t0 = performance.now();
    const res = await runBlender(blender.path, SCRIPT, [json, dir], {
      onLine: (l) => l.startsWith('FRAMES_OK') && console.log(`  ${set.name}: ${l} in ${((performance.now() - t0) / 1000).toFixed(1)} s`),
    });
    if (res.code !== 0) throw new Error(`motion: Blender failed (${res.code})`);
    const cols = Math.ceil(Math.sqrt(frames.length * 1.5));
    const rows = Math.ceil(frames.length / cols);
    const jpg = path.join(out, `sheet-${set.name}.jpg`);
    const ff = spawnSync(ffmpegBin(), ['-y', '-loglevel', 'error', '-i', path.join(dir, 'frame_%03d.png'), '-vf', `tile=${cols}x${rows}:padding=4:color=white`, '-frames:v', '1', '-q:v', '3', jpg]);
    if (ff.status !== 0) throw new Error(`motion: ffmpeg tiling failed: ${ff.stderr.toString()}`);
    console.log(`  wrote ${path.relative(paths.root, jpg)} (${frames.length} frames, ${cols}×${rows})`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const mode = resolveMotionMode({ requested: flag(rest, '--mode') });
  if (!mode.runs) {
    console.log('motion: mode disabled (set --mode validation|preview or FAE_MOTION); nothing ran');
    return;
  }
  const variants = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
  const body = flag(rest, '--body') ?? DEFAULT_BODY;
  const root = path.resolve(flag(rest, '--out') ?? path.join(paths.output, '_motion'));
  const { skel, ground } = fixture(body);
  if (cmd === 'scenario' || cmd === 'sheet') {
    let failed = false;
    for (const v of variants.length ? variants : ['reference']) {
      const { spec, r, ms } = run(skel, ground, v);
      const out = report(v, ground, spec, r, ms, { root, body });
      failed ||= !r.verdict.ok;
      if (cmd === 'sheet')
        await sheet(skel, r, out, { frames: Number(flag(rest, '--frames') ?? 24), hand: Number(flag(rest, '--hand') ?? 16), res: Number(flag(rest, '--res') ?? 360), side: spec.hand ?? 'R' });
    }
    process.exitCode = failed ? 1 : 0;
    return;
  }
  console.log('usage: npm run motion -- scenario|sheet [reference|moved|left]… [--mode validation|preview] [--body <rig fixture>] [--out <dir>]');
  process.exitCode = 2;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
