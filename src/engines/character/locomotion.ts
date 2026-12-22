/**
 * Locomotion — pure, deterministic root motion for characters.
 *
 * Shared by the browser runtime (to pose characters) and the Node audio engine
 * (to place footstep sounds on the exact frames where feet touch the ground).
 * No three.js dependency on purpose.
 */
import type { CharacterAction, CharacterPlacement, Vec3 } from '../../core/schema.js';
import { resolveAnchor } from '../render/library/catalog.js';
import { clamp, smoothstep } from '../../core/math.js';
import { LEGACY_LOCOMOTION_VERSION, type ContactSchedule, type ContactWindow, type Side } from './gait/types.js';

export const STEP_LENGTH = 0.62; // metres per step at neutral gait
export const DEFAULT_WALK_SPEED = 1.0; // m/s — documentary pace, never rushed

export interface LocomotionState {
  position: Vec3;
  heading: number; // radians, facing (sin h, 0, cos h)
  walking: boolean;
  /** Gait phase in cycles (1 cycle = 2 steps), only meaningful while walking. */
  phase: number;
  speed: number;
}

interface Segment {
  from: Vec3;
  to: Vec3;
  length: number;
}

function buildSegments(start: Vec3, pts: Vec3[]): Segment[] {
  const segs: Segment[] = [];
  let prev = start;
  for (const p of pts) {
    const length = Math.hypot(p[0] - prev[0], p[2] - prev[2]);
    if (length > 1e-4) segs.push({ from: prev, to: p, length });
    prev = p;
  }
  return segs;
}

function pointAt(segs: Segment[], d: number): { p: Vec3; heading: number } {
  let rest = d;
  for (const s of segs) {
    const heading = Math.atan2(s.to[0] - s.from[0], s.to[2] - s.from[2]);
    if (rest <= s.length) {
      const u = rest / s.length;
      return {
        p: [s.from[0] + (s.to[0] - s.from[0]) * u, s.from[1] + (s.to[1] - s.from[1]) * u, s.from[2] + (s.to[2] - s.from[2]) * u],
        heading,
      };
    }
    rest -= s.length;
  }
  const last = segs[segs.length - 1];
  return { p: last.to, heading: Math.atan2(last.to[0] - last.from[0], last.to[2] - last.from[2]) };
}

function walkSpeed(a: CharacterAction, gait: number) {
  return (a.speed ?? DEFAULT_WALK_SPEED) * gait;
}

/** Root motion of a character at shot-local time t. */
export function evaluateLocomotion(envId: string, placement: CharacterPlacement, t: number, gait = 1): LocomotionState {
  let position = resolveAnchor(envId, placement.at);
  let heading = placement.rotationY;
  let walking = false;
  let phase = 0;
  let speed = 0;
  const walks = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((a, b) => a.start - b.start);
  for (const w of walks) {
    if (t < w.start) break;
    const segs = buildSegments(
      position,
      w.path!.map((p) => resolveAnchor(envId, p)),
    );
    if (!segs.length) continue;
    const total = segs.reduce((s, g) => s + g.length, 0);
    const v = walkSpeed(w, gait);
    // Ease in/out over the first/last 0.35 m so starts and stops are not robotic.
    const elapsed = t - w.start;
    const rampT = 0.5;
    let d: number;
    const cruiseTime = Math.max(0, total / v - rampT);
    if (elapsed < rampT) d = (v * elapsed * elapsed) / (2 * rampT);
    else d = v * rampT * 0.5 + v * (elapsed - rampT);
    const endTime = w.end ?? Infinity;
    d = Math.min(d, total);
    if (t > endTime) d = Math.min(d, total);
    const r = pointAt(segs, d);
    position = r.p;
    heading = r.heading;
    const moving = d < total - 1e-3 && t <= endTime;
    if (moving) {
      walking = true;
      speed = elapsed < rampT ? (v * elapsed) / rampT : v;
      phase = d / (2 * STEP_LENGTH * gait);
    } else {
      walking = false;
      speed = 0;
    }
    void cruiseTime;
  }
  return { position, heading, walking, phase, speed };
}

