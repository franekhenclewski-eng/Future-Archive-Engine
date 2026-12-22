/**
 * Pelvis of the plan, per drawer, on the fixed 240 Hz grid.
 *
 * Target hip-centre height = standing height + gait bob − acting drop + acting bob; horizontal = acting back/side in
 * the heading frame + gait sway. Reach: for every foot, the hip joint (hip centre ± hipHalfWidth, rotated by the
 * pelvis yaw, raised/lowered by the list) must stay within LEG_REACH·(thigh + shin) of its ankle target. The excess
 * height over that bound is dilated (running maximum over ±PELVIS_DROP_WINDOW) and Hann-averaged over the same window
 * (≥ the excess everywhere), then subtracted: the pelvis drops just enough, smoothly. The acting envelope is part of
 * the contract pelvis, so no consumer adds the clip pelvis offsets again.
 */
import { DEG, GRID_DT, fwd, gridCount, leftOf, r6, smoother } from './frame.js';
import { footPoseAt, type FootContext } from './foot.js';
import { LEG_REACH, PELVIS_DROP_WINDOW, PLAN_WALK } from './params.js';
import type { DrawerGeometry, PelvisCurve, PelvisEnvelope, Side, V3 } from './types.js';

/** Walk-cycle state at t: phase in steps, double support, and the phases of a right heel strike and a left mid-stance. */
export interface CycleState {
  phi: number;
  ds: number;
  phiRightHS: number;
  phiLeftMid: number;
}

export interface PelvisInputs {
  horizon: number;
  L: number;
  stanceHalfWidth: number;
  heading: (t: number) => number;
  root: (t: number) => V3;
  speed: (t: number) => number;
  cycle: (t: number) => CycleState | null;
  acting: PelvisEnvelope;
}

export interface PelvisResult {
  curve: PelvisCurve;
  maxDrop: number;
  minMargin: number;
  unreachable: number[];
}

/** Leg reach used to build the pelvis (a hair inside LEG_REACH so that interpolation between grid points stays inside). */
export const buildReach = (leg: DrawerGeometry['leg']): number => LEG_REACH * (leg.thigh + leg.shin) * (1 - 2e-4);

function envAt(e: PelvisEnvelope, ch: 'drop' | 'back' | 'side' | 'bob', t: number): number {
  const a = e[ch];
  if (!a.length) return 0;
  const x = Math.min(Math.max((t - e.t0) / e.dt, 0), a.length - 1);
  const i = Math.min(Math.floor(x), a.length - 2);
  if (i < 0) return a[0];
  return a[i] + (a[i + 1] - a[i]) * (x - i);
}

/** World positions of the two hip joints for a hip centre, heading, pelvis yaw and list. */
export function hipJoints(centre: V3, heading: number, yaw: number, list: number, hipHalfWidth: number): Record<Side, V3> {
  const l = leftOf(heading + yaw);
  const dy = hipHalfWidth * Math.sin(list);
  const c = hipHalfWidth * Math.cos(list);
  return {
    L: [centre[0] + l[0] * c, centre[1] + dy, centre[2] + l[2] * c],
    R: [centre[0] - l[0] * c, centre[1] - dy, centre[2] - l[2] * c],
  };
}

interface HipState {
  /** horizontal pelvis offset (world), pelvis yaw and list */
  ox: number;
  oz: number;
  yaw: number;
  list: number;
  /** wanted hip-centre height above the root, and the largest one that keeps both ankles within reach */
  want: number;
  reachable: number;
  /** a foot is beyond reach at any hip height */
  beyond: boolean;
  ankles: Record<Side, V3>;
}

