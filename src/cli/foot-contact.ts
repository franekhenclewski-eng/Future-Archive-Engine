/**
 * Foot-contact measurement of the Three.js character controller in the browser runtime (locomotion 2.0.0).
 *
 *   npx tsx src/cli/foot-contact.ts [--legacy] [--json out.json] [--case <substring>]
 *
 * Builds one shot per case in memory (the operator of testbed-material-parity in the laboratory, or on a tier of the
 * control centre for the raised floors; nothing on disk changes), samples every frame of the drawn feet (runtime
 * FAE.feet v2), a newly loaded page and sub-frame discontinuity candidates, and measures the six owner metrics
 * (src/engines/character/contact-metrics.ts; render/host/foot-contact.ts): stance drift ≤ 5 mm, penetration ≤ 2 mm,
 * stance lift ≤ 3 mm, IK contact error ≤ 5 mm, no discontinuity, no unexplained lock loss, sequential = fresh. Cases:
 * standing, walking, turning in place, reach leans, backward movement, interaction, held tablet, crouch, kneel, raised
 * floors, headings and transitions. A case whose spec the validator refuses is not measured: its plan would be one that
 * no film can have.
 *
 * `--legacy` also measures each case with the frozen legacy controller (1.0.0, what a pinned production draws), against
 * its own model-1 clip windows. Prints max / p50 / p99 per metric and whatever could not be measured. Exit code 1 if a
 * 2.0.0 case fails (a limit, or something not measured), 2 if nothing was measured (no such case, a refused spec).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { paths } from '../core/paths.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt, measureShotFeet } from '../engines/render/host/index.js';
import { FOOT_CONTACT_LIMITS, type ContactReport } from '../engines/character/index.js';
import { validateSpec } from '../engines/story/index.js';

/** the spec as JSON (validated by parseProductionSpec after the case is put in) */
type RawSpec = Record<string, unknown> & { shots: Array<Record<string, unknown> & { characters: unknown[] }> };

type P3 = [number, number, number];

/** Where a case stands: a level floor with room for it in the set, and a lighting preset of that set. */
interface Place {
  env: string;
  preset: string;
  /** on the drawn floor of the set (floorAt) */
  at: P3;
}

export interface Case {
  name: string;
  /** default: the laboratory floor (LAB) */
  place?: Place;
  heading?: number;
  holding?: string;
  /** shot length (s), default 3 */
  duration?: number;
  actions: Array<Record<string, unknown>>;
}

const LAB: Place = { env: 'lab-interior', preset: 'work', at: [0, 0, 0.6] };
/** The raised floors of the control centre: tier B between two desk rows, and tier C behind the last one. */
const TIER_B: Place = { env: 'control-center', preset: 'operations', at: [0, 0.35, -2.4] };
const TIER_C: Place = { env: 'control-center', preset: 'operations', at: [0, 0.7, 2.8] };
/** A point `d` m ahead of the character of `place` at height y above its floor, for heading h. */
const ahead = (place: Place, h: number, d: number, y: number): P3 => [place.at[0] + Math.sin(h) * d, place.at[1] + y, place.at[2] + Math.cos(h) * d];
/** The path from the place through points (x, z) relative to it. */
const path3 = (place: Place, ...to: Array<[number, number]>): P3[] => [place.at, ...to.map(([x, z]): P3 => [place.at[0] + x, place.at[1], place.at[2] + z])];

