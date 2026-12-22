/**
 * Foot-contact measurement of the Three.js character controller in the browser runtime (locomotion 2.0.0).
 *
 *   npx tsx src/cli/foot-contact.ts [--legacy] [--json out.json] [--case <substring>]
 *
 * Builds one shot per case in memory (testbed-material-parity's lab set, the operator; nothing on disk changes),
 * samples every frame of the drawn feet (runtime FAE.feet v2), re-samples a fresh reload and sub-frame discontinuity
 * candidates, and measures the six owner metrics (src/engines/character/contact-metrics.ts; render/host/foot-contact.ts):
 * stance drift ≤ 5 mm, penetration ≤ 2 mm, stance lift ≤ 3 mm, IK contact error ≤ 5 mm, no discontinuity, no
 * unexplained lock loss, sequential = fresh. Cases: standing, walking, turning in place, reach leans, backward
 * movement, interaction, held tablet, crouch, kneel, raised floors, headings and transitions.
 *
 * `--legacy` also measures each case with the frozen legacy controller (1.0.0, what a pinned production draws), against
 * its own model-1 clip windows. Prints max / p50 / p99 per metric; exit code 1 if a 2.0.0 case fails a limit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { paths } from '../core/paths.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt, measureShotFeet } from '../engines/render/host/index.js';
import { FOOT_CONTACT_LIMITS, type ContactReport } from '../engines/character/index.js';

const log = new Logger('foot-contact');
/** the spec as JSON (validated by parseProductionSpec after the case is put in) */
type RawSpec = Record<string, unknown> & { shots: Array<Record<string, unknown> & { characters: unknown[] }> };
// the checkout's testbed, wherever the tool is started from
const base = JSON.parse(fs.readFileSync(path.join(paths.testbeds, 'testbed-material-parity', 'project.json'), 'utf8')) as RawSpec;

interface Case {
  name: string;
  /** feet that must stay put wherever the animation expects them on the floor (none while walking or turning;
   *  kneel lunges, crouch-inspect rises onto the toes) */
  planted: Array<'L' | 'R'>;
  /** feet gated in contact model 3 (default: `planted`): it also locks walking and turning feet in their stance
   *  phase and holds the feet through kneel and crouch */
  planted3?: Array<'L' | 'R'>;
  heading?: number;
  floor?: number;
  holding?: string;
  /** shot length (s), default 3 */
  duration?: number;
  actions: Array<Record<string, unknown>>;
}

const AT: [number, number, number] = [0, 0, 0.6];
const BOTH: Array<'L' | 'R'> = ['L', 'R'];
/** a point `d` m ahead of the character at height y, for heading h */
const ahead = (h: number, d: number, y: number, floor = 0): [number, number, number] => [AT[0] + Math.sin(h) * d, floor + y, AT[2] + Math.cos(h) * d];