/** The hips at time t (heading h): where the gait and the acting want them and how high the legs let them be. */
function hipStateAt(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext, t: number, h: number): HipState {
  const reach = buildReach(geo.leg);
  const lateral = Math.abs(geo.leg.hipHalfWidth - inp.stanceHalfWidth);
  const h0 = Math.min(geo.leg.hipHeight, geo.foot.ankle + Math.sqrt(Math.max(0, reach * reach - lateral * lateral))) - 0.003;
  const root = inp.root(t);
  const w = smoother(inp.speed(t) / 0.5);
  const cy = inp.cycle(t);
  const bob = cy ? ((-PLAN_WALK.bob * inp.L) / 2) * w * Math.cos(2 * Math.PI * (cy.phi + cy.ds / 2)) : 0;
  const sway = cy ? ((PLAN_WALK.sway * inp.L) / 2) * w * Math.cos(Math.PI * (cy.phi - cy.phiLeftMid)) : 0;
  const yaw = cy ? (PLAN_WALK.pelvisRotation / 2) * DEG * w * Math.cos(Math.PI * (cy.phi - cy.phiRightHS)) : 0;
  const list = cy ? (PLAN_WALK.pelvisList / 2) * DEG * w * Math.cos(Math.PI * (cy.phi - cy.phiLeftMid)) : 0;
  const back = envAt(inp.acting, 'back', t);
  const side = envAt(inp.acting, 'side', t) + sway;
  const F = fwd(h);
  const Lv = leftOf(h);
  const ox = -F[0] * back + Lv[0] * side;
  const oz = -F[2] * back + Lv[2] * side;
  const want = h0 + bob - envAt(inp.acting, 'drop', t) + envAt(inp.acting, 'bob', t);
  const ankles: Record<Side, V3> = { L: footPoseAt(feet, 'L', t).ankleTarget, R: footPoseAt(feet, 'R', t).ankleTarget };
  const hips = hipJoints([root[0] + ox, 0, root[2] + oz], h, yaw, list, geo.leg.hipHalfWidth);
  let reachable = Infinity;
  let beyond = false;
  for (const s of ['L', 'R'] as const) {
    const a = ankles[s];
    const horiz = Math.hypot(hips[s][0] - a[0], hips[s][2] - a[2]);
    if (horiz >= reach) beyond = true;
    reachable = Math.min(reachable, a[1] - root[1] + (horiz >= reach ? 0 : Math.sqrt(reach * reach - horiz * horiz)) - hips[s][1]);
  }
  return { ox, oz, yaw, list, want, reachable, beyond, ankles };
}

export function buildPelvis(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext): PelvisResult {
  const n = gridCount(inp.horizon);
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const yaw: number[] = [];
  const list: number[] = [];
  const target: number[] = [];
  const excess: number[] = [];
  const ankles: Array<Record<Side, V3>> = [];
  const unreachable: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const s = hipStateAt(inp, geo, feet, t, inp.heading(t));
    if (s.beyond) unreachable.push(t);
    x.push(s.ox);
    z.push(s.oz);
    yaw.push(s.yaw);
    list.push(s.list);
    target.push(s.want);
    excess.push(Math.max(0, s.want - s.reachable));
    ankles.push(s.ankles);
  }
  // dilation, then a Hann average over the same window: ≥ the excess everywhere, C1 in time
  const W = Math.round(PELVIS_DROP_WINDOW / GRID_DT);
  const dil = excess.map((_, i) => {
    let m = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k++) m = Math.max(m, excess[k]);
    return m;
  });
  const hann: number[] = [];
  for (let k = -W; k <= W; k++) hann.push(0.5 * (1 + Math.cos((Math.PI * k) / (W + 1))));
  const hs = hann.reduce((a, b) => a + b, 0);
  let maxDrop = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -W; k <= W; k++) s += hann[k + W] * dil[Math.min(n - 1, Math.max(0, i + k))];
    const drop = s / hs;
    maxDrop = Math.max(maxDrop, drop);
    y.push(target[i] - drop);
  }
  // reach margin with the final pelvis
  let minMargin = Infinity;
  const fullReach = LEG_REACH * (geo.leg.thigh + geo.leg.shin);
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const root = inp.root(t);
    const hips = hipJoints([root[0] + x[i], root[1] + y[i], root[2] + z[i]], inp.heading(t), yaw[i], list[i], geo.leg.hipHalfWidth);
    for (const s of ['L', 'R'] as const) {
      const a = ankles[i][s];
      minMargin = Math.min(minMargin, fullReach - Math.hypot(hips[s][0] - a[0], hips[s][1] - a[1], hips[s][2] - a[2]));
    }
  }
  return { curve: { t0: 0, dt: GRID_DT, x: x.map(r6), y: y.map(r6), z: z.map(r6), yaw: yaw.map(r6), list: list.map(r6) }, maxDrop, minMargin, unreachable };
}
