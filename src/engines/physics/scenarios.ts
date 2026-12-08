/**
 * Benchmark suite (§23 groups A–F). Each scenario is a world spec plus a measurement with its analytic or
 * physical expectation; `runScenario` simulates it, measures, and runs physical QC.
 *
 * A rigid bodies · B collision · C articulated · D character (needs a generated body: see characterScenarios)
 * E cloth · F deformables and determinism.
 */
import type { PhysicsWorldInput, SimulationResult } from './contracts.js';
import { parseWorld } from './contracts.js';
import { physicalQc, qcSummary, type QcCheck, type QcOptions } from './qc.js';
import { simulate, type SimulateOptions } from './simulate.js';
import { softMaterial } from './materials.js';
import { quatAxisAngle, rotate, type Vec3 } from './units.js';

export type Group = 'A-rigid' | 'B-collision' | 'C-articulated' | 'D-character' | 'E-cloth' | 'F-deformable';

export interface Measurement {
  name: string;
  measured: number;
  expected?: number;
  /** relative or absolute error allowed */
  tolerance?: { rel?: number; abs?: number };
  unit: string;
  pass: boolean;
  note?: string;
}

export interface Scenario {
  id: string;
  group: Group;
  what: string;
  spec: PhysicsWorldInput;
  measure: (r: SimulationResult) => Measurement[];
  qc?: QcOptions;
  /** run a second time and a resumed run for P07/P08 */
  determinism?: boolean;
}

const G = 9.80665;

type BodyInput = NonNullable<PhysicsWorldInput['bodies']>[number];

const ground = (material = 'concrete', layer: 'environment' | 'default' = 'environment'): BodyInput => ({
  id: 'ground',
  motion: 'fixed',
  position: [0, -0.5, 0],
  colliders: [{ shape: { type: 'box', halfExtents: [20, 0.5, 20] }, material, layer }],
});

function check(name: string, measured: number, expected: number, tol: { rel?: number; abs?: number }, unit: string, note?: string): Measurement {
  const err = Math.abs(measured - expected);
  const pass = (tol.abs !== undefined && err <= tol.abs) || (tol.rel !== undefined && err <= Math.abs(expected) * tol.rel);
  return { name, measured, expected, tolerance: tol, unit, pass: pass && Number.isFinite(measured), note };
}

/** a reported value with no pass/fail criterion of its own (the note says what it is compared with) */
function info(name: string, measured: number, unit: string, note: string): Measurement {
  return { name, measured, unit, pass: Number.isFinite(measured), note };
}

const last = (r: SimulationResult) => r.samples[r.samples.length - 1];

const body = (id: string, b: Omit<BodyInput, 'id'>): BodyInput => ({ id, ...b });

/** semi-implicit Euler free fall after n steps of dt: y0 − g dt² n(n+1)/2 */
const eulerFall = (y0: number, n: number, dt: number) => y0 - (G * dt * dt * n * (n + 1)) / 2;

