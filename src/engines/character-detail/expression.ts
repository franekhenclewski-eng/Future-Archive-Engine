/**
 * The `expressions` block of appearance.json (written by appearance_gen `expression_checks`): schema and judge
 * (Stage III Part V, §4–§6; global stage 4).
 *
 * The block holds, per face state (neutral, jawOpen8/15/22, lookLeft/Right/Up/Down), the number of proxy × skin
 * triangle pairs that intersect (BVHTree.overlap, as body_gen `proxy_skin_hits`) for the eyes, teeth and tongue, the
 * chin displacement of the jaw states (mm) and the local rotation axis the generator chose for the jaw and each look
 * direction ('+X', '-Z', …). Counts are pairs, not triangles.
 *
 * The judge checks what these numbers can show without geometry: new contact pairs against neutral, a chin that moves
 * down and back and further with every jaw step, states that must not change what they do not drive, and axes that are
 * consistent with each other and with the head export. It found one generator defect (2026-12-12, 68 appearance.json
 * files under output/_characters, 67 with axes): in 17 of them (bench-01, bench-04, bench-06, all 8 of e2e-02) lookUp and
 * lookDown carry the same axis and identical counts — the
 * lookDown state repeated the lookUp rotation. appearance_gen `axis_for` reads the reference tails from the previous
 * look pose (it does not reset and update the view layer first), the same root cause fixed in head_export 1.1.0; there
 * the sign between "up 15° → down 10°" and "up 15° → up 10°" is decided by float noise. Limits are provisional and
 * shared with the oral and eye checks.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { CheckStatus, DetailCheck } from './contracts.js';
import { EYE_LIMITS } from './eyes.js';
import { ORAL_LIMITS } from './oral.js';

const SIGNED_AXIS = /^[+-][XYZ]$/;
const count = z.number().int().nonnegative();

export const ExpressionStateSchema = z
  .object({
    eyes: count.optional(),
    teeth: count.optional(),
    tongue: count.optional(),
    /** chin (jaw tail) displacement against neutral, mm, world (Z up, the character faces −Y) */
    chinMoveMm: z.tuple([z.number(), z.number(), z.number()]).optional(),
    /** older appearance versions: vertical drop of the jaw tip (mm) */
    jawTipDropMm: z.number().optional(),
    /** look states: the eye bones' local axis and sign the generator chose */
    axis: z.string().regex(SIGNED_AXIS).optional(),
  })
  .strict();

export const ExpressionsSchema = z
  .object({
    jawAxis: z.string().regex(SIGNED_AXIS).optional(),
    neutral: ExpressionStateSchema,
  })
  .catchall(ExpressionStateSchema);

export type ExpressionState = z.infer<typeof ExpressionStateSchema>;
export type Expressions = z.infer<typeof ExpressionsSchema>;

export class ExpressionsError extends Error {
  constructor(public readonly problems: string[]) {
    super(`expressions: ${problems.join('; ')}`);
    this.name = 'ExpressionsError';
  }
}

const STATE_NAME = /^(neutral|jawOpen\d+|look(Left|Right|Up|Down))$/;

