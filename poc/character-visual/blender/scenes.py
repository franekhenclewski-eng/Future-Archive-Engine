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
    suit, parts = costume.dress(rig, body, rec['role'])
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


def arm_ik(rig, s, target, pole_local, name):
    """IK from the shoulder to the wrist (twist bones locked), pole in the rig's frame relative to the shoulder."""
    t = pose.empty(f'{name}Target{s}', target)
    sh = rig.data.bones[f'upperarm01.{s}'].head_local
    pl = pose.empty(f'{name}Pole{s}', rig.matrix_world @ (sh + Vector(pole_local)))
    for bn in (f'upperarm02.{s}', f'lowerarm02.{s}'):
        q = rig.pose.bones[bn]
        q.lock_ik_x = q.lock_ik_z = True
    c = rig.pose.bones[f'lowerarm02.{s}'].constraints.new('IK')
    c.target = t
    c.pole_target = pl
    c.pole_angle = math.radians(-90)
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


def scene_b(t):
    sets.lab()
    a, sa = character('Researcher', 'researcher-hb04')
    o, so = character('Operator', 'operator-ops11')
    place(a, sa, -2.62, -3.2, 0)
    place(o, so, -3.85, -2.9, 15)
    err = pose_b(a, o, t)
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


def render_settings(samples, w=1080, h=1920, preview=False):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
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
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    preview = a.mode == 'preview'
    t0 = time.time()
    out = os.path.join(OUT, a.scene + a.out)
    os.makedirs(out, exist_ok=True)
    if a.scene == 'C':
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
    render_settings(a.samples or (24 if preview else 192), int(1080 * a.res), int(1920 * a.res), preview)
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
        stand(rigs['ResearcherRig'], 'R', look_yaw=-24, look_pitch=3, t=t)
    else:
        pose_b(rigs['ResearcherRig'], rigs['OperatorRig'], t)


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