/** Shot-local times (s) at which a foot touches the ground. */
export function footstepTimes(envId: string, placement: CharacterPlacement, duration: number, fps: number, gait = 1): number[] {
  const out: number[] = [];
  let lastStep = -1;
  const dt = 1 / (fps * 4);
  for (let t = 0; t <= duration; t += dt) {
    const s = evaluateLocomotion(envId, placement, t, gait);
    if (!s.walking) {
      lastStep = -1;
      continue;
    }
    const step = Math.floor(s.phase * 2 + 0.25); // contact slightly after phase boundary
    if (lastStep >= 0 && step !== lastStep) out.push(Number(t.toFixed(4)));
    lastStep = step;
  }
  return out;
}

/** Heading from a position toward a target point. */
export function headingTo(from: Vec3, to: Vec3): number {
  return Math.atan2(to[0] - from[0], to[2] - from[2]);
}

export function angleLerp(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * clamp(t);
}

/** Action blend time of the legacy runtime (runtime/character.ts BLEND). */
const LEGACY_BLEND = 0.4;

/**
 * The root heading legacy (locomotion 1.0.0) draws at time t: the runtime's `facing()` (runtime/character.ts) node-side.
 * While walking, the travel direction averaged over ±0.2 s; standing, turned toward the targets of root-turning actions.
 * `targetOf` resolves an action target (anchor, prop or cast reference) to a world position, as the runtime does.
 * The locomotion 2.0.0 plan starts from it (initial heading) and the regression tests measure legacy with it.
 */
export function legacyHeadingAt(envId: string, placement: CharacterPlacement, t: number, gait: number, targetOf: (ref: CharacterAction['target']) => Vec3 | undefined): number {
  const loco = evaluateLocomotion(envId, placement, t, gait);
  let heading = loco.heading;
  if (loco.walking) {
    let sx = 0;
    let sz = 0;
    for (const dt of [-0.2, -0.1, 0, 0.1, 0.2]) {
      const l = evaluateLocomotion(envId, placement, Math.max(0, t + dt), gait);
      sx += Math.sin(l.heading);
      sz += Math.cos(l.heading);
    }
    heading = Math.atan2(sx, sz);
  }
  for (const a of placement.actions) {
    if (t < a.start) continue;
    const inW = smoothstep(a.start, a.start + LEGACY_BLEND, t);
    const outW = a.end !== undefined ? 1 - smoothstep(a.end - LEGACY_BLEND, a.end, t) : 1;
    const w = inW * outW;
    if (w <= 0 || a.clip === 'look' || a.clip === 'look-around' || a.clip === 'walk' || a.clip === 'sit') continue;
    const target = a.target === undefined ? undefined : targetOf(a.target);
    if (target && !loco.walking) {
      const turnTime = a.clip === 'turn' ? 1.1 : 0.8;
      heading = angleLerp(heading, headingTo([loco.position[0], 0, loco.position[2]], [target[0], 0, target[2]]), w * smoothstep(0, turnTime, t - a.start));
    }
  }
  return heading;
}

/**
 * The stance windows of the legacy walk clip (runtime/clips.ts walkClip), in cycles of one foot: heel strike at 0, foot
 * flat at 0.09, heel off at 0.42, toe off at 0.6, then the swing. The left foot is at the walk phase, the right one half
 * a cycle later.
 */
const LEGACY_WINDOWS: ReadonlyArray<{ x: number; kind: ContactWindow['kind']; active: ContactWindow['active'] }> = [
  { x: 0, kind: 'HS-FF', active: ['heel'] },
  { x: 0.09, kind: 'FF-HO', active: ['heel', 'ball'] },
  { x: 0.42, kind: 'HO-TO', active: ['ball', 'tip'] },
  { x: 0.6, kind: 'swing', active: [] },
];

