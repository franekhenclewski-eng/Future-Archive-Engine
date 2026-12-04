"""
Acting library for the cinematic characters: standing and idle, arm IK with fingertip contact, pressing, pointing,
carried props and grounding. Shared by the Cycles backend (render_contract.py) and the look-dev labs in
poc/character-visual/blender. Moved here from the PoC scenes so there is one implementation.

Conventions: Blender Z up; a rig faces -Y at rest; `s` is the side 'L' / 'R'; times in seconds.
"""
import math

import bpy
from mathutils import Matrix, Quaternion, Vector  # noqa: F401

import costume
import pose

# On the MakeHuman arm chain an IK pole angle of -90 deg does not aim the elbow at the pole; 180 does (measured,
# docs/character-visual/06-iteration-2.md section 6.6). -90 stays the arm_ik default so iteration 1 reproduces.
POLE_TOWARDS = 180.0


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


def head_empty(rig, name='FocusHead'):
    e = pose.empty(name, (0, 0, 0))
    e.parent = rig
    e.parent_type = 'BONE'
    e.parent_bone = 'head'
    e.location = (0, 0, 0)
    return e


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


# ---------------------------------------------------------------- seated posture
# The same geometry as src/engines/character/posture.ts (seatedLegs): keep the two in step (tests compare them).
HIP_ABOVE_SEAT = 0.048
PITCH_MIN, PITCH_MAX = -0.35, 0.6
TILT_MAX = 0.9  # shin tilt beyond which the pose is a squat


def seated_legs(hip_height, thigh, shin, ankle_height, seat_height, height):
    """Leg angles for sitting on a surface `seat_height` m above the floor (see posture.ts)."""
    hip_y = seat_height + HIP_ABOVE_SEAT * height
    drop = hip_y - ankle_height
    x = max(-1.0, min(1.0, (drop - shin) / thigh))
    pitch = max(PITCH_MIN, min(PITCH_MAX, math.asin(x)))
    knee_y = hip_y - thigh * math.sin(pitch)
    shin_drop = knee_y - ankle_height
    tilt, problem = 0.0, None
    if shin_drop > shin + 1e-6:
        problem = f'seat {seat_height:.2f} m is too high: the feet would hang {100 * (shin_drop - shin):.0f} cm above the floor'
    else:
        tilt = math.acos(min(1.0, shin_drop / shin))
        if tilt > TILT_MAX:
            problem = f'seat {seat_height:.2f} m is too low to sit on with the feet on the floor (a squat)'
    hip_flex = math.pi / 2 - pitch
    return {'hipY': hip_y, 'thighPitch': pitch, 'hipFlex': hip_flex, 'shinTilt': tilt, 'kneeFlex': hip_flex - tilt,
            'footForward': thigh * math.cos(pitch) + shin * math.sin(tilt), 'problem': problem}


def leg_chain(rig, floor_z=0.0):
    """Standing leg chain of a grounded rig in its rest pose (m, heights above floor_z): the inputs of seated_legs."""
    b = rig.data.bones
    mw = rig.matrix_world
    out = []
    for s in 'LR':
        hip = mw @ b[f'upperleg01.{s}'].head_local
        knee = mw @ b[f'lowerleg01.{s}'].head_local
        ankle = mw @ b[f'lowerleg02.{s}'].tail_local
        out.append((hip.z - floor_z, (knee - hip).length, (ankle - knee).length, ankle.z - floor_z))
    return tuple(sum(v[i] for v in out) / 2 for i in range(4))


def sit(rig, legs, seat_xy, seat_z):
    """Seat a posed rig: thighs forward and down by the thigh pitch, shins tilted, feet kept flat, the hip joints
    centred over seat_xy at legs['hipY'] above the floor (seat_z is the floor height under the seat). The torso keeps
    whatever the idle put on it (upright). Call after the idle/arm pose, before IK contact (it moves the root)."""
    R = rig.matrix_world.to_3x3().normalized()
    inv = R.inverted()
    fwd = R @ Vector((0, -1, 0))  # the rig faces -Y
    pitch, tilt = legs['thighPitch'], legs['shinTilt']
    for s in 'LR':
        pb = rig.pose.bones
        bpy.context.view_layer.update()
        foot = (pb[f'foot.{s}'].tail - pb[f'foot.{s}'].head).normalized() if f'foot.{s}' in pb else None
        thigh_dir = (fwd * math.cos(pitch) + Vector((0, 0, -math.sin(pitch)))).normalized()
        shin_dir = (fwd * math.sin(tilt) + Vector((0, 0, -math.cos(tilt)))).normalized()
        pose.aim(rig, f'upperleg01.{s}', inv @ thigh_dir)
        pose.aim(rig, f'upperleg02.{s}', inv @ thigh_dir)
        pose.aim(rig, f'lowerleg01.{s}', inv @ shin_dir)
        pose.aim(rig, f'lowerleg02.{s}', inv @ shin_dir)
        if foot is not None:
            pose.aim(rig, f'foot.{s}', foot)  # flat on the floor as it stood
    bpy.context.view_layer.update()
    hips = [rig.matrix_world @ rig.pose.bones[f'upperleg01.{s}'].head for s in 'LR']
    mid = (hips[0] + hips[1]) / 2
    goal = Vector((seat_xy[0], seat_xy[1], seat_z + legs['hipY']))
    rig.location += (goal - mid)
    bpy.context.view_layer.update()
