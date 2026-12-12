/**
 * Secondary dynamics of the head and of small accessories (Stage III Part V, §7): damped springs and pendulum chains
 * on the checkpointed timeline (timeline.ts), driven by per-frame bone frames.
 *
 * Approximate: kinematic/position-based secondary motion, not a physical simulation (APPROXIMATION_LABEL); every result
 * carries the label. Parts:
 *
 * - facial soft tissue: cheek and jowl offsets (head frame), each a damped spring driven by the inertial pseudo-force
 *   of its anchor (the anchor's acceleration in the world, from three consecutive head frames) and by the change of
 *   gravity in the head frame since the rest orientation (the rest pose already holds the sag). Offsets are bounded:
 *   a spring that would leave its `max` radius is put back on it and its outward velocity removed;
 * - ears: a small damped rotation (degrees) about the ear root, driven by the front-back acceleration of the ear;
 *   bounded the same way;
 * - neck: none in Part V. The neck between the shoulders and the head is placed by skinning (neck01/neck02 driven by
 *   the motion engine, corrected by the deformation engine); a spring on top would move it twice. NECK_SECONDARY says so
 *   in every result;
 * - accessories (pendant, badge, antenna): a chain of links attached to a bone (Verlet, follow-the-leader lengths,
 *   shape matching towards the rest direction carried by the bone, full gravity, damping relative to the bone's rigid
 *   motion). Lengths hold, so the tip stays within the chain length of the attachment. Accessories do not collide
 *   with the body (a pendant can swing into the chest): a limitation of this part.
 *
 * Springs are integrated exactly over each substep for the force of the frame (the closed-form solution of the damped
 * oscillator, springTransition): stable at every accepted frequency, damping ratio and frame rate. 1.0.0 used explicit
 * Euler, which diverged above about 25 Hz at 30 fps × 4 substeps (the bound hid it: the spring sat on its `max`).
 *
 * A sequence is taken to continue the motion of its first two frames: the acceleration needs three frames, so frames 0
 * and 1 take the motion as uniform (no inertial force; 1.0.0 invented a stop-to-go jolt at frame 1 for a head already
 * moving), the springs start at their static equilibrium under the frame-0 gravity change, and the accessory chains
 * start moving with their bone (stepped from a virtual frame −1, frameBefore).
 *
 * Every spring constant below is an estimate (no measured soft-tissue data in the repository); the source fields say so.
 */
import { APPROXIMATION_LABEL, type RigidFrame, type V3 } from './contracts.js';
import { CheckpointedSimulation, inputsDigest, type SequenceDefinition, type TimelineOptions } from './timeline.js';
import { frameBefore } from './hair/dynamics.js';

export const SECONDARY_VERSION = '1.1.0';
export const SECONDARY_KIND = 'secondary';

