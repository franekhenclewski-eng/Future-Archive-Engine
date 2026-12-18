/**
 * Foot-contact regression: how far planted feet slide in the Three.js character controller, per contact model.
 *
 *   npx tsx src/cli/foot-contact.ts [--json out.json]
 *
 * Builds one shot per case in memory (testbed-material-parity's lab set, the operator; nothing on disk changes),
 * samples every frame's ankles and toes (runtime FAE.feet) and measures, per foot, slide while the animation expects
 * the foot on the floor (src/engines/character/foot-contact.ts) — with the legacy contact model 1, contact model 2
 * (planted feet, src/engines/character/runtime/contact.ts) and contact model 3 (stance lock, kneel/crouch). Cases: standing, walking, turning in place,
 * forward reach lean (full and partial), backward movement (startle, recoil), interaction (press, operate, examine
 * a held tablet), the full lean at four headings and on a raised floor, crouch and kneel.
 *
 * Prints a table; exit code 1 if contact model 2 lets a foot listed in a case's `planted` (model 3: `planted3`)
 * drift more than DRIFT_LIMIT during expected contact. Model 2 does not change locomotion, so walking and turning
 * are gated only in model 3, which locks each foot through its stance phase (docs/FOOT_CONTACT.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { paths } from '../core/paths.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { measureFootContact, type FootContactResult } from '../engines/character/index.js';

/** Largest drift of a planted foot accepted in contact model 2 (m): below what reads on screen at full figure. */
export const DRIFT_LIMIT = 0.01;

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

function specFor(c: Case, contact: 1 | 2 | 3) {
  const raw = structuredClone(base);
  const shot = structuredClone(raw.shots[1]);
  shot.id = 'S01';
  shot.duration = c.duration ?? 3;
  shot.characters = [{ ...(shot.characters[0] as object), at: [AT[0], c.floor ?? 0, AT[2]], rotationY: c.heading ?? 0, holding: c.holding ?? 'none', actions: c.actions }];
  raw.shots = [shot];
  if (contact > 1) raw.animation = { contact };
  return parseProductionSpec(raw);
}

const json = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : undefined;
await ensureRuntimeBuilt(log);
const session = await RuntimeSession.open(QUALITY.draft, log);
const rows: Array<{ case: string; planted: Array<'L' | 'R'>; contact: 1 | 2 | 3; feet: FootContactResult[] }> = [];
try {
  for (const c of CASES) {
    for (const contact of [1, 2, 3] as const) {
      const spec = specFor(c, contact);
      const shot = spec.shots[0];
      await session.load(buildPayload(spec, shot, QUALITY.draft, undefined, 'raw'));
      const frames = Array.from({ length: Math.round(shot.duration * spec.format.fps) }, (_, i) => i);
      const samples = (await session.feet(frames)).operator;
      rows.push({ case: c.name, planted: contact === 3 ? (c.planted3 ?? c.planted) : c.planted, contact, feet: measureFootContact(samples, spec.format.fps) });
    }
  }
} finally {
  await session.close();
}

const mm = (m: number) => `${(m * 1000).toFixed(1)}`.padStart(6);
console.log('\nfoot slide during expected contact (mm: largest drift within a contact; L | R)\n');
console.log(`${'case'.padEnd(36)} ${'model 1 L/R'.padEnd(15)} ${'model 2 L/R'.padEnd(18)} model 3 L/R`);
let failed = false;
for (const c of CASES) {
  const [a, b, d] = [1, 2, 3].map((m) => rows.find((r) => r.case === c.name && r.contact === m)!);
  const f = (r: (typeof rows)[number]) => `${mm(r.feet[0].drift)} ${mm(r.feet[1].drift)}`;
  const over = (r: (typeof rows)[number]) => r.feet.some((x) => r.planted.includes(x.side) && x.drift > DRIFT_LIMIT);
  const bad2 = over(b);
  const bad3 = over(d);
  failed ||= bad2 || bad3;
  const mark = (p: Array<'L' | 'R'>) => (p.length === 2 ? '*' : p.length ? `*${p.join('')}` : ' ');
  console.log(`${c.name.padEnd(36)} ${f(a).padEnd(15)} ${(f(b) + ' ' + mark(b.planted)).padEnd(18)} ${f(d)} ${mark(d.planted)}${bad2 ? '  FAIL model 2' : ''}${bad3 ? '  FAIL model 3' : ''}`);
}
console.log(`\n* gated feet (*L / *R: that foot only): each must stay within ${DRIFT_LIMIT * 1000} mm during expected contact in that model`);

// heights and stability during expected contact, against the standing rest heights of the same model (stand case):
// pen = deepest ankle/toe below rest (penetration), float = highest ankle above rest, bob = largest ankle height
// range within one contact, jitter = RMS per-frame step (mm)
const rest = (m: number) => rows.find((r) => r.case === 'stand (idle)' && r.contact === m)!.feet;
const heights = (r: (typeof rows)[number]) => {
  const ref = rest(r.contact);
  return r.feet.map((f, i) => {
    if (f.lowAnkle === null || f.lowToe === null || f.highAnkle === null) return null;
    return {
      pen: Math.max(0, ref[i].lowAnkle! - f.lowAnkle, ref[i].lowToe! - f.lowToe),
      float: Math.max(0, f.highAnkle - ref[i].highAnkle!),
      bob: f.bob,
      jitter: f.jitter,
    };
  });
};
console.log('\nheights and stability during expected contact (mm, worse foot): pen / float / bob / jitter');
console.log(`${'case'.padEnd(36)} ${'model 1'.padEnd(26)} ${'model 2'.padEnd(26)} model 3`);
const worst = (h: ReturnType<typeof heights>) => {
  const v = h.filter((x): x is NonNullable<typeof x> => !!x);
  if (!v.length) return 'no contact'.padEnd(26);
  const k = (key: 'pen' | 'float' | 'bob' | 'jitter') => (Math.max(...v.map((x) => x[key])) * 1000).toFixed(1);
  return `${k('pen')} / ${k('float')} / ${k('bob')} / ${k('jitter')}`.padEnd(26);
};
for (const c of CASES) console.log(`${c.name.padEnd(36)} ${[1, 2, 3].map((m) => worst(heights(rows.find((r) => r.case === c.name && r.contact === m)!))).join(' ')}`);
if (json) fs.writeFileSync(json, JSON.stringify({ driftLimit: DRIFT_LIMIT, rows: rows.map((r) => ({ ...r, heights: heights(r) })) }, null, 2));
process.exit(failed ? 1 : 0);
