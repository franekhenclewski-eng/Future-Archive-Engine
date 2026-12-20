/**
 * Performance, caching and determinism benchmark of the character detail engine's shot planning (Stage III Part V,
 * §3.6 and §11; global stage 4): `npm run detail -- bench [--repeat 5] [--write <file>]`.
 *
 * Scenarios are the §3 cases on the CC0 MakeHuman rig of tests/fixtures/motion (rest pose, the root turned for the
 * turntable): an opaque helmet, a visor lowered mid-shot, a dolly from wide to a close-up, a turn reveal with a short
 * occluder, a helmet removed mid-shot, a talking close-up, and a 300-frame turntable with every component. For each:
 * - time of planShot, cold (empty cache) and warm (the cache of the first run), median of --repeat runs;
 * - cache hits, misses and evaluations avoided on the warm run;
 * - the work the plan avoids against full detail and against screen-size LOD only (relative cost units);
 * - determinism: the sha256 of the stable plan digest is the same over the repeats, with a warm cache, with the
 *   shots planned in reverse order on one cache, and in a worker thread;
 * - random access: lodAt(frame) for every frame in a shuffled order equals the whole-shot schedule.
 * Times are measured on this machine and vary; the hashes must not.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { paths } from '../core/paths.js';
import { stableJson } from '../core/generation/artifact.js';
import { MAKEHUMAN_MAPPING, buildSkeleton, qAxisAngle, restPose, worldTransforms, type MotionRig } from '../engines/motion/index.js';
import {
  DetailCache,
  LOD_DEFAULTS,
  framesFromWorld,
  lodAt,
  lodSchedule,
  manifest,
  planDigest,
  planShot,
  type ComponentVisibility,
  type DetailCamera,
  type DetailShot,
  type LodFrameInput,
  type RigidFrame,
  type V3,
} from '../engines/character-detail/index.js';

interface RigFile extends MotionRig {
  bones: string[];
  parents: number[];
  rest: number[];
}

function rig() {
  const r = JSON.parse(fs.readFileSync(path.join(paths.root, 'tests', 'fixtures', 'motion', 'makehuman-rig.json'), 'utf8')) as RigFile;
  return buildSkeleton(r, MAKEHUMAN_MAPPING);
}

/** The benchmark shots (built from the rig; nothing random). */
export function benchShots(): DetailShot[] {
  const skel = rig();
  const BONES: Record<string, RigidFrame> = framesFromWorld(skel.bones, worldTransforms(skel, restPose(skel)));
  const H = BONES.head.origin;
  const at = (o: readonly number[]): V3 => [H[0] + o[0], H[1] + o[1], H[2] + o[2]];
  const cam = (offset: readonly number[], target: readonly number[] = [0, 0, 0.04]): DetailCamera => ({ position: at(offset), target: at(target), fovYDeg: 40, width: 1080, height: 1920 });
  const FRONT = cam([0, -0.7, 0.04]);
  const turn = (n: number) =>
    Array.from({ length: n }, (_, f) => {
      const pose = restPose(skel);
      pose.root = { q: qAxisAngle([0, 0, 1], (2 * Math.PI * f) / n), t: [0, 0, 0] };
      return framesFromWorld(skel.bones, worldTransforms(skel, pose));
    });
  const base = { camera: FRONT, bones: BONES, hair: { style: 'short' as const } };
  return [
    { ...base, id: 'helmet-opaque', frames: 96, items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }] },
    { ...base, id: 'visor-lowered', frames: 96, items: [{ id: 'h', kind: 'helmet', visor: 'open' }], equipment: [{ frame: 48, id: 'h', item: { id: 'h', kind: 'helmet', visor: 'opaque' } }] },
    {
      ...base,
      id: 'dolly-in',
      frames: 120,
      camera: {
        keys: [
          { frame: 0, camera: cam([0, -40, 0.04]) },
          { frame: 119, camera: cam([0, -0.45, 0.04]) },
        ],
      },
    },
    {
      ...base,
      id: 'turn-reveal-occluder',
      frames: 120,
      bones: turn(120),
      hair: { style: 'ponytail' },
      occluders: [{ id: 'door', center: at([0, -0.35, 0.04]), radius: 0.3, transmission: 0, from: 60, to: 63 }],
    },
    { ...base, id: 'helmet-removed', frames: 96, items: [{ id: 'h', kind: 'helmet', visor: 'clear' }], equipment: [{ frame: 48, id: 'h', item: null }] },
    { ...base, id: 'talking-close-up', frames: 120, camera: cam([0, -0.35, -0.02], [0, 0, -0.02]), jaw: Array.from({ length: 120 }, (_, f) => Math.max(0, 12 * Math.sin(f / 4))) },
    {
      ...base,
      id: 'turntable-300',
      frames: 300,
      camera: {
        keys: [
          { frame: 0, camera: cam([0, -3, -0.3], [0, 0, -0.3]) },
          { frame: 299, camera: cam([0, -0.6, 0.04]) },
        ],
      },
      bones: turn(300),
      hair: { style: 'ponytail' },
      items: [
        { id: 'helmet', kind: 'helmet', visor: 'open' },
        { id: 'glasses', kind: 'glasses' },
        { id: 'gloves', kind: 'gloves' },
        { id: 'suit', kind: 'garment', covers: ['torso', 'upper-arms', 'pelvis', 'thighs'] },
      ],
      equipment: [{ frame: 150, id: 'helmet', item: null }],
      jaw: Array.from({ length: 300 }, (_, f) => 6 + 6 * Math.sin(f / 5)),
      occluders: [{ id: 'mug', center: at([0, -0.3, 0]), radius: 0.06, transmission: 0, from: 200, to: 230 }],
      lightDirection: [0.3, -0.5, 0.8],
    },
  ];
}

