/**
 * Foot-contact regression: how far planted feet slide in the Three.js character controller, per contact model.
 *
 *   npx tsx src/cli/foot-contact.ts [--json out.json]
 *
 * Builds one shot per case in memory (testbed-material-parity's lab set, the operator; nothing on disk changes),
 * samples every frame's ankles and toes (runtime FAE.feet) and measures, per foot, slide while the animation expects
 * the foot on the floor (src/engines/character/foot-contact.ts) — once with the legacy contact model 1 and once with contact
 * model 2 (planted feet, src/engines/character/runtime/contact.ts). Cases: standing, walking, turning in place,
 * forward reach lean (full and partial), backward movement (startle, recoil), interaction (press, operate, examine
 * a held tablet), the full lean at four headings and on a raised floor, crouch and kneel.
 *
 * Prints a table; exit code 1 if contact model 2 lets a foot listed in a case's `planted` drift more than
 * DRIFT_LIMIT during expected contact. Walking and turning are measured but not gated: contact model 2 does not
 * change locomotion (docs/FOOT_CONTACT.md, open items).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { measureFootContact, type FootContactResult } from '../engines/character/index.js';

/** Largest drift of a planted foot accepted in contact model 2 (m): below what reads on screen at full figure. */
export const DRIFT_LIMIT = 0.01;

const log = new Logger('foot-contact');
/** the spec as JSON (validated by parseProductionSpec after the case is put in) */
type RawSpec = Record<string, unknown> & { shots: Array<Record<string, unknown> & { characters: unknown[] }> };
const base = JSON.parse(fs.readFileSync(path.resolve('testbeds/testbed-material-parity/project.json'), 'utf8')) as RawSpec;

interface Case {
  name: string;
  /** feet that must stay put wherever the animation expects them on the floor (none while walking or turning;
   *  kneel lunges, crouch-inspect rises onto the toes) */
  planted: Array<'L' | 'R'>;
  heading?: number;
  floor?: number;
  holding?: string;
  actions: Array<Record<string, unknown>>;
}

const AT: [number, number, number] = [0, 0, 0.6];
const BOTH: Array<'L' | 'R'> = ['L', 'R'];
/** a point `d` m ahead of the character at height y, for heading h */
const ahead = (h: number, d: number, y: number, floor = 0): [number, number, number] => [AT[0] + Math.sin(h) * d, floor + y, AT[2] + Math.cos(h) * d];

const CASES: Case[] = [
  { name: 'stand (idle)', planted: BOTH, actions: [] },
  { name: 'walk 1.6 m', planted: [], actions: [{ clip: 'walk', start: 0.3, path: [AT, [0, 0, 2.2]] }] },
  { name: 'turn in place 180°', planted: [], actions: [{ clip: 'turn', start: 0.3, target: [0, 1.5, -2] }] },
  { name: 'lean forward (full reach)', planted: BOTH, actions: [{ clip: 'point', start: 0, target: ahead(0, 1.4, 1.47) }] },
  { name: 'lean forward (partial reach)', planted: BOTH, actions: [{ clip: 'reach', start: 0, target: ahead(0, 0.75, 1.15) }] },
  { name: 'press within reach', planted: BOTH, actions: [{ clip: 'press', start: 0.2, target: ahead(0, 0.45, 1.1) }] },
  { name: 'operate panel', planted: BOTH, actions: [{ clip: 'operate', start: 0.2, target: ahead(0, 0.55, 1.0) }] },
  { name: 'examine held tablet', planted: BOTH, holding: 'tablet', actions: [{ clip: 'examine', start: 0.2 }] },
  { name: 'startle (backward)', planted: BOTH, actions: [{ clip: 'startle', start: 0.3 }] },
  { name: 'recoil (backward)', planted: BOTH, actions: [{ clip: 'recoil', start: 0.3 }] },
  { name: 'crouch-inspect', planted: [], actions: [{ clip: 'crouch-inspect', start: 0.3 }] },
  { name: 'kneel', planted: [], actions: [{ clip: 'kneel', start: 0.3 }] },
  ...[Math.PI / 2, Math.PI, -Math.PI / 2].map((h) => ({
    name: `lean forward, heading ${Math.round((h * 180) / Math.PI)}°`,
    planted: BOTH,
    heading: h,
    actions: [{ clip: 'point', start: 0, target: ahead(h, 1.4, 1.47) }],
  })),
  { name: 'lean forward, raised floor +0.4 m', planted: BOTH, floor: 0.4, actions: [{ clip: 'point', start: 0, target: ahead(0, 1.4, 1.47, 0.4) }] },
];

function specFor(c: Case, contact: 1 | 2) {
  const raw = structuredClone(base);
  const shot = structuredClone(raw.shots[1]);
  shot.id = 'S01';
  shot.duration = 3;
  shot.characters = [{ ...(shot.characters[0] as object), at: [AT[0], c.floor ?? 0, AT[2]], rotationY: c.heading ?? 0, holding: c.holding ?? 'none', actions: c.actions }];
  raw.shots = [shot];
  if (contact === 2) raw.animation = { contact: 2 };
  return parseProductionSpec(raw);
}

const json = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : undefined;
await ensureRuntimeBuilt(log);
const session = await RuntimeSession.open(QUALITY.draft, log);
const rows: Array<{ case: string; planted: Array<'L' | 'R'>; contact: 1 | 2; feet: FootContactResult[] }> = [];
try {
  for (const c of CASES) {
    for (const contact of [1, 2] as const) {
      const spec = specFor(c, contact);
      const shot = spec.shots[0];
      await session.load(buildPayload(spec, shot, QUALITY.draft, undefined, 'raw'));
      const frames = Array.from({ length: Math.round(shot.duration * spec.format.fps) }, (_, i) => i);
      const samples = (await session.feet(frames)).operator;
      rows.push({ case: c.name, planted: c.planted, contact, feet: measureFootContact(samples, spec.format.fps) });
    }
  }
} finally {
  await session.close();
}

const mm = (m: number) => `${(m * 1000).toFixed(1)}`.padStart(6);
console.log('\nfoot slide during expected contact (mm: largest drift within a contact / path length; L | R)\n');
console.log(`${'case'.padEnd(36)} ${'model 1 drift L/R'.padEnd(18)} ${'slide L/R'.padEnd(16)} ${'model 2 drift L/R'.padEnd(18)} slide L/R`);
let failed = false;
for (const c of CASES) {
  const [a, b] = [1, 2].map((m) => rows.find((r) => r.case === c.name && r.contact === m)!);
  const f = (r: (typeof rows)[number], k: 'drift' | 'slide') => `${mm(r.feet[0][k])} ${mm(r.feet[1][k])}`;
  const bad = b.feet.some((x) => c.planted.includes(x.side) && x.drift > DRIFT_LIMIT);
  failed ||= bad;
  const mark = c.planted.length === 2 ? ' *' : c.planted.length ? ` *${c.planted.join('')}` : '';
  console.log(`${(c.name + mark).padEnd(36)} ${f(a, 'drift').padEnd(18)} ${f(a, 'slide').padEnd(16)} ${f(b, 'drift').padEnd(18)} ${f(b, 'slide')}${bad ? '  FAIL' : ''}`);
}
console.log(`\n* planted feet (*L: the left only): contact model 2 must keep each within ${DRIFT_LIMIT * 1000} mm during expected contact`);
if (json) fs.writeFileSync(json, JSON.stringify({ driftLimit: DRIFT_LIMIT, rows }, null, 2));
process.exit(failed ? 1 : 0);