/** Validate an `expressions` block; unknown state names and malformed fields are refused with every problem listed. */
export function parseExpressions(json: unknown): Expressions {
  const r = ExpressionsSchema.safeParse(json);
  if (!r.success) throw new ExpressionsError(r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  const problems: string[] = [];
  for (const k of Object.keys(r.data)) if (k !== 'jawAxis' && !STATE_NAME.test(k)) problems.push(`unknown state "${k}"`);
  if (problems.length) throw new ExpressionsError(problems);
  return r.data;
}

/** The `expressions` block of an appearance.json file. */
export function readExpressions(appearanceJson: string): Expressions {
  const doc = JSON.parse(readFileSync(appearanceJson, 'utf8')) as { expressions?: unknown };
  if (doc.expressions === undefined) throw new ExpressionsError([`${appearanceJson} has no expressions block`]);
  return parseExpressions(doc.expressions);
}

/** '-Z' (appearance) ↔ 'Z-1' (head export). */
export const signedToExportAxis = (a: string): string => `${a[1]}${a[0] === '-' ? '-1' : '1'}`;
export const exportToSignedAxis = (a: string): string => `${a.endsWith('-1') ? '-' : '+'}${a[0]}`;

/** Jaw states sorted by opening (deg from the name). */
export function jawStates(e: Expressions): Array<{ name: string; deg: number; state: ExpressionState }> {
  return Object.entries(e)
    .flatMap(([k, v]) => {
      const m = /^jawOpen(\d+)$/.exec(k);
      return m && typeof v === 'object' ? [{ name: k, deg: Number(m[1]), state: v as ExpressionState }] : [];
    })
    .sort((a, b) => a.deg - b.deg);
}

const LOOKS = ['lookLeft', 'lookRight', 'lookUp', 'lookDown'] as const;

function state(e: Expressions, name: string): ExpressionState | undefined {
  const v = (e as Record<string, unknown>)[name];
  return v && typeof v === 'object' ? (v as ExpressionState) : undefined;
}

function opposite(a?: string, b?: string): CheckStatus {
  if (!a || !b) return 'NOT TESTED';
  return a[1] === b[1] && a[0] !== b[0] ? 'PASS' : 'FAIL';
}

const newPairs = (s: ExpressionState | undefined, n: ExpressionState, k: 'eyes' | 'teeth' | 'tongue'): number | null => (s?.[k] !== undefined && n[k] !== undefined ? s[k]! - n[k]! : null);

/** Expected axes from a head export (`axes`: 'Z-1' form) to compare with. */
export interface ExportAxes {
  jaw: string | null;
  eyeYaw: string | null;
  eyePitch: string | null;
}

/** Judge an `expressions` block (provisional limits from ORAL_LIMITS and EYE_LIMITS). */
export function judgeExpressions(e: Expressions, opts: { exportAxes?: ExportAxes } = {}): DetailCheck[] {
  const out: DetailCheck[] = [];
  const n = e.neutral;
  const P = ORAL_LIMITS.teethSkinPartial;
  const grade = (v: number, partial: number): CheckStatus => (v <= 0 ? 'PASS' : v <= partial ? 'PARTIAL' : 'FAIL');
  // neutral contact
  const nMouth = Math.max(n.teeth ?? 0, n.tongue ?? 0);
  out.push({
    id: 'expr.neutral.mouth',
    status: n.teeth === undefined && n.tongue === undefined ? 'NOT TESTED' : grade(nMouth, P),
    value: nMouth,
    limit: 0,
    unit: 'triangle pairs',
    detail: `neutral: teeth × skin ${n.teeth ?? '—'}, tongue × skin ${n.tongue ?? '—'} intersecting pairs (PARTIAL ≤ ${P}); eyes × skin ${n.eyes ?? '—'} pairs reported, not judged (MakeHuman seats the eyeballs in the lids: ~1000 contact pairs are the rest state)`,
  });
  // jaw states
  const jaws = jawStates(e);
  if (!jaws.length) out.push({ id: 'expr.jaw', status: 'NOT TESTED', detail: 'no jawOpen state' });
  else {
    for (const k of ['teeth', 'tongue'] as const) {
      const d = jaws.map((j) => newPairs(j.state, n, k));
      const worst = Math.max(0, ...d.map((x) => x ?? 0));
      out.push({
        id: `expr.jaw.${k}`,
        status: d.every((x) => x === null) ? 'NOT TESTED' : grade(worst, P),
        value: worst,
        limit: 0,
        unit: 'new triangle pairs',
        detail: `${k} × skin pairs over ${jaws.map((j) => `${j.name} ${j.state[k] ?? '—'}`).join(', ')} against neutral ${n[k] ?? '—'}: most new ${worst} (PARTIAL ≤ ${P})`,
      });
    }
    const eyeDiff = jaws.map((j) => newPairs(j.state, n, 'eyes'));
    out.push({
      id: 'expr.jaw.eyes-unchanged',
      status: eyeDiff.every((x) => x === null) ? 'NOT TESTED' : eyeDiff.every((x) => x === null || x === 0) ? 'PASS' : 'PARTIAL',
      detail: `the jaw does not drive the eyes: eye pair change ${eyeDiff.map((x, i) => `${jaws[i].name} ${x ?? '—'}`).join(', ')}`,
    });
    const chin = jaws.map((j) => j.state.chinMoveMm);
    if (chin.some((c) => !c)) out.push({ id: 'expr.jaw.chin', status: 'NOT TESTED', detail: 'chinMoveMm missing (older appearance version)' });
    else {
      const mag = chin.map((c) => Math.hypot(...c!));
      const dir = chin.every((c) => c![1] >= 0 && c![2] < 0);
      let mono = true;
      for (let i = 1; i < mag.length; i++) if (mag[i] <= mag[i - 1]) mono = false;
      const rates: number[] = [];
      for (let i = 0; i < mag.length; i++) rates.push((mag[i] - (i ? mag[i - 1] : 0)) / (jaws[i].deg - (i ? jaws[i - 1].deg : 0)));
      const ratio = Math.max(...rates) / Math.min(...rates);
      const status: CheckStatus = !dir || !mono || !(ratio > 0) ? 'FAIL' : ratio > ORAL_LIMITS.rateRatio ? 'PARTIAL' : 'PASS';
      out.push({
        id: 'expr.jaw.chin',
        status,
        value: Math.round(ratio * 100) / 100,
        limit: ORAL_LIMITS.rateRatio,
        unit: 'rate ratio',
        detail: `chin displacement ${jaws.map((j, i) => `${j.name} ${mag[i].toFixed(1)} mm`).join(', ')}: ${dir ? 'down and back' : 'NOT down and back'} in every state, ${mono ? 'growing' : 'NOT growing'} with the opening; per-degree rate ratio ${ratio.toFixed(2)} (PARTIAL above ${ORAL_LIMITS.rateRatio})`,
      });
    }
  }
  // look states
  const looks = LOOKS.map((k) => [k, state(e, k)] as const).filter(([, s]) => s);
  if (!looks.length) out.push({ id: 'expr.look', status: 'NOT TESTED', detail: 'no look state' });
  else {
    const d = looks.map(([, s]) => newPairs(s, n, 'eyes'));
    const worst = Math.max(0, ...d.map((x) => x ?? 0));
    out.push({
      id: 'expr.look.eyes',
      status: d.every((x) => x === null) ? 'NOT TESTED' : worst <= EYE_LIMITS.newSkinPairsPass ? 'PASS' : worst <= EYE_LIMITS.newSkinPairsPartial ? 'PARTIAL' : 'FAIL',
      value: worst,
      limit: EYE_LIMITS.newSkinPairsPass,
      unit: 'new triangle pairs',
      detail: `eyes × skin pairs ${looks.map(([k, s]) => `${k} ${s!.eyes ?? '—'}`).join(', ')} against neutral ${n.eyes ?? '—'}: most new ${worst} (PARTIAL ≤ ${EYE_LIMITS.newSkinPairsPartial}, as eyes.ts; fewer pairs than neutral count as 0)`,
    });
    const mouth = looks.flatMap(([k, s]) => (['teeth', 'tongue'] as const).map((c) => [k, c, newPairs(s, n, c)] as const));
    out.push({
      id: 'expr.look.mouth-unchanged',
      status: mouth.every(([, , x]) => x === null) ? 'NOT TESTED' : mouth.every(([, , x]) => x === null || x === 0) ? 'PASS' : 'PARTIAL',
      detail: `the eyes do not drive the mouth: ${
        mouth
          .filter(([, , x]) => x)
          .map(([k, c, x]) => `${k} ${c} ${x! > 0 ? '+' : ''}${x}`)
          .join(', ') || 'no teeth/tongue pair changed'
      }`,
    });
  }
  // axes
  const L = state(e, 'lookLeft')?.axis,
    R = state(e, 'lookRight')?.axis,
    U = state(e, 'lookUp')?.axis,
    D = state(e, 'lookDown')?.axis;
  out.push({ id: 'expr.axes.yaw', status: opposite(L, R), detail: `lookLeft ${L ?? '—'}, lookRight ${R ?? '—'}: the same axis with opposite signs expected` });
  const up = state(e, 'lookUp'),
    down = state(e, 'lookDown');
  const same = up && down && U && U === D;
  const identical = same && up.eyes === down.eyes && up.teeth === down.teeth && up.tongue === down.tongue;
  out.push({
    id: 'expr.axes.pitch',
    status: opposite(U, D),
    detail: `lookUp ${U ?? '—'}, lookDown ${D ?? '—'}: the same axis with opposite signs expected${
      same
        ? `; both use ${U}${identical ? ' and their counts are identical' : ''}: lookDown repeated the lookUp rotation (appearance_gen axis_for reads stale reference tails from the previous look pose — the root cause fixed in head_export 1.1.0)`
        : ''
    }`,
  });
  const x = opts.exportAxes;
  if (!x) out.push({ id: 'expr.axes.export', status: 'NOT TESTED', detail: 'no head export given to compare the axes with' });
  else {
    const cmp: Array<[string, string | undefined, string | null]> = [
      ['jaw', e.jawAxis, x.jaw],
      ['lookLeft/eyeYaw', L, x.eyeYaw],
      ['lookUp/eyePitch', U, x.eyePitch],
    ];
    const bad = cmp.filter(([, a, b]) => a && b && a !== exportToSignedAxis(b));
    const untested = cmp.filter(([, a, b]) => !a || !b);
    out.push({
      id: 'expr.axes.export',
      status: bad.length ? 'FAIL' : untested.length === cmp.length ? 'NOT TESTED' : untested.length ? 'PARTIAL' : 'PASS',
      detail: cmp.map(([k, a, b]) => `${k}: appearance ${a ?? '—'}, export ${b ? exportToSignedAxis(b) : '—'}`).join('; '),
    });
  }
  return out;
}
