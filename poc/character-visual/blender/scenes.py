"""
Character benchmark scenes A, B, C in Blender/Cycles (proof of concept).

  blender -b --factory-startup --python scenes.py -- --scene A --mode still [--samples 256] [--frame 24]
  blender -b --factory-startup --python scenes.py -- --scene C --mode preview [--samples 24] [--start 1 --end 72]

Outputs go to output/poc-character/blender/<scene>/. Camera format follows the series: 1080×1920, lens in mm on a
36 mm vertical sensor (the same convention as the spec's camera.lens).
"""
import argparse
import math
import os
import sys
import time

import bpy
from mathutils import Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import costume  # noqa: E402
import identity  # noqa: E402
import mh  # noqa: E402
import pose  # noqa: E402
import sets  # noqa: E402

OUT = os.path.abspath(os.path.join(HERE, '..', '..', '..', 'output', 'poc-character', 'blender'))
FPS = 24


def character(name, ident):
    """Build a character from its identity record (characters.json); prints the identity hash for continuity."""
    rec = identity.load(ident)
    rig, body = mh.build(name=name, **rec['body'])
    suit, parts = costume.dress(rig, body, rec['role'], rec.get('helmet'))
    pose.reset(rig)
    rig['fae_identity'] = ident
    rig['fae_identity_hash'] = identity.identity_hash(ident)
    print(f"IDENTITY {ident} {rig['fae_identity_hash']}", flush=True)
    return rig, suit


