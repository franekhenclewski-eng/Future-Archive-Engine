/**
 * The floor under the whole foot. A footprint is a sole, not a point: every part of it needs the floor at the
 * footprint's own height, and a swinging foot must clear the highest floor under it (F_max). What cannot be placed is a
 * `stairs`, `off-floor` or `uneven-floor` issue of the plan, which the validator turns into an error. Only on the treads of a
 * flight (flight.ts) may a sole hang over the edge: the tread holds its ball, a second point of it and at least
 * PLAN_STEPS.minShare of its length (`support`), and the swing from one level to another gets its own timing.
 *
 * The floor is asked while the plan is built only: footprints and swing clearances are stored in the plan.
 */
import { DEG, fwd, headingTo, leftOf, printHeight, printQuat, wrap } from './frame.js';
import { footOutlineOf, footPoseAt, stepsOver, swingBump, type FootOutline } from './foot.js';
import { FIT, MAX_TILT } from './ground.js';
import { PLAN_STEPS, PLAN_WALK } from './params.js';
import { issue, type Builder } from './steps.js';
import { LEVEL_EPS, footProfile, lowestPlaces, placesUnder, regionOf, scanFloor, undersideOver, type FloorPoint, type FloorScan, type FootProfile } from './sweep.js';
import { DRAWERS, type ContactPoint, type Drawer, type DrawerGeometry, type FootGeometry, type FootPose, type Footprint, type PitchCurve, type Side, type Stance } from './types.js';

export { LEVEL_EPS } from './sweep.js';

/** Free height of a swinging foot over a raised floor in mid swing (m); it fades to 0 at lift and landing. */
const SWING_MARGIN = 5e-3;
/** Largest travel of a foot between two checked instants of a swing (m), and the bounds of their number. */
const SWING_TRAVEL = 4e-3;
const SWING_INSTANTS = [48, 720] as const;
/** How far a foot reaches from its sole origin along and across its length (m): what a turn of the foot adds to its travel. */
const FOOT_REACH = { length: 0.25, width: 0.06 } as const;
/** Half the spacing of the points along a floor edge (m): the least by which a swinging foot is widened. */
const EDGE_GAP = 1e-3;

/** Timings over the ground that a swing to a higher or a lower level may have (foot.ts). */
const RISING = [0, 0.1, 0.2, 0.3, 0.4].map((xzFrom) => (xzFrom ? { xzFrom } : {}));
const FALLING = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6].map((xzTo) => (xzTo < 1 ? { xzTo } : {}));

const mm = (m: number): string => `${(m * 1000).toFixed(0)} mm`;

/** How the plan draws its feet: the pose of a foot at t, and the profile of a pose. */
interface Drawn {
  pose: (d: Drawer, side: Side, t: number) => FootPose;
  profile: (d: Drawer, pose: Pick<FootPose, 'sole' | 'toe'>, grow?: { length: number; width: number }) => FootProfile;
}

/**
 * The floor under every foot of the plan, both drawers: whole soles on one level; the heel-strike and push-off rolls
 * out of raised floor; and every swing over the highest floor under it, raising its clearance as far as needed (at most
 * the push-off pitch and leg allow: PLAN_WALK.maxClearance). The highest floor of each swing is stored (floorMax).
 */
export function placeFeet(b: Builder, drawers: Record<Drawer, DrawerGeometry>, pitch: Record<Drawer, PitchCurve>): void {
  const drawn = drawnFeet(b, drawers, pitch);
  for (const st of b.stances) footprint(b, st, drawn, drawers);
  for (const st of b.stances) if (st.next !== null) swing(b, st, b.stances[st.next], drawn);
}

/** Give every swing to another level from t on its timing and clearance (a walk over steps is fitted with them); whether all of them clear the floor. */
export function placeSwings(b: Builder, drawers: Record<Drawer, DrawerGeometry>, pitch: Record<Drawer, PitchCurve>, t: number): boolean {
  const drawn = drawnFeet(b, drawers, pitch);
  const changes = b.stances.filter((st) => st.next !== null && st.to >= t && Math.abs(b.stances[st.next].footprint.origin[1] - st.footprint.origin[1]) > LEVEL_EPS);
  return changes.map((st) => swing(b, st, b.stances[st.next!], drawn, false)).every(Boolean);
}

