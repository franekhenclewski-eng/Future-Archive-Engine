// Stage III Part I (global stage 4) technology audit: run the benchmark scenes on the JavaScript/WASM candidates.
//
//   mkdir -p <dir> && cd <dir> && npm init -y && npm install --ignore-scripts \
//     @dimforge/rapier3d-compat@0.21.0 @dimforge/rapier3d-deterministic-compat@0.21.0 jolt-physics@1.1.2 cannon-es@0.20.0
//   node scripts/physics-audit/run-js.mjs <dir> [engine ...] > audit-js.json
//
// The candidates are not repository dependencies: they are installed in a scratch directory and loaded from there.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { SCENES, DT, G, pileLayout, eulerFall } from './scenes.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: run-js.mjs <install dir> [engine ...]');
const want = process.argv.slice(3);
const req = createRequire(`${dir}/package.json`);
const load = async (name) => import(pathToFileURL(req.resolve(name)).href);
const version = (name) => JSON.parse(readFileSync(`${dir}/node_modules/${name}/package.json`, 'utf8')).version;

const quatZ = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

/* ---------------- adapters ---------------- */

async function rapier(pkg) {
  const R = (await load(pkg)).default;
  await R.init();
  const make = () => {
    const w = new R.World({ x: 0, y: -G, z: 0 });
    w.timestep = DT;
    return wrap(w);
  };
  const wrap = (w) => {
    const bodies = [];
    const add = (desc, o) => {
      const bd = (o.dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed())
        .setTranslation(...o.pos)
        .setRotation({ x: o.q?.[0] ?? 0, y: o.q?.[1] ?? 0, z: o.q?.[2] ?? 0, w: o.q?.[3] ?? 1 })
        .setCcdEnabled(!!o.ccd);
      const b = w.createRigidBody(bd);
      desc
        .setFriction(o.friction ?? 0.5)
        .setRestitution(o.restitution ?? 0)
        .setDensity(o.density ?? 1000);
      w.createCollider(desc, b);
      if (o.vel) b.setLinvel({ x: o.vel[0], y: o.vel[1], z: o.vel[2] }, true);
      bodies.push(b);
      return b;
    };
    return {
      combine: 'average',
      box: (o) => add(R.ColliderDesc.cuboid(...o.half), o),
      sphere: (o) => add(R.ColliderDesc.ball(o.r), o),
      spherical(a, b, anchor) {
        const pa = a.translation();
        const pb = b.translation();
        const j = R.JointData.spherical(
          { x: anchor[0] - pa.x, y: anchor[1] - pa.y, z: anchor[2] - pa.z },
          { x: anchor[0] - pb.x, y: anchor[1] - pb.y, z: anchor[2] - pb.z },
        );
        w.createImpulseJoint(j, a, b, true);
      },
      step: () => w.step(),
      pos: (b) => {
        const t = b.translation();
        return [t.x, t.y, t.z];
      },
      rot: (b) => {
        const r = b.rotation();
        return [r.x, r.y, r.z, r.w];
      },
      vel: (b) => {
        const v = b.linvel();
        return [v.x, v.y, v.z];
      },
      bodies,
      snapshot: () => w.takeSnapshot(),
      restore(snap) {
        const w2 = R.World.restoreSnapshot(snap);
        const wr = wrap(w2);
        // bodies come back with the same handles, in creation order
        for (const b of bodies) wr.bodies.push(w2.getRigidBody(b.handle));
        return wr;
      },
      free: () => w.free(),
    };
  };
  return { name: pkg, version: version(pkg), licence: 'Apache-2.0', make };
}

