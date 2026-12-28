/**
 * Physical QC of a garment solve (G01–G13; Stage III Part II, global stage 4). It stands beside P01–P15 of Stage III
 * Part I (qc.ts) and replaces none of them; the thresholds it uses are the existing ones
 * (internal Stage 2 (global stage 3) C5: 2 mm and 2 % of the covered vertices; P13: 2 mm of cloth in a collider),
 * unchanged.
 *
 * Statuses: pass, fail, not-measured (the check exists but this run has not the data for it), not-applicable (nothing
 * of that kind in the scene) and experimental (measured, but no accepted threshold yet: reported, never counted as a
 * pass). A check that did not run is never a pass.
 */
import { QC_THRESHOLDS } from '../qc.js';
import type { PoseSolve } from './dressed-solve.js';
import type { SeatResult } from './equipment.js';
import { C5_FRACTION_LIMIT } from './measure.js';

export type GarmentQcStatus = 'pass' | 'fail' | 'not-measured' | 'not-applicable' | 'experimental';

export interface GarmentQcCheck {
  id: string;
  name: string;
  status: GarmentQcStatus;
  measured: string;
  threshold: string;
  why: string;
}

export const GARMENT_QC_THRESHOLDS = {
  /** G03: cloth under its contact offset, m (Stage III Part I P13, unchanged) */
  clothPenetrationM: QC_THRESHOLDS.clothPenetration,
  /** G05, G06: fraction of covered vertices through the cloth (internal Stage 2 C5, unchanged) */
  c5Fraction: C5_FRACTION_LIMIT,
} as const;

export interface GarmentQcOptions {
  seats?: SeatResult[];
  /** state hashes of two solves of the same input (determinism) */
  repeat?: { first: string; second: string };
}

const mm = (m: number) => `${(m * 1000).toFixed(2)} mm`;
const pct = (f: number) => `${(f * 100).toFixed(2)} %`;

