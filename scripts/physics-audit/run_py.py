"""Stage III Part I (global stage 4) technology audit: the benchmark scenes of scenes.mjs on PyBullet and MuJoCo.

    python3 -m venv <venv> && <venv>/bin/pip install pybullet mujoco
    <venv>/bin/python -I scripts/physics-audit/run_py.py [pybullet|mujoco ...] > audit-py.json

The candidates are not repository dependencies; they live in a scratch virtual environment.
"""

import hashlib
import json
import math
import struct
import sys
import time
from importlib import metadata

G = 9.81
DT = 1 / 240


def rand(seed):
    a = seed & 0xFFFFFFFF

    def nxt():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = a
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    return nxt


def pile_layout(count, size, seed=7):
    r = rand(seed)
    out = []
    for i in range(count):
        layer, k = divmod(i, 64)
        x = ((k % 8) - 3.5) * size * 2.2 + (r() - 0.5) * size * 0.3
        z = ((k // 8) - 3.5) * size * 2.2 + (r() - 0.5) * size * 0.3
        y = 0.5 + layer * size * 1.6
        yaw = r() * math.pi
        out.append(((x, y, z), (0, math.sin(yaw / 2), 0, math.cos(yaw / 2))))
    return out


def digest(values):
    return hashlib.sha256(struct.pack(f"<{len(values)}d", *values)).hexdigest()[:16]


INCLINE = 0.5 * G * (math.sin(math.pi / 6) - 0.3 * math.cos(math.pi / 6))
THETA = 10 * math.pi / 180
PERIOD = 2 * math.pi * math.sqrt(1 / G) * (1 + THETA**2 / 16 + 11 * THETA**4 / 3072) * math.sqrt(1 + 0.4 * 0.02**2)


# ---------------------------------------------------------------- PyBullet (Y up is mapped to Bullet's Z up)
def bullet_engine():
    import pybullet as p

    class W:
        combine = "friction and restitution multiply: each surface gets sqrt(value)"

        def __init__(self):
            self.c = p.connect(p.DIRECT)
            p.setGravity(0, 0, -G, physicsClientId=self.c)
            p.setTimeStep(DT, physicsClientId=self.c)
            self.bodies = []

        # FAE scenes are Y-up; Bullet is Z-up: (x, y, z) -> (x, -z, y)
        @staticmethod
        def to(v):
            return (v[0], -v[2], v[1])

        @staticmethod
        def back(v):
            return (v[0], v[2], -v[1])

        @staticmethod
        def qto(q):
            # rotation by +90° about x maps Y-up into Z-up
            s = math.sqrt(0.5)
            a = (s, 0, 0, s)
            x1, y1, z1, w1 = a
            x2, y2, z2, w2 = q
            return (
                w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
                w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
            )

        def add(self, shape, volume, o):
            mass = o.get("density", 1000) * volume if o.get("dynamic") else 0
            q = self.qto(o.get("q", (0, 0, 0, 1)))
            # maximal coordinates (btRigidBody) like the other candidates; multibody bases clamp speed at 100 m/s and skip CCD
            b = p.createMultiBody(mass, shape, -1, self.to(o["pos"]), q, useMaximalCoordinates=True, physicsClientId=self.c)
            p.changeDynamics(
                b,
                -1,
                lateralFriction=math.sqrt(o.get("friction", 0.5)),
                restitution=math.sqrt(o.get("restitution", 0)),
                linearDamping=0,
                angularDamping=0,
                physicsClientId=self.c,
            )
            if o.get("ccd"):
                p.changeDynamics(b, -1, ccdSweptSphereRadius=o.get("r", 0.05) * 0.9, physicsClientId=self.c)
            if "vel" in o:
                p.resetBaseVelocity(b, self.to(o["vel"]), physicsClientId=self.c)
            self.bodies.append(b)
            return b

        def box(self, o):
            h = o["half"]
            # half extents in Bullet axes: (x, z, y)
            s = p.createCollisionShape(p.GEOM_BOX, halfExtents=(h[0], h[1], h[2]), physicsClientId=self.c)
            return self.add(s, 8 * h[0] * h[1] * h[2], o)

        def sphere(self, o):
            s = p.createCollisionShape(p.GEOM_SPHERE, radius=o["r"], physicsClientId=self.c)
            return self.add(s, 4 / 3 * math.pi * o["r"] ** 3, {**o, "r": o["r"]})

        def spherical(self, a, b, anchor):
            pa = self.pos(a)
            pb = self.pos(b)
            ra = self.to([anchor[i] - pa[i] for i in range(3)])
            rb = self.to([anchor[i] - pb[i] for i in range(3)])
            # frame positions are in each body's local frame; both bodies start unrotated (in FAE axes)
            qa = p.getBasePositionAndOrientation(a, physicsClientId=self.c)[1]
            inv = p.invertTransform((0, 0, 0), qa)
            la = p.multiplyTransforms(inv[0], inv[1], ra, (0, 0, 0, 1))[0]
            qb = p.getBasePositionAndOrientation(b, physicsClientId=self.c)[1]
            inv = p.invertTransform((0, 0, 0), qb)
            lb = p.multiplyTransforms(inv[0], inv[1], rb, (0, 0, 0, 1))[0]
            p.createConstraint(a, -1, b, -1, p.JOINT_POINT2POINT, (0, 0, 0), la, lb, physicsClientId=self.c)

        def step(self):
            p.stepSimulation(physicsClientId=self.c)

        def pos(self, b):
            return self.back(p.getBasePositionAndOrientation(b, physicsClientId=self.c)[0])

        def rot(self, b):
            return p.getBasePositionAndOrientation(b, physicsClientId=self.c)[1]

        def vel(self, b):
            return self.back(p.getBaseVelocity(b, physicsClientId=self.c)[0])

        def snapshot(self):
            return p.saveState(physicsClientId=self.c)

        def restore(self, s):
            p.restoreState(stateId=s, physicsClientId=self.c)
            return self

        def free(self):
            p.disconnect(physicsClientId=self.c)

    return {"name": "pybullet", "version": metadata.version("pybullet"), "licence": "zlib", "make": W}


def run(w, n, each=None):
    for i in range(n):
        w.step()
        if each:
            each(i)


def state_hash(w):
    vals = []
    for b in w.bodies:
        vals += list(w.pos(b)) + list(w.rot(b))
    return digest(vals)


def quat_z(a):
    return (0, 0, math.sin(a / 2), math.cos(a / 2))


def scenes_generic(E):
    out = {}
    mk = E["make"]

    def ground(w, **o):
        return w.box({"half": (20, 0.5, 20), "pos": (0, -0.5, 0), "dynamic": False, **o})

    w = mk()
    s = w.sphere({"r": 0.1, "pos": (0, 10, 0), "dynamic": True})
    run(w, 240)
    y = w.pos(s)[1]
    out["freefall"] = {"y": y, "vy": w.vel(s)[1], "errorVsAnalytic": y - (10 - 0.5 * G), "errorVsSemiImplicitEuler": y - (10 - G * DT * DT * 240 * 241 / 2)}
    w.free()

    a = math.pi / 6
    w = mk()
    w.box({"half": (10, 0.5, 2), "pos": (0, -0.5, 0), "q": quat_z(a), "dynamic": False, "friction": 0.3})
    h = 0.1005
    start = (-math.sin(a) * h, math.cos(a) * h, 0)
    b = w.box({"half": (0.1, 0.1, 0.1), "pos": start, "q": quat_z(a), "dynamic": True, "friction": 0.3})
    run(w, 240)
    pnow = w.pos(b)
    d = math.dist(pnow, start)
    out["incline"] = {"distance": d, "expected": INCLINE, "relError": d / INCLINE - 1}
    w.free()

    w = mk()
    ground(w, restitution=0.5)
    s = w.sphere({"r": 0.1, "pos": (0, 1.1, 0), "dynamic": True, "restitution": 0.5})
    st = {"touched": False, "apex": -1e9, "prev": 0}

    def each_bounce(_):
        vy = w.vel(s)[1]
        if not st["touched"] and st["prev"] < 0 and vy > 0:
            st["touched"] = True
        if st["touched"]:
            st["apex"] = max(st["apex"], w.pos(s)[1] - 0.1)
        st["prev"] = vy

    run(w, 480, each_bounce)
    out["bounce"] = {"apex": st["apex"], "expected": 0.25, "relError": st["apex"] / 0.25 - 1}
    w.free()

    w = mk()
    ground(w, friction=0.5)
    boxes = [w.box({"half": (0.1, 0.1, 0.1), "pos": (0, 0.1 + i * 0.2, 0), "dynamic": True, "friction": 0.5}) for i in range(10)]
    top0 = w.pos(boxes[-1])[1]
    run(w, 1200)
    drift = max(math.hypot(w.pos(b)[0], w.pos(b)[2]) for b in boxes)
    drop = top0 - w.pos(boxes[-1])[1]
    out["stack"] = {"maxHorizontalDrift": drift, "topDrop": drop, "stands": drop < 0.01 and drift < 0.01}
    w.free()

    w = mk()
    anchor = (0, 2, 0)
    a0 = w.sphere({"r": 0.01, "pos": anchor, "dynamic": False})
    bob = w.sphere({"r": 0.02, "pos": (math.sin(THETA), 2 - math.cos(THETA), 0), "dynamic": True})
    w.spherical(a0, bob, anchor)
    cr = []
    st = {"prev": w.pos(bob)[0], "maxLen": 0}

    def each_pend(i):
        pp = w.pos(bob)
        st["maxLen"] = max(st["maxLen"], abs(math.hypot(pp[0], pp[1] - 2, pp[2]) - 1))
        if st["prev"] > 0 and pp[0] <= 0:
            cr.append((i + 1 - pp[0] / (pp[0] - st["prev"])) * DT)
        st["prev"] = pp[0]

    run(w, 2400, each_pend)
    period = (cr[-1] - cr[0]) / (len(cr) - 1) if len(cr) > 1 else float("nan")
    pp = w.pos(bob)
    v = w.vel(bob)
    e0 = G * (2 - math.cos(THETA))
    out["pendulum"] = {"period": period, "expected": PERIOD, "relError": period / PERIOD - 1, "maxJointStretch": st["maxLen"], "energyDriftPerKg": G * pp[1] + 0.5 * sum(c * c for c in v) - e0}
    w.free()

    out["ccd"] = {}
    for speed in (100, 1000):
        for ccd in (False, True):
            w = mk()
            w.box({"half": (0.0025, 2, 2), "pos": (0, 0, 0), "dynamic": False})
            s = w.sphere({"r": 0.05, "pos": (-2, 0, 0), "dynamic": True, "ccd": ccd, "vel": (speed, 0, 0)})
            st = {"maxX": -1e9}

            def each_ccd(_):
                st["maxX"] = max(st["maxX"], w.pos(s)[0])

            run(w, 24, each_ccd)
            out["ccd"][f"{speed}ms-{'ccd' if ccd else 'discrete'}"] = {"maxX": st["maxX"], "tunnelled": st["maxX"] > 0.0025}
            w.free()

    def build():
        w = mk()
        ground(w)
        for p_, q_ in pile_layout(60, 0.1, 11):
            w.box({"half": (0.05, 0.05, 0.05), "pos": p_, "q": q_, "dynamic": True})
        return w

    w = build()
    run(w, 600)
    h1 = state_hash(w)
    w.free()
    w = build()
    run(w, 600)
    h2 = state_hash(w)
    w.free()
    w = build()
    run(w, 300)
    snap = w.snapshot()
    run(w, 37)
    w = w.restore(snap)
    run(w, 300)
    h3 = state_hash(w)
    w.free()
    out["determinism"] = {"fresh1": h1, "fresh2": h2, "repeatable": h1 == h2, "snapshotRestore": h3, "restoreMatches": h3 == h1}

    w = mk()
    ground(w)
    for x, z, hx, hz in ((1.05, 0, 0.05, 1.1), (-1.05, 0, 0.05, 1.1), (0, 1.05, 1.1, 0.05), (0, -1.05, 1.1, 0.05)):
        w.box({"half": (hx, 1, hz), "pos": (x, 1, z), "dynamic": False})
    for p_, q_ in pile_layout(1000, 0.05 * 2 * 0.62):
        w.box({"half": (0.05, 0.05, 0.05), "pos": p_, "q": q_, "dynamic": True})
    t0 = time.perf_counter()
    run(w, 480)
    ms = (time.perf_counter() - t0) * 1000 / 480
    esc = 0
    for b in w.bodies[5:]:
        x, y, z = w.pos(b)
        if abs(x) > 1.05 or abs(z) > 1.05 or y < -0.01:
            esc += 1
    out["pile"] = {"msPerStep": ms, "realtimeFactor": DT * 1000 / ms, "escaped": esc}
    w.free()
    return out


# ---------------------------------------------------------------- MuJoCo (Z up natively; scenes are written in MJCF directly)
def mujoco_scenes():
    import mujoco as mj

    def model(body_xml, extra="", option=""):
        xml = f"""<mujoco><option timestep="{DT}" gravity="0 0 {-G}" {option}/>
<default><geom density="1000"/></default>{extra}
<worldbody>{body_xml}</worldbody></mujoco>"""
        m = mj.MjModel.from_xml_string(xml)
        d = mj.MjData(m)
        made.append(d)
        return m, d

    made = []
    out = {}
    m, d = model('<body pos="0 0 10"><freejoint/><geom type="sphere" size="0.1"/></body>')
    for _ in range(240):
        mj.mj_step(m, d)
    z = d.qpos[2]
    out["freefall"] = {"y": z, "vy": d.qvel[2], "errorVsAnalytic": z - (10 - 0.5 * G), "errorVsSemiImplicitEuler": z - (10 - G * DT * DT * 240 * 241 / 2)}

    a = math.pi / 6
    # plane rising toward -x in FAE axes = rotation about MuJoCo's -y (FAE z -> MuJoCo -y)
    h = 0.1005
    sx, sz = -math.sin(a) * h, math.cos(a) * h
    deg = math.degrees(a)
    m, d = model(
        f'<geom type="box" size="10 2 0.5" pos="{0.5 * math.sin(a)} 0 {-0.5 * math.cos(a)}" euler="0 {-deg} 0" friction="0.3"/>'
        f'<body pos="{sx} 0 {sz}" euler="0 {-deg} 0"><freejoint/><geom type="box" size="0.1 0.1 0.1" friction="0.3"/></body>'
    )
    for _ in range(240):
        mj.mj_step(m, d)
    dd = math.dist(d.qpos[:3], (sx, 0, sz))
    out["incline"] = {"distance": dd, "expected": INCLINE, "relError": dd / INCLINE - 1, "note": "MuJoCo's ground box is placed so its top face passes through the origin"}

    out["bounce"] = {"note": "MuJoCo has no restitution coefficient: bounce comes from the contact's solref (stiffness, damping) and is not a direct 0.5 setting; not measured"}

    boxes = "".join(f'<body pos="0 0 {0.1 + i * 0.2}"><freejoint/><geom type="box" size="0.1 0.1 0.1" friction="0.5"/></body>' for i in range(10))
    m, d = model('<geom type="plane" size="20 20 0.1" friction="0.5"/>' + boxes)
    top0 = d.qpos[7 * 9 + 2] if False else 1.9
    for _ in range(1200):
        mj.mj_step(m, d)
    drift = max(math.hypot(d.qpos[7 * i], d.qpos[7 * i + 1]) for i in range(10))
    drop = top0 - d.qpos[7 * 9 + 2]
    out["stack"] = {"maxHorizontalDrift": drift, "topDrop": drop, "stands": drop < 0.01 and drift < 0.01, "note": "default soft contacts (solref 0.02 1)"}

    x0, z0 = math.sin(THETA), -math.cos(THETA)
    m, d = model(f'<body pos="0 0 2"><joint type="ball"/><geom type="sphere" size="0.02" pos="{x0} 0 {z0}"/></body>')
    cr = []
    prev = x0
    for i in range(2400):
        mj.mj_step(m, d)
        x = d.geom_xpos[0][0]
        if prev > 0 and x <= 0:
            cr.append((i + 1 - x / (x - prev)) * DT)
        prev = x
    period = (cr[-1] - cr[0]) / (len(cr) - 1)
    mj.mj_energyPos(m, d)
    mj.mj_energyVel(m, d)
    out["pendulum"] = {"period": period, "expected": PERIOD, "relError": period / PERIOD - 1, "maxJointStretch": 0.0, "note": "reduced coordinates: the joint cannot stretch"}

    out["ccd"] = {}
    for speed in (100, 1000):
        m, d = model(f'<geom type="box" size="0.0025 2 2"/><body pos="-2 0 0"><freejoint/><geom type="sphere" size="0.05"/></body>')
        d.qvel[0] = speed
        mx = -1e9
        for _ in range(24):
            mj.mj_step(m, d)
            mx = max(mx, d.qpos[0])
        out["ccd"][f"{speed}ms-discrete"] = {"maxX": mx, "tunnelled": mx > 0.0025}
    out["ccd"]["note"] = "MuJoCo has no continuous collision detection"

    def pile_xml(count, size, seed):
        s = ""
        for (x, y, z), (qx, qy, qz, qw) in pile_layout(count, size, seed):
            # FAE (x, y, z) -> MuJoCo (x, -z, y); yaw about FAE y = about MuJoCo z
            s += f'<body pos="{x} {-z} {y}" quat="{qw} {qx} {-qz} {qy}"><freejoint/><geom type="box" size="0.05 0.05 0.05"/></body>'
        return s

    def build():
        return model('<geom type="plane" size="20 20 0.1"/>' + pile_xml(60, 0.1, 11))

    def h(d):
        return digest(list(d.qpos))

    m, d = build()
    for _ in range(600):
        mj.mj_step(m, d)
    h1 = h(d)
    m, d = build()
    for _ in range(600):
        mj.mj_step(m, d)
    h2 = h(d)
    m, d = build()
    for _ in range(300):
        mj.mj_step(m, d)
    spec = mj.mjtState.mjSTATE_INTEGRATION
    state = [0.0] * mj.mj_stateSize(m, spec)
    import numpy as np

    state = np.zeros(mj.mj_stateSize(m, spec))
    mj.mj_getState(m, d, state, spec)
    for _ in range(37):
        mj.mj_step(m, d)
    mj.mj_setState(m, d, state, spec)
    for _ in range(300):
        mj.mj_step(m, d)
    h3 = h(d)
    out["determinism"] = {"fresh1": h1, "fresh2": h2, "repeatable": h1 == h2, "snapshotRestore": h3, "restoreMatches": h3 == h1}

    walls = "".join(
        f'<geom type="box" size="{hx} {hz} 1" pos="{x} {-z} 1"/>'
        for x, z, hx, hz in ((1.05, 0, 0.05, 1.1), (-1.05, 0, 0.05, 1.1), (0, 1.05, 1.1, 0.05), (0, -1.05, 1.1, 0.05))
    )
    m, d = model('<geom type="plane" size="20 20 0.1"/>' + walls + pile_xml(1000, 0.05 * 2 * 0.62, 7), extra='<size memory="200M"/>')
    t0 = time.perf_counter()
    for _ in range(480):
        mj.mj_step(m, d)
    ms = (time.perf_counter() - t0) * 1000 / 480
    esc = 0
    for i in range(1000):
        x, y, z = d.qpos[7 * i : 7 * i + 3]
        if abs(x) > 1.05 or abs(y) > 1.05 or z < -0.01:
            esc += 1
    out["pile"] = {"msPerStep": ms, "realtimeFactor": DT * 1000 / ms, "escaped": esc}

    # articulated: 10-link chain on ball joints (reduced coordinates)
    chain = ""
    for i in range(10):
        chain += f'<body pos="{0.1 if i else 0} 0 0"><joint type="ball"/><geom type="capsule" fromto="0 0 0 0.1 0 0" size="0.01"/>'
    chain += "</body>" * 10
    for integ in ("Euler", "implicitfast"):
        m, d = model(f'<body pos="0 0 3">{chain}</body>', option=f'integrator="{integ}"')
        t0 = time.perf_counter()
        for _ in range(1200):
            mj.mj_step(m, d)
        out[f"chain-{integ}"] = {
            "tipZ": float(d.xpos[-1][2]),
            "unstable": int(d.warning[mj.mjtWarning.mjWARN_BADQACC].number),
            "maxJointGap": 0.0,
            "wallMs": round((time.perf_counter() - t0) * 1000),
        }
    # instability warnings (MuJoCo resets the state when acceleration blows up): list per model built, in order
    out["instabilityWarnings"] = [int(d.warning[mj.mjtWarning.mjWARN_BADQACC].number) for d in made]
    return {"name": "mujoco", "version": metadata.version("mujoco"), "licence": "Apache-2.0", "scenes": out}


def main():
    want = sys.argv[1:] or ["pybullet", "mujoco"]
    res = {"python": sys.version.split()[0], "dt": DT, "engines": {}}
    for e in want:
        t0 = time.perf_counter()
        if e == "pybullet":
            E = bullet_engine()
            res["engines"][e] = {"name": E["name"], "version": E["version"], "licence": E["licence"], "scenes": scenes_generic(E)}
        elif e == "mujoco":
            res["engines"][e] = mujoco_scenes()
        res["engines"][e]["wallMs"] = round((time.perf_counter() - t0) * 1000)
        print(e, res["engines"][e]["wallMs"], "ms", file=sys.stderr)
    print(json.dumps(res, indent=2, default=lambda o: o.item() if hasattr(o, "item") else str(o)))


if __name__ == "__main__":
    main()
