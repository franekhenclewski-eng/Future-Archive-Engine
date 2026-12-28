/**
 * Character Visual Acceptance Gate (docs/character-system/VISUAL_QUALITY.md): the criteria a generated character
 * must meet, what evidence each one takes, and what can be checked today.
 *
 * Statuses:
 *   pass / fail       measured now, from the assembly (structure and proportions only)
 *   not-measured      the measurement is designed but needs built geometry or renders (planned per Part)
 *   blocked           depends on an internal Stage 1 decision (global stages 1 and 2) or on the internal Stage 1
 *                     human review (criterion J)
 *   needs-review      only a person can judge it
 * The verdict is never "accepted": at best a character is ready for a person's review. Passing structural checks
 * says nothing about how the character looks.
 */
import type { CharacterAssembly } from './representation.js';
import { holdIssues, prop } from './props.js';

export type GateStatus = 'pass' | 'fail' | 'not-measured' | 'blocked' | 'needs-review';

export interface GateCriterion {
  id: string;
  title: string;
  /** how it will be measured (automated, on geometry, on renders) or judged */
  method: string;
}

export const CHARACTER_GATE: GateCriterion[] = [
  { id: 'C1', title: 'Overall human proportions', method: 'joint-centre ratios and indices inside adult ranges (anthropometry.ts); on built geometry: measured P0 skeleton vs the representation' },
  { id: 'C2', title: 'Anatomical plausibility', method: 'proportions (now); joint limits, mass distribution and surface anatomy on built geometry (planned)' },
  { id: 'C3', title: 'Silhouette', method: 'object-ID matte in P0 and reference poses; silhouette distinctness against the other characters of a production (planned)' },
  { id: 'C4', title: 'Geometry integrity', method: 'manifold, no degenerate faces, normals, triangle budget per quality tier (planned, on the built asset)' },
  { id: 'C5', title: 'Clothing structure and fit', method: 'layers and regions (now); body–garment penetration and gap in reference poses (planned)' },
  { id: 'C6', title: 'Equipment placement', method: 'sockets and exclusivity (now); attachment distance to the body surface in reference poses (planned)' },
  { id: 'C7', title: 'Material quality', method: 'internal Stage 1 PBR presets only (now: references resolve); material review sheet under the reference lights (needs review)' },
  { id: 'C8', title: 'Hands and feet', method: 'hand and foot proportions (now); finger joint ranges and foot contact (contact-metrics.ts) on renders (planned)' },
  { id: 'C9', title: 'Hand-prop contact and grip', method: 'hold feasibility for this hand (now, props.ts); per-digit gap and penetration on built hands (shapeContacts, as the tablet grip)' },
  { id: 'C10', title: 'Pose compatibility', method: 'reference pose set (P0, reach, sit, kneel, walk) without penetration or collapse (planned)' },
  { id: 'C11', title: 'Close-up quality', method: 'close-up review sheet (needs review)' },
  { id: 'C12', title: 'Lighting compatibility', method: 'internal Stage 1 reference scenes with the character: exposure, readability, colour (blocked until internal Stage 1 lighting is accepted)' },
  { id: 'C13', title: 'Renderer consistency', method: 'parity suite on the character (parity.ts) against known Three.js/Cycles gaps (blocked until internal Stage 1 J)' },
  { id: 'C14', title: 'Temporal consistency', method: 'shot QC and per-region temporal stability on the figure matte (planned; internal Stage 1 temporal metrics)' },
  { id: 'C15', title: 'Human visual review', method: 'a person reviews the character sheet, poses and close-ups and records an approval (fingerprint.ts)' },
];

export interface GateResult {
  criterion: GateCriterion;
  status: GateStatus;
  evidence: string[];
}

/**
 * Internal Stage 1 criterion J (the owner's visual review of the internal Stage 1 evidence): accepted
 * (docs/ACCEPTANCE_GATE.md).
 */
