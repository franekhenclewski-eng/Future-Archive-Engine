// Secondary dynamics of the head and small accessories (src/engines/character-detail/secondary.ts): approximate damped
// springs and pendulum chains on the checkpointed timeline. Synthetic head and bone frames only: nothing here is
// evidence about a real character's soft tissue (every constant is an estimate, see the module comment).
import { describe, expect, it } from 'vitest';
import { APPROXIMATION_LABEL, type RigidFrame, type V3 } from '../src/engines/character-detail/contracts.js';
import { digest } from '../src/engines/character-detail/timeline.js';
import { frameBefore } from '../src/engines/character-detail/hair/dynamics.js';
import { NECK_SECONDARY, SecondaryDynamics, accessory, secondaryMagnitude, springTransition, type SecondarySequence } from '../src/engines/character-detail/secondary.js';

const I: RigidFrame = { origin: [0, 0, 1.6], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const at = (origin: V3): RigidFrame => ({ ...I, origin });
/** rotation about x (pitch) by deg, at origin */
function pitch(deg: number, origin: V3 = I.origin): RigidFrame {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const r = (v: V3): V3 => [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]];
  return { origin, x: r(I.x), y: r(I.y), z: r(I.z) };
}
const seq = (id: string, head: RigidFrame[], extra: Partial<SecondarySequence> = {}): SecondarySequence => ({ sequenceId: id, fps: 30, head, ...extra });
/** a head swaying forward and back, 6 cm at 1.5 Hz */
const sway = (n: number): RigidFrame[] => Array.from({ length: n }, (_, f) => at([0, 0.06 * Math.sin((2 * Math.PI * 1.5 * f) / 30), 1.6]));
const peak = (d: SecondaryDynamics, pick: (m: { tissue: number; ears: number }) => number): number => {
  let p = 0;
  for (let f = 0; f < d.frames; f++) p = Math.max(p, pick(secondaryMagnitude(d.frame(f))));
  return p;
};

describe('secondary dynamics: springs', () => {
  it('springTransition is the exact damped oscillator (against a fine explicit integration) for ζ < 1, = 1 and > 1', () => {
    for (const [f, zeta] of [
      [5, 0.35],
      [8, 1],
      [12, 1.6],
      [30, 0],
    ] as const) {
      const w = 2 * Math.PI * f,
        h = 1 / 120;
      const t = springTransition(w, zeta, h);
      let x = 0.002,
        v = -0.05;
      const n = 20000,
        dh = h / n;
      for (let i = 0; i < n; i++) {
        // velocity Verlet on a tiny step
        const a0 = -w * w * x - 2 * zeta * w * v;
        const vh = v + 0.5 * dh * a0;
        x += dh * vh;
        const a1 = -w * w * x - 2 * zeta * w * vh;
        v = vh + 0.5 * dh * a1;
      }
      expect(t.a * 0.002 + t.b * -0.05).toBeCloseTo(x, 6);
      expect(t.c * 0.002 + t.d * -0.05).toBeCloseTo(v, 4);
    }
  });

  it('stable over the accepted range: stiffer or more damped springs move less (1.0.0 diverged onto the bound)', () => {
    const head = sway(60);
    // the peak of cheek.L (the other regions keep their defaults)
    const tissueAt = (frequency: number, dampingRatio = 0.35, max = 0.004): number => {
      const d = new SecondaryDynamics(seq(`t-${frequency}-${dampingRatio}`, head, { ears: false, tissue: { 'cheek.L': { frequency, dampingRatio, max } } }));
      let p = 0;
      for (let f = 0; f < d.frames; f++) p = Math.max(p, Math.hypot(...d.frame(f).tissue['cheek.L']!));
      return p;
    };
    const t10 = tissueAt(10),
      t20 = tissueAt(20),
      t30 = tissueAt(30);
    expect(t20).toBeLessThan(t10);
    expect(t30).toBeLessThan(t20);
    // 1.0.0 measured 4.0 mm (the bound) at 30 Hz
    expect(t30).toBeLessThan(0.001);
    // ζ = 2 moves less than ζ = 0.35 (1.0.0: 29.9 mm against 0.98 mm with max 0.03)
    expect(tissueAt(10, 2, 0.03)).toBeLessThan(tissueAt(10, 0.35, 0.03));
    const earsAt = (frequency: number): number => peak(new SecondaryDynamics(seq(`e-${frequency}`, head, { tissue: false, ears: { frequency } })), (m) => m.ears);
    const e20 = earsAt(20),
      e25 = earsAt(25),
      e30 = earsAt(30);
    expect(e25).toBeLessThan(e20);
    expect(e30).toBeLessThan(e25);
    expect(e30).toBeLessThan(3);
    console.info(`SECONDARY-MEASURE ${JSON.stringify({ tissuePeakMm: { f10: t10 * 1000, f20: t20 * 1000, f30: t30 * 1000 }, earPeakDeg: { f20: e20, f25: e25, f30: e30 } })}`);
  });

  it('a head already moving at constant velocity from frame 0 moves nothing (1.0.0 jolted at frame 1)', () => {
    const head = Array.from({ length: 20 }, (_, f) => at([0, (-1.4 * f) / 30, 1.6]));
    const d = new SecondaryDynamics(seq('uniform', head));
    for (let f = 0; f < 20; f++) {
      const m = secondaryMagnitude(d.frame(f));
      expect(m.tissue).toBeLessThan(1e-12);
      expect(m.ears).toBeLessThan(1e-12);
    }
  });

  it('a head held tilted from frame 0 starts at its sag and stays there (no start ringing)', () => {
    const head = Array.from({ length: 30 }, () => pitch(25));
    const d = new SecondaryDynamics(seq('tilted', head));
    const f0 = d.frame(0),
      f29 = d.frame(29);
    expect(secondaryMagnitude(f0).tissue).toBeGreaterThan(0);
    for (const r of Object.keys(f0.tissue) as (keyof typeof f0.tissue)[]) for (let c = 0; c < 3; c++) expect(f29.tissue[r]![c]).toBeCloseTo(f0.tissue[r]![c], 12);
    expect(f29.ears!.L).toBeCloseTo(f0.ears!.L, 12);
  });

  it('a jolt moves the tissue and the ears, bounded, and they settle; label and neck note on every frame', () => {
    const head = Array.from({ length: 60 }, (_, f) => at([0, f >= 10 && f < 12 ? 0.02 * (f - 9) : f >= 12 ? 0.04 : 0, 1.6]));
    const d = new SecondaryDynamics(seq('jolt', head));
    const p = peak(d, (m) => m.tissue);
    expect(p).toBeGreaterThan(1e-5);
    expect(p).toBeLessThanOrEqual(0.006 + 1e-12);
    expect(secondaryMagnitude(d.frame(59)).tissue).toBeLessThan(0.05 * p);
    const fr = d.frame(30);
    expect(fr.label).toBe(APPROXIMATION_LABEL);
    expect(fr.neck).toBe(NECK_SECONDARY);
  });

  it('refuses springs it cannot run: ear radius ≤ 0, frequency or damping out of range', () => {
    const head = sway(4);
    expect(() => new SecondaryDynamics(seq('r0', head, { ears: { radius: 0 } }))).toThrow(/radius/);
    expect(() => new SecondaryDynamics(seq('rn', head, { ears: { radius: -0.03 } }))).toThrow(/radius/);
    expect(() => new SecondaryDynamics(seq('f', head, { tissue: { 'cheek.L': { frequency: 31 } } }))).toThrow(/frequency/);
    expect(() => new SecondaryDynamics(seq('z', head, { tissue: { 'jowl.R': { dampingRatio: 2.5 } } }))).toThrow(/damping/);
  });
});