const CASES: Case[] = [
  { name: 'stand (idle)', planted: BOTH, actions: [] },
  { name: 'walk 1.6 m', planted: [], planted3: BOTH, actions: [{ clip: 'walk', start: 0.3, path: [AT, [0, 0, 2.2]] }] },
  { name: 'turn in place 180°', planted: [], planted3: BOTH, actions: [{ clip: 'turn', start: 0.3, target: [0, 1.5, -2] }] },
  { name: 'lean forward (full reach)', planted: BOTH, actions: [{ clip: 'point', start: 0, target: ahead(0, 1.4, 1.47) }] },
  { name: 'lean forward (partial reach)', planted: BOTH, actions: [{ clip: 'reach', start: 0, target: ahead(0, 0.75, 1.15) }] },
  { name: 'press within reach', planted: BOTH, actions: [{ clip: 'press', start: 0.2, target: ahead(0, 0.45, 1.1) }] },
  { name: 'operate panel', planted: BOTH, actions: [{ clip: 'operate', start: 0.2, target: ahead(0, 0.55, 1.0) }] },
  { name: 'examine held tablet', planted: BOTH, holding: 'tablet', actions: [{ clip: 'examine', start: 0.2 }] },
  { name: 'startle (backward)', planted: BOTH, actions: [{ clip: 'startle', start: 0.3 }] },
  { name: 'recoil (backward)', planted: BOTH, actions: [{ clip: 'recoil', start: 0.3 }] },
  { name: 'crouch-inspect', planted: [], planted3: BOTH, actions: [{ clip: 'crouch-inspect', start: 0.3 }] },
  { name: 'kneel', planted: [], planted3: BOTH, actions: [{ clip: 'kneel', start: 0.3 }] },
  ...[Math.PI / 2, Math.PI, -Math.PI / 2].map((h) => ({
    name: `lean forward, heading ${Math.round((h * 180) / Math.PI)}°`,
    planted: BOTH,
    heading: h,
    actions: [{ clip: 'point', start: 0, target: ahead(h, 1.4, 1.47) }],
  })),
  { name: 'lean forward, raised floor +0.4 m', planted: BOTH, floor: 0.4, actions: [{ clip: 'point', start: 0, target: ahead(0, 1.4, 1.47, 0.4) }] },
  // Part 3: ground conditions, headings, longer walks and transitions
  {
    name: 'walk 1.6 m, raised floor +0.4 m',
    planted: [],
    planted3: BOTH,
    floor: 0.4,
    actions: [
      {
        clip: 'walk',
        start: 0.3,
        path: [
          [AT[0], 0.4, AT[2]],
          [0, 0.4, 2.2],
        ],
      },
    ],
  },
  { name: 'walk 1.6 m, diagonal (45°)', planted: [], planted3: BOTH, heading: Math.PI / 4, actions: [{ clip: 'walk', start: 0.3, path: [AT, [AT[0] + 1.13, 0, AT[2] + 1.13]] }] },
  { name: 'walk 3.2 m (long)', planted: [], planted3: BOTH, duration: 4.5, actions: [{ clip: 'walk', start: 0.3, path: [AT, [0, 0, 3.8]] }] },
  { name: 'walk with a bend (two segments)', planted: [], planted3: BOTH, duration: 4, actions: [{ clip: 'walk', start: 0.3, path: [AT, [0, 0, 1.6], [1.2, 0, 2.4]] }] },
  { name: 'turn in place 90°', planted: [], planted3: BOTH, actions: [{ clip: 'turn', start: 0.3, target: [2, 1.5, 0.6] }] },
  { name: 'turn 180°, raised floor +0.4 m', planted: [], planted3: BOTH, floor: 0.4, actions: [{ clip: 'turn', start: 0.3, target: [0, 1.9, -2] }] },
  { name: 'kneel, heading 90°', planted: [], planted3: BOTH, heading: Math.PI / 2, actions: [{ clip: 'kneel', start: 0.3 }] },
  { name: 'kneel, raised floor +0.4 m', planted: [], planted3: BOTH, floor: 0.4, actions: [{ clip: 'kneel', start: 0.3 }] },
  { name: 'crouch-inspect, raised floor +0.4 m', planted: [], planted3: BOTH, floor: 0.4, actions: [{ clip: 'crouch-inspect', start: 0.3 }] },
  {
    name: 'walk, then kneel (transition)',
    planted: [],
    planted3: BOTH,
    duration: 4.5,
    actions: [
      { clip: 'walk', start: 0.3, path: [AT, [0, 0, 1.8]] },
      { clip: 'kneel', start: 2.4 },
    ],
  },
  {
    name: 'walk, then turn (transition)',
    planted: [],
    planted3: BOTH,
    duration: 4.5,
    actions: [
      { clip: 'walk', start: 0.3, path: [AT, [0, 0, 1.8]] },
      { clip: 'turn', start: 2.4, target: [-2, 1.5, 1.8] },
    ],
  },
  {
    name: 'walk, then press (transition)',
    planted: [],
    planted3: BOTH,
    duration: 4,
    actions: [
      { clip: 'walk', start: 0.3, path: [AT, [0, 0, 1.6]] },
      { clip: 'press', start: 2.3, target: [0, 1.1, 2.05] },
    ],
  },
];