/**
 * When each foot of a legacy (locomotion 1.0.0, contact model 1) character should be on the floor, from 0 to the
 * horizon. The windows are read from the walk clip and the root motion, never from what the runtime drew, so a pinned
 * production is measured against the walk it meant to draw.
 *
 * Outside a walk both feet stand on the whole sole, also while the character acts or turns in place: legacy carries no
 * planned step there, so what its feet do then is sliding. The swing that opens a walk is marked `start-step` and the
 * swing that the end of a walk cuts short `settle`. No stance window carries a reason, because legacy has none to give:
 * every lost contact of a pinned production stays unexplained.
 */
export function legacyContactSchedule(envId: string, placement: CharacterPlacement, gait: number, horizon: number): ContactSchedule {
  const at = (t: number) => evaluateLocomotion(envId, placement, t, gait);
  /** first time in (a, b] where `on` holds, for a condition that is false at a and true at b */
  const switchTime = (a: number, b: number, on: (t: number) => boolean): number => {
    let lo = a;
    let hi = b;
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      if (on(m)) hi = m;
      else lo = m;
    }
    return hi;
  };
  // the spans in which the root walks: one per walk action, cut where the next walk takes over
  const starts = [...new Set(placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).map((a) => a.start))].sort((a, b) => a - b);
  const spans: Array<{ a: number; b: number }> = [];
  starts.forEach((start, i) => {
    const next = Math.min(horizon, starts[i + 1] ?? horizon);
    const a = Math.max(0, start);
    if (a >= next || !at(a).walking) return;
    const last = next - 1e-9;
    const b = at(last).walking ? next : switchTime(a, last, (t) => !at(t).walking);
    const prev = spans[spans.length - 1];
    // a walk that goes nowhere leaves the walk before it running
    if (prev && prev.b === a && Math.abs(at(a).phase - at(a - 1e-9).phase) < 1e-6) prev.b = b;
    else spans.push({ a, b });
  });
  const windows: ContactWindow[] = [];
  for (const side of ['L', 'R'] as Side[]) {
    const push = (t0: number, t1: number, kind: ContactWindow['kind'], active: ContactWindow['active'], reason?: ContactWindow['reason']) => {
      if (t1 - t0 > 1e-9) windows.push({ side, t0, t1, stance: null, kind, active: [...active], footprint: null, ...(reason ? { reason } : {}) });
    };
    let standing = 0;
    for (const { a, b } of spans) {
      push(standing, a, 'stand', ['heel', 'ball', 'tip']);
      const phase = (t: number) => at(t).phase + (side === 'R' ? 0.5 : 0);
      const end = b - 1e-9;
      const p0 = phase(a) + 1e-9;
      const p1 = phase(end);
      let cycle = Math.floor(p0);
      let k = LEGACY_WINDOWS.filter((w) => p0 >= cycle + w.x).length - 1;
      let first = true;
      for (let t0 = a; t0 < b;) {
        const w = LEGACY_WINDOWS[k];
        k = (k + 1) % LEGACY_WINDOWS.length;
        if (k === 0) cycle++;
        const to = cycle + LEGACY_WINDOWS[k].x;
        const cut = to > p1;
        const t1 = cut ? b : switchTime(t0, end, (t) => phase(t) >= to);
        push(t0, t1, w.kind, w.active, w.kind !== 'swing' ? undefined : cut ? 'settle' : first ? 'start-step' : undefined);
        if (w.kind === 'swing') first = false;
        t0 = t1;
      }
      standing = b;
    }
    push(standing, horizon, 'stand', ['heel', 'ball', 'tip']);
  }
  windows.sort((p, q) => p.t0 - q.t0 || (p.side < q.side ? -1 : 1));
  return { cast: placement.cast, version: LEGACY_LOCOMOTION_VERSION, windows };
}