function drawnFeet(b: Builder, drawers: Record<Drawer, DrawerGeometry>, pitch: Record<Drawer, PitchCurve>): Drawn {
  const outlines = Object.fromEntries(DRAWERS.map((d) => [d, footOutlineOf(drawers[d].foot)])) as Record<Drawer, FootOutline>;
  return {
    pose: (d, side, t) => footPoseAt({ stances: b.stances, foot: drawers[d].foot, pitch: pitch[d] }, side, t),
    profile: (d, pose, grow) => footProfile(pose, drawers[d].foot, outlines[d], grow),
  };
}

interface SoleFloor {
  /** part of the foot has no floor under it */
  off: boolean;
  /** part of the foot is over stairs or a slope */
  slope: boolean;
  /** how far the floor rises into the resting foot, and how far it lies below the sole (m) */
  into: number;
  below: number;
}

/** The floor under a whole sole at rest with its sole plane at `y`. */
function soleFloor(scan: FloorScan, resting: readonly FootProfile[], y: number): SoleFloor {
  if (scan.flat !== null) return { off: false, slope: false, into: Math.max(0, scan.flat - y), below: Math.max(0, y - scan.flat) };
  const out: SoleFloor = { off: false, slope: false, into: 0, below: 0 };
  for (const p of [...scan.nodes, ...scan.edges])
    for (const foot of resting) {
      const low = undersideOver(foot, p.x, p.z);
      if (low === Infinity) continue;
      if (p.y === null) {
        out.off = true;
        continue;
      }
      if (!p.single) out.slope = true;
      out.into = Math.max(out.into, p.y - low);
      if (low <= y + LEVEL_EPS) out.below = Math.max(out.below, low - p.y);
    }
  return out;
}

/** What a tread holds of the sole on it, both drawers: its points across their whole width, and the least share of its length (null: too little to stand on). */
function supportOf(b: Builder, st: Stance, drawers: Record<Drawer, DrawerGeometry>): Record<ContactPoint, boolean> | null {
  const { origin, yaw } = st.footprint;
  const feet = DRAWERS.map((d) => drawers[d].foot);
  const [F, Lv] = [fwd(yaw), leftOf(yaw)];
  const held = (g: FootGeometry, z: number) =>
    [-g.halfWidth, 0, g.halfWidth].every((x) => {
      const y = b.floor(origin[0] + F[0] * z + Lv[0] * x, origin[2] + F[2] * z + Lv[2] * x).y;
      return y !== null && Math.abs(y - origin[1]) <= LEVEL_EPS;
    });
  const share = (g: FootGeometry) => {
    const [z0, z1] = [Math.min(...g.envelope.foot.map((p) => p[0])), Math.max(...g.envelope.toe.map((p) => p[0]))];
    const n = Math.ceil((z1 - z0) / 2e-3);
    return Array.from({ length: n }, (_, i) => z0 + ((z1 - z0) * (i + 0.5)) / n).filter((z) => held(g, z)).length / n;
  };
  const support = { heel: feet.every((g) => held(g, g.heelPivot[0])), ball: feet.every((g) => held(g, g.ball[0])), tip: feet.every((g) => held(g, g.tip[0])) };
  return support.ball && (support.heel || support.tip) && feet.every((g) => share(g) >= PLAN_STEPS.minShare) ? support : null;
}

