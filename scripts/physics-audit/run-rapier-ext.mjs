// Stage III Part I (global stage 4) technology audit: the scenes only Rapier among the JS candidates can run (soft
// bodies, cloth, reduced-coordinate multibodies), plus solver tuning of the stack. Same install directory as
// run-js.mjs.
//
//   node scripts/physics-audit/run-rapier-ext.mjs <dir> > audit-rapier-ext.json
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DT, G } from './scenes.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: run-rapier-ext.mjs <install dir>');
const req = createRequire(`${dir}/package.json`);
const R = (await import(pathToFileURL(req.resolve('@dimforge/rapier3d-deterministic-compat')).href)).default;
await R.init();

const world = (iterations, allowedError, contactHz) => {
  const w = new R.World({ x: 0, y: -G, z: 0 });
  w.timestep = DT;
  if (iterations) w.numSolverIterations = iterations;
  if (allowedError !== undefined) w.integrationParameters.normalizedAllowedLinearError = allowedError;
  if (contactHz !== undefined) w.integrationParameters.contact_natural_frequency = contactHz;
  return w;
};
const groundOn = (w) => {
  const g = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
  w.createCollider(R.ColliderDesc.cuboid(20, 0.5, 20).setFriction(0.5), g);
};
const hash = (f) => createHash('sha256').update(Buffer.from(f.buffer, f.byteOffset, f.byteLength)).digest('hex').slice(0, 16);
const timed = (fn) => {
  const t0 = performance.now();
  const r = fn();
  return { ...r, wallMs: Math.round(performance.now() - t0) };
};

const out = { engine: '@dimforge/rapier3d-deterministic-compat', node: process.version, dt: DT, scenes: {} };

/* stack of 10 cubes against solver iterations */
out.scenes.stackIterations = {};
for (const [it, err, hz] of [[4], [8], [16], [32], [4, 0.0001], [4, undefined, 60], [4, undefined, 120], [8, undefined, 120]]) {
  const key = `${it}${err === undefined ? '' : `-allowedError${err}`}${hz === undefined ? '' : `-contactHz${hz}`}`;
  out.scenes.stackIterations[key] = timed(() => {
    const w = world(it, err, hz);
    groundOn(w);
    const boxes = [];
    for (let i = 0; i < 10; i++) {
      const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.1 + i * 0.2, 0));
      w.createCollider(R.ColliderDesc.cuboid(0.1, 0.1, 0.1).setFriction(0.5), b);
      boxes.push(b);
    }
    for (let i = 0; i < 1200; i++) w.step();
    const top = boxes[9].translation();
    const r = { topDrop: 1.9 - top.y, drift: Math.max(...boxes.map((b) => Math.hypot(b.translation().x, b.translation().z))) };
    w.free();
    return r;
  });
}

/* FEM: a bar hanging from its top face stretches by ρ g L² / (2E) under its own weight (ν = 0, uniaxial) */
function hangingBar(model, E, nu) {
  const L = 0.5;
  const rho = 1000;
  const mk = (pins) => {
    const d = R.SoftBodyDesc.cuboid({ x: 0, y: 1.5, z: 0 }, { x: 0.05, y: L / 2, z: 0.05 }, 3, 11, 3);
    const m = new R.SoftBodyMaterial();
    m.youngModulus = E;
    m.poissonRatio = nu;
    m.elasticDampingRatio = 1;
    d.setMaterial(m).setCellModel(model).setSolver(R.SoftBodySolver.Fem).setMass(rho * 0.1 * L * 0.1);
    if (pins) d.setPinnedParticles(pins);
    return d;
  };
  const w0 = world();
  const probe = w0.createSoftBody(mk());
  const n = probe.numParticles();
  // rest positions are body-local: read the world positions before the first step instead
  const rest = [...Array(n).keys()].map((i) => probe.particlePosition(i));
  w0.free();
  const top = Math.max(...rest.map((p) => p.y));
  const bottom = Math.min(...rest.map((p) => p.y));
  const pins = rest.flatMap((p, i) => (p.y > top - 1e-6 ? [i] : []));
  const lows = rest.flatMap((p, i) => (p.y < bottom + 1e-6 ? [i] : []));
  const w = world();
  const sb = w.createSoftBody(mk(pins));
  for (let i = 0; i < 240 * 4; i++) w.step();
  const stretch = lows.reduce((s, i) => s + (bottom - sb.particlePosition(i).y), 0) / lows.length;
  const expected = (rho * G * L * L) / (2 * E);
  const nan = [...sb.particlePositions()].some((v) => !Number.isFinite(v));
  w.free();
  return { particles: n, stretch, expected, relError: stretch / expected - 1, nan };
}
out.scenes.femHangingBar = {};
for (const [name, model] of [
  ['corotational', R.SoftBodyCellModel.Corotational],
  ['neoHookean', R.SoftBodyCellModel.NeoHookean],
])
  for (const E of [1e5, 1e6]) out.scenes.femHangingBar[`${name}-E${E}`] = timed(() => hangingBar(model, E, 0));