export const STAGE1_J = { accepted: true, recorded: '2026-12-06' } as const;

/** A generated body's verdicts (src/pipeline/body-generation.ts), measured on built geometry. */
export interface GeneratedVerdicts {
  geometryHash: string;
  c1: { pass: boolean; checks: Array<{ id: string; pass: boolean; measured: number; limit: string }> };
  c4: { pass: boolean; checks: Array<{ id: string; pass: boolean; measured: number; limit: string }> };
  /** pose compatibility in the six reference poses (generator ≥ 1.2.0) */
  c10?: { pass: boolean; checks: Array<{ id: string; pass: boolean; measured: number; limit: string }> };
  /** the appearance stage's fit checks on this body (src/pipeline/appearance.ts), when it was dressed */
  clothing?: { checks: Array<{ id: string; pass: boolean }> };
}

export interface GateOptions {
  /** props the character must hold in production: `prop@version` and hold id */
  holds?: Array<{ prop: string; hold: string }>;
  /** internal Stage 1 human review (criterion J) has been accepted; default STAGE1_J.accepted */
  stage1Accepted?: boolean;
  /** the character's generated body, when one was built: C1 is then judged on the geometry and C4 is measured */
  generated?: GeneratedVerdicts;
  /** grips solved by the grasp engine for this character's hands (interaction objects): `object intent` and whether
   * the solver found a plausible plan; `evidence` = what was measured (contacts on the solved hold) */
  grips?: { cases: Array<{ id: string; plausible: boolean; reason?: string }>; evidence: string[] };
}

