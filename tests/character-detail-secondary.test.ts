// Secondary dynamics of the head and small accessories (src/engines/character-detail/secondary.ts): approximate damped
// springs and pendulum chains on the checkpointed timeline. Synthetic head and bone frames only: nothing here is
// evidence about a real character's soft tissue (every constant is an estimate, see the module comment).
import { describe, expect, it } from 'vitest';
import { APPROXIMATION_LABEL, type RigidFrame, type V3 } from '../src/engines/character-detail/contracts.js';
import { digest } from '../src/engines/character-detail/timeline.js';
import { frameBefore } from '../src/engines/character-detail/hair/dynamics.js';
import {
  NECK_SECONDARY,
  SecondaryDynamics,
  accessory,
  secondaryMagnitude,
  springTransition,
  type AccessorySpec,
  type BoneCapsule,
  type SecondarySequence,
} from '../src/engines/character-detail/secondary.js';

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

// ---------------------------------------------------------------------------------------------------------------
// 1.2.0: accessory chains against the body (capsules), settled chain start. Synthetic torso: hips at 1.0 m, a chest
// bone 0.35 m above them, leaning about the hips (pitch > 0 = forward, towards −y); capsules carried by the chest bone.

describe('secondary dynamics: accessory chains and the body (1.2.0)', () => {
  const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const chestAt = (lean: number, y = 0): RigidFrame => {
    const r = pitch(lean, [0, 0, 0]);
    const u = r.z;
    return { origin: [0.35 * u[0], y + 0.35 * u[1], 1.0 + 0.35 * u[2]], x: r.x, y: r.y, z: r.z };
  };
  const body: BoneCapsule[] = [
    { bone: 'chest', capsule: { kind: 'capsule', id: 'torso', a: [0, 0, -0.25], b: [0, 0, 0.15], radius: 0.12 } },
    { bone: 'chest', capsule: { kind: 'capsule', id: 'neck', a: [0, 0, 0.2], b: [0, 0, 0.32], radius: 0.06 } },
    { bone: 'chest', capsule: { kind: 'capsule', id: 'shoulder.L', a: [0.05, 0, 0.17], b: [0.2, 0, 0.17], radius: 0.06 } },
    { bone: 'chest', capsule: { kind: 'capsule', id: 'shoulder.R', a: [-0.05, 0, 0.17], b: [-0.2, 0, 0.17], radius: 0.06 } },
  ];
  // a pendant hung 1 cm in front of the torso capsule, below the neck
  const pendant = accessory('pendant', 'p', 'chest', [0, -0.13, 0.12], [0, 0, -1]);
  const headOf = (chest: RigidFrame[]): RigidFrame[] => chest.map((c) => ({ ...c, origin: [c.origin[0], c.origin[1], c.origin[2] + 0.3] as V3 }));
  const mk = (id: string, chest: RigidFrame[], extra: Partial<SecondarySequence> = {}): SecondaryDynamics =>
    new SecondaryDynamics(seq(id, headOf(chest), { bones: { chest }, accessories: [pendant], tissue: false, ears: false, body: { attached: body }, ...extra }));
  const worldCaps = (c: RigidFrame) =>
    body.map((b) => {
      const w = (p: V3): V3 => [0, 1, 2].map((i) => c.origin[i] + c.x[i] * p[0] + c.y[i] * p[1] + c.z[i] * p[2]) as V3;
      return { kind: 'capsule' as const, id: b.capsule.id, a: w(b.capsule.a), b: w(b.capsule.b), radius: b.capsule.radius };
    });
  /** deepest point (or link midpoint) inside a capsule over the sequence (m; ≤ 0: none inside) */
  const deepest = (d: SecondaryDynamics, chest: RigidFrame[]): number => {
    let worst = -Infinity;
    for (let f = 0; f < d.frames; f++) {
      const P = d.frame(f).accessories.p;
      const pts: V3[] = [];
      for (let k = 0; k <= pendant.links; k++) pts.push([P[3 * k], P[3 * k + 1], P[3 * k + 2]]);
      for (let k = 1; k <= pendant.links; k++) pts.push([0, 1, 2].map((c) => (pts[k - 1][c] + pts[k][c]) / 2) as V3);
      for (const c of worldCaps(chest[f]))
        for (const p of pts) {
          const ab = [c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]];
          const t = Math.min(1, Math.max(0, ((p[0] - c.a[0]) * ab[0] + (p[1] - c.a[1]) * ab[1] + (p[2] - c.a[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)));
          worst = Math.max(worst, c.radius - Math.hypot(p[0] - c.a[0] - t * ab[0], p[1] - c.a[1] - t * ab[1], p[2] - c.a[2] - t * ab[2]));
        }
    }
    return worst;
  };
  const worstLength = (d: SecondaryDynamics): number => {
    const seg = pendant.length / pendant.links;
    let worst = 0;
    for (let f = 0; f < d.frames; f++) {
      const P = d.frame(f).accessories.p;
      for (let k = 1; k <= pendant.links; k++) worst = Math.max(worst, Math.abs(Math.hypot(P[3 * k] - P[3 * k - 3], P[3 * k + 1] - P[3 * k - 2], P[3 * k + 2] - P[3 * k - 1]) - seg) / seg);
    }
    return worst;
  };
  /** largest movement of a chain point relative to the chest bone between consecutive frames in [from, to) */
  const relativeMotion = (d: SecondaryDynamics, chest: RigidFrame[], from: number, to: number): number => {
    const local = (f: number): number[] => {
      const P = d.frame(f).accessories.p,
        c = chest[f];
      const out: number[] = [];
      for (let k = 0; k <= pendant.links; k++) {
        const v = [P[3 * k] - c.origin[0], P[3 * k + 1] - c.origin[1], P[3 * k + 2] - c.origin[2]];
        for (const ax of [c.x, c.y, c.z]) out.push(v[0] * ax[0] + v[1] * ax[1] + v[2] * ax[2]);
      }
      return out;
    };
    let worst = 0,
      prev = local(from);
    for (let f = from + 1; f < to; f++) {
      const cur = local(f);
      for (let k = 0; k < cur.length; k += 3) worst = Math.max(worst, Math.hypot(cur[k] - prev[k], cur[k + 1] - prev[k + 1], cur[k + 2] - prev[k + 2]));
      prev = cur;
    }
    return worst;
  };
  // lean 0 → 30° forward over frames 0–20, held, then a jolt: 1.5 m/s forward from frame 40 to 50 and a sudden stop
  const leanJolt = Array.from({ length: 90 }, (_, f) => chestAt(30 * smooth(f / 20), f < 40 ? 0 : (-1.5 * (Math.min(f, 50) - 40)) / 30));
  const leanBack = Array.from({ length: 70 }, (_, f) => chestAt(-20 * smooth(f / 20), f < 40 ? 0 : (-1.5 * (Math.min(f, 50) - 40)) / 30));

  it('a pendant on a torso leaning 30° forward and through a jolt never enters a body capsule; lengths hold; any order is bit-identical', () => {
    for (const [name, chest] of [
      ['lean-jolt', leanJolt],
      ['lean-back', leanBack],
    ] as const) {
      const d = mk(`body-${name}`, chest);
      const inside = deepest(d, chest);
      // the 1.1.0 chain (no capsules) went 36.9 mm (lean-jolt) and 39.7 mm (lean-back) into the torso in this motion
      const free = deepest(mk(`free-${name}`, chest, { body: undefined }), chest);
      expect(free).toBeGreaterThan(0.01);
      expect(inside).toBeLessThanOrEqual(0.0005);
      expect(worstLength(d)).toBeLessThan(1e-9);
      const ref: string[] = [];
      for (let f = 0; f < d.frames; f++) ref.push(digest(d.frame(f).accessories.p));
      const back = mk(`body-${name}`, chest);
      for (let f = d.frames - 1; f >= 0; f--) expect(digest(back.frame(f).accessories.p)).toBe(ref[f]);
      console.info(`SECONDARY-BODY ${JSON.stringify({ name, insideMm: inside * 1000, withoutCapsulesMm: free * 1000 })}`);
    }
  });

  it('per-frame world capsules keep the pendant out as well; collide: false ignores them', () => {
    const d = mk('body-world', leanJolt, { body: { capsules: leanJolt.map(worldCaps) } });
    expect(deepest(d, leanJolt)).toBeLessThanOrEqual(0.0005);
    const off = new SecondaryDynamics(
      seq('body-off', headOf(leanJolt), { bones: { chest: leanJolt }, accessories: [{ ...pendant, collide: false }], tissue: false, ears: false, body: { attached: body } }),
    );
    expect(deepest(off, leanJolt)).toBeGreaterThan(0.01);
  });

  it('settled start: a torso held leaning from frame 0 does not swing the chain (1.1.0 swung 33 mm), resting on the chest or hanging free', () => {
    for (const lean of [30, -20]) {
      const chest = Array.from({ length: 40 }, () => chestAt(lean));
      const d = mk(`held-${lean}`, chest);
      const report = d.definition.settleChains();
      expect(report[0].converged).toBe(true);
      expect(relativeMotion(d, chest, 0, 40)).toBeLessThan(1e-6);
      expect(deepest(d, chest)).toBeLessThanOrEqual(0.0005);
      // the 1.1.0 start along the rest direction swings
      const rest = mk(`held-rest-${lean}`, chest, { chainStart: 'rest', body: undefined });
      expect(relativeMotion(rest, chest, 0, 40)).toBeGreaterThan(0.01);
      console.info(`SECONDARY-SETTLE ${JSON.stringify({ lean, preRollFrames: report[0].frames, lastMovement: report[0].lastMovement })}`);
    }
  });

  it('a torso moving at constant velocity carries a pendant resting on it without motion relative to the bone', () => {
    const chest = Array.from({ length: 30 }, (_, f) => chestAt(-20, (-1.4 * f) / 30));
    const d = mk('body-uniform', chest);
    expect(relativeMotion(d, chest, 0, 30)).toBeLessThan(1e-6);
    expect(deepest(d, chest)).toBeLessThanOrEqual(0.0005);
  });

  it('refuses body capsules it cannot run', () => {
    const chest = Array.from({ length: 4 }, () => chestAt(0));
    const cap = body[0].capsule;
    expect(() => mk('b1', chest, { body: { capsules: [[cap], [cap], [cap]] } })).toThrow(/frames/);
    expect(() => mk('b2', chest, { body: { capsules: [[cap], [cap], [cap, cap], [cap]] } })).toThrow(/capsules at frame 2/);
    expect(() => mk('b3', chest, { body: { attached: [{ bone: 'pelvis', capsule: cap }] } })).toThrow(/pelvis/);
    expect(() => mk('b4', chest, { body: { attached: [{ bone: 'chest', capsule: { ...cap, radius: 0 } }] } })).toThrow(/radius/);
    expect(() => mk('b5', chest, { alternations: 0 })).toThrow(/alternations/);
    expect(() => mk('b6', chest, { bodyMargin: -0.001 })).toThrow(/bodyMargin/);
    expect(() => mk('b7', chest, { chainStart: 'groomed' as never })).toThrow(/chainStart/);
  });

  it("keeps its own copy of the sequence: changing the caller's frames, capsules, accessories or anchors after the key was made changes no result (internal review of the PR 7 changes)", () => {
    // the start of the jolt of leanJolt (frames 36 to 47), tissue, ears, a pendant and capsules; every object new
    const make = (): SecondarySequence => {
      const chest = structuredClone(leanJolt.slice(36, 48));
      return seq('own-sequence', structuredClone(headOf(chest)), {
        bones: { chest },
        accessories: [structuredClone(pendant)],
        tissue: { 'cheek.L': { anchor: [0.05, -0.06, -0.03] } },
        ears: { anchors: { L: [0.075, 0.005, 0.02], R: [-0.075, 0.005, 0.02] } },
        body: { capsules: chest.map(worldCaps), attached: structuredClone(body) },
      });
    };
    const results = (d: SecondaryDynamics): string[] => Array.from({ length: d.frames }, (_, f) => digest(d.frame(f)));
    const reference = new SecondaryDynamics(make());
    const want = results(reference);
    // each a change the caller makes to its own objects after the content key was made
    const changes: Record<string, (s: SecondarySequence) => void> = {
      'head frame': (s) => (s.head[6].origin[1] += 0.05),
      'bone frame': (s) => (s.bones!.chest[6].origin[1] += 0.05),
      'world capsule': (s) => (s.body!.capsules![6][0].radius += 0.03),
      'attached capsule': (s) => (s.body!.attached![0].capsule.radius += 0.03),
      'accessory damping': (s) => ((s.accessories![0] as AccessorySpec).damping = 0.5),
      'tissue anchor': (s) => ((s.tissue as Record<string, { anchor: V3 }>)['cheek.L'].anchor[2] += 0.05),
      'ear anchor': (s) => ((s.ears as { anchors: { L: V3 } }).anchors.L[1] += 0.05),
    };
    for (const [change, apply] of Object.entries(changes)) {
      const s = make();
      const d = new SecondaryDynamics(s);
      expect(d.simulation.key).toBe(reference.simulation.key);
      d.frame(0);
      apply(s);
      expect({ change, results: results(d) }).toEqual({ change, results: want });
      d.reset();
      expect({ change, results: results(d) }).toEqual({ change, results: want });
    }
  });
});