async function jolt() {
  const J = await (await load('jolt-physics')).default();
  const make = () => {
    const settings = new J.JoltSettings();
    const pairs = new J.ObjectLayerPairFilterTable(2);
    pairs.EnableCollision(0, 1);
    pairs.EnableCollision(1, 1);
    const bp = new J.BroadPhaseLayerInterfaceTable(2, 2);
    bp.MapObjectToBroadPhaseLayer(0, new J.BroadPhaseLayer(0));
    bp.MapObjectToBroadPhaseLayer(1, new J.BroadPhaseLayer(1));
    settings.mObjectLayerPairFilter = pairs;
    settings.mBroadPhaseLayerInterface = bp;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(
      settings.mBroadPhaseLayerInterface,
      2,
      settings.mObjectLayerPairFilter,
      2,
    );
    settings.mMaxWorkerThreads = 0;
    const ji = new J.JoltInterface(settings);
    J.destroy(settings);
    const sys = ji.GetPhysicsSystem();
    sys.SetGravity(new J.Vec3(0, -G, 0));
    const bi = sys.GetBodyInterface();
    const bodies = [];
    const add = (shape, o) => {
      const q = o.q ?? [0, 0, 0, 1];
      const cs = new J.BodyCreationSettings(
        shape,
        new J.RVec3(...o.pos),
        new J.Quat(...q),
        o.dynamic ? J.EMotionType_Dynamic : J.EMotionType_Static,
        o.dynamic ? 1 : 0,
      );
      cs.mFriction = o.friction ?? 0.5;
      cs.mRestitution = o.restitution ?? 0;
      cs.mLinearDamping = 0;
      cs.mAngularDamping = 0;
      if (o.ccd) cs.mMotionQuality = J.EMotionQuality_LinearCast;
      const b = bi.CreateBody(cs);
      J.destroy(cs);
      bi.AddBody(b.GetID(), o.dynamic ? J.EActivation_Activate : J.EActivation_DontActivate);
      if (o.vel) bi.SetLinearVelocity(b.GetID(), new J.Vec3(...o.vel));
      bodies.push(b);
      return b;
    };
    return {
      combine: 'friction geometric mean, restitution max',
      box: (o) => add(new J.BoxShape(new J.Vec3(...o.half), Math.min(0.05, ...o.half.map((h) => h * 0.2)), null), o),
      sphere: (o) => add(new J.SphereShape(o.r, null), o),
      spherical(a, b, anchor) {
        const s = new J.PointConstraintSettings();
        s.mSpace = J.EConstraintSpace_WorldSpace;
        s.mPoint1 = new J.RVec3(...anchor);
        s.mPoint2 = new J.RVec3(...anchor);
        sys.AddConstraint(s.Create(a, b));
      },
      step: () => ji.Step(DT, 1),
      pos: (b) => {
        const p = b.GetPosition();
        return [p.GetX(), p.GetY(), p.GetZ()];
      },
      rot: (b) => {
        const r = b.GetRotation();
        return [r.GetX(), r.GetY(), r.GetZ(), r.GetW()];
      },
      vel: (b) => {
        const v = b.GetLinearVelocity();
        return [v.GetX(), v.GetY(), v.GetZ()];
      },
      bodies,
      snapshot() {
        if (!J.StateRecorderImpl) return undefined;
        const rec = new J.StateRecorderImpl();
        sys.SaveState(rec, J.EStateRecoveryState_All ?? 0xff, null);
        return rec;
      },
      restore(rec) {
        rec.Rewind();
        const ok = sys.RestoreState(rec, null);
        if (!ok) throw new Error('RestoreState failed');
        return this;
      },
      free: () => J.destroy(ji),
    };
  };
  return { name: 'jolt-physics', version: version('jolt-physics'), licence: 'MIT', make };
}