export const NECK_SECONDARY = {
  enabled: false,
  reason: 'none in Part V: the neck is placed by skinning (neck01/neck02 from the motion engine, deformation correctives); a secondary spring would move it twice',
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Parameters

export const TISSUE_REGIONS = ['cheek.L', 'cheek.R', 'jowl.L', 'jowl.R'] as const;
export type TissueRegion = (typeof TISSUE_REGIONS)[number];

export interface SpringParams {
  /** natural frequency (Hz) and damping ratio */
  frequency: number;
  dampingRatio: number;
  /** share of the inertial force that moves the tissue (0..1) */
  gain: number;
  /** bound of the offset (m) */
  max: number;
  /** anchor in the hair head frame (x = left, y = back, z = up; m) */
  anchor: V3;
  source: string;
}

const EST = 'estimate (no measured soft-tissue data in the repository)';

/** Cheeks and jowls: anchors on an adult head (e2e-01 scale), frequencies and bounds estimated. */
export const TISSUE_DEFAULTS: Readonly<Record<TissueRegion, SpringParams>> = {
  'cheek.L': { frequency: 5, dampingRatio: 0.35, gain: 0.25, max: 0.004, anchor: [0.045, -0.085, -0.025], source: EST },
  'cheek.R': { frequency: 5, dampingRatio: 0.35, gain: 0.25, max: 0.004, anchor: [-0.045, -0.085, -0.025], source: EST },
  'jowl.L': { frequency: 3.5, dampingRatio: 0.3, gain: 0.25, max: 0.006, anchor: [0.05, -0.06, -0.065], source: EST },
  'jowl.R': { frequency: 3.5, dampingRatio: 0.3, gain: 0.25, max: 0.006, anchor: [-0.05, -0.06, -0.065], source: EST },
};

export interface EarParams {
  frequency: number;
  dampingRatio: number;
  gain: number;
  /** distance of the ear's centre of mass from its root (m) */
  radius: number;
  /** bound (degrees) */
  maxDeg: number;
  /** ear roots (head frame) */
  anchors: { L: V3; R: V3 };
  source: string;
}

export const EAR_DEFAULTS: EarParams = { frequency: 8, dampingRatio: 0.5, gain: 0.1, radius: 0.03, maxDeg: 3, anchors: { L: [0.075, 0.005, 0.02], R: [-0.075, 0.005, 0.02] }, source: EST };

export const ACCESSORY_KINDS = ['pendant', 'badge', 'antenna'] as const;
export type AccessoryKind = (typeof ACCESSORY_KINDS)[number];

export interface AccessorySpec {
  id: string;
  kind: AccessoryKind;
  /** bone the chain hangs from (a key of SecondarySequence.bones) */
  bone: string;
  /** attachment point and rest direction of the chain in the bone frame */
  offset: V3;
  direction: V3;
  links: number;
  /** total length (m) */
  length: number;
  /** shape matching towards the rest direction (fraction per 1/30 s), damping (per 1/30 s), gravity scale */
  stiffness: number;
  damping: number;
  gravity: number;
}

/** Chain presets (estimates): a free pendant chain, a badge on a short stiff clip, a whip antenna. */
export const ACCESSORY_PRESETS: Readonly<Record<AccessoryKind, Pick<AccessorySpec, 'links' | 'length' | 'stiffness' | 'damping' | 'gravity'> & { source: string }>> = {
  pendant: { links: 6, length: 0.06, stiffness: 0, damping: 0.06, gravity: 1, source: EST },
  badge: { links: 2, length: 0.04, stiffness: 0.5, damping: 0.2, gravity: 1, source: EST },
  antenna: { links: 6, length: 0.25, stiffness: 0.3, damping: 0.05, gravity: 1, source: EST },
};

/** An accessory from a preset (overrides win). */
export function accessory(kind: AccessoryKind, id: string, bone: string, offset: V3, direction: V3, overrides: Partial<AccessorySpec> = {}): AccessorySpec {
  const p = ACCESSORY_PRESETS[kind];
  return { id, kind, bone, offset, direction, links: p.links, length: p.length, stiffness: p.stiffness, damping: p.damping, gravity: p.gravity, ...overrides };
}

// ---------------------------------------------------------------------------------------------------------------
// Sequence

export interface SecondarySequence {
  sequenceId: string;
  fps: number;
  /** hair head frame (x = left, y = back, z = up) in the world, one per frame */
  head: readonly RigidFrame[];
  /** other bone frames by name, one per frame (accessory attachments) */
  bones?: Readonly<Record<string, readonly RigidFrame[]>>;
  /** tissue springs (false: none); partial overrides of TISSUE_DEFAULTS */
  tissue?: false | Partial<Record<TissueRegion, Partial<SpringParams>>>;
  ears?: false | Partial<EarParams>;
  accessories?: readonly AccessorySpec[];
  /** orientation of the head frame in the rest pose (default: z = world up) */
  restOrientation?: Pick<RigidFrame, 'x' | 'y' | 'z'> | null;
  substeps?: number;
  gravity?: number;
}

export interface SecondaryState {
  /** per tissue region: offset xyz then velocity xyz (head frame) */
  tissue: Float64Array;
  /** per ear (L, R): angle (rad), angular velocity */
  ears: Float64Array;
  /** per accessory: points and the points one substep earlier (world) */
  chains: { P: Float64Array; Q: Float64Array }[];
}

export interface SecondaryInputs {
  head: [RigidFrame, RigidFrame, RigidFrame];
  /** per accessory: its bone at frame − 1 and frame */
  bones: [RigidFrame, RigidFrame][];
}

export interface SecondaryFrame {
  frame: number;
  /** tissue offsets in the head frame (m) */
  tissue: Partial<Record<TissueRegion, V3>>;
  /** ear rotation (degrees, + = the ear's back edge moves back) */
  ears: { L: number; R: number } | null;
  neck: typeof NECK_SECONDARY;
  /** chain points in the world per accessory */
  accessories: Record<string, Float64Array>;
  label: typeof APPROXIMATION_LABEL;
}

const toWorld = (f: RigidFrame, p: ArrayLike<number>): V3 => [
  f.origin[0] + f.x[0] * p[0] + f.y[0] * p[1] + f.z[0] * p[2],
  f.origin[1] + f.x[1] * p[0] + f.y[1] * p[1] + f.z[1] * p[2],
  f.origin[2] + f.x[2] * p[0] + f.y[2] * p[1] + f.z[2] * p[2],
];
const dirToWorld = (f: RigidFrame, d: ArrayLike<number>): V3 => [
  f.x[0] * d[0] + f.y[0] * d[1] + f.z[0] * d[2],
  f.x[1] * d[0] + f.y[1] * d[1] + f.z[1] * d[2],
  f.x[2] * d[0] + f.y[2] * d[1] + f.z[2] * d[2],
];
const dirToLocal = (f: RigidFrame, v: ArrayLike<number>): V3 => [
  v[0] * f.x[0] + v[1] * f.x[1] + v[2] * f.x[2],
  v[0] * f.y[0] + v[1] * f.y[1] + v[2] * f.y[2],
  v[0] * f.z[0] + v[1] * f.z[1] + v[2] * f.z[2],
];
const toLocal = (f: RigidFrame, p: ArrayLike<number>): V3 => dirToLocal(f, [p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]]);