export function garmentQc(s: PoseSolve, o: GarmentQcOptions = {}): GarmentQcCheck[] {
  const out: GarmentQcCheck[] = [];
  const push = (id: string, name: string, status: GarmentQcStatus, measured: string, threshold: string, why: string) => out.push({ id, name, status, measured, threshold, why });
  const cloths = Object.entries(s.stats.garments).filter(([, g]) => g.sweeps > 0 || g.movedParticles > 0 || g.rounds > 0);
  const all = Object.entries(s.stats.garments);

  // G01 numerical validity
  let bad = 0;
  for (const p of Object.values(s.positions)) for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i])) bad++;
  push('G01', 'numerical validity', bad ? 'fail' : 'pass', bad ? `${bad} non-finite coordinates` : 'all positions finite', 'no NaN or Inf', 'a non-finite position means the solve diverged');

  // G02 convergence
  const open = all.filter(([, g]) => !g.converged || !g.settled);
  push(
    'G02',
    'solve converged and settled',
    open.length ? 'fail' : 'pass',
    open.length
      ? open.map(([id, g]) => `${id}: ${g.converged ? '' : 'relaxation not converged '}${g.settled ? '' : `corrections not settled (last ${mm(g.lastCorrectionM)})`}`).join('; ')
      : `${s.stats.sweeps} sweeps, largest last correction ${mm(Math.max(0, ...all.map(([, g]) => g.lastCorrectionM)))}`,
    'relaxation at its tolerance; no correction above 0.1 mm left',
    'an unsettled solve depends on where it was stopped',
  );

  // G03 cloth inside the body, where the body leaves room
  const free = s.diagnostics.filter((d) => d.unresolved !== 'body-overlap' && d.unresolved !== 'confined' && d.unresolved !== 'masked' && d.unresolved !== 'rigid');
  // a fold, not a spread: a solve can report more diagnostics than a call takes arguments (RangeError)
  const deepest = free.reduce((m, d) => Math.max(m, d.depthAfterM), 0);
  const before = s.diagnostics.reduce((m, d) => Math.max(m, d.depthBeforeM), 0);
  push(
    'G03',
    'cloth–body penetration',
    !all.length ? 'not-applicable' : deepest > GARMENT_QC_THRESHOLDS.clothPenetrationM ? 'fail' : 'pass',
    `deepest after ${mm(deepest)} (before ${mm(before)})`,
    `≤ ${mm(GARMENT_QC_THRESHOLDS.clothPenetrationM)} (P13)`,
    'cloth inside the skin shows as skin through the garment',
  );

  // G04 where the body itself leaves no room
  const confined = s.diagnostics.filter((d) => d.unresolved === 'confined' || d.unresolved === 'body-overlap');
  push(
    'G04',
    'cloth between body parts with no room',
    confined.length ? 'experimental' : 'pass',
    confined.length
      ? `${confined.length} particles, deepest ${mm(confined.reduce((m, d) => Math.max(m, d.depthAfterM), 0))} (${confined.filter((d) => d.unresolved === 'body-overlap').length} where the two parts overlap)`
      : 'none',
    'no accepted limit: the cloth cannot make room the body does not leave',
    'needs the deformation correctives of Stage III Part III; reported, not hidden',
  );

  // G05, G06 the internal Stage 2 C5 gates
  const poke = s.c5After.filter((c) => c.id.endsWith('.pokeThrough'));
  const layer = s.c5After.filter((c) => c.id.includes('.under.'));
  const gate = (id: string, name: string, list: typeof poke, why: string) => {
    if (!list.length) return push(id, name, 'not-applicable', 'nothing covered', `≤ ${pct(GARMENT_QC_THRESHOLDS.c5Fraction)}`, why);
    const worst = list.reduce((a, b) => (b.measured > a.measured ? b : a));
    const failed = list.filter((c) => !c.pass);
    push(
      id,
      name,
      failed.length ? 'fail' : 'pass',
      failed.length ? failed.map((c) => `${c.id} ${pct(c.measured)}`).join('; ') : `worst ${worst.id} ${pct(worst.measured)}`,
      `≤ ${pct(GARMENT_QC_THRESHOLDS.c5Fraction)} of the covered vertices beyond 2 mm (internal Stage 2 C5)`,
      why,
    );
  };
  gate('G05', 'skin through cloth (C5)', poke, 'visible skin outside the garment that covers it');
  gate('G06', 'inner layer through outer (C5)', layer, 'an inner garment showing through the one over it');

  // G07 no gate that passed before the solve fails after it
  const beforeById = new Map(s.c5Before.map((c) => [c.id, c]));
  const regressed = s.c5After.filter((c) => !c.pass && beforeById.get(c.id)?.pass);
  push(
    'G07',
    'no C5 gate made worse',
    regressed.length ? 'fail' : 'pass',
    regressed.length ? regressed.map((c) => `${c.id}: ${pct(beforeById.get(c.id)!.measured)} → ${pct(c.measured)}`).join('; ') : 'none',
    'a gate that passed before the solve passes after it',
    'the solve may not trade one defect for another',
  );

  // G08 new contact defects of any kind
  const worse: string[] = [];
  for (const [id, a] of Object.entries(s.after.items)) {
    const b = s.before.items[id];
    if (a.pokeThrough.vertices > b.pokeThrough.vertices) worse.push(`${id} skin through cloth ${b.pokeThrough.vertices} → ${a.pokeThrough.vertices}`);
    if (a.contactInside.vertices > b.contactInside.vertices) worse.push(`${id} skin inside ${b.contactInside.vertices} → ${a.contactInside.vertices}`);
    if (a.skinCrossing.pairs > b.skinCrossing.pairs) worse.push(`${id} skin and cloth crossing ${b.skinCrossing.pairs} → ${a.skinCrossing.pairs} pairs`);
    for (const [inner, lp] of Object.entries(a.layerPoke)) if (lp.vertices > b.layerPoke[inner].vertices) worse.push(`${inner} through ${id} ${b.layerPoke[inner].vertices} → ${lp.vertices}`);
  }
  push(
    'G08',
    'counts not increased',
    worse.length ? 'experimental' : 'pass',
    worse.length ? worse.join('; ') : 'no measurement counts more than before',
    'no accepted limit below the C5 gates',
    'a count that rises inside its gate is reported so that it is seen',
  );

  // G09 strain against the skinned garment
  const strained = cloths.map(([id, g]) => `${id} p95 ${pct(g.p95Strain)}, max ${pct(g.maxStrain)}`);
  push(
    'G09',
    'edge strain against the skinned garment',
    cloths.length ? 'experimental' : 'not-applicable',
    strained.join('; ') || 'no cloth solved',
    'no accepted limit: P12 (5 %) is strain against rest length in a simulation; this is change against the skinned pose',
    'large values mark where the correction is concentrated (confined zones)',
  );

  // G10, G11 equipment
  if (!o.seats) {
    push('G10', 'equipment penetration', 'not-measured', 'no equipment seating in this run', '≤ the attachment tolerance (2 mm)', 'a rigid part inside cloth or skin');
    push('G11', 'equipment lift within its limit', 'not-measured', 'no equipment seating in this run', '≤ allowedMotion.maxLiftM', 'a part lifted further has left its seat');
  } else if (!o.seats.length) {
    push('G10', 'equipment penetration', 'not-applicable', 'no equipment', '≤ the attachment tolerance (2 mm)', 'a rigid part inside cloth or skin');
    push('G11', 'equipment lift within its limit', 'not-applicable', 'no equipment', '≤ allowedMotion.maxLiftM', 'a part lifted further has left its seat');
  } else {
    const pen = o.seats.filter((x) => x.maxPenetrationAfterM > 0.002);
    const worst = o.seats.reduce((a, b) => (b.maxPenetrationAfterM > a.maxPenetrationAfterM ? b : a));
    push(
      'G10',
      'equipment penetration',
      pen.length ? 'fail' : 'pass',
      pen.length ? pen.map((x) => `${x.equipmentId} ${mm(x.maxPenetrationAfterM)}`).join('; ') : `deepest ${worst.equipmentId} ${mm(worst.maxPenetrationAfterM)}`,
      '≤ 2.00 mm (internal Stage 2 tolerance)',
      'a rigid part inside cloth or skin',
    );
    const far = o.seats.filter((x) => x.exceedsLift);
    const top = o.seats.reduce((a, b) => (b.liftM > a.liftM ? b : a));
    push(
      'G11',
      'equipment lift within its limit',
      far.length ? 'fail' : 'pass',
      far.length ? far.map((x) => `${x.equipmentId} needs more than its limit`).join('; ') : `largest ${top.equipmentId} ${mm(top.liftM)}`,
      '≤ allowedMotion.maxLiftM',
      'a part lifted further has left its seat',
    );
  }

  // G12 skin at and beyond the border of a garment (a wrist in a cuff, a hand on a hip): through an opening, not through the cloth
  const cross = Object.entries(s.after.items).map(([id, a]) => ({ id, a, b: s.before.items[id] }));
  const through = cross.filter((x) => x.a.skinCrossing.pairs || x.b.skinCrossing.pairs);
  const under = cross.filter((x) => x.a.skinCrossing.covered || x.b.skinCrossing.covered);
  const inside = cross.filter((x) => x.a.contactInside.vertices);
  push(
    'G12',
    'skin through a garment at its border and beyond',
    cross.some((x) => x.a.skinCrossing.pairs) ? 'fail' : 'pass',
    [
      through.length ? through.map((x) => `${x.id} ${x.b.skinCrossing.pairs} → ${x.a.skinCrossing.pairs} crossing pairs`).join('; ') : 'no crossing',
      ...(under.length ? [`covered skin, for information: ${under.map((x) => `${x.id} ${x.b.skinCrossing.covered} → ${x.a.skinCrossing.covered}`).join('; ')}`] : []),
      ...(inside.length ? [`inside an opening: ${inside.map((x) => `${x.id} ${x.a.contactInside.vertices} (${x.a.contactInside.maxMm} mm)`).join('; ')}`] : []),
    ].join(' | '),
    'no triangle of visible skin that the garment does not cover at all three corners crosses a triangle of it',
    'a hand goes through the opening of a cuff; where skin and cloth pass through each other, one of them is drawn cut',
  );

  // G13 determinism
  if (!o.repeat) push('G13', 'repeatable', 'not-measured', 'solved once in this run', 'two solves of one input: identical positions', 'a stored result may only be reused if the solve is repeatable');
  else
    push(
      'G13',
      'repeatable',
      o.repeat.first === o.repeat.second ? 'pass' : 'fail',
      o.repeat.first === o.repeat.second ? `state ${o.repeat.first} twice` : `${o.repeat.first} ≠ ${o.repeat.second}`,
      'two solves of one input: identical positions',
      'a stored result may only be reused if the solve is repeatable',
    );
  return out;
}

export function garmentQcSummary(checks: GarmentQcCheck[]): Record<GarmentQcStatus, number> & { failed: string[] } {
  const s = { pass: 0, fail: 0, 'not-measured': 0, 'not-applicable': 0, experimental: 0, failed: [] as string[] };
  for (const c of checks) {
    s[c.status]++;
    if (c.status === 'fail') s.failed.push(c.id);
  }
  return s;
}