async function cannon() {
  const C = await load('cannon-es');
  const make = () => {
    const w = new C.World({ gravity: new C.Vec3(0, -G, 0) });
    w.defaultContactMaterial.contactEquationStiffness = 1e8;
    const bodies = [];
    const add = (shape, o) => {
      const vol = shape.volume();
      const b = new C.Body({ mass: o.dynamic ? (o.density ?? 1000) * vol : 0, shape });
      b.position.set(...o.pos);
      if (o.q) b.quaternion.set(...o.q);
      b.linearDamping = 0;
      b.angularDamping = 0;
      if (o.vel) b.velocity.set(...o.vel);
      // cannon-es combines per-pair through ContactMaterial; the scenes use one value for both surfaces
      w.defaultContactMaterial.friction = o.friction ?? 0.5;
      w.defaultContactMaterial.restitution = o.restitution ?? 0;
      w.addBody(b);
      bodies.push(b);
      return b;
    };
    return {
      combine: 'one default contact material',
      box: (o) => add(new C.Box(new C.Vec3(...o.half)), o),
      sphere: (o) => add(new C.Sphere(o.r), o),
      spherical(a, b, anchor) {
        const pa = a.position;
        const pb = b.position;
        w.addConstraint(
          new C.PointToPointConstraint(
            a,
            new C.Vec3(anchor[0] - pa.x, anchor[1] - pa.y, anchor[2] - pa.z),
            b,
            new C.Vec3(anchor[0] - pb.x, anchor[1] - pb.y, anchor[2] - pb.z),
          ),
        );
      },
      step: () => w.step(DT),
      pos: (b) => [b.position.x, b.position.y, b.position.z],
      rot: (b) => [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
      vel: (b) => [b.velocity.x, b.velocity.y, b.velocity.z],
      bodies,
      snapshot: () => undefined,
      free: () => {},
    };
  };
  return { name: 'cannon-es', version: version('cannon-es'), licence: 'MIT', make };
}

/* ---------------- scenes ---------------- */

const ground = (w, o = {}) => w.box({ half: [20, 0.5, 20], pos: [0, -0.5, 0], dynamic: false, ...o });

function run(w, n, each) {
  for (let i = 0; i < n; i++) {
    w.step();
    each?.(i);
  }
}

function stateHash(w) {
  const f = new Float64Array(w.bodies.length * 7);
  w.bodies.forEach((b, i) => {
    f.set(w.pos(b), i * 7);
    f.set(w.rot(b), i * 7 + 3);
  });
  return createHash('sha256').update(Buffer.from(f.buffer)).digest('hex').slice(0, 16);
}

const scenes = {
  freefall(E) {
    const w = E.make();
    const s = w.sphere({ r: 0.1, pos: [0, 10, 0], dynamic: true });
    run(w, SCENES.freefall.steps);
    const [, y] = w.pos(s);
    const vy = w.vel(s)[1];
    w.free();
    return {
      y,
      vy,
      errorVsAnalytic: y - SCENES.freefall.expected.y,
      errorVsSemiImplicitEuler: y - eulerFall(10, SCENES.freefall.steps),
    };
  },
  incline(E) {
    const { angle, mu, steps } = SCENES.incline;
    const w = E.make();
    const q = quatZ(angle);
    // plane: a thick box rotated about z so its top face rises toward −x; down-slope direction is +x, −y
    w.box({ half: [10, 0.5, 2], pos: [0, -0.5, 0], q, dynamic: false, friction: mu });
    const n = [-Math.sin(angle), Math.cos(angle), 0];
    const h = 0.1 + 0.0005;
    const start = [n[0] * h, n[1] * h, 0];
    const b = w.box({ half: [0.1, 0.1, 0.1], pos: start, q, dynamic: true, friction: mu });
    run(w, steps);
    const p = w.pos(b);
    const d = Math.hypot(p[0] - start[0], p[1] - start[1], p[2] - start[2]);
    w.free();
    return { distance: d, expected: SCENES.incline.expected.distance, relError: d / SCENES.incline.expected.distance - 1 };
  },
  bounce(E) {
    const e = SCENES.bounce.restitution;
    const w = E.make();
    ground(w, { restitution: e });
    const s = w.sphere({ r: 0.1, pos: [0, 1.1, 0], dynamic: true, restitution: e });
    let touched = false;
    let apex = -Infinity;
    let prevVy = 0;
    run(w, SCENES.bounce.steps, () => {
      const vy = w.vel(s)[1];
      if (!touched && prevVy < 0 && vy > 0) touched = true;
      if (touched) apex = Math.max(apex, w.pos(s)[1] - 0.1);
      prevVy = vy;
    });
    w.free();
    return { apex, expected: SCENES.bounce.expected.apex, relError: apex / SCENES.bounce.expected.apex - 1 };
  },
  stack(E) {
    const { count, size, steps } = SCENES.stack;
    const w = E.make();
    ground(w, { friction: 0.5 });
    const boxes = [];
    for (let i = 0; i < count; i++)
      boxes.push(w.box({ half: [size / 2, size / 2, size / 2], pos: [0, size / 2 + i * size, 0], dynamic: true, friction: 0.5 }));
    const top0 = w.pos(boxes[count - 1]);
    run(w, steps);
    const top = w.pos(boxes[count - 1]);
    let drift = 0;
    for (const b of boxes) drift = Math.max(drift, Math.hypot(w.pos(b)[0], w.pos(b)[2]));
    w.free();
    return { maxHorizontalDrift: drift, topDrop: top0[1] - top[1], stands: top0[1] - top[1] < 0.01 && drift < 0.01 };
  },
  pendulum(E) {
    const { length, amplitude, steps } = SCENES.pendulum;
    const w = E.make();
    const anchor = [0, 2, 0];
    const a = w.sphere({ r: 0.01, pos: anchor, dynamic: false });
    const bob = w.sphere({
      r: 0.02,
      pos: [length * Math.sin(amplitude), 2 - length * Math.cos(amplitude), 0],
      dynamic: true,
      density: 1000,
    });
    w.spherical(a, bob, anchor);
    const crossings = [];
    let prevX = w.pos(bob)[0];
    let maxLen = 0;
    run(w, steps, (i) => {
      const p = w.pos(bob);
      maxLen = Math.max(maxLen, Math.abs(Math.hypot(p[0], p[1] - 2, p[2]) - length));
      if (prevX > 0 && p[0] <= 0) crossings.push((i + 1 - p[0] / (p[0] - prevX)) * DT);
      prevX = p[0];
    });
    const p = w.pos(bob);
    const v = w.vel(bob);
    const energy0 = G * (2 - length * Math.cos(amplitude));
    const energy = G * p[1] + 0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
    w.free();
    const period = crossings.length > 1 ? (crossings.at(-1) - crossings[0]) / (crossings.length - 1) : NaN;
    return {
      period,
      expected: SCENES.pendulum.expected.period,
      relError: period / SCENES.pendulum.expected.period - 1,
      maxJointStretch: maxLen,
      energyDriftPerKg: energy - energy0,
    };
  },
  ccd(E) {
    const out = {};
    for (const speed of SCENES.ccd.speeds)
      for (const ccd of [false, true]) {
        const w = E.make();
        const half = SCENES.ccd.wall / 2;
        w.box({ half: [half, 2, 2], pos: [0, 0, 0], dynamic: false });
        const s = w.sphere({ r: 0.05, pos: [-2, 0, 0], dynamic: true, ccd, vel: [speed, 0, 0] });
        let maxX = -Infinity;
        // gravity stays on: the fall in 0.1 s is 5 cm and cannot miss a 4 m wall
        run(w, SCENES.ccd.steps, () => (maxX = Math.max(maxX, w.pos(s)[0])));
        out[`${speed}ms-${ccd ? 'ccd' : 'discrete'}`] = { maxX, tunnelled: maxX > half };
        w.free();
      }
    return out;
  },
  determinism(E) {
    const { count, steps, split } = SCENES.determinism;
    const build = () => {
      const w = E.make();
      ground(w);
      for (const { p, q } of pileLayout(count, 0.1, 11)) w.box({ half: [0.05, 0.05, 0.05], pos: p, q, dynamic: true });
      return w;
    };
    const a = build();
    run(a, steps);
    const ha = stateHash(a);
    a.free();
    const b = build();
    run(b, steps);
    const hb = stateHash(b);
    b.free();
    let hc = 'not available';
    const c = build();
    run(c, split);
    const snap = c.snapshot();
    if (snap !== undefined) {
      run(c, 37); // diverge, then go back
      const r = c.restore(snap);
      run(r, steps - split);
      hc = stateHash(r);
      if (r !== c) r.free();
    }
    c.free();
    return { fresh1: ha, fresh2: hb, repeatable: ha === hb, snapshotRestore: hc, restoreMatches: hc === ha };
  },
  pile(E) {
    const { count, steps } = SCENES.pile;
    const w = E.make();
    ground(w);
    for (const [x, z, hx, hz] of [
      [1.05, 0, 0.05, 1.1],
      [-1.05, 0, 0.05, 1.1],
      [0, 1.05, 1.1, 0.05],
      [0, -1.05, 1.1, 0.05],
    ])
      w.box({ half: [hx, 1, hz], pos: [x, 1, z], dynamic: false });
    for (const { p, q } of pileLayout(count, 0.05 * 2 * 0.62)) w.box({ half: [0.05, 0.05, 0.05], pos: p, q, dynamic: true });
    const t0 = performance.now();
    run(w, steps);
    const ms = (performance.now() - t0) / steps;
    let escaped = 0;
    for (const b of w.bodies.slice(5)) {
      const [x, y, z] = w.pos(b);
      if (Math.abs(x) > 1.05 || Math.abs(z) > 1.05 || y < -0.01) escaped++;
    }
    w.free();
    return { msPerStep: ms, realtimeFactor: (DT * 1000) / ms, escaped };
  },
};

const engines = {
  rapier: () => rapier('@dimforge/rapier3d-compat'),
  'rapier-deterministic': () => rapier('@dimforge/rapier3d-deterministic-compat'),
  jolt,
  cannon,
};

const result = { node: process.version, dt: DT, engines: {} };
for (const id of want.length ? want : Object.keys(engines)) {
  const E = await engines[id]();
  const r = { name: E.name, version: E.version, licence: E.licence, scenes: {} };
  for (const [name, fn] of Object.entries(scenes)) {
    const t0 = performance.now();
    try {
      r.scenes[name] = fn(E);
    } catch (e) {
      r.scenes[name] = { error: String(e?.message ?? e) };
    }
    r.scenes[name].wallMs = Math.round(performance.now() - t0);
    process.stderr.write(`${id} ${name} ${r.scenes[name].wallMs} ms\n`);
  }
  result.engines[id] = r;
}
console.log(JSON.stringify(result, null, 2));