export interface SecondaryDefinition extends SequenceDefinition<SecondaryState, SecondaryInputs> {
  tissueRegions: TissueRegion[];
  tissueParams: SpringParams[];
  earParams: EarParams | null;
  accessories: AccessorySpec[];
  sequence: SecondarySequence;
}

/**
 * Exact transition of x'' + 2ζω x' + ω² x = 0 over h: [x, v](h) = [[a, b], [c, d]] · [x, v](0). With a constant force
 * the same holds for x − x_eq (x_eq = force / ω²).
 */
export function springTransition(w: number, zeta: number, h: number): { a: number; b: number; c: number; d: number } {
  if (Math.abs(zeta - 1) < 1e-6) {
    const e = Math.exp(-w * h);
    return { a: e * (1 + w * h), b: e * h, c: -e * w * w * h, d: e * (1 - w * h) };
  }
  if (zeta < 1) {
    const wd = w * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * w * h),
      co = Math.cos(wd * h),
      si = Math.sin(wd * h);
    return { a: e * (co + ((zeta * w) / wd) * si), b: (e * si) / wd, c: (-e * w * w * si) / wd, d: e * (co - ((zeta * w) / wd) * si) };
  }
  const q = Math.sqrt(zeta * zeta - 1);
  const r1 = -w * (zeta - q),
    r2 = -w * (zeta + q);
  const e1 = Math.exp(r1 * h),
    e2 = Math.exp(r2 * h),
    k = 1 / (r2 - r1);
  return { a: (r2 * e1 - r1 * e2) * k, b: (e2 - e1) * k, c: r1 * r2 * (e1 - e2) * k, d: (r2 * e2 - r1 * e1) * k };
}

function validateSpring(name: string, s: { frequency: number; dampingRatio: number; gain: number }): void {
  if (!(s.frequency > 0 && s.frequency <= 30)) throw new Error(`secondary: ${name} frequency must be in (0, 30] Hz (got ${s.frequency})`);
  if (!(s.dampingRatio >= 0 && s.dampingRatio <= 2)) throw new Error(`secondary: ${name} damping ratio must be 0 … 2 (got ${s.dampingRatio})`);
  if (!(s.gain >= 0 && s.gain <= 1)) throw new Error(`secondary: ${name} gain must be 0 … 1 (got ${s.gain})`);
}