/** sha256 of the stable digest of a plan (no timings, no cache counters). */
export function planHash(shot: DetailShot, cache?: DetailCache<ComponentVisibility[]>): string {
  return crypto
    .createHash('sha256')
    .update(stableJson(planDigest(planShot(structuredClone(shot), cache))))
    .digest('hex');
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Hashes computed in a worker thread (a separate V8 isolate: no state shared with this one). */
function workerHashes(): Promise<string[]> {
  const self = pathToFileURL(new URL(import.meta.url).pathname).href;
  const code = `import { benchShots, planHash } from ${JSON.stringify(self)}; import { parentPort } from 'node:worker_threads'; parentPort.postMessage(benchShots().map((s) => planHash(s)));`;
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { execArgv: ['--import', 'tsx'] });
    w.once('message', (m: string[]) => {
      resolve(m);
      void w.terminate();
    });
    w.once('error', reject);
  });
}

export async function bench(opts: { repeat: number; write?: string }): Promise<boolean> {
  const shots = benchShots();
  const rows: Array<{ hash: string } & Record<string, unknown>> = [];
  let ok = true;
  console.log(`character-detail ${manifest.version} (contract ${manifest.contract}): planShot benchmark, median of ${opts.repeat} runs`);
  console.log('shot                   frames comps  cold ms  warm ms  ms/frame  hits/misses   plan/full  plan/lod   L0 avoided  sim skipped  digest');
  const shared = new DetailCache<ComponentVisibility[]>();
  const forward: string[] = [];
  for (const shot of shots) {
    const cold: number[] = [];
    const warm: number[] = [];
    const hashes = new Set<string>();
    let plan = planShot(structuredClone(shot));
    let warmStats = plan.stats.cache;
    for (let i = 0; i < opts.repeat; i++) {
      const cache = new DetailCache<ComponentVisibility[]>();
      let t = performance.now();
      plan = planShot(structuredClone(shot), cache);
      cold.push(performance.now() - t);
      hashes.add(
        crypto
          .createHash('sha256')
          .update(stableJson(planDigest(plan)))
          .digest('hex'),
      );
      t = performance.now();
      const again = planShot(structuredClone(shot), cache);
      warm.push(performance.now() - t);
      warmStats = again.stats.cache;
      hashes.add(
        crypto
          .createHash('sha256')
          .update(stableJson(planDigest(again)))
          .digest('hex'),
      );
    }
    forward.push(planHash(shot, shared));
    // random access: lodAt for every frame, in a shuffled order, equals the whole-shot schedule of the same inputs
    let randomOk = true;
    const order = Array.from({ length: shot.frames }, (_, f) => f);
    let s = 12345;
    for (let i = order.length - 1; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const component of plan.components) {
      const ci = plan.components.indexOf(component);
      const inputs: LodFrameInput[] = plan.visibility.map((fr) => ({ screenPx: fr[ci].screenPx, state: fr[ci].state, relevance: fr[ci].relevance, ...(fr[ci].enclosed ? { sealed: true } : {}) }));
      const whole = stableJson(lodSchedule(component, inputs, shot.options?.lod ?? {}));
      const pieces = new Array<unknown>(shot.frames);
      for (const f of order) pieces[f] = lodAt(component, inputs, f, shot.options?.lod ?? {});
      if (stableJson(pieces) !== whole) randomOk = false;
    }
    const st = plan.stats;
    const share = (a: number, b: number) => (b ? a / b : 0);
    const row = {
      shot: shot.id,
      frames: shot.frames,
      components: plan.components.length,
      coldMs: median(cold),
      warmMs: median(warm),
      msPerFrame: median(cold) / shot.frames,
      cacheWarm: { hits: warmStats.hits, misses: warmStats.misses, evaluationsAvoided: warmStats.evaluationsAvoided },
      cost: { full: st.fullDetail.cost, reduced: st.reduced.cost, plan: st.plan.cost },
      workAvoided: st.workAvoided,
      lod: st.lod,
      hashes: hashes.size,
      randomAccess: randomOk,
      hash: [...hashes][0],
    };
    if (hashes.size !== 1 || !randomOk) ok = false;
    rows.push(row);
    console.log(
      [
        shot.id.padEnd(22),
        String(shot.frames).padStart(6),
        String(row.components).padStart(5),
        row.coldMs.toFixed(1).padStart(8),
        row.warmMs.toFixed(1).padStart(8),
        row.msPerFrame.toFixed(3).padStart(9),
        `${warmStats.hits}/${warmStats.misses}`.padStart(12),
        share(st.plan.cost, st.fullDetail.cost).toFixed(3).padStart(11),
        share(st.plan.cost, st.reduced.cost).toFixed(3).padStart(9),
        String(st.workAvoided.l0ComponentFrames).padStart(12),
        String(st.workAvoided.simulationFramesSkipped).padStart(12),
        (hashes.size === 1 ? '   same' : `   ${hashes.size} DIFFER`) + (randomOk ? '' : ' RANDOM-ACCESS DIFFERS'),
      ].join(' '),
    );
  }
  // order independence on one shared cache: reverse order gives the same plans
  const shared2 = new DetailCache<ComponentVisibility[]>();
  const reverse = [...shots]
    .reverse()
    .map((s) => planHash(s, shared2))
    .reverse();
  const orderOk = reverse.every((h, i) => h === forward[i] && h === rows[i].hash);
  // a separate isolate
  let workerOk: boolean | null = null;
  try {
    const w = await workerHashes();
    workerOk = w.every((h, i) => h === rows[i].hash);
  } catch (e) {
    console.log(`worker thread: not run (${e instanceof Error ? e.message : e})`);
  }
  console.log(`order independence (shared cache, reverse order): ${orderOk ? 'same hashes' : 'DIFFERENT'}`);
  console.log(`worker thread (separate isolate): ${workerOk === null ? 'NOT TESTED' : workerOk ? 'same hashes' : 'DIFFERENT'}`);
  console.log(`LOD defaults: hysteresis ${LOD_DEFAULTS.hysteresis}, hold ${LOD_DEFAULTS.holdFrames}, prewarm ${LOD_DEFAULTS.prewarmFrames}, crossfade ${LOD_DEFAULTS.crossfadeFrames} frames`);
  if (!orderOk || workerOk === false) ok = false;
  if (opts.write) {
    fs.mkdirSync(path.dirname(opts.write), { recursive: true });
    fs.writeFileSync(opts.write, JSON.stringify({ engine: manifest.version, contract: manifest.contract, repeat: opts.repeat, node: process.version, rows, orderOk, workerOk }, null, 1) + '\n');
  }
  return ok;
}
