"""
Footstep-planned locomotion (iteration 2) — the PoC's walk planner, kept for the PoC scenes and tests.

Production no longer uses it: since scene contract 2.0.0 the Cycles adapter draws the shared locomotion plan
(src/engines/character/gait) with src/engines/cycles/blender/legs.py, and its upper body is locomotion.walk_upper().

The first PoC walked a fixed cycle along a straight line. Here the walk is planned as footsteps along a path with a
speed profile, so starting, accelerating, turning, slowing down and stopping come out of the same model:

  path + speed profile v(t)  ->  root distance S(t)
  step times from cadence(v) ->  footsteps (time, foot, world position, yaw), last step brings the feet together
  per foot: stance (planted, heel strike / heel-off roll) and swing (eased, arc height scaled by step length)
  pelvis: on the path + sway over the stance foot + bob from the gait phase, lowered just enough for both legs
  upper body: counter-rotation, lean into acceleration and turns, head leads the turn and is stabilised,
              asymmetric arms (one hand can carry a prop), breathing; idle before and after with weight shifts

Every number that shapes the motion is a parameter of Gait, and per-step variation is seeded, so a take is
deterministic. Metrics (foot drift, penetration, float, reach error, discontinuities) are returned for the tests.
"""
import math
import random

import bpy
from mathutils import Matrix, Quaternion, Vector

import anim_compat
import pose


class Gait:
    def __init__(self, **kw):
        self.speed = 1.25           # cruise speed m/s
        self.accel_time = 1.3       # idle -> cruise
        self.decel_time = 1.4       # cruise -> stop
        self.idle_before = 0.7
        self.idle_after = 1.6
        self.lane = 0.085           # half the distance between the feet tracks
        self.toe_out = 6.0          # degrees
        self.lead = 0.27            # foot lands this fraction of a cycle stride ahead of the pelvis
        self.double_support = 0.22  # fraction of a step both feet are down
        self.clearance = 0.055
        self.back_max = 0.4             # the trailing foot leaves the floor before the pelvis is this far ahead
        self.max_step = 0.74            # longest distance between consecutive footfalls (m)
        self.bob = 0.017
        self.sway = 0.02
        self.arm_swing = 17.0
        self.prop_arm = None        # 'L' / 'R': this arm carries something and swings little
        self.prop_pose = None       # {bone: quaternion}: a fixed arm posture for the carrying arm (reading grip)
        self.prop_grip = None       # the carrying hand's solved grip (acting.hold_tablet), re-applied every frame
        self.variation = 0.035      # per-step random variation of length and timing
        self.seed = 7
        self.drive = None           # [(t, s)]: root distance along the path over time, from the scene contract
        for k, v in kw.items():
            setattr(self, k, v)

    def cadence(self, v):
        """Gait cycles per second as a function of speed (two steps per cycle)."""
        return 0.45 + 0.34 * v


def smooth_upper(xs, r):
    """A smooth curve that never falls below `xs`: running max over +-r samples, then a triangular average of
    radius r. Every value averaged for out[i] is a max over a window that contains i, so out[i] >= xs[i]."""
    n = len(xs)
    dil = [max(xs[max(0, i - r):min(n, i + r + 1)]) for i in range(n)]
    out = []
    for i in range(n):
        acc = wsum = 0.0
        for k in range(-r, r + 1):
            j = min(n - 1, max(0, i + k))
            w = r + 1 - abs(k)
            acc += w * dil[j]
            wsum += w
        out.append(acc / wsum)
    return out