/** The checkpointable definition of a secondary-dynamics sequence. */
export function secondaryDefinition(seq: SecondarySequence): SecondaryDefinition {
  const frames = seq.head.length;
  if (frames < 1) throw new Error('secondary: a sequence needs at least one head frame');
  if (!(seq.fps > 0)) throw new Error(`secondary: fps must be > 0 (got ${seq.fps})`);
  const S = seq.substeps ?? 4;
  if (!Number.isInteger(S) || S < 1 || S > 32) throw new Error(`secondary: substeps must be an integer 1 … 32 (got ${S})`);
  const g = seq.gravity ?? 9.81;
  const tissueRegions: TissueRegion[] = seq.tissue === false ? [] : [...TISSUE_REGIONS];
  const tissueParams = tissueRegions.map((r) => {
    const p = { ...TISSUE_DEFAULTS[r], ...((seq.tissue || {})[r] ?? {}) };
    validateSpring(r, p);
    if (!(p.max > 0 && p.max <= 0.03)) throw new Error(`secondary: ${r} max must be in (0, 0.03] m (got ${p.max})`);
    return p;
  });
  const earParams = seq.ears === false ? null : { ...EAR_DEFAULTS, ...(seq.ears ?? {}) };
  if (earParams) {
    validateSpring('ears', earParams);
    if (!(earParams.maxDeg > 0 && earParams.maxDeg <= 20)) throw new Error(`secondary: ears maxDeg must be in (0, 20] (got ${earParams.maxDeg})`);
    if (!(earParams.radius > 0 && earParams.radius <= 0.2)) throw new Error(`secondary: ears radius must be in (0, 0.2] m (got ${earParams.radius})`);
  }
  const accessories = [...(seq.accessories ?? [])];
  const ids = new Set<string>();
  for (const a of accessories) {
    if (ids.has(a.id)) throw new Error(`secondary: accessory id ${a.id} used twice`);
    ids.add(a.id);
    const frs = seq.bones?.[a.bone];
    if (!frs) throw new Error(`secondary: accessory ${a.id} hangs from bone ${a.bone}, which has no frames`);
    if (frs.length !== frames) throw new Error(`secondary: bone ${a.bone} has ${frs.length} frames, the head ${frames}`);
    if (!Number.isInteger(a.links) || a.links < 1 || a.links > 32) throw new Error(`secondary: accessory ${a.id} links must be an integer 1 … 32`);
    if (!(a.length > 0 && a.length <= 1)) throw new Error(`secondary: accessory ${a.id} length must be in (0, 1] m`);
    for (const [k, v] of [
      ['stiffness', a.stiffness],
      ['damping', a.damping],
    ] as const)
      if (!(v >= 0 && v <= 1)) throw new Error(`secondary: accessory ${a.id} ${k} must be 0 … 1 (got ${v})`);
    if (!(a.gravity >= 0 && a.gravity <= 2)) throw new Error(`secondary: accessory ${a.id} gravity must be 0 … 2`);
    if (!(Math.hypot(...a.direction) > 0)) throw new Error(`secondary: accessory ${a.id} direction must not be zero`);
  }
  const ro = seq.restOrientation ?? { x: [1, 0, 0] as V3, y: [0, 1, 0] as V3, z: [0, 0, 1] as V3 };
  const lRest: V3 = [-ro.x[2], -ro.y[2], -ro.z[2]];
  const dt = 1 / seq.fps,
    h = dt / S;
  const expo = 30 / (seq.fps * S);

  // virtual frame −1 of each accessory bone: its motion from frame 0 to 1 taken backwards
  const boneBefore = accessories.map((a) => {
    const b = seq.bones![a.bone];
    return frames > 1 ? frameBefore(b[0], b[1]) : b[0];
  });
  // the head triple of frames 0 and 1 is padded with frame 0; the step takes the acceleration there as zero
  const inputs = (f: number): SecondaryInputs => ({
    head: [seq.head[Math.max(0, f - 2)], seq.head[Math.max(0, f - 1)], seq.head[f]],
    bones: accessories.map((a, i) => [f > 0 ? seq.bones![a.bone][f - 1] : boneBefore[i], seq.bones![a.bone][f]] as [RigidFrame, RigidFrame]),
  });
  const tissueTr = tissueParams.map((p) => springTransition(2 * Math.PI * p.frequency, p.dampingRatio, h));
  const earTr = earParams ? springTransition(2 * Math.PI * earParams.frequency, earParams.dampingRatio, h) : null;
  // gravity change in the head frame since the rest orientation (head frame components)
  const gravityChange = (F: RigidFrame): V3 => {
    const gRel = dirToLocal(F, [0, 0, -g]);
    return [gRel[0] - g * lRest[0], gRel[1] - g * lRest[1], gRel[2] - g * lRest[2]];
  };
  const clampTissue = (x: V3, max: number): V3 => {
    const m = Math.hypot(x[0], x[1], x[2]);
    return m > max ? [(x[0] * max) / m, (x[1] * max) / m, (x[2] * max) / m] : x;
  };

  const restChain = (a: AccessorySpec, f: RigidFrame): Float64Array => {
    const P = new Float64Array((a.links + 1) * 3);
    const d = dirToWorld(f, a.direction);
    const l = Math.hypot(d[0], d[1], d[2]);
    const o = toWorld(f, a.offset);
    for (let k = 0; k <= a.links; k++) for (let c = 0; c < 3; c++) P[3 * k + c] = o[c] + (d[c] / l) * ((a.length * k) / a.links);
    return P;
  };

  // the state before frame 0: springs at rest at their static equilibrium under the frame-0 gravity change (bounded),
  // chains at the virtual frame −1 moving rigidly with their bone towards frame 0 (Q = 2P − T(P))
  const initial = (): SecondaryState => {
    const gr0 = gravityChange(seq.head[0]);
    const tissue = new Float64Array(tissueRegions.length * 6);
    tissueParams.forEach((p, r) => {
      const w2 = (2 * Math.PI * p.frequency) ** 2;
      tissue.set(clampTissue([(p.gain * gr0[0]) / w2, (p.gain * gr0[1]) / w2, (p.gain * gr0[2]) / w2], p.max), 6 * r);
    });
    const ears = new Float64Array(earParams ? 4 : 0);
    if (earParams) {
      const w2 = (2 * Math.PI * earParams.frequency) ** 2,
        max = (earParams.maxDeg * Math.PI) / 180;
      const eq = (earParams.gain * gr0[1]) / earParams.radius / w2;
      ears[0] = ears[2] = Math.max(-max, Math.min(max, eq));
    }
    const chains = accessories.map((a, i) => {
      const P = restChain(a, boneBefore[i]);
      const ahead = restChain(a, lerpFrame(boneBefore[i], seq.bones![a.bone][0], 1 / S));
      const Q = new Float64Array(P.length);
      for (let k = 0; k < P.length; k++) Q[k] = 2 * P[k] - ahead[k];
      return { P, Q };
    });
    return { tissue, ears, chains };
  };

  const step = (state: Readonly<SecondaryState>, frame: number, inp: SecondaryInputs): SecondaryState => {
    const [F0, F1, F2] = inp.head;
    const out: SecondaryState = {
      tissue: Float64Array.from(state.tissue),
      ears: Float64Array.from(state.ears),
      chains: state.chains.map((c) => ({ P: Float64Array.from(c.P), Q: Float64Array.from(c.Q) })),
    };
    const gr = gravityChange(F2);
    const anchorForce = (anchor: V3): V3 => {
      // three frames are needed for an acceleration: frames 0 and 1 take the motion as uniform
      if (frame < 2) return [gr[0], gr[1], gr[2]];
      const p0 = toWorld(F0, anchor),
        p1 = toWorld(F1, anchor),
        p2 = toWorld(F2, anchor);
      const a: V3 = [(p2[0] - 2 * p1[0] + p0[0]) / (dt * dt), (p2[1] - 2 * p1[1] + p0[1]) / (dt * dt), (p2[2] - 2 * p1[2] + p0[2]) / (dt * dt)];
      const al = dirToLocal(F2, a);
      // pseudo-force per unit mass in the head frame: −a (inertia) + the gravity change
      return [-al[0] + gr[0], -al[1] + gr[1], -al[2] + gr[2]];
    };
    // tissue springs
    tissueParams.forEach((p, r) => {
      const F = anchorForce(p.anchor);
      const w2 = (2 * Math.PI * p.frequency) ** 2;
      const tr = tissueTr[r];
      const T = out.tissue;
      const o = 6 * r;
      for (let s = 0; s < S; s++) {
        for (let c = 0; c < 3; c++) {
          // exact over the substep for the frame's force: about the equilibrium x_eq = gain F / ω²
          const xe = (p.gain * F[c]) / w2;
          const x = T[o + c] - xe,
            v = T[o + 3 + c];
          T[o + c] = xe + tr.a * x + tr.b * v;
          T[o + 3 + c] = tr.c * x + tr.d * v;
        }
        const m = Math.hypot(T[o], T[o + 1], T[o + 2]);
        if (m > p.max) {
          const k = p.max / m;
          const n: V3 = [T[o] / m, T[o + 1] / m, T[o + 2] / m];
          T[o] *= k;
          T[o + 1] *= k;
          T[o + 2] *= k;
          const vn = T[o + 3] * n[0] + T[o + 4] * n[1] + T[o + 5] * n[2];
          if (vn > 0) for (let c = 0; c < 3; c++) T[o + 3 + c] -= vn * n[c];
        }
      }
    });
    // ears: rotation about the vertical axis at the root, driven by the front-back (y) force
    if (earParams) {
      const w2 = (2 * Math.PI * earParams.frequency) ** 2;
      const tr = earTr!;
      const max = (earParams.maxDeg * Math.PI) / 180;
      (['L', 'R'] as const).forEach((side, e) => {
        const F = anchorForce(earParams.anchors[side]);
        const E = out.ears;
        const xe = (earParams.gain * F[1]) / earParams.radius / w2;
        for (let s = 0; s < S; s++) {
          const x = E[2 * e] - xe,
            v = E[2 * e + 1];
          E[2 * e] = xe + tr.a * x + tr.b * v;
          E[2 * e + 1] = tr.c * x + tr.d * v;
          if (Math.abs(E[2 * e]) > max) {
            E[2 * e] = Math.sign(E[2 * e]) * max;
            if (E[2 * e + 1] * E[2 * e] > 0) E[2 * e + 1] = 0;
          }
        }
      });
    }
    // accessory chains
    accessories.forEach((a, i) => {
      const [B0, B1] = inp.bones[i];
      const { P, Q } = out.chains[i];
      const n = a.links + 1;
      const seg = a.length / a.links;
      const cSub = a.stiffness >= 1 ? 1 : 1 - Math.pow(1 - a.stiffness, expo);
      const dSub = a.damping >= 1 ? 1 : 1 - Math.pow(1 - a.damping, expo);
      const dl = Math.hypot(...a.direction);
      const dir: V3 = [a.direction[0] / dl, a.direction[1] / dl, a.direction[2] / dl];
      let Fa = B0;
      for (let s = 1; s <= S; s++) {
        const t = s / S;
        const Fb = lerpFrame(B0, B1, t);
        const root = toWorld(Fb, a.offset);
        for (let c = 0; c < 3; c++) {
          P[c] = root[c];
          Q[c] = root[c];
        }
        const dw = dirToWorld(Fb, dir);
        for (let k = 1; k < n; k++) {
          const o = 3 * k;
          const x: V3 = [P[o], P[o + 1], P[o + 2]];
          const rigid = toWorld(Fb, toLocal(Fa, x));
          for (let c = 0; c < 3; c++) {
            const rv = rigid[c] - x[c];
            const v = rv + (x[c] - Q[o + c] - rv) * (1 - dSub);
            Q[o + c] = x[c];
            P[o + c] = x[c] + v + (c === 2 ? -g * a.gravity : 0) * h * h;
          }
          if (cSub > 0)
            for (let c = 0; c < 3; c++) {
              const target = root[c] + dw[c] * seg * k;
              P[o + c] += cSub * (target - P[o + c]);
            }
        }
        // lengths, root to tip
        for (let k = 1; k < n; k++) {
          const o = 3 * k;
          const dx = P[o] - P[o - 3],
            dy = P[o + 1] - P[o - 2],
            dz = P[o + 2] - P[o - 1];
          const d = Math.hypot(dx, dy, dz);
          if (d > 1e-12) {
            P[o] = P[o - 3] + (dx * seg) / d;
            P[o + 1] = P[o - 2] + (dy * seg) / d;
            P[o + 2] = P[o - 1] + (dz * seg) / d;
          }
        }
        Fa = Fb;
      }
    });
    return out;
  };

  const params = {
    fps: seq.fps,
    substeps: S,
    gravity: g,
    restOrientation: ro,
    tissue: tissueRegions.map((r, i) => ({ region: r, ...tissueParams[i] })),
    ears: earParams,
    accessories,
  };
  const inputsHash = inputsDigest(frames, (f) => {
    const i = inputs(f);
    return { head: i.head[2], bones: i.bones.map((b) => b[1]) };
  });
  return {
    sequenceId: seq.sequenceId,
    kind: SECONDARY_KIND,
    version: SECONDARY_VERSION,
    params,
    inputsHash,
    frames,
    initial,
    inputs,
    step,
    clone: (s) => ({ tissue: Float64Array.from(s.tissue), ears: Float64Array.from(s.ears), chains: s.chains.map((c) => ({ P: Float64Array.from(c.P), Q: Float64Array.from(c.Q) })) }),
    tissueRegions,
    tissueParams,
    earParams,
    accessories,
    sequence: seq,
  };
}