export function characterGate(a: CharacterAssembly, opts: GateOptions = {}): { results: GateResult[]; verdict: 'not-ready' | 'ready-for-review'; summary: string } {
  const byArea = (...areas: string[]) => a.issues.filter((i) => areas.includes(i.area) && i.severity === 'error').map((i) => i.message);
  const status = (errors: string[], planned = true): GateStatus => (errors.length ? 'fail' : planned ? 'not-measured' : 'pass');
  const results: GateResult[] = [];
  const push = (id: string, s: GateStatus, evidence: string[]) => results.push({ criterion: CHARACTER_GATE.find((c) => c.id === id)!, status: s, evidence });

  const stage1 = opts.stage1Accepted ?? STAGE1_J.accepted;
  const g = opts.generated;
  const failedChecks = (v: GeneratedVerdicts['c1']) => v.checks.filter((c) => !c.pass).map((c) => `${c.id} measured ${c.measured} (limit ${c.limit})`);
  const prop1 = [...byArea('proportions'), ...(g ? failedChecks(g.c1) : [])];
  push(
    'C1',
    prop1.length ? 'fail' : 'pass',
    prop1.length
      ? prop1
      : [
          `${a.body.proportions.foundation}: every joint-centre ratio and index inside the adult ranges`,
          ...(g ? [`built geometry ${g.geometryHash}: ${g.c1.checks.length} measured checks within tolerance`] : []),
        ],
  );
  push('C2', prop1.length ? 'fail' : 'not-measured', prop1.length ? prop1 : ['proportions plausible; surface anatomy needs built geometry']);
  push('C3', 'not-measured', ['needs the built asset and its matte']);
  if (g) push('C4', g.c4.pass ? 'pass' : 'fail', g.c4.pass ? [`built geometry ${g.geometryHash}: ${g.c4.checks.map((c) => `${c.id} ${c.measured}`).join(', ')}`] : failedChecks(g.c4));
  else push('C4', 'not-measured', ['needs the built asset (character.ts generate)']);
  const layering = byArea('layering', 'component', 'palette', 'param', 'coverage', 'face');
  const fit = g?.clothing?.checks;
  if (layering.length) push('C5', 'fail', layering);
  else if (fit)
    push(
      'C5',
      fit.every((c) => c.pass) ? 'pass' : 'fail',
      fit.every((c) => c.pass) ? [`fitted and checked in the reference poses: ${fit.length} checks pass`] : fit.filter((c) => !c.pass).map((c) => `${c.id} failed`),
    );
  else push('C5', 'not-measured', ['layers and regions consistent; fit needs built geometry']);
  const sockets = byArea('socket');
  push('C6', status(sockets), sockets.length ? sockets : ['sockets consistent; attachment distance needs built geometry']);
  const mats = byArea('material');
  push('C7', mats.length ? 'fail' : 'needs-review', mats.length ? mats : ['material references resolve; quality is judged on a review sheet']);
  push('C8', prop1.some((m) => /hand|foot/.test(m)) ? 'fail' : 'not-measured', [`hand ${a.body.proportions.segments.hand} m, foot ${a.body.proportions.segments.foot} m`]);
  const holdErrors: string[] = [];
  const holdWarnings: string[] = [];
  for (const h of opts.holds ?? []) {
    const p = prop(h.prop);
    if (!p) {
      holdErrors.push(`unknown prop ${h.prop}`);
      continue;
    }
    for (const i of holdIssues(p, h.hold, a.body.proportions.segments.hand)) (i.severity === 'error' ? holdErrors : holdWarnings).push(i.message);
  }
  // grips of the grasp engine: an implausible grip is a feasibility failure, as an infeasible hold is. Contact is
  // measured on the solved hold drawn with capsule hands, not on the built hand mesh, so C9 stays not-measured
  const grips = opts.grips?.cases ?? [];
  for (const gr of grips) if (!gr.plausible) holdErrors.push(`grip ${gr.id} not plausible for this hand${gr.reason ? `: ${gr.reason}` : ''}`);
  const requested = (opts.holds?.length ?? 0) + grips.length;
  push(
    'C9',
    holdErrors.length ? 'fail' : 'not-measured',
    holdErrors.length
      ? holdErrors
      : [
          ...holdWarnings,
          ...(opts.holds?.length ? [`${opts.holds.length} hold(s) feasible for this hand`] : []),
          ...(grips.length ? [`${grips.length} grip(s) plausible for this hand`, ...(opts.grips?.evidence ?? [])] : []),
          requested ? 'contact on the built hand mesh is not measured (holds are drawn with capsule hands)' : 'no holds requested',
        ],
  );
  if (g?.c10) push('C10', g.c10.pass ? 'pass' : 'fail', g.c10.pass ? [`built geometry ${g.geometryHash}: ${g.c10.checks.length} pose checks within the reference`] : failedChecks(g.c10));
  else push('C10', 'not-measured', ['needs the built asset and the reference pose set']);
  push('C11', 'needs-review', ['close-up sheet']);
  push('C12', stage1 ? 'not-measured' : 'blocked', [
    stage1 ? 'run the internal Stage 1 reference scenes with the character' : 'internal Stage 1 lighting and the human review (J) are not accepted yet',
  ]);
  push('C13', stage1 ? 'not-measured' : 'blocked', [stage1 ? 'run the parity suite on the character' : 'internal Stage 1 criterion J is open; known Three.js/Cycles gaps are documented']);
  push('C14', 'not-measured', ['needs animated renders and the per-region temporal metrics']);
  push('C15', 'needs-review', ['a person reviews and records an approval']);

  const failed = results.filter((r) => r.status === 'fail');
  const open = results.filter((r) => r.status !== 'pass' && r.status !== 'fail');
  // ready-for-review only when nothing structural fails and every automatable criterion has evidence: not reachable
  // until the planned geometry and render measurements exist, which is the honest state of Part I
  const verdict = failed.length === 0 && open.every((r) => r.status === 'needs-review') ? 'ready-for-review' : 'not-ready';
  return {
    results,
    verdict,
    summary: `${results.filter((r) => r.status === 'pass').length} pass, ${failed.length} fail, ${open.length} open (${open.map((r) => `${r.criterion.id} ${r.status}`).join(', ')})`,
  };
}