/** A footprint stands on one level under its whole sole (on a tread: as far as `support` says), and its rolls stay out of raised floor beside it. */
function footprint(b: Builder, st: Stance, drawn: Drawn, drawers: Record<Drawer, DrawerGeometry>): void {
  const { origin, yaw } = st.footprint;
  const resting = DRAWERS.map((d) => drawn.profile(d, { sole: { origin, quat: printQuat(st.footprint, 0) }, toe: 0 }));
  const t = Math.max(0, st.hs);
  const name = `footprint ${st.side} at (${origin[0].toFixed(2)}, ${origin[2].toFixed(2)})`;
  const rolls: FootProfile[] = [];
  for (const [t0, t1] of [
    [st.hs, st.ff],
    [st.ho, st.to],
  ])
    if (t0 >= 0 && t1 > t0 && t1 <= b.horizon) for (const d of DRAWERS) for (let k = 0; k <= 8; k++) rolls.push(drawn.profile(d, drawn.pose(d, st.side, t0 + ((t1 - t0) * k) / 8)));
  const scan = scanFloor(b.floor, regionOf([...resting, ...rolls], origin[0], origin[2], yaw, 0));
  if (scan.nodes.some((p) => p.slope)) return onOpenGround(b, st.footprint, scan, resting, rolls, t, name);
  const f = soleFloor(scan, resting, origin[1]);
  if (f.off) return issue(b, { code: 'off-floor', t, detail: `${name} is outside the set's floor`, value: 0 });
  if (f.slope) return issue(b, { code: 'stairs', t, detail: `${name} is on stairs or a slope`, value: 0 });
  if (f.into > LEVEL_EPS) return issue(b, { code: 'uneven-floor', t, detail: `${name} is partly inside a floor ${mm(f.into)} higher (a level edge under the foot)`, value: f.into });
  const support = st.support && f.below > LEVEL_EPS ? supportOf(b, st, drawers) : null;
  if (support) st.support = support;
  else delete st.support;
  if (f.below > LEVEL_EPS && !support) return issue(b, { code: 'uneven-floor', t, detail: `${name} hangs over an edge: the floor under part of the foot is ${mm(f.below)} lower`, value: f.below });
  if (scan.flat !== null) return;
  let depth = 0;
  for (const p of [...scan.nodes, ...scan.edges]) if (p.y !== null && p.y > origin[1] + LEVEL_EPS) for (const foot of rolls) depth = Math.max(depth, p.y - undersideOver(foot, p.x, p.z));
  if (depth > LEVEL_EPS) issue(b, { code: 'uneven-floor', t, detail: `${name} rolls ${mm(depth)} into a raised floor beside it`, value: depth });
}

/** What rounding may add to the depths that a footprint on open ground was laid with (m). */
const GROUND_EPS = 2e-4;

/** A footprint on open ground lies on it: no steeper than MAX_TILT, no edge of the ground further in or under the sole than FIT, its rolls no deeper. */
function onOpenGround(b: Builder, print: Footprint, scan: FloorScan, resting: readonly FootProfile[], rolls: readonly FootProfile[], t: number, name: string): void {
  let [steep, into, over, depth] = [0, 0, 0, 0];
  let off = false;
  for (const p of scan.nodes) {
    for (const foot of resting) {
      const low = undersideOver(foot, p.x, p.z);
      if (low === Infinity) continue;
      if (p.y === null) off = true;
      else {
        steep = Math.max(steep, Math.atan(Math.hypot(...(p.slope ?? [0, 0]))) / DEG);
        into = Math.max(into, p.y - low);
        if (low <= printHeight(print, p.x, p.z) + LEVEL_EPS) over = Math.max(over, low - p.y);
      }
    }
    if (p.y !== null) for (const foot of rolls) depth = Math.max(depth, p.y - undersideOver(foot, p.x, p.z));
  }
  if (off) return issue(b, { code: 'off-floor', t, detail: `${name} is outside the set's floor`, value: 0 });
  if (steep > MAX_TILT) return issue(b, { code: 'steep', t, detail: `${name} is on ground ${steep.toFixed(0)}° steep (a foot stands on ${MAX_TILT}° at most)`, value: steep });
  if (Math.max(into, depth) > FIT.into + GROUND_EPS || over > FIT.over + GROUND_EPS)
    issue(b, {
      code: 'uneven-floor',
      t,
      detail: `${name} is on an edge of the ground: the sole cannot lie on both sides of it (${mm(Math.max(into, depth, over))} apart)`,
      value: Math.max(into, depth, over),
    });
}

/** Half of what a foot moves along and across its length between two instants, given the instants around them. */
function halfStep(a: FootPose, b: FootPose): { length: number; width: number } {
  const [dx, dz] = [b.sole.origin[0] - a.sole.origin[0], b.sole.origin[2] - a.sole.origin[2]];
  const [x, y, z, w] = b.sole.quat;
  // the foot's left axis (horizontal: a foot never rolls), and the angle between the two orientations
  const left = [1 - 2 * (y * y + z * z), 2 * (x * z - w * y)];
  const turn = 2 * Math.acos(Math.min(1, Math.abs(a.sole.quat[0] * x + a.sole.quat[1] * y + a.sole.quat[2] * z + a.sole.quat[3] * w)));
  const across = Math.abs(dx * left[0] + dz * left[1]);
  const along = Math.abs(-dx * left[1] + dz * left[0]);
  return { length: (along + FOOT_REACH.width * turn) / 4, width: (across + FOOT_REACH.length * turn) / 4 + EDGE_GAP };
}