def smoothstep(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


class Path:
    """Polyline through 2D points, smoothed (Catmull-Rom), parametrised by arc length."""

    def __init__(self, pts, samples=40):
        P = [Vector((p[0], p[1], 0.0)) for p in pts]
        dense = []
        for i in range(len(P) - 1):
            p0 = P[max(i - 1, 0)]
            p1, p2 = P[i], P[i + 1]
            p3 = P[min(i + 2, len(P) - 1)]
            for k in range(samples):
                t = k / samples
                t2, t3 = t * t, t * t * t
                dense.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
        dense.append(P[-1])
        self.pts = dense
        self.s = [0.0]
        for i in range(1, len(dense)):
            self.s.append(self.s[-1] + (dense[i] - dense[i - 1]).length)
        self.length = self.s[-1]
        # length of the control polyline (what an external track measures distance along)
        self.poly_length = sum((P[i + 1] - P[i]).length for i in range(len(P) - 1))

    def at(self, s):
        s = min(max(s, 0.0), self.length)
        lo, hi = 0, len(self.s) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if self.s[mid] <= s:
                lo = mid
            else:
                hi = mid
        seg = max(self.s[hi] - self.s[lo], 1e-9)
        u = (s - self.s[lo]) / seg
        p = self.pts[lo].lerp(self.pts[hi], u)
        d = (self.pts[hi] - self.pts[lo]).normalized()
        return p, d

    def heading(self, s):
        _, d = self.at(s)
        return math.atan2(d.x, -d.y)  # yaw that turns the rest facing (-Y) onto d


def plan(gait, path):
    """Speed profile, root distance S(t) and footsteps. Returns a dict used by animate()."""
    g = gait
    rng = random.Random(g.seed)
    dist_ramp = g.speed * (g.accel_time + g.decel_time) / 2
    cruise = max(0.0, (path.length - dist_ramp) / g.speed)
    t_go = g.idle_before
    t_dec = t_go + g.accel_time + cruise
    t_stop = t_dec + g.decel_time

    def v(t):
        if t < t_go:
            return 0.0
        if t < t_go + g.accel_time:
            return g.speed * smoothstep((t - t_go) / g.accel_time)
        if t < t_dec:
            return g.speed
        return g.speed * (1 - smoothstep((t - t_dec) / g.decel_time))

    dt = 1 / 480
    if g.drive:
        # Root distance over time given from outside (the scene contract's track, i.e. the same solver the Three.js
        # backend and the footstep audio use): the planner only places feet and body under that root motion.
        d_t = [p[0] for p in g.drive]
        # the drive measures distance along the control polyline; the smoothed path is slightly longer, so map one
        # onto the other by the ratio of the two full lengths (NOT by the distance driven so far: a shot that ends
        # mid-walk would then be stretched over the whole path and run ahead of the track)
        k = path.length / max(path.poly_length, 1e-9)
        d_s = [p[1] * k for p in g.drive]

        def S_drive(t):
            if t <= d_t[0]:
                return d_s[0]
            if t >= d_t[-1]:
                return d_s[-1]
            lo, hi = 0, len(d_t) - 1
            while hi - lo > 1:
                mid = (lo + hi) // 2
                if d_t[mid] <= t:
                    lo = mid
                else:
                    hi = mid
            u = (t - d_t[lo]) / max(d_t[hi] - d_t[lo], 1e-9)
            return d_s[lo] + (d_s[hi] - d_s[lo]) * u

        def v(t):  # noqa: F811 - replaces the profile above
            return max(0.0, (S_drive(t + 0.04) - S_drive(t - 0.04)) / 0.08)

        t_go = next((t for t, s_ in zip(d_t, d_s) if s_ > 0.005), d_t[-1])
        t_stop = next((t for t, s_ in zip(d_t, d_s) if s_ >= d_s[-1] - 0.005), d_t[-1])
        t_dec = t_stop
        ts = [i * dt for i in range(int((t_stop + g.idle_after + 1.0) / dt) + 1)]
        Ss = [S_drive(t) for t in ts]
    else:
        ts, Ss = [0.0], [0.0]
        t = 0.0
        while t < t_stop + g.idle_after + 1.0:
            t += dt
            Ss.append(Ss[-1] + v(t) * dt)
            ts.append(t)
        scale = path.length / max(Ss[-1], 1e-9)  # absorb integration error so the walk ends exactly at the path end
        Ss = [x * scale for x in Ss]

    def S(t):
        i = min(len(ts) - 1, max(0, int(t / dt)))
        return Ss[i]

    def plant(s_along, foot):
        k = 1 if foot == 'L' else -1
        p, d = path.at(s_along)
        n = Vector((-d.y, d.x, 0.0))  # left of the direction of travel
        yaw = path.heading(s_along) - k * math.radians(g.toe_out)
        # character left (+X in rest) is the travel direction's left when facing along d
        return p + n * (k * g.lane), yaw

    feet = {'L': [], 'R': []}  # lists of (t_land, pos, yaw); first entry is the idle stance
    along = {'L': [0.0], 'R': [0.0]}  # path distance of each plant
    for f in 'LR':
        p, yaw = plant(0.0, f)
        feet[f].append((0.0, p, yaw))
    steps = []
    t_land = t_go
    i = 0
    while True:
        foot = 'L' if i % 2 == 0 else 'R'
        jitter = 1 + g.variation * (rng.random() - 0.5)
        vv = max(v(t_land), 0.35 * g.speed)
        step_t = 0.5 / g.cadence(vv) * jitter
        if g.drive:
            # An external track can ease in faster than the cadence at the start speed implies (the first step would
            # land long after the body has left the feet behind): time each step by the speed at its middle.
            for _ in range(3):
                vv = max(v(t_land + step_t / 2), 0.35 * g.speed)
                step_t = 0.5 / g.cadence(vv) * jitter
        t_land += step_t
        stride = v(t_land) / g.cadence(max(v(t_land), 0.2))
        s_land = S(t_land) + g.lead * stride * (1 + g.variation * (rng.random() - 0.5))
        s_other = steps[-1][2] if steps else 0.0
        s_land = min(s_land, s_other + g.max_step)  # no overstretched step while accelerating
        last = s_land >= path.length - 0.12 or t_land > t_stop
        if last:
            s_land = path.length
        p, yaw = plant(s_land, foot)
        feet[foot].append((t_land, p, yaw))
        along[foot].append(s_land)
        steps.append((t_land, foot, s_land))
        i += 1
        if last:
            # the other foot comes alongside: feet together, the walk is over
            other = 'R' if foot == 'L' else 'L'
            t_land += 0.42
            p, yaw = plant(path.length, other)
            feet[other].append((t_land, p, yaw))
            along[other].append(path.length)
            steps.append((t_land, other, path.length))
            break
    # lift times: a foot lifts a little after the other foot has landed (double support)
    lifts = {'L': [], 'R': []}
    for f in 'LR':
        for j in range(1, len(feet[f])):
            t_next = feet[f][j][0]
            prev_other = [t for t, ff, _ in steps if ff != f and t < t_next]
            t_prev = prev_other[-1] if prev_other else t_go
            if j == 1 and f == 'L':
                t_prev = t_go - 0.05
            gap = t_next - t_prev
            lift = t_prev + g.double_support * min(gap, 0.6) * 0.5
            # push off early rather than over-stretch: lift by the time the pelvis is back_max ahead of this foot
            s_foot = along[f][j - 1]
            t_far = next((tt for tt in ts[::4] if tt > feet[f][j - 1][0] + 0.15 and S(tt) - s_foot > g.back_max), lift)
            lifts[f].append(max(min(lift, t_far), t_prev - 0.08))
    return dict(v=v, S=S, feet=feet, lifts=lifts, steps=steps, t_go=t_go, t_stop=t_stop, t_end=feet['L'][-1][0] + g.idle_after,
                t_settle=max(feet['L'][-1][0], feet['R'][-1][0]))


def foot_at(P, f, t, foot_len):
    """World ankle position, yaw, pitch (deg, + toes up) and stance flag of foot f at time t."""
    plants = P['feet'][f]
    lifts = P['lifts'][f]
    # which interval are we in?
    for j in range(len(plants)):
        t_land, p, yaw = plants[j]
        t_lift = lifts[j] if j < len(lifts) else math.inf
        if t < t_lift:
            if j > 0 and t < t_land:
                break  # in the swing leading to plant j
            # stance on plant j
            pitch = 0.0
            if j > 0:
                pitch = 11.0 * max(0.0, 1 - (t - t_land) / 0.1)  # heel strike, foot flattens
            if t_lift < math.inf:
                pitch -= 22.0 * smoothstep((t - (t_lift - 0.22)) / 0.22) ** 1.3  # heel-off before toe-off
            fwd = Vector((math.sin(yaw), -math.cos(yaw), 0.0))  # the foot's forward in the world
            # rolling over the ball of the foot (heel up) or the heel (toes up) moves the ankle
            if pitch < 0:
                r = foot_len * 0.55
                q = p + fwd * (r * (1 - math.cos(math.radians(-pitch)))) + Vector((0, 0, r * math.sin(math.radians(-pitch))))
            else:
                r = foot_len * 0.12
                q = p - fwd * (r * (1 - math.cos(math.radians(pitch)))) + Vector((0, 0, r * math.sin(math.radians(pitch))))
            return q, yaw, pitch, True
    # swing from plant j-1 to plant j
    t_land, p1, yaw1 = plants[j]
    _, p0, yaw0 = plants[j - 1]
    t_lift = lifts[j - 1]
    u = min(1.0, max(0.0, (t - t_lift) / max(t_land - t_lift, 1e-6)))
    e = smoothstep(u)
    fwd0 = Vector((math.sin(yaw0), -math.cos(yaw0), 0.0))
    r = foot_len * 0.55
    start = p0 + fwd0 * (r * (1 - math.cos(math.radians(22)))) + Vector((0, 0, r * math.sin(math.radians(22))))
    pos = start.lerp(p1, e)
    span = (p1 - p0).length
    clear = 0.022 + min(1.0, span / 0.7) * 0.035
    pos.z = start.z * (1 - e) + p1.z * e + clear * math.sin(math.pi * u) ** 1.4
    dy = (yaw1 - yaw0 + math.pi) % (2 * math.pi) - math.pi
    yaw = yaw0 + dy * e
    pitch = -22 * (1 - e) ** 1.5 + 11 * e ** 3
    return pos, yaw, pitch, False


def animate(rig, path, gait, frames_fps=24, ground_z=0.0, prop_hand=None, n_frames=None):
    """Key the planned walk on `rig` (an unparented armature at the path start). Returns (plan, metrics)."""
    g = gait
    P = plan(g, path)
    fps = frames_fps
    b = rig.data.bones
    pose.reset(rig)
    bpy.context.view_layer.update()
    rest_ankle_z = {s: b[f'foot.{s}'].head_local.z for s in 'LR'}
    foot_vec = {s: (b[f'foot.{s}'].tail_local - b[f'foot.{s}'].head_local) for s in 'LR'}
    foot_len = {s: foot_vec[s].length for s in 'LR'}
    leg_len = {s: sum(b[f'{n}.{s}'].length for n in ('upperleg01', 'upperleg02', 'lowerleg01', 'lowerleg02')) for s in 'LR'}
    base_z = rig.location.z
    for f in 'LR':  # plants are at ankle height
        P['feet'][f] = [(t, Vector((p.x, p.y, ground_z + (rest_ankle_z[f] + base_z - ground_z))), y) for t, p, y in P['feet'][f]]
    n_frames = n_frames or int(P['t_end'] * fps) + 1
    rig.rotation_mode = 'XYZ'
    metrics = dict(drift=0.0, reach_contact=0.0, reach_swing=0.0, float_mm=0.0, frames=n_frames)
    prev_heading = None
    stance_anchor = {'L': None, 'R': None}
    sway_s = 0.0
    log = []

    def phase(t):
        st = P['steps']
        if t < st[0][0]:
            return -1, 0.0
        for i in range(len(st) - 1):
            if st[i][0] <= t < st[i + 1][0]:
                return i, (t - st[i][0]) / (st[i + 1][0] - st[i][0])
        return len(st) - 1, 0.0

    need = [0.0] * (n_frames + 2)   # pelvis drop each frame needs so both legs reach their foot targets
    drop_s = None                   # the same, smoothed (used in pass 1)
    t_first = P['steps'][0][0]
    for pass_ in (0, 1):
        if pass_ == 1:
            drop_s = smooth_upper(need, 4)
            sway_s = 0.0
            stance_anchor = {'L': None, 'R': None}
        for fr in range(1, n_frames + 1):
            t = (fr - 1) / fps
            v = P['v'](t)
            a = (P['v'](t + 0.05) - P['v'](t - 0.05)) / 0.1
            vn = v / g.speed
            s = P['S'](t)
            root, d = path.at(s)
            heading = path.heading(s)
            ahead = path.heading(min(path.length, s + 0.9 * max(v, 0.2)))
            turn = (ahead - heading + math.pi) % (2 * math.pi) - math.pi
            i, u = phase(t)
            foot = P['steps'][i][1] if i >= 0 else None
            k = (1 if foot == 'L' else -1) if foot else 0
            # pelvis over the stance foot; before the first step the weight moves onto the right foot
            if i < 0:
                target_sway = -0.6 * g.sway * smoothstep((t - (P['t_go'] - 0.45)) / 0.45)
            elif t > P['t_settle']:
                target_sway = 0.35 * g.sway * math.sin(0.5 * (t - P['t_settle']))  # idle weight shift
            else:
                target_sway = k * g.sway * (0.35 + 0.65 * max(vn, 0.3)) * math.sin(math.pi * min(1.0, u * 1.15))
            sway_s += (target_sway - sway_s) * 0.45
            bob = -g.bob * vn * math.cos(2 * math.pi * u) if i >= 0 and t < P['t_settle'] else 0.0
            side = Vector((-d.y, d.x, 0.0))
            rig.rotation_euler = (0, 0, heading)
            rig.location = (root.x + side.x * sway_s, root.y + side.y * sway_s, base_z - 0.035 * min(1.0, vn * 1.5) + bob)
            bpy.context.view_layer.update()
            for p in rig.pose.bones:
                p.rotation_quaternion = (1, 0, 0, 0)
            # upper body: counter-rotation, lean into acceleration and the turn, breathing
            gp = (i + u) if i >= 0 else 0.0
            yaw = 5.0 * vn * math.cos(math.pi * gp)
            lean_fwd = 2.5 * vn + 3.0 * max(-1.0, min(1.0, a / 1.2))
            lean_turn = -math.degrees(turn) * 0.12 * vn
            breath = math.sin(2 * math.pi * t / (4.0 if v < 0.3 else 2.6))
            pose.rot(rig, 'spine05', (0, 0, 1), yaw)
            pose.rot(rig, 'spine05', (0, 1, 0), -3.0 * k * vn * math.sin(math.pi * u) if i >= 0 else 0.0)
            pose.rot(rig, 'spine04', (1, 0, 0), lean_fwd * 0.6)
            pose.rot(rig, 'spine03', (0, 1, 0), lean_turn)
            pose.rot(rig, 'spine02', (0, 0, 1), -yaw * 1.4)
            pose.rot(rig, 'spine02', (1, 0, 0), lean_fwd * 0.4 - 0.7 * breath)
            pose.rot(rig, 'clavicle.L', (0, 1, 0), 0.5 * breath)
            pose.rot(rig, 'clavicle.R', (0, 1, 0), -0.5 * breath)
            # head: leads the turn, counters the torso yaw and the bob; looks around once stopped
            look_yaw = math.degrees(turn) * 0.45 + yaw * 0.5
            if t > P['t_settle'] + 0.3:
                look_yaw += 22 * smoothstep((t - P['t_settle'] - 0.3) / 0.9) * math.sin(0.9 * (t - P['t_settle']))
            pose.rot(rig, 'neck01', (0, 0, 1), look_yaw * 0.5)
            pose.rot(rig, 'head', (0, 0, 1), look_yaw * 0.5)
            pose.rot(rig, 'neck01', (1, 0, 0), -2.5 - lean_fwd * 0.5)
            # pelvis height: low enough that both legs reach their foot targets
            bpy.context.view_layer.update()
            targets = {}
            for f in 'LR':
                pw, fyaw, pitch, stance = foot_at(P, f, t, foot_len[f])
                targets[f] = (pw, fyaw, pitch, stance)
            inv = rig.matrix_world.inverted()
            drop = 0.0
            for f in 'LR':
                T = inv @ targets[f][0]
                H = rig.pose.bones[f'upperleg01.{f}'].head
                L = leg_len[f] * 0.985
                dxy = math.hypot(T.x - H.x, T.y - H.y)
                if dxy < L:
                    drop = max(drop, (H.z - T.z) - math.sqrt(L * L - dxy * dxy))
            if pass_ == 0:
                # the hard max() above has corners from frame to frame (2-3 cm pelvis kinks): pass 0 only records
                # it; pass 1 uses a smooth curve that never goes above the pelvis height the legs allow
                need[fr] = min(max(drop, 0.0), 0.07)
                continue
            if drop_s[fr] > 0:
                rig.location.z -= drop_s[fr]
                bpy.context.view_layer.update()
                inv = rig.matrix_world.inverted()
            rig.keyframe_insert('location', frame=fr)
            rig.keyframe_insert('rotation_euler', frame=fr)
            # arms
            for f in 'LR':
                kk = 1 if f == 'L' else -1
                # fades in over the first half second of walking (switching it on at the first step popped the hands)
                fade = smoothstep((t - t_first) / 0.5)
                sw = g.arm_swing * (0.25 + 0.75 * vn) * fade * math.cos(math.pi * gp + (0 if f == 'L' else math.pi)) if i >= 0 else 0.0
                if g.prop_arm == f and g.prop_pose:
                    # reading grip: the arm keeps its solved posture (interaction.ts "read": no swing)
                    pose.apply_grip(rig, g.prop_pose)
                    if g.prop_grip:
                        pose.apply_grip(rig, g.prop_grip)
                elif g.prop_arm == f:
                    # carried at the side: arm nearly straight, tablet hanging upright beside the thigh, held by its top
                    # edge (fingers on the outer face); the carrying arm swings far less than the free one
                    sw *= 0.3
                    pose.arms_down(rig, f, out=0.15, back=0.0, flex=14 + 2 * breath)
                    pose.rot(rig, f'upperarm01.{f}', (1, 0, 0), -3 - sw)
                    if g.prop_grip:
                        pose.apply_grip(rig, g.prop_grip)
                    else:
                        pose.relax_hand(rig, f, curl=0.3, thumb=0.2)
                else:
                    pose.arms_down(rig, f, out=0.1, back=0.02, flex=16 + 12 * vn + 9 * max(0.0, math.sin(math.radians(sw) * 3)))
                    pose.rot(rig, f'upperarm01.{f}', (1, 0, 0), -sw)
                    pose.rot(rig, f'lowerarm01.{f}', (1, 0, 0), -max(0.0, sw) * 0.5)
                    pose.relax_hand(rig, f, curl=0.75 + 0.1 * vn)
            # legs (analytic IK), feet aimed by yaw and pitch
            for f in 'LR':
                kk = 1 if f == 'L' else -1
                pw, fyaw, pitch, stance = targets[f]
                T = inv @ pw
                e_ = pose.two_bone(rig, (f'upperleg01.{f}', f'upperleg02.{f}'), (f'lowerleg01.{f}', f'lowerleg02.{f}'), T, (kk * 0.08, -1.0, 0.0))
                if stance:
                    metrics['reach_contact'] = max(metrics['reach_contact'], e_)
                    if e_ > 0.005:
                        metrics.setdefault('reach_bad', []).append((round(t, 2), f, round(e_ * 1000, 1), round(v, 2)))
                else:
                    metrics['reach_swing'] = max(metrics['reach_swing'], e_)
                rel = fyaw - heading
                fd = foot_vec[f].copy()
                fd.rotate(Quaternion((1, 0, 0), math.radians(-pitch)))
                fd.rotate(Quaternion((0, 0, 1), rel))
                pose.aim(rig, f'foot.{f}', fd)
                bpy.context.view_layer.update()
                ank = rig.matrix_world @ rig.pose.bones[f'foot.{f}'].head
                if stance and abs(pitch) < 0.5:
                    if stance_anchor[f] is None or (stance_anchor[f][1] - ank).length > 0.2:
                        stance_anchor[f] = (fr, ank.copy())
                    metrics['drift'] = max(metrics['drift'], (ank - stance_anchor[f][1]).length)
                    metrics['float_mm'] = max(metrics['float_mm'], abs(ank.z - (rest_ankle_z[f] + base_z)) * 1000)
                else:
                    stance_anchor[f] = None
            for p in rig.pose.bones:
                p.keyframe_insert('rotation_quaternion', frame=fr)
            log.append((t, v, a))
            prev_heading = heading
    for fc in anim_compat.animation_fcurves(rig):
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
    metrics['drift_mm'] = metrics['drift'] * 1000
    metrics['reach_contact_mm'] = metrics['reach_contact'] * 1000
    metrics['reach_swing_mm'] = metrics['reach_swing'] * 1000
    metrics['steps'] = len(P['steps'])
    metrics['t_end'] = P['t_end']
    return P, metrics