def ground_all(rig):
    """Move the rig so the lowest point of everything it wears (soles included) touches z = 0."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    low = math.inf
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.parent == rig and not o.hide_render:
            ev = o.evaluated_get(dg)
            mw = ev.matrix_world
            if len(ev.data.vertices):
                low = min(low, min((mw @ v.co).z for v in ev.data.vertices))
    rig.location.z -= low
    bpy.context.view_layer.update()


def place(rig, suit, x, y, heading_deg):
    """heading: degrees about Z from the rest facing (-Y)."""
    rig.rotation_mode = 'XYZ'
    rig.rotation_euler = (0, 0, math.radians(heading_deg))
    rig.location = (x, y, rig.location.z)
    ground_all(rig)


def camera(loc, target, lens, fstop=2.8, focus=None, roll=0.0):
    cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    bpy.context.collection.objects.link(cam)
    cam.location = loc
    q = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y')
    cam.rotation_euler = (q @ Quaternion((0, 0, 1), math.radians(roll))).to_euler()
    cam.data.sensor_fit = 'VERTICAL'
    cam.data.sensor_height = 36
    cam.data.lens = lens
    cam.data.clip_start = 0.05
    cam.data.clip_end = 200
    if focus is not None:
        cam.data.dof.use_dof = True
        cam.data.dof.aperture_fstop = fstop
        if isinstance(focus, bpy.types.Object):
            cam.data.dof.focus_object = focus
        else:
            cam.data.dof.focus_distance = focus
    bpy.context.scene.camera = cam
    return cam


def aim_cam(cam, loc, target, roll=0.0):
    cam.location = loc
    q = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y')
    cam.rotation_euler = (q @ Quaternion((0, 0, 1), math.radians(roll))).to_euler()


def head_empty(rig, name='FocusHead'):
    e = pose.empty(name, (0, 0, 0))
    e.parent = rig
    e.parent_type = 'BONE'
    e.parent_bone = 'head'
    e.location = (0, 0, 0)
    return e


# ---------------------------------------------------------------- poses

def stand(rig, weight='R', look_yaw=0.0, look_pitch=0.0, t=0.0, breathe=1.0):
    """Natural standing pose with breathing and a slow weight shift at time t (seconds)."""
    pose.reset(rig)
    for s in 'LR':
        pose.arms_down(rig, s, out=0.12, back=0.06, flex=14 + 3 * math.sin(t * 0.7 + (s == 'L')), palm=0)
        pose.relax_hand(rig, s, curl=0.9)
    amt = 0.85 + 0.15 * math.sin(t * 0.45)
    pose.contrapposto(rig, weight, amt)
    b = math.sin(2 * math.pi * t / 4.2) * breathe  # one breath every 4.2 s
    pose.rot(rig, 'spine02', (1, 0, 0), -0.8 * b)
    pose.rot(rig, 'spine03', (1, 0, 0), -0.5 * b)
    pose.rot(rig, 'clavicle.L', (0, 1, 0), 0.6 * b)
    pose.rot(rig, 'clavicle.R', (0, 1, 0), -0.6 * b)
    pose.look(rig, look_yaw + 1.5 * math.sin(t * 0.9), look_pitch + 0.8 * math.sin(t * 1.3))


def key_pose(rig, frame, bones=None):
    for p in rig.pose.bones:
        if bones and p.name not in bones:
            continue
        p.keyframe_insert('rotation_quaternion', frame=frame)


def tablet_prop(rig, s):
    """A data tablet held by its top edge in hand `s`: the tablet lies against the palm side of the fingers, its
    long side along the fingers (rest-space placement from the hand bones, rigid to metacarpal3)."""
    b = rig.data.bones[f'metacarpal3.{s}']
    R3 = b.matrix_local.to_3x3()
    X, Y, Z = R3.col[0].normalized(), R3.col[1].normalized(), R3.col[2].normalized()
    centre = b.tail_local + Y * 0.06 - Z * 0.022
    body = costume.rounded_box(f'Tablet{s}', (0.17, 0.24, 0.011), (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'TabletScreen{s}', (0.15, 0.2, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    from mathutils import Matrix
    M4 = Matrix((list(X) + [0], list(Y) + [0], list(Z) + [0], [0, 0, 0, 1])).transposed()
    for ob, off in ((body, 0.0), (scr, 0.0065)):
        bpy.context.view_layer.update()
        ob.matrix_basis = rig.matrix_world @ Matrix.Translation(centre + Z * off) @ M4  # rest placement, rig's world
        costume.attach(ob, rig, f'metacarpal3.{s}')
    return body


# ---------------------------------------------------------------- walk

def walk(rig, suit, start, heading_deg, speed=1.2, period=1.08, frames=(1, 72), lane=0.09):
    """Procedural walk. Feet are planted in world space during stance (foot locking), legs are solved with an
    analytic two-bone IK (knee in the hip-ankle-forward plane), heel strike and toe-off roll the foot, the pelvis
    bobs and sways, chest counter-rotates, arms swing opposite to the legs. Walks along its own forward (-Y)."""
    ws = pose.empty('WalkSpace', start)
    ws.rotation_euler = (0, 0, math.radians(heading_deg))
    bpy.context.view_layer.update()
    rig.parent = ws
    rig.location = (0, 0, 0)
    rig.rotation_euler = (0, 0, 0)
    pose.reset(rig)
    ground_all(rig)
    base_z = rig.location.z
    b = rig.data.bones
    stride = speed * period
    ankle = {s: b[f'foot.{s}'].head_local.copy() for s in 'LR'}
    foot_dir = {s: (b[f'foot.{s}'].tail_local - b[f'foot.{s}'].head_local) for s in 'LR'}
    toe_dir = {s: (b[f'toe1-1.{s}'].tail_local - b[f'toe1-1.{s}'].head_local) if f'toe1-1.{s}' in b else None for s in 'LR'}
    ah = {s: ankle[s].z + base_z for s in 'LR'}
    stance_end = 0.56

    def foot_state(s, t):
        off = 0.0 if s == 'L' else 0.5
        ph = (t / period + off) % 1.0
        cyc = math.floor(t / period + off)
        k = 1 if s == 'L' else -1
        x = k * lane

        def plant_y(n):
            tc = (n - off) * period
            return -speed * tc - stride * 0.27 + ankle[s].y

        if ph < stance_end:
            y = plant_y(cyc)
            u = ph / stance_end
            heel_up = max(0.0, (u - 0.62) / 0.38)
            pitch = 12 * max(0.0, 1 - u / 0.12) - 22 * heel_up ** 1.6
            # toe-off: the ankle rises as the heel peels off the floor, the ball of the foot stays down
            z = ah[s] + foot_dir[s].length * 0.55 * math.sin(math.radians(max(0.0, -pitch)))
            y += -foot_dir[s].length * 0.55 * (1 - math.cos(math.radians(max(0.0, -pitch))))
            stance = True
        else:
            u = (ph - stance_end) / (1 - stance_end)
            e = u * u * (3 - 2 * u)
            y0 = plant_y(cyc) - foot_dir[s].length * 0.55 * (1 - math.cos(math.radians(22)))
            y = y0 + (plant_y(cyc + 1) - y0) * e
            z0 = ah[s] + foot_dir[s].length * 0.55 * math.sin(math.radians(22))
            z = ah[s] + (z0 - ah[s]) * (1 - e) + 0.05 * math.sin(math.pi * u) ** 1.5
            pitch = -22 * (1 - e) + 12 * e ** 2
            stance = False
        return Vector((x, y, z)), pitch, stance

    slide = {'L': [], 'R': []}
    reach_err, worst_fr, stance_err = 0.0, None, 0.0
    for fr in range(frames[0], frames[1] + 1):
        t = (fr - 1) / FPS
        for p in rig.pose.bones:
            p.rotation_quaternion = (1, 0, 0, 0)
        ph = (t / period) % 1.0
        bob = -0.016 * math.cos(4 * math.pi * ph)
        sway = 0.016 * math.cos(2 * math.pi * ph)
        rig.location = (sway, -speed * t, base_z - 0.045 + bob)
        rig.keyframe_insert('location', frame=fr)
        bpy.context.view_layer.update()
        yaw = 5.0 * math.cos(2 * math.pi * ph)
        pose.rot(rig, 'spine05', (0, 0, 1), yaw)
        pose.rot(rig, 'spine05', (0, 1, 0), -2.5 * math.cos(2 * math.pi * ph))
        pose.rot(rig, 'spine04', (1, 0, 0), 3.0)
        pose.rot(rig, 'spine02', (0, 0, 1), -yaw * 1.5)
        pose.rot(rig, 'spine03', (0, 1, 0), 2.0 * math.cos(2 * math.pi * ph))
        pose.rot(rig, 'neck01', (0, 0, 1), -yaw * 0.35)
        pose.rot(rig, 'neck01', (1, 0, 0), -3.0)
        # pelvis height: drop it just enough that both legs reach their foot targets (no stretched, popping knees)
        bpy.context.view_layer.update()
        drop = 0.0
        for s in 'LR':
            p_ws, _, _ = foot_state(s, t)
            T = p_ws - Vector(rig.location)
            H = rig.pose.bones[f'upperleg01.{s}'].head
            L = sum(b[f'{n}.{s}'].length for n in ('upperleg01', 'upperleg02', 'lowerleg01', 'lowerleg02')) * 0.985
            dxy = math.hypot(T.x - H.x, T.y - H.y)
            if dxy < L:
                drop = max(drop, (H.z - T.z) - math.sqrt(L * L - dxy * dxy))
        if drop > 0:
            rig.location.z -= min(drop, 0.06)
            rig.keyframe_insert('location', frame=fr)
            bpy.context.view_layer.update()
        for s in 'LR':
            k = 1 if s == 'L' else -1
            swing = 16 * math.cos(2 * math.pi * ph + (0 if s == 'R' else math.pi))
            pose.arms_down(rig, s, out=0.1, back=0.02, flex=18 + 10 * max(0.0, math.sin(math.radians(swing) * 3)))
            pose.rot(rig, f'upperarm01.{s}', (1, 0, 0), -swing)
            pose.rot(rig, f'lowerarm01.{s}', (1, 0, 0), -max(0.0, swing) * 0.6)
            pose.relax_hand(rig, s, curl=0.8)
            p_ws, pitch, stance = foot_state(s, t)
            target = p_ws - Vector(rig.location)  # walk space -> armature space (no rotation between them)
            e_ = pose.two_bone(rig, (f'upperleg01.{s}', f'upperleg02.{s}'), (f'lowerleg01.{s}', f'lowerleg02.{s}'), target, (k * 0.08, -1.0, 0.0))
            if e_ > reach_err:
                reach_err, worst_fr = e_, (fr, s)
            if stance:
                stance_err = max(stance_err, e_)
            fd = foot_dir[s].copy()
            fd.rotate(Quaternion((1, 0, 0), math.radians(-pitch)))
            pose.aim(rig, f'foot.{s}', fd)
            if stance:
                bpy.context.view_layer.update()
                slide[s].append((fr, (rig.matrix_world @ rig.pose.bones[f'foot.{s}'].head).copy(), pitch))
        key_pose(rig, fr)
    # foot-lock metric: during flat stance (no heel roll), the ankle must not move in world space
    worst = 0.0
    for s in 'LR':
        run = []
        for fr, p, pitch in slide[s]:
            if run and fr != run[-1][0] + 1:
                run = []
            if abs(pitch) < 0.5 or pitch == 0:
                run.append((fr, p))
                worst = max(worst, max(((q - run[0][1]).length for _, q in run), default=0.0))
    ws['fae_footlock_mm'] = worst * 1000
    ws['fae_reach_contact_mm'] = stance_err * 1000
    ws['fae_reach_swing_mm'] = reach_err * 1000
    print(f'FOOTLOCK max ankle drift during flat stance {worst * 1000:.1f} mm; max leg reach error {reach_err * 1000:.1f} mm at {worst_fr} (swing), {stance_err * 1000:.1f} mm in contact', flush=True)
    for o in [rig]:
        if o.animation_data and o.animation_data.action:
            for fc in o.animation_data.action.fcurves:
                for kp in fc.keyframe_points:
                    kp.interpolation = 'LINEAR'
    return ws


# ---------------------------------------------------------------- scenes

def scene_a(t):
    sets.lab()
    rig, suit = character('Researcher', 'researcher-hb04')
    place(rig, suit, 0.55, 2.05, 70)
    if costume.ITER >= 2:
        pose_a2(rig, t)
    else:
        stand(rig, 'R', look_yaw=-24, look_pitch=3, t=t)
    ground_all(rig)
    focus = head_empty(rig)
    # low camera on the line tank -> character: the lit tank sits right behind her as a rim/silhouette source
    camera((1.36, -0.2, 0.9), (0.52, 2.05, 1.02), 40, fstop=2.2, focus=focus)
    # soft top-side key from her front-left (camera right), cool; a faint fill from the console side
    sets.area('KeyA', (2.6, 1.3, 2.7), (0.55, 2.05, 1.3), 110, 1.0, (0.85, 0.92, 1.0))
    sets.area('FillA', (-0.8, -0.6, 1.4), (0.55, 2.05, 1.2), 6, 2.0, (0.6, 0.75, 0.9))
    return rig


KEY_B = Vector((-2.49, -3.62, 1.013))   # top of key 8, row 0 (lit) on the console panel, + glove thickness
SCREEN_B = Vector((-2.4, -4.48, 2.5))  # the wall display the operator points at


def arm_length(rig, s):
    b = rig.data.bones
    return sum(b[f'{n}.{s}'].length for n in ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02'))


def shoulder_world(rig, s):
    bpy.context.view_layer.update()
    return rig.matrix_world @ rig.pose.bones[f'upperarm01.{s}'].head


def arm_ik(rig, s, target, pole_local, name, pole_angle=-90.0):
    """IK from the shoulder to the wrist (twist bones locked), pole in the rig's frame relative to the shoulder.

    pole_angle: measured on this rig, -90 (the iteration-1 value, kept as the default so iteration 1 reproduces)
    does NOT put the elbow towards the pole; 180 does (elbow follows the pole's side, back/down). New code passes
    POLE_TOWARDS."""
    t = pose.empty(f'{name}Target{s}', target)
    sh = rig.data.bones[f'upperarm01.{s}'].head_local
    pl = pose.empty(f'{name}Pole{s}', rig.matrix_world @ (sh + Vector(pole_local)))
    for bn in (f'upperarm02.{s}', f'lowerarm02.{s}'):
        q = rig.pose.bones[bn]
        q.lock_ik_x = q.lock_ik_z = True
    c = rig.pose.bones[f'lowerarm02.{s}'].constraints.new('IK')
    c.target = t
    c.pole_target = pl
    c.pole_angle = math.radians(pole_angle)
    c.chain_count = 4
    return t


def fingertip(rig, s, finger='finger2-3'):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    return rig.matrix_world @ ev.pose.bones[f'{finger}.{s}'].tail


def contact(rig, s, target_empty, goal, iters=6, finger='finger2-3'):
    """Move the wrist target until the fingertip sits on `goal`; returns the remaining error in metres."""
    for _ in range(iters):
        err = goal - fingertip(rig, s, finger)
        if err.length < 0.002:
            break
        target_empty.location += err
    return (goal - fingertip(rig, s, finger)).length


def press_hand(rig, s, amount=1.0):
    """Index extended to press, the other fingers loosely curled, thumb tucked."""
    for i in range(3, 6):
        for j in range(1, 4):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', (1, 0, 0), amount * (40 + 12 * (j - 1)))
    for j in range(1, 4):
        pose.rot_local(rig, f'finger2-{j}.{s}', (1, 0, 0), amount * (8 + 4 * j))
    pose.thumb_in(rig, s, 0.7 * amount)


def point_hand(rig, s, amount=1.0):
    for i in range(3, 6):
        for j in range(1, 4):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', (1, 0, 0), amount * (55 + 15 * (j - 1)))
    pose.thumb_in(rig, s, 0.8 * amount)


def pose_b(a, o, t):
    """Scene B performance at time t: she presses a key, then turns her head to him; he raises his arm and points."""
    stand(a, 'R', look_yaw=0, look_pitch=-16, t=t, breathe=0.6)
    tgt = arm_ik(a, 'L', KEY_B + Vector((-0.02, 0.1, 0.1)), (0.35, 0.3, -0.35), 'Panel')
    press_hand(a, 'L')
    turn = min(1.0, max(0.0, (t - 0.9) / 0.8))
    turn = turn * turn * (3 - 2 * turn)
    pose.look(a, yaw=-34 * turn, pitch=10 * turn)
    err = contact(a, 'L', tgt, KEY_B)
    stand(o, 'R', look_yaw=18, look_pitch=14, t=t + 1.3, breathe=0.6)
    raise_ = min(1.0, max(0.0, t / 1.0))
    raise_ = raise_ * raise_ * (3 - 2 * raise_)
    sh = shoulder_world(o, 'L')
    reach_pt = sh + (SCREEN_B - sh).normalized() * arm_length(o, 'L') * 0.93
    rest_pt = o.matrix_world @ o.pose.bones['lowerarm02.L'].tail
    # the hand travels on an arc out to the side and forward (a straight line would sweep it across the chest)
    side = o.matrix_world.to_3x3() @ Vector((1, -0.35, 0)).normalized()
    path = rest_pt.lerp(reach_pt, raise_) + side * 0.28 * math.sin(math.pi * raise_)
    arm_ik(o, 'L', path, (0.35, 0.15, -0.45), 'Point')
    point_hand(o, 'L', raise_)
    return err


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def window(t, a, b, ramp):
    """0 before a, eases to 1 over `ramp`, holds, eases back to 0 ending at b."""
    return ease((t - a) / ramp) * (1 - ease((t - (b - ramp)) / ramp))


def idle2(rig, t, look_yaw=0.0, look_pitch=0.0, weight='R'):
    """Iteration 2 idle: deeper, irregular breathing, a slow weight shift with a posture correction, small
    asynchronous head and hand movements. Two incommensurate periods keep it from looping visibly."""
    pose.reset(rig)
    br = math.sin(2 * math.pi * t / 3.9) + 0.25 * math.sin(2 * math.pi * t / 1.7 + 0.6)
    shift = 0.75 + 0.25 * math.sin(2 * math.pi * t / 6.3)
    for s in 'LR':
        k = 1 if s == 'L' else -1
        pose.arms_down(rig, s, out=0.12 + 0.01 * br, back=0.06, flex=14 + 4 * math.sin(t * 0.8 + (s == 'L') * 1.3), palm=0)
        pose.relax_hand(rig, s, curl=0.85 + 0.12 * math.sin(t * 1.1 + k), thumb=0.55 + 0.1 * math.sin(t * 0.7 + k))
    pose.contrapposto(rig, weight, shift)
    pose.rot(rig, 'spine02', (1, 0, 0), -1.4 * br)
    pose.rot(rig, 'spine03', (1, 0, 0), -0.8 * br)
    pose.rot(rig, 'clavicle.L', (0, 1, 0), 1.0 * br)
    pose.rot(rig, 'clavicle.R', (0, 1, 0), -1.0 * br)
    pose.rot(rig, 'spine04', (0, 0, 1), 2.0 * math.sin(2 * math.pi * t / 6.3 + 1.0))
    pose.look(rig, look_yaw + 3.0 * math.sin(t * 0.9) + 1.5 * math.sin(t * 2.3), look_pitch + 1.6 * math.sin(t * 1.3) - 0.6 * br)


def pose_a2(rig, t):
    """Scene A, iteration 2: she watches the tank, leans in to look closer, then checks her wrist display and looks
    back. The arm is raised by IK whose influence eases in and out, so FK idle and the action blend smoothly."""
    lean = window(t, 0.3, 2.0, 0.6)
    wrist = window(t, 1.5, 3.6, 0.55)
    idle2(rig, t, look_yaw=-24 * (1 - wrist) + 8 * wrist, look_pitch=3 - 6 * lean - 30 * wrist)
    pose.rot(rig, 'spine04', (1, 0, 0), 5 * lean)
    pose.rot(rig, 'neck01', (0, 1, 0), -7 * lean)
    if wrist > 0.001:
        sh = shoulder_world(rig, 'L')
        fwd = rig.matrix_world.to_3x3() @ Vector((0.0, -1.0, 0.0))
        lft = rig.matrix_world.to_3x3() @ Vector((1.0, 0.0, 0.0))
        tgt = arm_ik(rig, 'L', sh + fwd * 0.3 - lft * 0.12 + Vector((0, 0, -0.2)), (0.4, 0.3, -0.3), 'Panel')
        rig.pose.bones['lowerarm02.L'].constraints[-1].influence = wrist
        pose.twist(rig, 'lowerarm02.L', 70 * wrist)


def key_pos(i, j):
    return Vector((-3.85 + i * 0.17, -3.62 + j * 0.09, 1.013 + j * 0.03))


KEY_N = Vector((0.0, math.sin(math.radians(18)), math.cos(math.radians(18))))  # key-top normal (keys tilted -18 deg)
TYPING = [(0.55, (8, 0)), (1.05, (9, 1)), (1.5, (8, 1))]  # (press time, key)


def fingertip_goal(t):
    """Typing: the fingertip hovers above the next key, descends 3 mm into it, holds, lifts and moves on."""
    keys = [key_pos(*k) for _, k in TYPING]
    tp = [x for x, _ in TYPING]
    if t <= tp[0] - 0.3:
        u = ease((t + 0.2) / (tp[0] - 0.1))
        return keys[0] + KEY_N * (0.1 - 0.06 * u), None
    for n, (t_press, k) in enumerate(TYPING):
        nxt = TYPING[n + 1][0] if n + 1 < len(TYPING) else t_press + 0.6
        if t < nxt - 0.3 or n + 1 == len(TYPING):
            if t < t_press:  # descend
                h = 0.04 * (1 - ease((t - (t_press - 0.3)) / 0.3)) - 0.003 * ease((t - (t_press - 0.06)) / 0.06)
                return keys[n] + KEY_N * h, None
            if t < t_press + 0.14:  # pressed
                return keys[n] - KEY_N * 0.003, n
            up = ease((t - t_press - 0.14) / 0.16)
            if n + 1 == len(TYPING):  # withdraw towards the console edge
                rest = keys[n] + Vector((0.04, 0.16, -0.01)) + KEY_N * 0.05
                return (keys[n] + KEY_N * 0.04 * up).lerp(rest, ease((t - t_press - 0.3) / 0.6)), None
            return keys[n] + KEY_N * (0.04 * up), None
    return keys[-1] + KEY_N * 0.04, None


# Scene B, iteration 2: where she stands and how far she leans in. At 0.42 m from the keys (y -3.2, 6 deg) the
# typing arm had to reach almost straight and the elbow rose to shoulder height; standing closer and leaning
# further brings the keys into a bent-elbow reach.
B_RESEARCHER_Y = -3.2
B_LEAN = 6.0
POLE_TOWARDS = 180.0  # arm_ik pole_angle that aims the elbow at the pole on the MakeHuman arm chain


def pose_b2(a, o, t):
    """Scene B, iteration 2: she types three keys (hover, press, release, move), leaning into the console, then
    looks round at him; he watches the display, then raises his arm on an arc and points; their eyes meet."""
    lean = window(t, 0.2, 2.4, 0.5)
    turn = ease((t - 2.0) / 0.6)
    idle2(a, t, look_yaw=-34 * turn, look_pitch=-18 * (1 - turn) + 8 * turn)
    pose.rot(a, 'spine04', (1, 0, 0), B_LEAN * lean)
    pose.rot(a, 'spine02', (0, 0, 1), -6 * turn)
    goal, pressed = fingertip_goal(t)
    # elbow down at her side (keys are at elbow height); with the iteration-1 pole set-up the elbow rose to
    # shoulder height ('chicken wing', seen in the f36 still)
    tgt = arm_ik(a, 'L', goal + Vector((-0.02, 0.1, 0.1)), (0.05, 0.35, -0.5), 'Panel', pole_angle=POLE_TOWARDS)
    press_hand(a, 'L', 0.85 + 0.15 * (pressed is not None))
    err = contact(a, 'L', tgt, goal, iters=16)
    point = ease((t - 0.8) / 0.9)
    glance = window(t, 2.15, 3.1, 0.3)
    idle2(o, t + 1.3, look_yaw=18 * (1 - glance) + 52 * glance, look_pitch=14 * (1 - glance) - 4 * glance)
    pose.rot(o, 'spine02', (0, 0, 1), 6 * point)
    pose.rot(o, 'spine04', (1, 0, 0), 2.5 * point)
    sh = shoulder_world(o, 'L')
    reach_pt = sh + (SCREEN_B - sh).normalized() * arm_length(o, 'L') * 0.93
    rest_pt = o.matrix_world @ o.pose.bones['lowerarm02.L'].tail
    side = o.matrix_world.to_3x3() @ Vector((1, -0.35, 0)).normalized()
    path = rest_pt.lerp(reach_pt, point) + side * 0.28 * math.sin(math.pi * point)
    arm_ik(o, 'L', path + Vector((0, 0, 0.012 * math.sin(t * 3.1))) * point, (0.35, 0.15, -0.45), 'Point')
    point_hand(o, 'L', point)
    return err if pressed is not None else None


def scene_b(t):
    sets.lab()
    a, sa = character('Researcher', 'researcher-hb04')
    o, so = character('Operator', 'operator-ops11')
    place(a, sa, -2.62, B_RESEARCHER_Y if costume.ITER >= 2 else -3.2, 0)
    place(o, so, -3.85, -2.9, 15)
    err = pose_b(a, o, t) if costume.ITER < 2 else pose_b2(a, o, t)
    if err is not None:
        print(f'CONTACT fingertip-to-key error {err * 1000:.1f} mm', flush=True)
        a['fae_contact_mm'] = err * 1000
    ground_all(a)
    ground_all(o)
    focus = head_empty(a)
    # from behind and above their shoulders: two silhouettes against the screens
    camera((0.2, -1.3, 1.45), (-3.2, -3.5, 1.38), 35, fstop=2.8, focus=focus)
    sets.area('BackTop', (-2.6, -1.6, 3.2), (-3.0, -3.1, 1.2), 40, 1.5, (0.7, 0.8, 0.95))
    return a


def scene_c(frames):
    sets.hall()
    rig, suit = character('Researcher', 'researcher-hb04')
    ws = walk(rig, suit, start=(0.0, -14.0, 0.0), heading_deg=180, frames=frames)
    focus = head_empty(rig)
    cam = camera((0.6, -10.5, 0.7), (0.0, -14.0, 1.2), 32, fstop=2.8, focus=focus)
    # the camera pulls back ahead of her (keyed dolly), keeping ~3.3 m to the subject
    n = frames[1] - frames[0]
    for fr in (frames[0], frames[1]):
        u = (fr - frames[0]) / max(1, n)
        t = (fr - 1) / FPS
        y = -14.0 + 1.2 * t
        aim_cam(cam, (0.65 - 0.15 * u, y + 3.3 + 0.25 * u, 0.7 + 0.05 * u), (0.0, y - 0.4, 1.15), roll=-1.0)
        cam.keyframe_insert('location', frame=fr)
        cam.keyframe_insert('rotation_euler', frame=fr)
        for fc in cam.animation_data.action.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'
    # a soft frontal fill so the suit reads against the gate
    sets.area('FillC', (2.5, -8.0, 2.8), (0, -12, 1.2), 90, 3.0, (0.8, 0.88, 1.0))
    return rig


PATH_C = [(-1.3, -15.2), (-1.3, -14.4), (-1.0, -12.6), (0.1, -10.9), (0.7, -9.9)]


def scene_c2():
    """Scene C, iteration 2: footstep-planned walk through the hall (idle, start, accelerate, gentle S-curve,
    decelerate, stop, look around) carrying a tablet; the camera leads her with a smoothed (lagging) target so it
    reacts to her rather than moving rigidly with her. Returns (rig, n_frames, metrics)."""
    import locomotion as LO
    sets.hall()
    rig, suit = character('Researcher', 'researcher-hb04')
    ground_all(rig)
    tablet_prop(rig, 'L')
    path = LO.Path(PATH_C)
    gait = LO.Gait(prop_arm='L', speed=1.2)
    P, m = LO.animate(rig, path, gait, FPS)
    print(f"FOOTLOCK2 steps {m['steps']} frames {m['frames']} drift {m['drift_mm']:.1f} mm reach(contact) {m['reach_contact_mm']:.1f} mm "
          f"reach(swing) {m['reach_swing_mm']:.1f} mm float {m['float_mm']:.1f} mm", flush=True)
    rig['fae_footlock_mm'] = m['drift_mm']
    rig['fae_reach_contact_mm'] = m['reach_contact_mm']
    n = m['frames']
    sc = bpy.context.scene
    roots = []
    for fr in range(1, n + 1):
        sc.frame_set(fr)
        roots.append(Vector((rig.location.x, rig.location.y, 0.0)))
    focus = head_empty(rig)
    cam = camera((0, 0, 1), (0, 0, 0), 32, fstop=2.8, focus=focus)
    k = int(0.6 * FPS)
    for fr in range(1, n + 1):
        lo, hi = max(0, fr - 1 - k), min(n, fr + k // 2)
        tgt = sum(roots[lo:hi], Vector()) / (hi - lo)  # lagging, smoothed target
        u = (fr - 1) / max(1, n - 1)
        u = u * u * (3 - 2 * u)
        off = Vector((1.5 - 0.5 * u, 3.6 - 1.2 * u, 0.0))
        aim_cam(cam, tgt + off + Vector((0, 0, 0.72 + 0.1 * u)), tgt + Vector((0.1, -0.3, 1.12)), roll=-1.0)
        cam.data.lens = 32 + 8 * u
        cam.keyframe_insert('location', frame=fr)
        cam.keyframe_insert('rotation_euler', frame=fr)
        cam.data.keyframe_insert('lens', frame=fr)
    sets.area('FillC', (2.5, -8.0, 2.8), (0, -12, 1.2), 90, 3.0, (0.8, 0.88, 1.0))
    sc.frame_start, sc.frame_end = 1, n
    return rig, n, m


def eevee_settings(samples, quality='high'):
    """Eevee Next (Blender 4.2+): raytraced reflections, fast GI, volumetric haze, soft shadows.
    Runs headless on llvmpipe with EGL_PLATFORM=surfaceless (Mesa libEGL) on this CPU-only machine."""
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE_NEXT'
    e = sc.eevee
    e.taa_render_samples = samples
    e.use_raytracing = quality != 'draft'
    e.ray_tracing_method = 'SCREEN'
    e.ray_tracing_options.resolution_scale = '2' if quality == 'high' else '4'
    e.ray_tracing_options.use_denoise = True
    e.fast_gi_method = 'GLOBAL_ILLUMINATION'
    e.fast_gi_resolution = '2'
    e.use_shadows = True
    e.shadow_ray_count = 2 if quality == 'high' else 1
    e.shadow_step_count = 6 if quality == 'high' else 3
    e.shadow_resolution_scale = 1.0 if quality == 'high' else 0.5
    e.volumetric_tile_size = '4' if quality == 'high' else '8'
    e.volumetric_samples = 64 if quality == 'high' else 32
    e.volumetric_end = 60.0
    e.use_volumetric_shadows = quality == 'high'
    e.use_bokeh_jittered = quality == 'high'
    e.use_fast_gi = quality != 'draft'
    e.use_shadow_jitter_viewport = True


def eevee_adapt(bake=True):
    """Per-engine adaptation for Eevee (the scene stays the same): thin glass is blended with slab refraction (screen
    space cannot see what is behind a refracting surface), and an irradiance volume is baked so emissive set pieces
    (tank medium, light strips) bounce onto the characters the way Cycles' path tracing does. The bake depends only
    on the static set, so a production would bake once per set and reuse it."""
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if bsdf and bsdf.inputs['Transmission Weight'].default_value > 0.3:
            # thin glass: transparent (tinted by the base colour) mixed with the glossy Principled by Fresnel
            nt = m.node_tree
            tw = bsdf.inputs['Transmission Weight'].default_value
            bsdf.inputs['Transmission Weight'].default_value = 0.0
            out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
            tr = nt.nodes.new('ShaderNodeBsdfTransparent')
            tr.inputs[0].default_value = bsdf.inputs['Base Color'].default_value
            fr = nt.nodes.new('ShaderNodeLayerWeight')
            fr.inputs['Blend'].default_value = 0.15
            add = nt.nodes.new('ShaderNodeMath')
            add.operation = 'ADD'
            add.use_clamp = True
            add.inputs[1].default_value = 1.0 - tw
            nt.links.new(fr.outputs['Fresnel'], add.inputs[0])
            mix = nt.nodes.new('ShaderNodeMixShader')
            nt.links.new(add.outputs[0], mix.inputs[0])
            nt.links.new(tr.outputs[0], mix.inputs[1])
            nt.links.new(bsdf.outputs[0], mix.inputs[2])
            nt.links.new(mix.outputs[0], out.inputs['Surface'])
            m.surface_render_method = 'BLENDED'
            m.use_transparency_overlap = False
    if not bake:
        return 0.0
    sets_objs = [o for o in bpy.data.objects if o.type == 'MESH' and o.parent is None and not o.name.endswith('Haze')]
    lo = Vector((min(min((o.matrix_world @ Vector(c)).x for c in o.bound_box) for o in sets_objs), min(min((o.matrix_world @ Vector(c)).y for c in o.bound_box) for o in sets_objs), 0.0))
    hi = Vector((max(max((o.matrix_world @ Vector(c)).x for c in o.bound_box) for o in sets_objs), max(max((o.matrix_world @ Vector(c)).y for c in o.bound_box) for o in sets_objs), 3.6))
    size = hi - lo
    if size.length > 60:  # the hall: probe only the region around the camera path
        lo, hi = Vector((-6, -24, 0)), Vector((6, 0, 6))
        size = hi - lo
    bpy.ops.object.lightprobe_add(type='VOLUME', location=(lo + hi) / 2)
    pr = bpy.context.object
    pr.scale = size / 2
    pr.data.resolution_x, pr.data.resolution_y, pr.data.resolution_z = 10, 10, 5
    t = time.time()
    bpy.context.view_layer.objects.active = pr
    bpy.ops.object.lightprobe_cache_bake(subset='ALL')
    return time.time() - t


def render_settings(samples, w=1080, h=1920, preview=False, engine='cycles', quality='high'):
    sc = bpy.context.scene
    if engine == 'eevee':
        eevee_settings(samples, quality)
    sc.render.engine = 'CYCLES' if engine == 'cycles' else 'BLENDER_EEVEE_NEXT'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.03 if preview else 0.015
    sc.cycles.use_denoising = True
    sc.cycles.denoiser = 'OPENIMAGEDENOISE'
    sc.cycles.max_bounces = 6
    sc.cycles.diffuse_bounces = 3
    sc.cycles.glossy_bounces = 3
    sc.cycles.transmission_bounces = 6
    sc.cycles.volume_bounces = 1
    sc.cycles.sample_clamp_indirect = 4.0
    sc.cycles.volume_step_rate = 2.0 if preview else 1.0
    sc.render.resolution_x = w
    sc.render.resolution_y = h
    sc.render.fps = FPS
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Medium High Contrast'
    sc.view_settings.exposure = 0.0
    sc.render.use_motion_blur = preview
    sc.render.motion_blur_shutter = 0.5
    sc.render.image_settings.file_format = 'PNG'


def main():
    argv = sys.argv[sys.argv.index('--') + 1 :] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--scene', default='A')
    ap.add_argument('--mode', default='still')
    ap.add_argument('--samples', type=int, default=0)
    ap.add_argument('--frame', type=int, default=1)
    ap.add_argument('--start', type=int, default=1)
    ap.add_argument('--end', type=int, default=48)
    ap.add_argument('--res', type=float, default=1.0)
    ap.add_argument('--exposure', type=float, default=0.0)
    ap.add_argument('--nohaze', action='store_true')
    ap.add_argument('--dry', action='store_true')
    ap.add_argument('--out', default='')
    ap.add_argument('--engine', default='cycles', choices=('cycles', 'eevee'))
    ap.add_argument('--quality', default='high', choices=('high', 'standard', 'draft'))
    ap.add_argument('--nobake', action='store_true')
    ap.add_argument('--volstep', type=float, default=0.0, help='Cycles volume step rate override (larger = faster haze)')
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    preview = a.mode == 'preview'
    t0 = time.time()
    out = os.path.join(OUT, a.scene + a.out)
    os.makedirs(out, exist_ok=True)
    if a.scene == 'C' and costume.ITER >= 2:
        _, n_c, _ = scene_c2()
        if preview and a.end > n_c:
            a.end = n_c
    elif a.scene == 'C':
        scene_c((a.start, a.end) if preview else (1, max(a.frame, 2)))
    elif a.scene in ('A', 'B'):
        if preview:
            # animated: rebuild the pose per frame (functions of time) and key it
            rig = (scene_a if a.scene == 'A' else scene_b)(0.0)
            rigs = [o for o in bpy.data.objects if o.type == 'ARMATURE']
            for fr in range(a.start, a.end + 1):
                t = (fr - 1) / FPS
                for o in list(bpy.data.objects):
                    if o.name.startswith(('PanelTarget', 'PanelPole', 'PointTarget', 'PointPole')):
                        bpy.data.objects.remove(o)
                for r in rigs:
                    for p in r.pose.bones:
                        for c in list(p.constraints):
                            p.constraints.remove(c)
                pose_scene(a.scene, t)
                for r in rigs:
                    bake_key(r, fr)
            for r in rigs:
                for p in r.pose.bones:
                    for c in list(p.constraints):
                        p.constraints.remove(c)
        else:
            (scene_a if a.scene == 'A' else scene_b)((a.frame - 1) / FPS)
    sc.view_settings.exposure = a.exposure
    if a.nohaze:
        for o in bpy.data.objects:
            if o.name.endswith('Haze'):
                o.hide_render = True
    print(f'BUILD {time.time() - t0:.1f}s', flush=True)
    render_settings(a.samples or (24 if preview else 192), int(1080 * a.res), int(1920 * a.res), preview, a.engine, a.quality)
    if a.engine == 'eevee':
        print(f'EEVEE_BAKE {eevee_adapt(not a.nobake):.1f}s', flush=True)
    if a.volstep:
        sc.cycles.volume_step_rate = a.volstep
    t1 = time.time()
    if a.dry:
        return
    if preview:
        sc.frame_start, sc.frame_end = a.start, a.end
        sc.render.filepath = os.path.join(out, 'preview_')
        bpy.ops.render.render(animation=True)
        n = a.end - a.start + 1
        print(f'RENDER {time.time() - t1:.1f}s for {n} frames = {(time.time() - t1) / n:.1f}s/frame', flush=True)
    else:
        sc.frame_set(a.frame)
        sc.render.filepath = os.path.join(out, f'still_f{a.frame:03d}.png')
        bpy.ops.render.render(write_still=True)
        print(f'RENDER {time.time() - t1:.1f}s', flush=True)


def pose_scene(scene, t):
    """Re-pose an already built scene A/B at time t (used for previews)."""
    rigs = {o.name: o for o in bpy.data.objects if o.type == 'ARMATURE'}
    if scene == 'A':
        if costume.ITER >= 2:
            pose_a2(rigs['ResearcherRig'], t)
        else:
            stand(rigs['ResearcherRig'], 'R', look_yaw=-24, look_pitch=3, t=t)
    else:
        err = (pose_b if costume.ITER < 2 else pose_b2)(rigs['ResearcherRig'], rigs['OperatorRig'], t)
        if err is not None:
            print(f'CONTACT t={t:.2f} {err * 1000:.1f} mm', flush=True)


def bake_key(rig, frame):
    """Key the evaluated pose (IK included) as plain rotations, so constraints can be removed."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    mats = {p.name: ev.pose.bones[p.name].matrix.copy() for p in rig.pose.bones}
    for p in rig.pose.bones:
        rest = p.bone.matrix_local
        if p.parent:
            local = (p.parent.bone.matrix_local.inverted() @ rest).inverted() @ mats[p.parent.name].inverted() @ mats[p.name]
        else:
            local = rest.inverted() @ mats[p.name]
        p.rotation_quaternion = local.to_quaternion()
        p.keyframe_insert('rotation_quaternion', frame=frame)


if __name__ == '__main__':
    main()