/** The swing from `st` to `nx`: over floor all the way, and above the highest floor under it; whether it is. What is wrong with it is an issue (`report`). */
function swing(b: Builder, st: Stance, nx: Stance, drawn: Drawn, report = true): boolean {
  if (!nx.swing) return true;
  const T = nx.hs - st.to;
  const [from, to] = [st.footprint, nx.footprint];
  const base = Math.min(from.origin[1], to.origin[1]);
  let top = Math.max(from.origin[1], to.origin[1]);
  nx.swing.floorMax = top;
  // the whole floor under the swing first: almost every swing is over one flat level
  const some = DRAWERS.flatMap((d) => Array.from({ length: 13 }, (_, k) => drawn.profile(d, drawn.pose(d, st.side, st.to + (T * k) / 12))));
  const length = Math.hypot(to.origin[0] - from.origin[0], to.origin[2] - from.origin[2]);
  const scan = scanFloor(b.floor, regionOf(some, from.origin[0], from.origin[2], length > 0.05 ? headingTo(from.origin, to.origin) : from.yaw, 5e-3));
  if (scan.flat !== null) return true;
  if (scan.nodes.some((p) => p.slope)) return swingOverGround(b, st, nx, drawn, T, report);
  // a raised part is met at its edges, point by point, or inside them by the lowest lines of the foot (lowestPlaces)
  const raised = (p: FloorPoint) => p.y === null || p.y > base + LEVEL_EPS;
  const edges = scan.edges.filter(raised);
  const inside = scan.nodes.filter(raised);
  if (!edges.length && !inside.length) return true;
  const points = [...edges, ...inside.filter((p) => !p.single)];
  const box = { x: [Infinity, -Infinity], z: [Infinity, -Infinity] };
  for (const p of [...edges, ...inside])
    for (const a of ['x', 'z'] as const) {
      box[a][0] = Math.min(box[a][0], p[a] - 0.3);
      box[a][1] = Math.max(box[a][1], p[a] + 0.3);
    }
  const near = ({ sole: { origin: o } }: FootPose) => o[0] > box.x[0] && o[0] < box.x[1] && o[2] > box.z[0] && o[2] < box.z[1];

  // a foot moves up to 15/8 of its mean speed (the quintic), and with its reach when it turns
  const travel = length + 0.1 + FOOT_REACH.length * Math.abs(wrap(to.yaw - from.yaw));
  const fine = Math.min(SWING_INSTANTS[1], Math.max(SWING_INSTANTS[0], Math.ceil((1.875 * travel) / SWING_TRAVEL)));
  const at = `the ${st.side} foot at ${st.to.toFixed(2)}s swings`;
  const max = PLAN_WALK.maxClearance * b.L;
  let off = false;
  /** Raise the clearance until the swing is over the floor at each of N instants; whether it can be. */
  const clear = (N: number, into: NonNullable<Stance['swing']>): boolean => {
    for (let round = 0; ; round++) {
      let need = 0;
      const over = stepsOver(st, nx);
      for (const d of DRAWERS) {
        const poses = Array.from({ length: N + 1 }, (_, k) => drawn.pose(d, st.side, st.to + (T * k) / N));
        for (let k = 1; k < N; k++) {
          if (!near(poses[k])) continue;
          const bump = swingBump(st, nx, k / N);
          const foot = drawn.profile(d, poses[k], halfStep(poses[k - 1], poses[k + 1]));
          let depth = 0;
          const meet = (y: number | null, low: number) => {
            if (y === null) {
              off = true;
              return;
            }
            top = Math.max(top, y);
            if (y > base + LEVEL_EPS) depth = Math.max(depth, y + SWING_MARGIN * bump - low);
          };
          for (const p of points) {
            const low = undersideOver(foot, p.x, p.z);
            if (low !== Infinity) meet(p.y, low);
          }
          for (const [x, z] of lowestPlaces(foot)) meet(b.floor(x, z).y, undersideOver(foot, x, z));
          // near lift and landing the bump gives no height: only a real depth (not a hair) counts there
          if (depth > LEVEL_EPS || bump > 0.1) need = Math.max(need, depth / bump);
        }
      }
      into.floorMax = top;
      if (stepsOver(st, nx) !== over) continue; // it meets a raised floor: it steps over it, look again
      if (need <= 1e-6) return true;
      if (into.clearance + need > max || round === 8) return false;
      into.clearance += need + 1e-6;
    }
  };
  let ok = false;
  // (a swing to another level that placeSwings has given its timing is only looked at more closely)
  if (Math.abs(to.origin[1] - from.origin[1]) <= LEVEL_EPS || nx.swing.xzFrom !== undefined || nx.swing.xzTo !== undefined) ok = clear(fine, nx.swing);
  if (!ok && Math.abs(to.origin[1] - from.origin[1]) > LEVEL_EPS) {
    // to another level: the timing over the ground that needs the least clearance, up one that is not late and down one that is not
    // early for it, found on fewer instants
    const own = nx.swing;
    const tried = (to.origin[1] > from.origin[1] ? RISING : FALLING).flatMap((timing) => {
      nx.swing = { ...own, floorMax: top, ...timing };
      return clear(Math.ceil(fine / 4), nx.swing) ? [nx.swing] : [];
    });
    const lift = (s: NonNullable<Stance['swing']>) => s.clearance + PLAN_STEPS.late * (s.xzFrom ?? 0) + PLAN_STEPS.early * (1 - (s.xzTo ?? 1));
    tried.sort((x, y) => lift(x) - lift(y));
    ok = tried.some((s) => clear(fine, (nx.swing = s)));
  }
  nx.swing.floorMax = top;
  if (!report) return ok && !off;
  if (off) issue(b, { code: 'off-floor', t: Math.max(0, st.to), detail: `${at} over a place outside the set's floor`, value: 0 });
  if (!ok) issue(b, { code: 'uneven-floor', t: Math.max(0, st.to), detail: `${at} into a floor ${mm(top - base)} higher that it cannot clear`, value: top - base });
  return ok && !off;
}