export const CASES: readonly Case[] = [
  { name: 'stand (idle)', actions: [] },
  { name: 'walk 1.6 m', actions: [{ clip: 'walk', start: 0.3, path: path3(LAB, [0, 1.6]) }] },
  { name: 'turn in place 180°', actions: [{ clip: 'turn', start: 0.3, target: [0, 1.5, -2] }] },
  { name: 'lean forward (full reach)', actions: [{ clip: 'point', start: 0, target: ahead(LAB, 0, 1.4, 1.47) }] },
  { name: 'lean forward (partial reach)', actions: [{ clip: 'reach', start: 0, target: ahead(LAB, 0, 0.75, 1.15) }] },
  { name: 'press within reach', actions: [{ clip: 'press', start: 0.2, target: ahead(LAB, 0, 0.45, 1.1) }] },
  { name: 'operate panel', actions: [{ clip: 'operate', start: 0.2, target: ahead(LAB, 0, 0.55, 1.0) }] },
  { name: 'examine held tablet', holding: 'tablet', actions: [{ clip: 'examine', start: 0.2 }] },
  { name: 'startle (backward)', actions: [{ clip: 'startle', start: 0.3 }] },
  { name: 'recoil (backward)', actions: [{ clip: 'recoil', start: 0.3 }] },
  { name: 'crouch-inspect', actions: [{ clip: 'crouch-inspect', start: 0.3 }] },
  { name: 'kneel', actions: [{ clip: 'kneel', start: 0.3 }] },
  ...[Math.PI / 2, Math.PI, -Math.PI / 2].map((h) => ({
    name: `lean forward, heading ${Math.round((h * 180) / Math.PI)}°`,
    heading: h,
    actions: [{ clip: 'point', start: 0, target: ahead(LAB, h, 1.4, 1.47) }],
  })),
  // ground conditions, headings, longer walks and transitions
  { name: 'lean forward, raised floor +0.7 m', place: TIER_C, actions: [{ clip: 'point', start: 0, target: ahead(TIER_C, 0, 1.4, 1.47) }] },
  { name: 'walk 1.6 m, raised floor +0.7 m', place: TIER_C, actions: [{ clip: 'walk', start: 0.3, path: path3(TIER_C, [0, 1.6]) }] },
  { name: 'turn 180°, raised floor +0.7 m', place: TIER_C, actions: [{ clip: 'turn', start: 0.3, target: ahead(TIER_C, Math.PI, 2.6, 1.5) }] },
  { name: 'walk 1.6 m across, raised floor +0.35 m', place: TIER_B, heading: Math.PI / 2, actions: [{ clip: 'walk', start: 0.3, path: path3(TIER_B, [1.6, 0]) }] },
  { name: 'kneel, raised floor +0.35 m', place: TIER_B, heading: Math.PI / 2, actions: [{ clip: 'kneel', start: 0.3 }] },
  { name: 'crouch-inspect, raised floor +0.7 m', place: TIER_C, actions: [{ clip: 'crouch-inspect', start: 0.3 }] },
  { name: 'walk 1.6 m, diagonal (45°)', heading: Math.PI / 4, actions: [{ clip: 'walk', start: 0.3, path: path3(LAB, [1.13, 1.13]) }] },
  { name: 'walk 3.2 m (long)', duration: 4.5, actions: [{ clip: 'walk', start: 0.3, path: path3(LAB, [0, 3.2]) }] },
  { name: 'walk with a bend (two segments)', duration: 4, actions: [{ clip: 'walk', start: 0.3, path: path3(LAB, [0, 1], [1.2, 1.8]) }] },
  { name: 'turn in place 90°', actions: [{ clip: 'turn', start: 0.3, target: [2, 1.5, 0.6] }] },
  { name: 'kneel, heading 90°', heading: Math.PI / 2, actions: [{ clip: 'kneel', start: 0.3 }] },
  {
    name: 'walk, then kneel (transition)',
    duration: 4.5,
    actions: [
      { clip: 'walk', start: 0.3, path: path3(LAB, [0, 1.2]) },
      { clip: 'kneel', start: 2.4 },
    ],
  },
  {
    name: 'walk, then turn (transition)',
    duration: 4.5,
    actions: [
      { clip: 'walk', start: 0.3, path: path3(LAB, [0, 1.2]) },
      { clip: 'turn', start: 2.4, target: [-2, 1.5, 1.8] },
    ],
  },
  {
    name: 'walk, then press (transition)',
    duration: 4,
    actions: [
      { clip: 'walk', start: 0.3, path: path3(LAB, [0, 1]) },
      { clip: 'press', start: 2.3, target: [0, 1.1, 2.05] },
    ],
  },
];

/** The cases whose name contains `text` (every case without one). */
export const casesNamed = (text?: string): Case[] => CASES.filter((c) => !text || c.name.includes(text));

/** The one-shot production of a case. */
export function specFor(c: Case): ProductionSpec {
  const place = c.place ?? LAB;
  // the checkout's testbed, wherever the tool is started from
  const raw = JSON.parse(fs.readFileSync(path.join(paths.testbeds, 'testbed-material-parity', 'project.json'), 'utf8')) as RawSpec;
  const shot = raw.shots[1];
  shot.id = 'S01';
  shot.beat = 'resolution'; // the only shot is the last one
  shot.duration = c.duration ?? 3;
  shot.environment = { template: place.env, params: {} };
  shot.lighting = { ...(shot.lighting as object), preset: place.preset };
  // the same view of every place: 4 m in front of the character
  const [x, y, z] = place.at;
  shot.camera = { ...(shot.camera as object), rig: { type: 'static', position: [x, y + 1, z + 4], target: [x, y + 0.92, z] } };
  shot.characters = [{ ...(shot.characters[0] as object), at: place.at, rotationY: c.heading ?? 0, holding: c.holding ?? 'none', actions: c.actions }];
  raw.shots = [shot];
  return parseProductionSpec(raw);
}