/** Frame between a and b: origin linear, axes linear then re-orthonormalised (x, then y, z = x × y). */
function lerpFrame(a: RigidFrame, b: RigidFrame, t: number): RigidFrame {
  if (t >= 1) return b;
  const L = (u: V3, v: V3): V3 => [u[0] + t * (v[0] - u[0]), u[1] + t * (v[1] - u[1]), u[2] + t * (v[2] - u[2])];
  const n = (v: V3): V3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const x = n(L(a.x, b.x));
  let y = L(a.y, b.y);
  const d = x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  y = n([y[0] - d * x[0], y[1] - d * x[1], y[2] - d * x[2]]);
  const z: V3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return { origin: L(a.origin, b.origin), x, y, z };
}

/** Secondary dynamics of one sequence on a checkpointed timeline. */
export class SecondaryDynamics {
  readonly definition: SecondaryDefinition;
  readonly simulation: CheckpointedSimulation<SecondaryState, SecondaryInputs>;
  readonly label = APPROXIMATION_LABEL;

  constructor(seq: SecondarySequence, opts: TimelineOptions<SecondaryState> = {}) {
    this.definition = secondaryDefinition(seq);
    this.simulation = new CheckpointedSimulation(this.definition, opts);
  }

  get frames(): number {
    return this.definition.frames;
  }

