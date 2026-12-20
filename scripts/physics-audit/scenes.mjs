// Stage III Part I (global stage 4) technology audit: the benchmark scenes every candidate engine runs, and their
// analytic answers.
// The JavaScript runner (run-js.mjs) and the Python runner (run_py.py) implement the same scenes; keep them in sync.
// Units: metres, kilograms, seconds, radians. +Y is up. Gravity 9.81 m/s².

export const G = 9.81;
export const DT = 1 / 240;

/** first-order semi-implicit Euler error of free fall after n steps: y_n = y0 - g dt² n(n+1)/2 */
export function eulerFall(y0, n, dt = DT) {
  return y0 - (G * dt * dt * n * (n + 1)) / 2;
}

export const SCENES = {
  freefall: {
    what: 'sphere r=0.1 m dropped from y=10 m, no drag, 1.0 s',
    steps: 240,
    expected: { y: 10 - 0.5 * G * 1, vy: -G },
  },
  incline: {
    what: 'cube 0.2 m on a 30° plane, μ=0.3 on both surfaces, released at rest, 1.0 s',
    angle: Math.PI / 6,
    mu: 0.3,
    steps: 240,
    // a = g (sin θ − μ cos θ); s = a t² / 2
    expected: { distance: 0.5 * G * (Math.sin(Math.PI / 6) - 0.3 * Math.cos(Math.PI / 6)) },
  },
  bounce: {
    what: 'sphere r=0.1 m, lowest point 1.0 m above the ground, restitution 0.5 effective, apex of the first rebound',
    restitution: 0.5,
    steps: 480,
    expected: { apex: 0.25 },
  },
  stack: {
    what: '10 cubes of 0.2 m stacked with no gap, μ=0.5, 5 s; the top cube must stay',
    count: 10,
    size: 0.2,
    steps: 1200,
    expected: { drift: 0, drop: 0 },
  },
  pendulum: {
    what: 'point-like bob (sphere r=0.02 m) on a 1.0 m spherical joint, released at 10°, period over 10 s',
    length: 1,
    amplitude: (10 * Math.PI) / 180,
    steps: 2400,
    // large-amplitude series: T = 2π√(L/g) (1 + θ²/16 + 11θ⁴/3072); bob inertia adds √(1 + 0.4 r²/L²)
    expected: {
      period:
        2 *
        Math.PI *
        Math.sqrt(1 / G) *
        (1 + (10 * Math.PI) ** 2 / 180 ** 2 / 16 + (11 * ((10 * Math.PI) / 180) ** 4) / 3072) *
        Math.sqrt(1 + 0.4 * 0.02 ** 2),
    },
  },
  ccd: {
    what: 'sphere r=0.05 m at 100 and 1000 m/s toward a 5 mm static wall, 0.1 s; with and without CCD',
    speeds: [100, 1000],
    wall: 0.005,
    steps: 24,
    expected: { stopsBeforeWall: true },
  },
  determinism: {
    what: 'pile of 60 cubes (seeded offsets) run twice in fresh worlds, and once with snapshot/restore at step 300; 600 steps',
    count: 60,
    steps: 600,
    split: 300,
  },
  pile: {
    what: 'performance: 1000 cubes 0.1 m dropped into a 2×2 m box, mean ms per 1/240 s step over 480 steps',
    count: 1000,
    steps: 480,
  },
};

/** deterministic offsets for the determinism and pile scenes (mulberry32) */
export function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pileLayout(count, size, seed = 7) {
  const r = rand(seed);
  const perLayer = 64;
  const out = [];
  for (let i = 0; i < count; i++) {
    const layer = Math.floor(i / perLayer);
    const k = i % perLayer;
    const x = ((k % 8) - 3.5) * size * 2.2 + (r() - 0.5) * size * 0.3;
    const z = (Math.floor(k / 8) - 3.5) * size * 2.2 + (r() - 0.5) * size * 0.3;
    const y = 0.5 + layer * size * 1.6;
    const yaw = r() * Math.PI;
    out.push({ p: [x, y, z], q: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] });
  }
  return out;
}