/** What the validator has against the shot of a case (errors only; the length of a whole film is not the case's). */
export const refusals = (spec: ProductionSpec): string[] =>
  validateSpec(spec)
    .filter((i) => i.severity === 'error' && i.shot === spec.shots[0].id)
    .map((i) => i.message);

type Locomotion = '2.0.0' | '1.0.0';

export interface Row {
  case: string;
  locomotion: Locomotion;
  report: ContactReport;
  samples: number;
  subFrames: number;
}

const d = (x: { max: number; p50: number; p99: number; n: number }) => (x.n ? `${x.max.toFixed(2)}/${x.p50.toFixed(2)}/${x.p99.toFixed(2)}` : '-').padEnd(20);

/** The printed table: one line per case, and one per thing that was not measured. */
export function table(rows: readonly Row[]): string[] {
  const out = [`${'case'.padEnd(42)} ${'loco'.padEnd(6)} ${'drift'.padEnd(20)} ${'penetration'.padEnd(20)} ${'lift'.padEnd(20)} ${'IK error'.padEnd(20)} disc loss fresh  verdict`];
  for (const r of rows) {
    const x = r.report;
    out.push(
      `${r.case.padEnd(42)} ${r.locomotion.padEnd(6)} ${d(x.drift)} ${d(x.penetration)} ${d(x.lift)} ${d(x.ikError)} ${String(x.discontinuities.length).padStart(4)} ${String(x.lockLoss.unexplained.length).padStart(4)} ${x.freshMismatchMm.toFixed(2).padStart(5)}  ${x.pass ? 'pass' : 'FAIL'}`,
    );
    for (const u of x.unmeasured) out.push(`    not measured: ${u}`);
  }
  return out;
}

/** What `--json` keeps of the rows. */
export const exported = (rows: readonly Row[]) => ({
  limits: FOOT_CONTACT_LIMITS,
  rows: rows.map((r) => ({
    case: r.case,
    locomotion: r.locomotion,
    samples: r.samples,
    subFrames: r.subFrames,
    pass: r.report.pass,
    unmeasured: r.report.unmeasured,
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
});

/** Run the tool; the exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const json = arg('--json');
  const only = arg('--case');
  const modes: Locomotion[] = argv.includes('--legacy') ? ['2.0.0', '1.0.0'] : ['2.0.0'];
  const log = new Logger('foot-contact');
  const cases = casesNamed(only).map((c) => ({ name: c.name, spec: specFor(c) }));
  if (!cases.length) {
    console.error(`no case is named like "${only}". The cases:\n${CASES.map((c) => `  ${c.name}`).join('\n')}`);
    return 2;
  }
  // a plan of a refused shot has footprints that no film can have (a floor that is not the set's): do not measure it
  const refused = cases.flatMap(({ name, spec }) => refusals(spec).map((m) => `${name}: ${m}`));
  if (refused.length) {
    console.error(`the validator refuses:\n${refused.map((r) => `  ${r}`).join('\n')}`);
    return 2;
  }
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY.draft, log);
  const rows: Row[] = [];
  try {
    for (const { name, spec } of cases)
      for (const locomotion of modes) {
        const shot = spec.shots[0];
        const payload = buildPayload(spec, shot, QUALITY.draft, undefined, 'raw');
        if (locomotion === '1.0.0') payload.locomotion = { version: '1.0.0', mode: 'legacy', plans: {} };
        await session.load(payload);
        const m = await measureShotFeet(session, payload, Math.round(shot.duration * spec.format.fps));
        rows.push({ case: name, locomotion, report: m.report, samples: m.samples, subFrames: m.subFrames });
      }
  } finally {
    await session.close();
  }
  console.log('\nfoot contact of the drawn feet (mm, max/p50/p99; disc = discontinuities, loss = unexplained lock loss, fresh = sequential vs fresh)\n');
  console.log(table(rows).join('\n'));
  console.log(
    `\nlimits: drift ≤ ${FOOT_CONTACT_LIMITS.driftMm} mm, penetration ≤ ${FOOT_CONTACT_LIMITS.penetrationMm} mm, lift ≤ ${FOOT_CONTACT_LIMITS.liftMm} mm, IK error ≤ ${FOOT_CONTACT_LIMITS.ikErrorMm} mm, no discontinuity, no unexplained lock loss`,
  );
  if (json) fs.writeFileSync(json, JSON.stringify(exported(rows), null, 2));
  return rows.some((r) => r.locomotion === '2.0.0' && !r.report.pass) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