  frame(f: number): SecondaryFrame {
    const st = this.simulation.evaluate(f);
    const d = this.definition;
    const tissue: Partial<Record<TissueRegion, V3>> = {};
    d.tissueRegions.forEach((r, i) => (tissue[r] = [st.tissue[6 * i], st.tissue[6 * i + 1], st.tissue[6 * i + 2]]));
    const accessories: Record<string, Float64Array> = {};
    d.accessories.forEach((a, i) => (accessories[a.id] = st.chains[i].P));
    return {
      frame: f,
      tissue,
      ears: d.earParams ? { L: (st.ears[0] * 180) / Math.PI, R: (st.ears[2] * 180) / Math.PI } : null,
      neck: NECK_SECONDARY,
      accessories,
      label: APPROXIMATION_LABEL,
    };
  }

  reset(): void {
    this.simulation.reset();
  }
}

/** Largest tissue offset (m) and ear angle (degrees) of a frame, and the largest speed-like change against another frame. */
export function secondaryMagnitude(fr: SecondaryFrame): { tissue: number; ears: number } {
  let t = 0;
  for (const v of Object.values(fr.tissue)) if (v) t = Math.max(t, Math.hypot(v[0], v[1], v[2]));
  return { tissue: t, ears: fr.ears ? Math.max(Math.abs(fr.ears.L), Math.abs(fr.ears.R)) : 0 };
}