export const SCENARIOS: Scenario[] = [
  {
    id: 'a1-free-fall',
    group: 'A-rigid',
    what: 'Sphere (r 0.1 m) released at 10 m, no drag, 1 s. Exact answer of the time integrator: y = y0 − g·dt²·n(n+1)/2; analytic: y0 − g t²/2.',
    spec: {
      id: 'a1-free-fall',
      time: { durationS: 1 },
      record: { contacts: false },
      bodies: [body('ball', { motion: 'dynamic', position: [0, 10, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'steel' }] })],
    },
    measure: (r) => {
      const y = last(r).bodies.ball.p[1];
      return [
        check('height vs analytic', y, 10 - 0.5 * G, { abs: 0.03 }, 'm', 'first-order integration lags the parabola by ≈ g·dt·t/2 = 2 cm'),
        check('height vs integrator', y, eulerFall(10, 240, 1 / 240), { abs: 0.02 }, 'm'),
        check('speed', -last(r).bodies.ball.v[1], G, { rel: 0.001 }, 'm/s'),
      ];
    },
  },
  {
    id: 'a2-incline-friction',
    group: 'A-rigid',
    what: 'Cube on a 30° plane, μ = 0.6 (concrete on concrete): a = g(sin θ − μ cos θ) is negative, so the cube must stay; then polycarbonate (μ 0.35) on concrete, pair μ 0.475, slides; the effective μ is recovered from s = a t²/2.',
    spec: (() => {
      const th = Math.PI / 6;
      const q = quatAxisAngle([0, 0, 1], th);
      const n: Vec3 = [-Math.sin(th), Math.cos(th), 0];
      const at = (h: number, x: number): Vec3 => [n[0] * h + Math.cos(th) * x, n[1] * h + Math.sin(th) * x, 0];
      return {
        id: 'a2-incline-friction',
        time: { durationS: 1 },
        bodies: [
          // the plane's top face passes through the origin: its centre is half a thickness below, along −n
          body('plane', {
            motion: 'fixed',
            position: [0.5 * Math.sin(th), -0.5 * Math.cos(th), 0],
            rotation: q,
            colliders: [{ shape: { type: 'box', halfExtents: [10, 0.5, 4] }, material: 'concrete' }],
          }),
          body('stays', { motion: 'dynamic', position: at(0.1005, -2), rotation: q, colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'concrete' }] }),
          body('slides', {
            motion: 'dynamic',
            position: [at(0.1005, 2)[0], at(0.1005, 2)[1], 1],
            rotation: q,
            colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'polycarbonate' }],
          }),
        ],
      } satisfies PhysicsWorldInput;
    })(),
    measure: (r) => {
      const th = Math.PI / 6;
      const s0 = r.samples[0].bodies;
      const s1 = last(r).bodies;
      const d = (id: string) => Math.hypot(s1[id].p[0] - s0[id].p[0], s1[id].p[1] - s0[id].p[1]);
      // the pair friction is the mean of the two surfaces: (0.35 + 0.6) / 2 for polycarbonate on concrete
      const mu = (0.35 + 0.6) / 2;
      const a = G * (Math.sin(th) - mu * Math.cos(th));
      // effective friction from the measured distance: s = a t²/2 over t = 1 s → a = 2 s; μ = (g sin θ − a) / (g cos θ)
      const sMeasured = d('slides');
      const muEff = (G * Math.sin(th) - 2 * sMeasured) / (G * Math.cos(th));
      const err = (sMeasured / (0.5 * a) - 1) * 100;
      return [
        check('static cube displacement', d('stays'), 0, { abs: 0.005 }, 'm', 'μ = 0.6 > tan 30° = 0.577: must hold'),
        check('effective friction coefficient (sliding cube)', muEff, mu, { rel: 0.02 }, '', `pair μ ${mu} (mean of 0.35 and 0.6)`),
        info(
          'sliding distance',
          sMeasured,
          'm',
          `analytic ${(0.5 * a).toFixed(4)} m (${err >= 0 ? '+' : ''}${err.toFixed(1)} %): a = g(sin θ − μ cos θ) is a small difference, so a 1 % friction error is ~9 % in distance`,
        ),
      ];
    },
  },
  {
    id: 'a3-restitution',
    group: 'A-rigid',
    what: 'Rubber sphere (e = 0.7) dropped from 1 m onto concrete (e = 0.2): the pair takes the larger e, so the rebound apex is e²·h = 0.49 m.',
    spec: {
      id: 'a3-restitution',
      time: { durationS: 1.5 },
      bodies: [ground(), body('ball', { motion: 'dynamic', position: [0, 1.1, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'rubber' }] })],
    },
    measure: (r) => {
      let apex = -Infinity;
      let bounced = false;
      for (let i = 1; i < r.samples.length; i++) {
        const v = r.samples[i].bodies.ball.v[1];
        if (!bounced && v > 0 && r.samples[i - 1].bodies.ball.v[1] <= 0) bounced = true;
        if (bounced) apex = Math.max(apex, r.samples[i].bodies.ball.p[1] - 0.1);
      }
      return [check('rebound apex', apex, 0.49, { rel: 0.08 }, 'm', 'sampled at 24 fps: the apex can fall between samples')];
    },
  },
  {
    id: 'a4-stack',
    group: 'A-rigid',
    what: 'Ten 0.2 m concrete cubes stacked, 5 s: the stack must stand (top drop and drift under 1 cm).',
    spec: {
      id: 'a4-stack',
      time: { durationS: 5 },
      solver: { iterations: 8, contactHz: 120 },
      bodies: [
        ground(),
        ...Array.from({ length: 10 }, (_, i) =>
          body(`box${i}`, { motion: 'dynamic', position: [0, 0.1 + i * 0.2, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'concrete' }] }),
        ),
      ],
    },
    measure: (r) => {
      const top = last(r).bodies.box9.p;
      const drift = Math.max(...Array.from({ length: 10 }, (_, i) => Math.hypot(last(r).bodies[`box${i}`].p[0], last(r).bodies[`box${i}`].p[2])));
      return [check('top cube drop', 1.9 - top[1], 0, { abs: 0.01 }, 'm', 'soft contacts settle ≈ 0.2 mm per contact level at 120 Hz'), check('max drift', drift, 0, { abs: 0.01 }, 'm')];
    },
    qc: { expectRest: Array.from({ length: 10 }, (_, i) => `box${i}`) },
  },
  {
    id: 'a5-sliding-stop',
    group: 'A-rigid',
    what: 'Cube launched at 3 m/s along a concrete floor (pair μ 0.6): stops after v²/(2μg) = 0.765 m.',
    spec: {
      id: 'a5-sliding-stop',
      time: { durationS: 1.5 },
      bodies: [
        ground(),
        body('box', { motion: 'dynamic', position: [0, 0.1, 0], linearVelocity: [3, 0, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'concrete' }] }),
      ],
    },
    measure: (r) => [check('stopping distance', last(r).bodies.box.p[0], 9 / (2 * 0.6 * G), { rel: 0.05 }, 'm')],
    qc: { expectRest: ['box'] },
  },
  {
    id: 'a6-free-rotation',
    group: 'A-rigid',
    what: 'Box (0.4 × 0.2 × 0.1 m) spinning at 5 rad/s about its major principal axis in zero gravity: angular speed and energy are conserved.',
    spec: {
      id: 'a6-free-rotation',
      gravity: [0, 0, 0],
      time: { durationS: 4 },
      record: { contacts: false },
      bodies: [body('box', { motion: 'dynamic', position: [0, 0, 0], angularVelocity: [0, 5, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.2, 0.1, 0.05] }, material: 'aluminium' }] })],
    },
    measure: (r) => {
      const w = last(r).bodies.box.w;
      const e0 = r.samples[0].kinetic!;
      return [check('angular speed', Math.hypot(...w), 5, { rel: 0.001 }, 'rad/s'), check('kinetic energy drift', last(r).kinetic! - e0, 0, { abs: Math.abs(e0) * 0.001 }, 'J')];
    },
  },
  {
    id: 'b1-ccd-thin-wall',
    group: 'B-collision',
    what: 'Steel sphere (r 5 cm) at 100 m/s toward a 5 mm wall, with CCD on: it must not tunnel (a discrete step moves it 42 cm); the overlap at impact is reported.',
    spec: {
      id: 'b1-ccd-thin-wall',
      gravity: [0, 0, 0],
      // sampled every step: steel rebounds (e = 0.6), so 24 fps samples would miss the moment of impact
      time: { durationS: 0.1, sampleHz: 240 },
      bodies: [
        body('wall', { motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.0025, 2, 2] }, material: 'steel' }] }),
        body('bullet', { motion: 'dynamic', position: [-2, 0, 0], linearVelocity: [100, 0, 0], ccd: true, colliders: [{ shape: { type: 'sphere', radius: 0.05 }, material: 'steel' }] }),
      ],
    },
    measure: (r) => {
      const maxX = Math.max(...r.samples.map((s) => s.bodies.bullet.p[0]));
      // the wall's front face is at x = −0.0025; a sphere resting on it has its centre at −0.0525
      return [
        { name: 'centre never crosses the wall plane', measured: maxX, unit: 'm', pass: maxX < 0, note: 'tunnelling = the centre ends up past the wall' },
        { name: 'deepest overlap at impact', measured: maxX + 0.0525, unit: 'm', pass: true, note: 'reported, not judged: a 42 cm step resolved against a 5 mm wall' },
      ];
    },
  },
  {
    id: 'b2-layers-and-sensor',
    group: 'B-collision',
    what: 'A debris cube whose layer ignores the environment falls through the floor; a prop cube lands; a sensor volume reports the prop entering it.',
    spec: {
      id: 'b2-layers-and-sensor',
      time: { durationS: 1 },
      bodies: [
        ground(),
        body('debris', {
          motion: 'dynamic',
          position: [-1, 0.5, 0],
          colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: 'concrete', layer: 'debris', collidesWith: ['debris'] }],
        }),
        body('prop', { motion: 'dynamic', position: [1, 0.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: 'concrete', layer: 'prop' }] }),
        body('trigger', { motion: 'fixed', position: [1, 0.2, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.2, 0.1, 0.2] }, material: 'concrete', layer: 'sensor', sensor: true }] }),
      ],
    },
    measure: (r) => {
      const ev = r.events.find((e) => e.sensor && e.type === 'start' && [e.a, e.b].includes('prop') && [e.a, e.b].includes('trigger'));
      const tHit = Math.sqrt((2 * (0.5 - 0.3 - 0.05)) / G);
      return [
        { name: 'debris below the floor', measured: last(r).bodies.debris.p[1], unit: 'm', pass: last(r).bodies.debris.p[1] < -1, note: 'its mask excludes the environment layer' },
        check('prop resting height', last(r).bodies.prop.p[1], 0.05, { abs: 0.003 }, 'm'),
        ev
          ? check('sensor entry time', ev.t, tHit, { abs: 2 / 240 }, 's', 'free fall to the top of the sensor (0.3 m)')
          : { name: 'sensor entry time', measured: NaN, unit: 's', pass: false, note: 'no sensor event' },
      ];
    },
  },
  {
    id: 'c1-pendulum',
    group: 'C-articulated',
    what: 'Point-like bob on a 1 m spherical joint released at 10°: period 2π√(L/g)(1 + θ²/16 + 11θ⁴/3072).',
    spec: {
      id: 'c1-pendulum',
      time: { durationS: 10, sampleHz: 240 },
      record: { contacts: false },
      bodies: [
        body('pivot', { motion: 'fixed', position: [0, 2, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', layer: 'default', collidesWith: [] }] }),
        body('bob', { motion: 'dynamic', position: [Math.sin(Math.PI / 18), 2 - Math.cos(Math.PI / 18), 0], colliders: [{ shape: { type: 'sphere', radius: 0.02 }, material: 'steel' }] }),
      ],
      joints: [{ id: 'rod', type: 'spherical', bodyA: 'pivot', bodyB: 'bob', anchor: [0, 2, 0] }],
    },
    measure: (r) => {
      const t: number[] = [];
      for (let i = 1; i < r.samples.length; i++) {
        const a = r.samples[i - 1].bodies.bob.p[0];
        const b = r.samples[i].bodies.bob.p[0];
        if (a > 0 && b <= 0) t.push(r.samples[i - 1].t + (a / (a - b)) * (r.samples[i].t - r.samples[i - 1].t));
      }
      const th = Math.PI / 18;
      const T = 2 * Math.PI * Math.sqrt(1 / G) * (1 + th ** 2 / 16 + (11 * th ** 4) / 3072) * Math.sqrt(1 + 0.4 * 0.02 ** 2);
      return [check('period', (t[t.length - 1] - t[0]) / (t.length - 1), T, { rel: 0.001 }, 's')];
    },
  },
  {
    id: 'c2-chain-reduced-vs-maximal',
    group: 'C-articulated',
    what: 'Two 10-link capsule chains released horizontally: reduced coordinates (no stretch possible) and maximal coordinates (constraint drift measured).',
    spec: (() => {
      const bodies: PhysicsWorldInput['bodies'] = [];
      const joints: PhysicsWorldInput['joints'] = [];
      for (const [k, z] of [
        ['r', 0],
        ['m', 1],
      ] as const) {
        bodies!.push(body(`${k}-anchor`, { motion: 'fixed', position: [0, 3, z], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] }));
        for (let i = 0; i < 10; i++) {
          bodies!.push(
            body(`${k}${i}`, {
              motion: 'dynamic',
              position: [0.05 + 0.1 * i, 3, z],
              colliders: [
                {
                  shape: { type: 'capsule', halfHeight: 0.04, radius: 0.01 },
                  offset: { position: [0, 0, 0], rotation: quatAxisAngle([0, 0, 1], Math.PI / 2) },
                  material: 'aluminium',
                  collidesWith: [],
                },
              ],
            }),
          );
          joints!.push({ id: `${k}j${i}`, type: 'spherical', bodyA: i ? `${k}${i - 1}` : `${k}-anchor`, bodyB: `${k}${i}`, anchor: [0.1 * i, 3, z], coordinates: k === 'r' ? 'reduced' : 'maximal' });
        }
      }
      return { id: 'c2-chain-reduced-vs-maximal', time: { durationS: 5 }, record: { contacts: false }, bodies, joints } satisfies PhysicsWorldInput;
    })(),
    measure: (r) => {
      const sep = (k: string) => {
        let worst = 0;
        for (const s of r.samples)
          for (let i = 1; i < 10; i++) {
            const a = s.bodies[`${k}${i - 1}`];
            const b = s.bodies[`${k}${i}`];
            // link ends: ±0.05 along each link's local x
            const ea = [a.p[0] + rotate(a.q, [0.05, 0, 0])[0], a.p[1] + rotate(a.q, [0.05, 0, 0])[1], a.p[2] + rotate(a.q, [0.05, 0, 0])[2]];
            const eb = [b.p[0] + rotate(b.q, [-0.05, 0, 0])[0], b.p[1] + rotate(b.q, [-0.05, 0, 0])[1], b.p[2] + rotate(b.q, [-0.05, 0, 0])[2]];
            worst = Math.max(worst, Math.hypot(ea[0] - eb[0], ea[1] - eb[1], ea[2] - eb[2]));
          }
        return worst;
      };
      return [check('reduced: max joint gap', sep('r'), 0, { abs: 1e-5 }, 'm'), check('maximal: max joint gap', sep('m'), 0, { abs: 0.005 }, 'm', 'constraint drift of free bodies')];
    },
  },
  {
    id: 'c3-hinge-limit-motor',
    group: 'C-articulated',
    what: 'A 1 m door on a vertical hinge: one driven by a position motor to 60°, one pushed open past its 90° limit by an initial spin.',
    spec: {
      id: 'c3-hinge-limit-motor',
      time: { durationS: 3 },
      record: { contacts: false },
      bodies: [
        body('frame', { motion: 'fixed', position: [0, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 1, 0.02] }, material: 'steel', collidesWith: [] }] }),
        body('motorDoor', { motion: 'dynamic', position: [0.5, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.5, 1, 0.02] }, material: 'polycarbonate', collidesWith: [] }] }),
        body('frame2', { motion: 'fixed', position: [0, 1, 3], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 1, 0.02] }, material: 'steel', collidesWith: [] }] }),
        body('limitDoor', {
          motion: 'dynamic',
          position: [0.5, 1, 3],
          angularVelocity: [0, 6, 0],
          colliders: [{ shape: { type: 'box', halfExtents: [0.5, 1, 0.02] }, material: 'polycarbonate', collidesWith: [] }],
        }),
      ],
      joints: [
        { id: 'motorHinge', type: 'revolute', bodyA: 'frame', bodyB: 'motorDoor', anchor: [0, 1, 0], axis: [0, 1, 0], motor: { target: Math.PI / 3, stiffness: 400, damping: 40 } },
        { id: 'limitHinge', type: 'revolute', bodyA: 'frame2', bodyB: 'limitDoor', anchor: [0, 1, 3], axis: [0, 1, 0], limits: [-Math.PI / 2, Math.PI / 2] },
      ],
    },
    measure: (r) => {
      const yaw = (q: number[]) => 2 * Math.atan2(q[1], q[3]);
      const s = last(r).bodies;
      const maxLimit = Math.max(...r.samples.map((x) => Math.abs(yaw(x.bodies.limitDoor.q))));
      return [
        check('motor door angle', yaw(s.motorDoor.q), Math.PI / 3, { abs: (2 * Math.PI) / 180 }, 'rad'),
        check('limited door: largest |angle|', maxLimit, Math.PI / 2, { abs: (3 * Math.PI) / 180 }, 'rad', 'stops at the 90° limit'),
      ];
    },
  },
  {
    id: 'e1-cloth-hang',
    group: 'E-cloth',
    what: '1 m square of cotton (25 × 25 particles) pinned at two corners, hanging 3 s: structural stretch and stability.',
    spec: {
      id: 'e1-cloth-hang',
      time: { durationS: 3 },
      cloths: [{ id: 'sheet', grid: { origin: [-0.5, 2, -0.5], u: [1, 0, 0], v: [0, 0, 1], nu: 25, nv: 25 }, material: 'cotton-woven', pinned: [0, 24] }],
    },
    measure: (r) => {
      const c = r.cloths[0];
      const after = c.maxStrain.slice(12);
      return [{ name: 'max structural strain after 0.5 s', measured: Math.max(...after), unit: '', expected: 0, tolerance: { abs: 0.05 }, pass: Math.max(...after) <= 0.05, note: 'P12 limit' }];
    },
  },
  {
    id: 'e2-cloth-drape',
    group: 'E-cloth',
    what: 'The same cotton square dropped onto a fixed sphere (r 0.3 m): clearance between particles and the sphere, stretch.',
    spec: {
      id: 'e2-cloth-drape',
      time: { durationS: 3 },
      record: { particles: true },
      bodies: [ground(), body('ball', { motion: 'fixed', position: [0, 1, 0], colliders: [{ shape: { type: 'sphere', radius: 0.3 }, material: 'soft-tissue-contact' }] })],
      cloths: [{ id: 'sheet', grid: { origin: [-0.5, 1.4, -0.5], u: [1, 0, 0], v: [0, 0, 1], nu: 25, nv: 25 }, material: 'cotton-woven' }],
    },
    measure: (r) => {
      const p = r.cloths[0].positions!;
      let minD = Infinity;
      for (let i = 0; i < p.length; i += 3) minD = Math.min(minD, Math.hypot(p[i], p[i + 1] - 1, p[i + 2]) - 0.3);
      return [{ name: 'min particle–sphere clearance', measured: minD, unit: 'm', pass: minD >= -0.002, note: 'particles carry a collision radius, so clearance ≈ that radius' }];
    },
    qc: { clothColliders: ['ball'] },
  },
  {
    id: 'f1-fem-hanging-bar',
    group: 'F-deformable',
    what: 'Soft rubber bar (0.1 × 0.5 × 0.1 m) hanging from its top face: elongation under own weight ρgL²/(2E) (uniaxial; ν = 0.48 shrinks it a little).',
    spec: {
      id: 'f1-fem-hanging-bar',
      time: { durationS: 3 },
      record: { contacts: false },
      softBodies: [{ id: 'bar', box: { center: [0, 1.5, 0], halfExtents: [0.05, 0.25, 0.05], resolution: [3, 11, 3] }, material: 'rubber-soft', pinAboveY: 1.75 }],
    },
    measure: (r) => {
      const m = softMaterial('rubber-soft')!;
      const expected = -(m.densityKgM3 * G * 0.25) / (2 * m.youngModulusPa);
      return [check('bottom-face displacement', r.softBodies[0].lowestLayerDisplacement, expected, { rel: 0.15 }, 'm', '1-D formula; the FEM solid includes lateral contraction')];
    },
  },
  {
    id: 'f2-determinism-mixed',
    group: 'F-deformable',
    what: 'Mixed scene (40 tumbling boxes, a cloth, a hinge): run twice and resumed from a mid checkpoint; the state hash must match exactly.',
    spec: (() => {
      const bodies: PhysicsWorldInput['bodies'] = [ground()];
      for (let i = 0; i < 40; i++) {
        const a = (i * 2.399963) % (2 * Math.PI);
        bodies!.push(
          body(`b${i}`, {
            motion: 'dynamic',
            position: [Math.cos(a) * 0.5, 0.3 + i * 0.12, Math.sin(a) * 0.5],
            rotation: quatAxisAngle([Math.cos(i), 1, Math.sin(i)], i * 0.7),
            colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: i % 2 ? 'concrete' : 'rubber' }],
          }),
        );
      }
      bodies!.push(body('post', { motion: 'fixed', position: [2, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 1, 0.02] }, material: 'steel' }] }));
      bodies!.push(body('flap', { motion: 'dynamic', position: [2.3, 1.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.3, 0.2, 0.01] }, material: 'aluminium' }] }));
      return {
        id: 'f2-determinism-mixed',
        time: { durationS: 2 },
        bodies,
        joints: [{ id: 'hinge', type: 'revolute', bodyA: 'post', bodyB: 'flap', anchor: [2, 1.5, 0], axis: [0, 1, 0] }],
        cloths: [{ id: 'flag', grid: { origin: [-2, 2, 0], u: [0.6, 0, 0], v: [0, -0.4, 0], nu: 13, nv: 9 }, material: 'technical-ripstop', pinned: [0, 12] }],
      } satisfies PhysicsWorldInput;
    })(),
    measure: () => [],
    determinism: true,
  },
];