/* cloth: 1 m square, 25×25 particles, pinned at two corners, hanging 4 s */
function cloth(pinCorners, collider, softness = 60, extraIterations = 0) {
  const n = 25;
  const w = world();
  if (collider === 'sphere') {
    const s = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 1, 0));
    w.createCollider(R.ColliderDesc.ball(0.3).setFriction(0.5), s);
    groundOn(w);
  }
  const d = R.SoftBodyDesc.cloth({ x: -0.5, y: collider ? 1.45 : 2, z: -0.5 }, { x: 1 / (n - 1), y: 0, z: 0 }, { x: 0, y: 0, z: 1 / (n - 1) }, n, n)
    .setMass(0.2) // 200 g/m², a heavy shirt cotton
    .setSoftness(softness, 1)
    .setAdditionalSolverIterations(extraIterations)
    .setSelfContacts(true);
  if (pinCorners) d.setPinnedParticles([0, n - 1]);
  const sb = w.createSoftBody(d);
  const edges = sb.edges();
  const restLen = [...Array(sb.numEdges()).keys()].map((i) => sb.edgeRestLength(i));
  const seriesStrain = [];
  for (let i = 0; i < 240 * 4; i++) {
    w.step();
    if (i % 60 === 59) {
      const p = sb.particlePositions();
      let worst = 0;
      for (let e = 0; e < restLen.length; e++) {
        if (sb.isEdgeBend(e)) continue;
        const a = edges[2 * e] * 3;
        const b = edges[2 * e + 1] * 3;
        const l = Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
        worst = Math.max(worst, l / restLen[e] - 1);
      }
      seriesStrain.push(Number(worst.toFixed(4)));
    }
  }
  const p = sb.particlePositions();
  let minClear = Infinity;
  let minY = Infinity;
  let ke = 0;
  const v = sb.particleVelocities();
  for (let i = 0; i < p.length; i += 3) {
    if (collider === 'sphere') minClear = Math.min(minClear, Math.hypot(p[i], p[i + 1] - 1, p[i + 2]) - 0.3);
    minY = Math.min(minY, p[i + 1]);
    ke += 0.5 * (0.2 / (n * n)) * (v[i] ** 2 + v[i + 1] ** 2 + v[i + 2] ** 2);
  }
  const r = {
    particles: sb.numParticles(),
    edges: sb.numEdges(),
    maxStructuralStrainEverySecondQuarter: seriesStrain,
    finalKineticEnergyJ: ke,
    minY,
    hash: hash(p),
    nan: [...p].some((x) => !Number.isFinite(x)),
  };
  if (collider === 'sphere') r.minClearanceToSphere = minClear;
  w.free();
  return r;
}
out.scenes.clothHang = timed(() => cloth(true));
out.scenes.clothHangSoftness240 = timed(() => cloth(true, undefined, 240));
out.scenes.clothHangSoftness240Iter4 = timed(() => cloth(true, undefined, 240, 4));
out.scenes.clothHangRepeat = timed(() => cloth(true));
out.scenes.clothDrapeSphere = timed(() => cloth(false, 'sphere'));

/* articulated chain: 10 capsule links on spherical joints, released horizontally; reduced (multibody) vs impulse joints */
function chain(kind) {
  const w = world();
  const anchor = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 3, 0));
  let prev = anchor;
  let prevX = 0;
  const links = [];
  const L = 0.1;
  for (let i = 0; i < 10; i++) {
    const x = prevX + L;
    const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x - L / 2, 3, 0));
    w.createCollider(R.ColliderDesc.capsule(L / 2 - 0.01, 0.01).setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }).setDensity(1000), b);
    const j = R.JointData.spherical(i === 0 ? { x: 0, y: 0, z: 0 } : { x: L / 2, y: 0, z: 0 }, { x: -L / 2, y: 0, z: 0 });
    if (kind === 'multibody') w.createMultibodyJoint(j, prev, b, true);
    else w.createImpulseJoint(j, prev, b, true);
    links.push(b);
    prev = b;
    prevX = x;
  }
  let maxGap = 0;
  for (let s = 0; s < 240 * 5; s++) {
    w.step();
    for (let i = 1; i < links.length; i++) {
      const a = links[i - 1];
      const b = links[i];
      const pa = a.translation();
      const pb = b.translation();
      // link ends: rotate ±L/2 along the link's local x
      const end = (body, p, sign) => {
        const q = body.rotation();
        const v = [sign * (L / 2), 0, 0];
        // rotate v by q
        const [x, y, z] = v;
        const ix = q.w * x + q.y * z - q.z * y;
        const iy = q.w * y + q.z * x - q.x * z;
        const iz = q.w * z + q.x * y - q.y * x;
        const iw = -q.x * x - q.y * y - q.z * z;
        return [
          p.x + ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
          p.y + iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
          p.z + iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
        ];
      };
      const ea = end(a, pa, 1);
      const eb = end(b, pb, -1);
      maxGap = Math.max(maxGap, Math.hypot(ea[0] - eb[0], ea[1] - eb[1], ea[2] - eb[2]));
    }
  }
  const tip = links.at(-1).translation();
  w.free();
  return { maxJointGap: maxGap, tipY: tip.y };
}
out.scenes.chainMultibody = timed(() => chain('multibody'));
out.scenes.chainImpulse = timed(() => chain('impulse'));

/* snapshot/restore with a soft body in the world */
out.scenes.clothSnapshot = timed(() => {
  const mk = () => {
    const w = world();
    groundOn(w);
    w.createSoftBody(R.SoftBodyDesc.cloth({ x: -0.5, y: 1, z: -0.5 }, { x: 0.05, y: 0, z: 0 }, { x: 0, y: 0, z: 0.05 }, 21, 21).setMass(0.2));
    return w;
  };
  const final = (w) => {
    let h = '';
    w.forEachSoftBody((sb) => (h += hash(sb.particlePositions())));
    return h;
  };
  const a = mk();
  for (let i = 0; i < 480; i++) a.step();
  const ha = final(a);
  a.free();
  const b = mk();
  for (let i = 0; i < 240; i++) b.step();
  const snap = b.takeSnapshot();
  for (let i = 0; i < 17; i++) b.step();
  b.free();
  const c = R.World.restoreSnapshot(snap);
  for (let i = 0; i < 240; i++) c.step();
  const hc = final(c);
  c.free();
  return { straight: ha, restored: hc, matches: ha === hc };
});

console.log(JSON.stringify(out, null, 2));