function specFor(c: Case) {
  const raw = structuredClone(base);
  const shot = structuredClone(raw.shots[1]);
  shot.id = 'S01';
  shot.duration = c.duration ?? 3;
  shot.characters = [{ ...(shot.characters[0] as object), at: [AT[0], c.floor ?? 0, AT[2]], rotationY: c.heading ?? 0, holding: c.holding ?? 'none', actions: c.actions }];
  raw.shots = [shot];
  return parseProductionSpec(raw);
}

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const json = arg('--json');
const only = arg('--case');
const modes: Array<'2.0.0' | '1.0.0'> = process.argv.includes('--legacy') ? ['2.0.0', '1.0.0'] : ['2.0.0'];
await ensureRuntimeBuilt(log);
const session = await RuntimeSession.open(QUALITY.draft, log);
interface Row {
  case: string;
  locomotion: '2.0.0' | '1.0.0';
  report: ContactReport;
  samples: number;
  subFrames: number;
}
const rows: Row[] = [];
try {
  for (const c of CASES.filter((x) => !only || x.name.includes(only)))
    for (const locomotion of modes) {
      const spec = specFor(c);
      const shot = spec.shots[0];
      const payload = buildPayload(spec, shot, QUALITY.draft, undefined, 'raw');
      if (locomotion === '1.0.0') payload.locomotion = { version: '1.0.0', mode: 'legacy', plans: {} };
      await session.load(payload);
      const m = await measureShotFeet(session, payload, Math.round(shot.duration * spec.format.fps));
      rows.push({ case: c.name, locomotion, report: m.report, samples: m.samples, subFrames: m.subFrames });
    }
} finally {
  await session.close();
}

const d = (x: { max: number; p50: number; p99: number; n: number }) => (x.n ? `${x.max.toFixed(2)}/${x.p50.toFixed(2)}/${x.p99.toFixed(2)}` : '-').padEnd(20);
console.log('\nfoot contact of the drawn feet (mm, max/p50/p99; disc = discontinuities, loss = unexplained lock loss, fresh = sequential vs fresh)\n');
console.log(`${'case'.padEnd(36)} ${'loco'.padEnd(6)} ${'drift'.padEnd(20)} ${'penetration'.padEnd(20)} ${'lift'.padEnd(20)} ${'IK error'.padEnd(20)} disc loss fresh  verdict`);
let failed = false;
for (const r of rows) {
  const x = r.report;
  if (r.locomotion === '2.0.0' && !x.pass) failed = true;
  console.log(
    `${r.case.padEnd(36)} ${r.locomotion.padEnd(6)} ${d(x.drift)} ${d(x.penetration)} ${d(x.lift)} ${d(x.ikError)} ${String(x.discontinuities.length).padStart(4)} ${String(x.lockLoss.unexplained.length).padStart(4)} ${x.freshMismatchMm.toFixed(2).padStart(5)}  ${x.pass ? 'pass' : 'FAIL'}`,
  );
}
console.log(
  `\nlimits: drift ≤ ${FOOT_CONTACT_LIMITS.driftMm} mm, penetration ≤ ${FOOT_CONTACT_LIMITS.penetrationMm} mm, lift ≤ ${FOOT_CONTACT_LIMITS.liftMm} mm, IK error ≤ ${FOOT_CONTACT_LIMITS.ikErrorMm} mm, no discontinuity, no unexplained lock loss`,
);
if (json)
  fs.writeFileSync(
    json,
    JSON.stringify(
      {
        limits: FOOT_CONTACT_LIMITS,
        rows: rows.map((r) => ({
          case: r.case,
          locomotion: r.locomotion,
          samples: r.samples,
          subFrames: r.subFrames,
          pass: r.report.pass,
          drift: r.report.drift,
          penetration: r.report.penetration,
          lift: r.report.lift,
          ikError: r.report.ikError,
          skate: r.report.skate,
          tilt: r.report.tilt,
          discontinuities: r.report.discontinuities,
          unexplainedLockLoss: r.report.lockLoss.unexplained.slice(0, 20),
          freshMismatchMm: r.report.freshMismatchMm,
        })),
      },
      null,
      2,
    ),
  );
process.exit(failed ? 1 : 0);