export interface ScenarioReport {
  id: string;
  group: Group;
  what: string;
  fingerprint: string;
  stateHash: string;
  measurements: Measurement[];
  qc: QcCheck[];
  qcSummary: ReturnType<typeof qcSummary>;
  pass: boolean;
  warnings: string[];
  perf: SimulationResult['perf'];
}

export async function runScenario(s: Scenario, opts: SimulateOptions = {}): Promise<{ report: ScenarioReport; result: SimulationResult }> {
  const spec = parseWorld(s.spec);
  let checkpoint: { step: number; snapshot: Uint8Array } | undefined;
  const mid = Math.round((spec.time.durationS * spec.time.stepHz) / 2);
  const result = await simulate(spec, { ...opts, checkpointSteps: s.determinism ? [mid] : undefined, onCheckpoint: (step, snapshot) => (checkpoint = { step, snapshot }) });
  const qcOpts: QcOptions = { ...s.qc };
  if (s.determinism) {
    qcOpts.repeat = await simulate(spec, opts);
    qcOpts.resumed = await simulate(spec, { ...opts, resume: checkpoint });
  }
  const qc = physicalQc(spec, result, qcOpts);
  const measurements = s.measure(result);
  const summary = qcSummary(qc);
  return {
    result,
    report: {
      id: s.id,
      group: s.group,
      what: s.what,
      fingerprint: result.fingerprint,
      stateHash: result.stateHash,
      measurements,
      qc,
      qcSummary: summary,
      pass: measurements.every((m) => m.pass) && summary.fail.length === 0,
      warnings: result.warnings,
      perf: result.perf,
    },
  };
}