/**
 * The swing from `st` to `nx` over open ground: every part of the foot over the ground under it. The pose already follows
 * the planes of both footprints (foot.ts); between them the ground may rise higher.
 */
function swingOverGround(b: Builder, st: Stance, nx: Stance, drawn: Drawn, T: number, report: boolean): boolean {
  const swing = nx.swing!;
  const [from, to] = [st.footprint, nx.footprint];
  const N = Math.max(SWING_INSTANTS[0], Math.ceil(Math.hypot(to.origin[0] - from.origin[0], to.origin[2] - from.origin[2]) / 0.01));
  const at = `the ${st.side} foot at ${st.to.toFixed(2)}s swings`;
  const t = Math.max(0, st.to);
  const refuse = (x: Parameters<typeof issue>[1]): false => {
    if (report) issue(b, x);
    return false;
  };
  for (let round = 0; ; round++) {
    let need = 0;
    for (const d of DRAWERS)
      for (let k = 1; k < N; k++) {
        const bump = swingBump(st, nx, k / N);
        const foot = drawn.profile(d, drawn.pose(d, st.side, st.to + (T * k) / N));
        let depth = -Infinity;
        for (const [x, z] of placesUnder(foot)) {
          const low = undersideOver(foot, x, z);
          if (low === Infinity) continue;
          const { y } = b.floor(x, z);
          if (y === null) return refuse({ code: 'off-floor', t, detail: `${at} over a place outside the set's floor`, value: 0 });
          swing.floorMax = Math.max(swing.floorMax, y);
          depth = Math.max(depth, y + SWING_MARGIN * bump - low);
        }
        // near lift and landing the bump gives no height, and the foot is as deep as its footprint may be
        if (depth > FIT.into + GROUND_EPS || bump > 0.1) need = Math.max(need, depth / bump);
      }
    if (need <= 1e-6) return true;
    if (swing.clearance + need > PLAN_WALK.maxClearance * b.L || round === 8) return refuse({ code: 'uneven-floor', t, detail: `${at} into ground that it cannot clear`, value: need });
    swing.clearance += need + 1e-6;
  }
}