describe('secondary dynamics: accessory chains', () => {
  const pendant = accessory('pendant', 'p', 'chest', [0, -0.1, 0], [0, 0, -1]);

  it('a bone moving at constant velocity from frame 0 carries the chain without a start swing', () => {
    const bone = Array.from({ length: 20 }, (_, f) => at([0, (-1.4 * f) / 30, 1.3]));
    const head = Array.from({ length: 20 }, (_, f) => at([0, (-1.4 * f) / 30, 1.6]));
    const d = new SecondaryDynamics(seq('chain-uniform', head, { bones: { chest: bone }, accessories: [pendant], tissue: false, ears: false }));
    let worst = 0;
    for (let f = 0; f < 20; f++) {
      const P = d.frame(f).accessories.p;
      const o = bone[f].origin;
      for (let k = 0; k <= pendant.links; k++) {
        const want: V3 = [o[0], o[1] - 0.1, o[2] - (pendant.length * k) / pendant.links];
        worst = Math.max(worst, Math.hypot(P[3 * k] - want[0], P[3 * k + 1] - want[1], P[3 * k + 2] - want[2]));
      }
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('a stopping bone swings the pendant; links keep their length; results are bit-identical in any order', () => {
    const bone = Array.from({ length: 40 }, (_, f) => at([0, -0.05 * Math.min(f, 10), 1.3]));
    const head = bone.map((b) => at([b.origin[0], b.origin[1], 1.6]));
    const mk = () => new SecondaryDynamics(seq('chain-stop', head, { bones: { chest: bone }, accessories: [pendant], tissue: false, ears: false }));
    const d = mk();
    const seg = pendant.length / pendant.links;
    let swing = 0;
    const ref: string[] = [];
    for (let f = 0; f < 40; f++) {
      const P = d.frame(f).accessories.p;
      ref.push(digest(P));
      for (let k = 1; k <= pendant.links; k++) expect(Math.hypot(P[3 * k] - P[3 * k - 3], P[3 * k + 1] - P[3 * k - 2], P[3 * k + 2] - P[3 * k - 1])).toBeCloseTo(seg, 9);
      swing = Math.max(swing, Math.abs(P[3 * pendant.links + 1] - P[1]));
    }
    expect(swing).toBeGreaterThan(0.001);
    const back = mk();
    for (let f = 39; f >= 0; f--) expect(digest(back.frame(f).accessories.p)).toBe(ref[f]);
  });

  it('frameBefore is the uniform motion taken backwards (origin and rotation)', () => {
    const a = pitch(10, [0, 0.1, 1.6]),
      b = pitch(20, [0, 0.2, 1.6]);
    const z = frameBefore(a, b);
    const want = pitch(0, [0, 0, 1.6]);
    for (const k of ['origin', 'x', 'y', 'z'] as const) for (let i = 0; i < 3; i++) expect(z[k][i]).toBeCloseTo(want[k][i], 12);
  });
});
