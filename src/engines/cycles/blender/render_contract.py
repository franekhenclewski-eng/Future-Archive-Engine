"""
Cycles backend adapter: render one shot from its scene contract.

  blender -b --factory-startup --python render_contract.py -- scene.json FRAMES_DIR REPORT.json

The contract (src/core/scene-contract.ts) is the shot as the Three.js runtime resolved it: the static set as a GLB,
the camera, lights, exposure and fog for every frame, and each character's identity, actions and locomotion plan.
This script rebuilds that scene in Blender:

  set      glTF import of set.glb (geometry, materials, emissive screens)
  lights   one Blender light per contract light, energy keyed per frame (unit conversion below)
  world    background + hemisphere fill; fog → a volume domain when the profile allows volumetrics
  camera   position, orientation, lens and focus keyed per frame
  people   builder.build(identity) — the MakeHuman body + sealed-suit costume — posed on the contract's locomotion
           plan (2.0.0, drawer 'identity'): pelvis, both legs, feet and toes exactly where the plan puts them
           (legs.py), seated ones included; the upper body from locomotion.walk_upper() while walking and from the
           acting library's idle while standing or sitting, with the actions of the head and the hands (look, point,
           press, reach, type) over either

and writes FRAMES_DIR/f0000.png … plus REPORT.json (device, timings, identity hashes, contact errors, warnings, and
`footContact`: per cast member and frame, the feet as the metrics read them, from the keyed animation).
Coordinates: the contract is Y-up (Three.js); Blender is Z-up: (x, y, z) → (x, -z, y), the same mapping glTF uses.

FAE_CYCLES_BAKE_ONLY=1 (tests and measurements only): build and key the characters, write the report with
`footContact`, render nothing (no set, lights or camera).
"""
import importlib
import json
import math
import os
import resource
import sys
import time

import bpy
from mathutils import Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import acting  # noqa: E402
import anim_compat  # noqa: E402
import contact_probe  # noqa: E402
import gaze  # noqa: E402
import grip  # noqa: E402
import builder  # noqa: E402
import hardware  # noqa: E402
import legs  # noqa: E402
import locomotion  # noqa: E402
import materials  # noqa: E402
import pose  # noqa: E402
import secondary  # noqa: E402

CONTRACT_MAJOR = 2
# Light units. Three.js (r155+, physically based mode) names its units candela / lux / nits, but its shaders use the
# number directly as radiometric intensity at a pixel scale of 1: a Lambert surface of albedo r at distance d from a
# point light of "I cd" renders as r/pi * I/d^2 (BRDF_Lambert = r/pi; no 683 lm/W anywhere). Cycles renders a point
# light of P watts as r/pi * P/(4 pi d^2). Equal pixels therefore need P = 4 pi I, a sun of strength I, an area light
# of P = I * w * h * pi (radiance I over the rectangle) and, for the hemisphere light (irradiance C*I with no pi in
# Three.js), a uniform world radiance of C*I/pi. GAIN stays as a per-family calibration hook, measured against the
# Three.js render of the same frame (docs/character-visual/07-production-integration.md); 1.0 = the derivation above.
# Three.js ACESFilmicToneMapping multiplies the scene by exposure / 0.6 before its curve; AgX has no such pre-scale.
# The adapter divides by it too, so the same `exposure` lands mid-grey at the same place (curve shapes still differ).
ACES_PRESCALE = 0.6
GAIN = {'point': 1.0, 'spot': 1.0, 'directional': 1.0, 'rect': 1.0, 'hemisphere': 1.0}
# Three.js FogExp2 has transmittance exp(-(density·d)²); a volume with extinction sigma has exp(-sigma·d). Matching
# them at the typical subject distance D gives sigma = density² · D.
FOG_MATCH_DISTANCE = 6.0

WARN = []
# The shot's look (contract 1.2.0 `look`, src/core/look): view transform, shadow policy, ambient scale, volume and
# shutter. Empty = the 1.1.0 behaviour (AgX Medium High Contrast, every light shadowing).
LOOK = {}
POINT_LOG = []  # (index-to-target error in degrees, arm extension) at full pointing weight


def warn(msg):
    WARN.append(msg)
    print('FAE_WARN ' + msg, flush=True)


def zup(v):
    return Vector((v[0], -v[2], v[1]))


Y_TO_Z = Quaternion((1, 0, 0), math.radians(90))


def zup_quat(q):
    return Y_TO_Z @ Quaternion((q[3], q[0], q[1], q[2]))


# ---------------------------------------------------------------- scene

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_set(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.data.objects if o not in before]
    for o in objs:
        if o.type in ('LIGHT', 'CAMERA'):
            bpy.data.objects.remove(o)  # lights and camera come from the samples, never from the GLB
    return [o for o in bpy.data.objects if o not in before]


def bounds(objs):
    lo = Vector((math.inf,) * 3)
    hi = Vector((-math.inf,) * 3)
    for o in objs:
        if o.type != 'MESH':
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    return lo, hi


def light_energy(ls):
    i = ls['intensity']
    t = ls['type']
    if t in ('point', 'spot'):
        return i * 4 * math.pi * GAIN[t]  # Blender spot power is specified as for a point light
    if t == 'directional':
        return i * GAIN[t]
    if t == 'rect':
        return i * ls.get('width', 1) * ls.get('height', 1) * math.pi * GAIN[t]
    return 0.0


FALLOFF = {'lights': 0, 'mismatched': []}


def note_falloff(ls):
    """Cycles' lamps fall off as 1/d² without range: list the point/spot lights the contract draws otherwise."""
    if ls['type'] not in ('point', 'spot'):
        return
    FALLOFF['lights'] += 1
    decay = ls.get('decay', 2)
    if abs(decay - 2) > 1e-6 or ls.get('distance', 0) > 0:
        FALLOFF['mismatched'].append({'id': ls['id'], 'decay': decay, 'distance': ls.get('distance', 0)})


def make_light(ls):
    t = ls['type']
    kind = {'point': 'POINT', 'spot': 'SPOT', 'directional': 'SUN', 'rect': 'AREA'}[t]
    data = bpy.data.lights.new(ls['id'], kind)
    # shadow policy: 'cast-shadow' follows the Three.js flag (same shadowing lights in both renderers)
    data.use_shadow = bool(ls['castShadow']) if LOOK.get('shadowPolicy') == 'cast-shadow' else True
    radius = ls.get('radius', 0.05)  # source radius of look rig lights (contract 1.2.0), else the 1.1.0 default
    if kind == 'POINT':
        data.shadow_soft_size = radius
    if kind == 'SUN' and 'radius' in ls:
        data.angle = min(0.2, ls['radius'])
    if kind == 'SPOT':
        data.spot_size = min(math.pi, 2 * ls.get('angle', 0.5))
        data.spot_blend = min(1.0, ls.get('penumbra', 0.2))
        data.shadow_soft_size = radius
    if kind == 'AREA':
        data.shape = 'RECTANGLE'
        data.size = ls.get('width', 1)
        data.size_y = ls.get('height', 1)
    ob = bpy.data.objects.new(ls['id'], data)
    bpy.context.collection.objects.link(ob)
    return ob


def apply_lights(samples):
    """Create every light that appears in any frame and key energy, colour and transform per frame."""
    objs = {}
    for s in samples:
        for ls in s['lights']:
            if ls['type'] != 'hemisphere' and ls['id'] not in objs:
                objs[ls['id']] = make_light(ls)
                note_falloff(ls)
    for s in samples:
        fr = s['frame'] + 1
        present = {ls['id']: ls for ls in s['lights']}
        for lid, ob in objs.items():
            ls = present.get(lid)
            ob.data.energy = light_energy(ls) if ls else 0.0
            ob.data.keyframe_insert('energy', frame=fr)
            if not ls:
                continue
            ob.data.color = ls['color']
            ob.data.keyframe_insert('color', frame=fr)
            ob.location = zup(ls['position'])
            if 'direction' in ls:
                ob.rotation_mode = 'QUATERNION'
                ob.rotation_quaternion = zup(ls['direction']).to_track_quat('-Z', 'Y')
                ob.keyframe_insert('rotation_quaternion', frame=fr)
            ob.keyframe_insert('location', frame=fr)
    return objs


def apply_world(samples):
    w = bpy.data.worlds.new('World')
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    for s in samples:
        hemi = [ls for ls in s['lights'] if ls['type'] == 'hemisphere']
        col = Vector(s['background'])
        strength = 0.02
        if hemi:
            sky = sum((Vector(h['color']) * h['intensity'] for h in hemi), Vector((0, 0, 0)))
            ground = sum((Vector(h.get('groundColor', h['color'])) * h['intensity'] for h in hemi), Vector((0, 0, 0)))
            amb = (sky + ground) * 0.5 / math.pi * GAIN['hemisphere'] * LOOK.get('ambientScale', 1.0)
            col = amb
            strength = 1.0
        if s.get('ambientProbe'):
            # the Three.js environment probe's diffuse term (contract 1.1.0): uniform world radiance, added
            col = col * strength + Vector(s['ambientProbe']) * LOOK.get('ambientScale', 1.0)
            strength = 1.0
        bg.inputs['Color'].default_value = (*col, 1)
        bg.inputs['Strength'].default_value = strength
        bg.inputs['Color'].keyframe_insert('default_value', frame=s['frame'] + 1)
        bg.inputs['Strength'].keyframe_insert('default_value', frame=s['frame'] + 1)


def apply_fog(samples, set_objs, profile):
    dens = max(s['fogDensity'] for s in samples)
    if dens <= 0:
        return None
    if not profile['volumetrics']:
        warn(f'fog (FogExp2 {dens:g}) skipped: profile has volumetrics off')
        return None
    lo, hi = bounds(set_objs)
    if not all(math.isfinite(x) for x in (*lo, *hi)):
        return None
    lo -= Vector((1, 1, 0.2))
    hi += Vector((1, 1, 1))
    bpy.ops.mesh.primitive_cube_add(location=(lo + hi) / 2)
    box = bpy.context.active_object
    box.name = 'FogDomain'
    box.scale = (hi - lo) / 2
    m = bpy.data.materials.new('fog')
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.remove(nt.nodes['Principled BSDF'])
    vol = nt.nodes.new('ShaderNodeVolumePrincipled')
    atm = LOOK.get('atmosphere') or {}
    vol.inputs['Density'].default_value = dens * dens * FOG_MATCH_DISTANCE * atm.get('densityScale', 1.0)
    vol.inputs['Anisotropy'].default_value = atm.get('anisotropy', 0.45)
    vol.inputs['Color'].default_value = (*[min(1.0, 0.6 + c) for c in samples[0]['background']], 1)
    nt.links.new(vol.outputs['Volume'], nt.nodes['Material Output'].inputs['Volume'])
    box.data.materials.append(m)
    box.visible_shadow = False
    return box


def apply_camera(samples):
    cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.rotation_mode = 'QUATERNION'
    cd = cam.data
    cd.sensor_fit = 'VERTICAL'
    cd.sensor_height = 36.0
    for s in samples:
        fr = s['frame'] + 1
        c = s['camera']
        cam.location = zup(c['position'])
        cam.rotation_quaternion = zup_quat(c['quaternion'])
        cd.lens = 18.0 / math.tan(math.radians(c['fovDeg']) / 2)
        cd.clip_start = max(0.01, c['near'])
        cd.clip_end = c['far']
        cd.dof.use_dof = c['focus'] is not None
        if c['focus'] is not None:
            cd.dof.focus_distance = c['focus']
            cd.dof.aperture_fstop = c['fStop']
            cd.dof.keyframe_insert('focus_distance', frame=fr)
        cam.keyframe_insert('location', frame=fr)
        cam.keyframe_insert('rotation_quaternion', frame=fr)
        cd.keyframe_insert('lens', frame=fr)
    return cam


# ---------------------------------------------------------------- characters

# a target less than this to the left of straight ahead is the right hand's, as in the Three.js rig: a character that
# turned to its target has it at 0, and rounding chose the hand
SIDE_AHEAD = 0.01


def side_of(rig, target):
    local = rig.matrix_world.inverted() @ target
    return 'L' if local.x > SIDE_AHEAD else 'R'  # the rig faces -Y; its left is +X


# how far the head turns to a side, and up and down (degrees)
LOOK_YAW, LOOK_PITCH = 70.0, 40.0


def eyes_of(rig):
    """Where the head is over the chest as it is posed, in the rig's frame, with the neck at rest: the turn that a gaze
    gives the neck moves the head bone by some centimetres, and a gaze measured from there answered itself."""
    bpy.context.view_layer.update()
    chest = rig.pose.bones['spine01']
    return chest.matrix @ chest.bone.matrix_local.inverted() @ rig.data.bones['head'].head_local


def look_angles(rig, target, eyes, over=1, low=LOOK_PITCH):
    """Yaw/pitch (degrees, pose.look convention) that turn the head towards a world point (gaze.py). eyes: where the head is
    in the rig's frame (eyes_of); over: the shoulder over which it looks behind; low: how far down it looks at most."""
    bpy.context.view_layer.update()
    d = rig.matrix_world.inverted() @ target - eyes
    away = math.hypot(d.x, d.y)
    yaw = gaze.turn(math.degrees(math.atan2(d.x, -d.y)), over, LOOK_YAW, away)
    return yaw, max(-LOOK_PITCH, min(low, -math.degrees(math.atan2(d.z, away))))


def look_sides(c, times):
    """The shoulder over which each action with a target looks behind, from the plan's root and heading over its time."""
    for a in c['actions']:
        if not a.get('target'):
            continue
        end = a['end'] if a.get('end') is not None else math.inf
        a['_side'] = gaze.side(
            math.degrees(math.atan2(a['target'][0] - e['root'][0], a['target'][2] - e['root'][2]) - e['heading'])
            for t, e in zip(times, c['locomotion']['frames']) if a['start'] <= t <= end)


def clear_temp(prefix):
    for o in [o for o in bpy.data.objects if o.name.startswith(prefix)]:
        bpy.data.objects.remove(o)


# an action's weight eases in over this much time after its start and out over it before its end (s): ACTION_BLEND of
# src/engines/character/gait/params.ts, the envelope of both renderers (tests/cycles-locomotion-contract.test.ts)
ACTION_BLEND = 0.4


def action_weight(a, t):
    """Weight of an action at time t (params.ts actionWeight): an action without an end holds until the shot ends."""
    if t < a['start']:
        return 0.0
    w = acting.ease((t - a['start']) / ACTION_BLEND)
    end = a.get('end')
    return w if end is None else w * (1.0 - acting.ease((t - (end - ACTION_BLEND)) / ACTION_BLEND))


def posture_bend(c, t):
    """How far a kneel and a crouch bend the trunk forward at time t (degrees)."""
    return sum(action_weight(a, t) * max(0.0, math.degrees(sum(acting.POSTURES[a['type']]['spine']))) for a in c['actions'] if a['type'] in acting.POSTURES)


def intent(rig, c, t, eyes):
    """What the character's actions ask of its head and hands at time t: (gaze, scan, arms). gaze: (yaw, pitch, weight),
    the turn of the head towards its targets, each times its weight (degrees, in the rig's frame), from a head at `eyes`
    (eyes_of); scan: the yaw of `look-around`; arms: [(kind, action, target, weight)] of the acting hands, in the order the
    actions start. How far down the neck lets it look counts from the trunk that a kneel or a crouch bends: there a face looks
    down by that much more. (Held 40 degrees under the horizon, the face of a crouch looked 22 to 28 degrees over its own
    hand. A lean to a hand adds nothing: it comes and goes in the 0.4 s of the reach, and a face that looked further down
    while the trunk goes down moved the head by more than 60 mm in a frame.)"""
    low = LOOK_PITCH + posture_bend(c, t)
    yaw = pitch = scan = held = 0.0
    arms, looks = [], []
    for a in sorted(c['actions'], key=lambda a: a['start']):
        w = action_weight(a, t)
        if w <= 0:
            continue
        tgt = zup(a['target']) if a.get('target') else None
        kind = a['type']
        if kind == 'look-around':
            scan += 35 * math.sin(2 * math.pi * (t - a['start']) / 3.2) * w
            looks = [(at, v * (1.0 - w), b) for at, v, b in looks]
        elif kind in ('look', 'kneel', 'crouch-inspect') and tgt is not None:
            looks.append((tgt, w, a))
        elif kind in ('point', 'press', 'reach', 'type') and tgt is not None:
            arms.append((kind, a, tgt, w))
            if kind != 'point':
                looks.append((tgt + Vector((0, 0, 0.1)), w, a))  # the eyes follow the hand to the key
    # of targets whose actions overlap, the later one takes the head over by its weight, as in the Three.js rig (character.ts)
    for tgt, w, a in looks:
        y, p = look_angles(rig, tgt, eyes, a.get('_side', 1), low)
        yaw, pitch, held = yaw + (y - yaw) * w, pitch + (p - pitch) * w, held + (1.0 - held) * w
    return (yaw, pitch, held), scan, arms


def stand(rig, c, t, look, scan):
    """The upper body of a standing or seated character at time t (acting library): no pelvis shift and no leg pose
    (the legs are the plan's, legs.py)."""
    acting.idle2(rig, t, look_yaw=look[0] + scan, look_pitch=look[1], contrapposto=False)
    if c.get('_grip') and not c.get('_arm'):
        acting.hang_arm(rig, 'L')  # what it carries keeps the arm plumb: the breath and the idle's elbow do not swing it
    for a in c['actions']:
        w = action_weight(a, t) if a['type'] in acting.POSTURES else 0.0
        if w > 0:
            before = legs.pose_locals(rig)
            acting.posture(rig, a['type'], t, look[0] + scan, look[1], look[2], carrying='_grip' in c)
            legs.apply_locals(rig, before, legs.pose_locals(rig), w)
            if w < 1.0 and a['type'] != 'recoil':
                for s in 'LR':
                    acting.swing_out(rig, s, acting.POSTURE_SWING, w)  # on their way the hands go around the thigh that rises
    if c.get('_grip'):
        pose.apply_grip(rig, c['_grip'])  # the holding hand keeps exactly its solved grip
    if c.get('_arm'):
        pose.apply_grip(rig, c['_arm'])  # reading grip: the arm keeps its solved posture


# a press (s, from the start of its action) and the presses of a `type`, one after the other
PRESS_AT, TYPE_AT, TYPE_EVERY = 0.5, 0.45, 0.42
# where the keys of a `type` lie beside its target (m, world), in turn
TYPE_KEYS = ((-0.02, 0.0), (0.02, 0.015), (0.0, -0.01))
# between two presses of a `type` the finger goes to the next key while it is up (s after the press)
TYPE_LEAVES, TYPE_ARRIVES = 0.17, 0.39


def reach_goal(kind, a, tgt, t):
    """Where the fingertip of a press, a type or a reach is at time t, and how far a key is down (0..1)."""
    if kind not in ('press', 'type'):
        return tgt.copy(), 0.0
    end = a['end'] if a.get('end') is not None else math.inf
    presses = [PRESS_AT] if kind == 'press' else [TYPE_AT + TYPE_EVERY * i for i in range(2 + max(0, int((t - a['start']) / TYPE_EVERY)))]
    presses = [a['start'] + x for x in presses if a['start'] + x < end - 0.2]
    # hover 3 cm above the key, dip 3 mm below its top for 0.14 s per press
    dip, key = 0.0, Vector((*TYPE_KEYS[0], 0)) if kind == 'type' else Vector()
    for i, tp in enumerate(presses):
        if tp - 0.1 <= t <= tp + 0.24:
            dip = max(dip, math.sin(math.pi * (t - (tp - 0.1)) / 0.34))
        if kind == 'type' and i + 1 < len(presses):
            to = Vector((*TYPE_KEYS[(i + 1) % len(TYPE_KEYS)], 0))
            key = key.lerp(to, acting.ease((t - tp - TYPE_LEAVES) / (TYPE_ARRIVES - TYPE_LEAVES)))
    return tgt + key + Vector((0, 0, 0.03 * (1 - dip) - 0.003 * dip)), dip


HAND_SHAPE = {'reach': acting.REACH_FLEX, 'press': acting.PRESS_FLEX, 'type': acting.PRESS_FLEX}


def reach_leans(rig, c, times, body):
    """What a reaching action keeps from its start to its end, set before the first frame is keyed: its hand, and the lean of
    the trunk that brings the shoulder within reach of the target. The lean is solved on the body as it stands, kneels or
    crouches while the action holds, and comes in and goes with the action. (Solved anew on every frame, against a crouch
    that was itself still coming, it went to its limit and back, and the head with it 8 cm in a frame.)
    body(i): poses the body of frame i, without its hands."""
    for a in c['actions']:
        kind = a['type']
        if kind not in HAND_SHAPE and kind != 'point' or not a.get('target'):
            continue
        tgt = zup(a['target'])
        weights = [action_weight(a, t) for t in times]
        on = [i for i, w in enumerate(weights) if w > 0]
        if not on:
            continue
        # the hand nearer to the target when the action starts keeps it: chosen anew on every frame, it changed over in one
        # frame when the character had turned to its target. The left hand holds the tablet: the free hand acts
        body(on[0])
        a['_hand'] = s = 'R' if c.get('_grip') else side_of(rig, tgt)
        if kind == 'point':
            continue
        most = max(weights)
        full = [i for i in on if weights[i] > most - 0.01]
        full = [full[round(k * (len(full) - 1) / (LEAN_SAMPLES - 1))] for k in range(LEAN_SAMPLES)]
        found, short = [], []
        for i in dict.fromkeys(full):
            seat = body(i)
            least = acting.reach_lean(math.hypot(tgt.x - rig.location.x, tgt.y - rig.location.y), c['height'])
            limit = acting.tip_reach(rig, s, HAND_SHAPE[kind])
            lean, reach = acting.lean_to_reach(rig, s, reach_goal(kind, a, tgt, times[i])[0], limit, least, seat)
            found.append((reach <= limit, lean))
            short.append(acting.most_of_arm(reach, limit))
        # a character that walks past its target leans for the frames in which it can reach it at all
        a['_lean'] = max(lean for ok, lean in found if ok or not any(o for o, _ in found))
        a['_most'] = max(short)


def rest_hands(rig, c, t, arms):
    """The hands of a kneel and a crouch stay on their thighs while the trunk leans and turns to a target over them. (Bent
    along with the trunk, the free hand of a kneeling character that pressed a button went through its raised thigh.)"""
    # as soon as the trunk begins to move: late, the hand had sunk into the thigh already
    moved = 1.0 - math.prod((1.0 - w) ** 3 for _, _, _, w in arms)
    for a in c['actions']:
        for s, held in a.get('_rest', {}).items():
            w = moved * action_weight(a, t)
            if w > 0:
                acting.hold_hand(rig, s, held, w)


# on how many frames of its hold the lean of a reaching action is solved: the body moves little between them
LEAN_SAMPLES = 6


# how far back over the trunk the neck bends (degrees)
NECK_BACK = 60.0


def chest_turn(rig):
    """How the chest is turned from its rest, in the rig's frame."""
    bpy.context.view_layer.update()
    chest = rig.pose.bones['spine01']
    return chest.matrix.to_quaternion() @ chest.bone.matrix_local.to_quaternion().inverted()


def raise_head(rig, c, t, look, chest, kept):
    """The head keeps to its target over a trunk that has leaned to it: the neck makes up for the lean, as it did for the
    bend of the posture, and the target lies elsewhere for a head that has come down. look, chest: the gaze that the head was
    posed with and chest_turn, before the lean; kept: how much of the lean belongs to a hand that the eyes follow. The neck
    makes up for that much of it whole, as it comes, and for the rest by the weight of the gaze. (Bent along with the trunk,
    the face of a character that reached far down looked at the floor, 50 to 70 degrees below the key, and the helmet came
    down onto the forearm.)"""
    yaw, pitch, held = intent(rig, c, t, eyes_of(rig))[0]
    leaned = chest_turn(rig) @ chest.inverted()
    axis, lean = (leaned if leaned.w >= 0 else -leaned).to_axis_angle()
    up = chest @ Vector((0, 0, 1))
    bent = math.degrees(math.atan2(-up.y, up.z))
    back = max(0.0, min(math.degrees(lean) * (kept + (1.0 - kept) * held), NECK_BACK - bent * held + pitch))
    for b, f in pose.NECK:
        pose.rot(rig, b, axis, -back * f)
    pose.look(rig, yaw - look[0], pitch - look[1])


def use_hands(rig, c, t, arms, look, seat, contact_log):
    """Put the acting hands on their targets over the posed upper body, standing, seated or walking alike (as the arm IK of
    the Three.js rig follows every pose layer). The trunk leans for all of them first (reach_leans); then each action takes
    its arm over by its weight, from where the ones before it have it: of two actions that overlap in one hand, the later one
    takes the hand along."""
    # one lean of the trunk for all actions: each comes in and goes by its weight, and where two cross, the larger one takes
    # over without a kink (the 4-norm)
    pointing = sum((w * acting.reach_lean(math.hypot(tgt.x - rig.location.x, tgt.y - rig.location.y), c['height'])) ** 4 for kind, _, tgt, w in arms if kind == 'point')
    reaching = sum((w * a['_lean']) ** 4 for kind, a, _, w in arms if kind != 'point')
    lean = (pointing + reaching) ** 0.25
    if lean > 0:
        # the turn of the trunk that goes with it, for the actions of either hand
        turn = {s: sum((w * acting.reach_turn(s, a.get('_lean', 0.0))) ** 4 for _, a, _, w in arms if a['_hand'] == s) ** 0.25 for s in 'LR'}
        chest = chest_turn(rig)
        acting.lean_torso(rig, lean, seat, turn['R'] - turn['L'])
        raise_head(rig, c, t, look, chest, reaching / (pointing + reaching))
    rest_hands(rig, c, t, arms)
    for kind, a, tgt, w in arms:
        s = a['_hand']
        if kind == 'point':
            ext = acting.point_at(rig, s, tgt, w)
            if w >= 1.0:
                POINT_LOG.append((acting.pointing_error_deg(rig, s, tgt), ext))
            legs.apply_locals(rig, legs.pose_locals(rig))  # its constraints baked: the next action starts from there
            continue
        goal, dip = reach_goal(kind, a, tgt, t)
        far = (goal - acting.shoulder_world(rig, s)).length
        touch(rig, s, kind, goal, dip, w, a['_lean'], a['_most'])
        if w >= 1.0:  # it has arrived: at a weight of 0.99 the hand is still up to a centimetre away
            miss = (goal - acting.fingertip(rig, s)).length
            contact_log.append(miss)
            if miss > a.get('_miss', (0.0, 0.0))[0]:
                a['_miss'] = (miss, far)


# how far the forearm turns the palm down for a touch (degrees from the skeleton's rest, acting.put_tip)
TOUCH_PRONATE = 18.0
# a goal this far from the shoulder towards the middle of the body (m) begins to send the elbow out, and one that far has it
# out; a goal that bends the arm counts for more: ACROSS_NEAR for each length of the arm that it is nearer than its reach
ACROSS, ACROSS_NEAR = (0.0, 0.14), 0.35


def touch(rig, s, kind, goal, dip, w, lean, most):
    """The fingertip of hand `s` goes to `goal` by the action's weight. The whole gesture is solved on every frame, in closed
    form, and every joint goes there by the weight. (The wrist was stepped towards the goal until the
    fingertip met it: near a straight arm it stopped at another elbow from one frame to the next, 74 mm away.)"""
    k = 1 if s == 'L' else -1
    before = legs.pose_locals(rig)
    acting.straight_hand(rig, s)
    if kind == 'reach':
        acting.shape_fingers(rig, s, acting.REACH_FLEX)
        pose.thumb_in(rig, s, 0.6)
    else:
        acting.press_hand(rig, s, 0.85 + 0.15 * dip)
    # the elbow back and down, and out to the side the lower the goal is and the deeper the trunk leans: nearer to the body,
    # the forearm brushed the hip of the suit and the helmet of a head that had come down beside it. At the shoulder's height
    # the elbow hangs
    shoulder = acting.shoulder_world(rig, s)
    low = max(0.0, min(1.0, (shoulder.z - goal.z - 0.1) / 0.4))
    out = 0.05 + 0.35 * acting.deep_reach(lean) + 0.75 * low
    # and out for a goal in front of the chest: there the forearm of a hanging elbow went through the suit
    way = rig.matrix_world.to_3x3().normalized().transposed() @ (goal - shoulder)
    across = -k * way.x + ACROSS_NEAR * max(0.0, 1 - way.length / acting.tip_reach(rig, s, HAND_SHAPE[kind]))
    out += max(0.0, 1.0 - out) * acting.ease((across - ACROSS[0]) / (ACROSS[1] - ACROSS[0]))
    pole = rig.matrix_world @ (rig.data.bones[f'upperarm01.{s}'].head_local + Vector((out * k, 0.35, -0.5)))
    acting.put_tip(rig, s, goal, pole, TOUCH_PRONATE, most)
    if w < 1.0:
        legs.apply_locals(rig, before, legs.pose_locals(rig), w)


# a fingertip further than this from its goal is reported (m): the owner's limit for an IK contact, CONTACT_PASS_MM of
# src/pipeline/render-backends/cycles.ts
CONTACT_LIMIT = 0.005


def warn_misses(c):
    """One warning for each action whose fingertip stays off its target, with the most that it misses over the shot."""
    for a in c['actions']:
        miss, far = a.get('_miss', (0.0, 0.0))
        if miss > CONTACT_LIMIT:
            warn(f"{c['cast']}: {a['type']} target is {far:.2f} m from the shoulder, the arm reaches {far - miss:.2f} m — out of reach by {100 * miss:.1f} cm")


# the upper body is the walk's (locomotion.walk_upper) at full weight from this speed (m/s), the idle's at 0
WALK_UPPER_FULL = 0.35
# the head leads a turn by the heading change over this much time (s)
TURN_LOOKAHEAD = 0.7


def _smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def build_character(c, fps, contact_log):
    """Build one cast member and key its animation from the contract's locomotion plan. Returns the rig, its motion
    metrics and the leg state the foot-contact bake reads (measured geometry, rest chain, misses). A seated character is
    drawn like a standing one: the plan rests its pelvis on the seat and puts both feet on the floor in front of it."""
    rec = {'height': c['height'], 'identityHash': c['identityHash'], 'cinematic': c['cinematic']}
    try:
        if c['cinematic'].get('generated'):
            raise LookupError  # a generated body is not in identities.json by design
        lib = builder.load(c['characterId'])
        if lib['identityHash'] != c['identityHash']:
            warn(f"{c['cast']}: identity {c['characterId']} hash {c['identityHash']} differs from identities.json "
                 f"({lib['identityHash']}): run `npm run fae -- characters export`")
    except KeyError:
        warn(f"{c['cast']}: {c['characterId']} missing from identities.json (built from the contract record)")
    except LookupError:
        print(f"FAE_GENERATED_BODY {c['cast']} {c['cinematic']['generated']['spec']} {c['cinematic']['generated']['requestHash']}", flush=True)
    rig, suit, _ = builder.build(c['characterId'], name=c['cast'], record=rec)
    if os.environ.get('FAE_CYCLES_SPEC_MATERIALS') == '1':
        # parity check only: draw the character with exactly the shared material specification (what Three.js gets)
        worn = [o for o in bpy.data.objects if o.parent == rig or o.find_armature() == rig]
        print(f"FAE_SPEC_MATERIALS {c['cast']} slots={materials.spec_materials(worn)}", flush=True)
    loco = c['locomotion']
    frames = loco['frames']
    # the built rig's own leg and foot (rest pose): the legs are solved on its joints, the metrics read its soles
    measured = legs.measure(rig)
    rest = legs.Rest(rig, measured['soleZ'])
    geo = loco['geometry']
    for kind, field, mv, cv in legs.geometry_mismatch(measured, geo):
        warn(f"{c['cast']}: {kind}: {field} of the built rig {mv} differs from the plan's {cv} by more than 2 mm "
             f"(plan foot: {geo['foot'].get('source')})")
    f0 = frames[0]
    legs.place(rig, rest, f0['root'], f0['heading'], f0['pelvis'])
    rig['hang'] = acting.hang_width(rig)
    pose.reset(rig)
    bpy.context.view_layer.update()
    carry = c['holding'] == 'tablet'
    if carry and c.get('grip') == 'read':
        # the reading grip (character/interaction.ts): arm and hand solved once, re-applied on every frame
        _board, c['_grip'], c['_arm'], gaps = grip.read_tablet(rig, 'L')
        print(f"FAE_GRIP {c['cast']} read " + ' '.join(f'{k}={v}' for k, v in gaps.items()), flush=True)
        c['_grip_gaps'] = gaps
    elif carry:
        # grip first: the board is placed from the posed hand and the hand keeps that grip on every frame
        acting.hang_arm(rig, 'L')
        _board, c['_grip'], gaps = acting.hold_tablet(rig, 'L')
        print(f"FAE_GRIP {c['cast']} " + ' '.join(f'{k}={v}' for k, v in gaps.items()), flush=True)
        c['_grip_gaps'] = gaps
    # the walk's upper body needs the speed relative to the cruise, the acceleration and the turn ahead
    cruise = max([e['speed'] for e in frames] + [0.0])
    times = [e['f'] / fps for e in frames]
    heading = [e['heading'] for e in frames]

    def at(i, key):
        return frames[max(0, min(len(frames) - 1, i))][key]

    step = max(1, round(loco['samplesPerFrame']))
    ahead = max(1, round(TURN_LOOKAHEAD * fps * step))
    prev_q, prev_h, misses, seated_frames = {}, None, {}, []
    look_sides(c, times)
    rig.animation_data_create()
    # the keying reads bones only, and it updates the scene many times a frame: with what the character wears in it
    # (320 000 vertices) the 90 frames of a press took over 20 minutes
    below = set(rig.children_recursive)
    worn = [o for o in bpy.data.objects if (o in below or o.find_armature() == rig) and not o.hide_viewport]
    for o in worn:
        o.hide_viewport = True

    def body(i, prev=None, straight=False):
        """Pose the body of sample i: everything but the acting hands. Returns the weight on the seat, the acting hands and
        the gaze (intent) and the heading as it was set. straight: the pelvis over the feet, not turned to a target; its right hip,
        over the knee that kneels, stays where it is."""
        e, t = frames[i], times[i]
        h = legs.place(rig, rest, e['root'], e['heading'], e['pelvis'], prev)
        if straight:
            hip = legs.object_matrix(rig) @ rest.side['R']['H']
            h = legs.place(rig, rest, e['root'], e['heading'], {**e['pelvis'], 'yaw': 0.0, 'list': 0.0})
            rig.location = rig.location + hip - legs.object_matrix(rig) @ rest.side['R']['H']
        bpy.context.view_layer.update()
        seat = e.get('seat', 0.0)
        w = _smooth(e['speed'] / WALK_UPPER_FULL) if cruise > 0 else 0.0
        look, scan, arms = intent(rig, c, t, c['_eyes'])
        idle_pose = None
        if w < 1.0:
            stand(rig, c, t, look, scan)
            if w > 0.0:
                idle_pose = legs.pose_locals(rig)
        if w > 0.0:
            dt = max(1e-6, times[min(len(frames) - 1, i + 1)] - times[max(0, i - 1)])
            accel = (at(i + 1, 'speed') - at(i - 1, 'speed')) / dt
            turn = heading[min(len(frames) - 1, i + ahead)] - heading[i]
            locomotion.walk_upper(rig, t, e['cyclePhase'], e['speed'] / max(cruise, 1e-6), accel=accel, turn=turn,
                                  pelvis_yaw=e['pelvis']['yaw'], pelvis_list=e['pelvis']['list'], prop_arm='L' if carry else None,
                                  prop_grip=c.get('_grip'), prop_pose=c.get('_arm'), gaze=look)
            if idle_pose is not None:
                legs.apply_locals(rig, idle_pose, legs.pose_locals(rig), w)
        # sitting down and getting up, the trunk leans over the feet (gait/sitting.ts)
        acting.lean_torso(rig, e.get('lean', 0.0), seat)
        c['_eyes'] = eyes_of(rig)  # the next frame looks from here
        for s in 'LR':
            ft = e['feet'][s]
            misses[(e['f'], s)] = legs.solve_leg(rig, rest, s, ft['ankleTarget'], ft['sole']['quat'], ft['toe'])
        return seat, arms, look, h

    c['_eyes'] = eyes_of(rig)
    for a in c['actions']:
        if a['type'] in ('kneel', 'crouch-inspect'):
            # where its hands rest on the thighs: as the posture has them over the feet, before the body turns to a target
            weights = [action_weight(a, t) for t in times]
            if max(weights) > 0:
                body(weights.index(max(weights)), straight=True)
                a['_rest'] = {s: acting.rest_of_hand(rig, s) for s in 'LR' if not (s == 'L' and carry)}
    reach_leans(rig, c, times, lambda i: body(i)[0])
    body(0)  # the first frame looks from its own posture, not from the one before the shot
    for i, e in enumerate(frames):
        bf = e['f'] + 1
        seat, arms, look, prev_h = body(i, prev_h)
        if arms:
            use_hands(rig, c, times[i], arms, look, seat, contact_log)
        if e.get('seated'):
            seated_frames.append(e['f'])
        rig.keyframe_insert('location', frame=bf)
        rig.keyframe_insert('rotation_euler', frame=bf)
        legs.key_pose(rig, bf, prev_q)
        clear_temp('Tmp')
    warn_misses(c)
    for o in worn:
        o.hide_viewport = False
    for fc in anim_compat.animation_fcurves(rig):
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
    pose.reset(rig)
    worst = max(misses.values()) if misses else 0.0
    metrics = {'legs': {'maxMissMm': round(worst * 1000, 2), 'seatedFrames': len(seated_frames), 'footSource': geo['foot'].get('source')}}
    if worst > 0.0005:
        warn(f"{c['cast']}: an ankle target is {worst * 1000:.1f} mm beyond the leg's reach")
    return rig, metrics, {'measured': measured, 'rest': rest, 'misses': misses}


# ---------------------------------------------------------------- render

def configure(contract, profile):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    w = max(2, round(contract['width'] * profile['resolutionScale'] / 2) * 2)
    h = max(2, round(contract['height'] * profile['resolutionScale'] / 2) * 2)
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.resolution_percentage = 100
    sc.render.fps = contract['fps']
    sc.frame_start, sc.frame_end = 1, contract['frames']
    cy = sc.cycles
    cy.samples = profile['samples']
    # by name, as its default differs between the Blenders the adapter accepts (4.5 draws few samples as blue noise, 5.0 as
    # Sobol): at 16 samples that moved the light of a helmet's visor by a quarter (docs/production/RENDERERS.md §4.1)
    cy.sampling_pattern = 'TABULATED_SOBOL'
    cy.use_adaptive_sampling = profile['adaptiveThreshold'] > 0
    if profile['adaptiveThreshold'] > 0:
        cy.adaptive_threshold = profile['adaptiveThreshold']
    cy.use_denoising = profile['denoise']
    cy.denoiser = 'OPENIMAGEDENOISE'
    cy.max_bounces = profile['maxBounces']
    cy.diffuse_bounces = min(3, profile['maxBounces'])
    cy.glossy_bounces = min(3, profile['maxBounces'])
    cy.transmission_bounces = profile['maxBounces']
    cy.volume_bounces = 1 if profile['volumetrics'] else 0
    cy.volume_step_rate = profile['volumeStepRate']
    cy.sample_clamp_indirect = 4.0
    cy.seed = contract['seed'] % 2147483647
    # a new noise pattern every frame (Blender's animated seed); off unless a profile asks for it (docs/TEMPORAL_QUALITY.md)
    cy.use_animated_seed = bool(profile.get('animatedSeed', False))
    sc.render.use_persistent_data = profile['persistentData']
    shutter = LOOK.get('shutter', 0)
    sc.render.use_motion_blur = profile['motionBlur'] or shutter > 0
    if shutter > 0:
        sc.render.motion_blur_shutter = shutter
    view = LOOK.get('view', 'legacy')
    if view == 'neutral':
        sc.view_settings.view_transform = 'Khronos PBR Neutral'
        sc.view_settings.look = 'None'
    else:
        sc.view_settings.view_transform = 'AgX'
        sc.view_settings.look = 'AgX - Medium High Contrast' if view == 'legacy' else 'None'
    # Three.js ACES Filmic pre-scales by 1/0.6; its AgX and Neutral curves do not
    prescale = ACES_PRESCALE if view == 'legacy' else 1.0
    for s in contract['samples']:
        sc.view_settings.exposure = math.log2(max(s['exposure'], 1e-3) / prescale)
        sc.view_settings.keyframe_insert('exposure', frame=s['frame'] + 1)
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    bloom = (contract.get('post') or {}).get('bloom')
    if bloom and bloom['strength'] > 0:
        apply_bloom(sc, bloom)
    return w, h


def _set(node, name, value):
    """Glare settings are node inputs from Blender 4.5 on, node properties before."""
    if name in node.inputs:
        node.inputs[name].default_value = value
        return True
    attr = name.lower().replace(' ', '_')
    if hasattr(node, attr):
        setattr(node, attr, value)
        return True
    return False


def _compositor(sc):
    """The scene's compositor: (node tree, render layers node, the input that receives the final image).
    Blender 4.x: the scene's own node tree with a Composite node. Blender 5.0 removed both: the compositor is a node
    group assigned to the scene, and its Group Output receives the image (docs/BLENDER_ENVIRONMENT.md)."""
    if hasattr(sc, 'node_tree'):
        sc.use_nodes = True
        nt = sc.node_tree
        rl = next((n for n in nt.nodes if n.type == 'R_LAYERS'), None) or nt.nodes.new('CompositorNodeRLayers')
        comp = next((n for n in nt.nodes if n.type == 'COMPOSITE'), None) or nt.nodes.new('CompositorNodeComposite')
        return nt, rl, comp.inputs['Image']
    nt = sc.compositing_node_group
    if nt is None:
        nt = bpy.data.node_groups.new('fae_compositor', 'CompositorNodeTree')
        sc.compositing_node_group = nt
    if 'Image' not in nt.interface.items_tree:
        nt.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    rl = next((n for n in nt.nodes if n.type == 'R_LAYERS'), None) or nt.nodes.new('CompositorNodeRLayers')
    out = next((n for n in nt.nodes if n.type == 'GROUP_OUTPUT'), None) or nt.nodes.new('NodeGroupOutput')
    return nt, rl, out.inputs['Image']


def apply_bloom(sc, bloom):
    """The shared grade's bloom (contract.post.bloom, from the Three.js UnrealBloomPass settings): highlights above
    `threshold` in scene-linear radiance (before the view transform and exposure, as in the Three.js composer)
    are blurred and added. Blender's Bloom glare is the nearest equivalent; strength and size are mapped directly
    (radius 0..1 -> size 0..1 of the image) and calibrated by the parity sheets, not derived."""
    nt, rl, out = _compositor(sc)
    g = nt.nodes.new('CompositorNodeGlare')
    if hasattr(g, 'glare_type'):
        g.glare_type = 'BLOOM'
        if hasattr(g, 'quality'):
            g.quality = 'HIGH'
    else:  # Blender 5.0: type and quality are menu inputs of the node
        g.inputs['Type'].default_value = 'Bloom'
        g.inputs['Quality'].default_value = 'High'
    _set(g, 'Threshold', bloom['threshold'])
    _set(g, 'Strength', bloom['strength']) or _set(g, 'Mix', bloom['strength'] * 2 - 1)
    _set(g, 'Size', bloom['radius']) or _set(g, 'Size', max(1, min(9, round(bloom['radius'] * 9))))
    nt.links.new(rl.outputs['Image'], g.inputs['Image'])
    nt.links.new(g.outputs['Image'], out)
    print(f'FAE_BLOOM threshold={bloom["threshold"]} strength={bloom["strength"]} radius={bloom["radius"]}', flush=True)


def resolve_device(device):
    if device == 'auto':
        gp = hardware.gpus()
        order = [b for b in hardware.BACKENDS if any(g['backend'] == b for g in gp)]
        device = f'gpu:{order[0]}' if order else 'cpu'
    return hardware.apply_device(device)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    contract_file, frames_dir, report_file = argv[:3]
    # optional: render only these frames (look-dev); the report then covers only them
    only = [int(x) for x in argv[3].split(',')] if len(argv) > 3 and argv[3] else None
    with open(contract_file) as f:
        contract = json.load(f)
    major = int(contract['contractVersion'].split('.')[0])
    if major != CONTRACT_MAJOR:
        raise SystemExit(f'scene contract {contract["contractVersion"]}: this adapter reads major {CONTRACT_MAJOR}')
    t0 = time.time()
    stages = {}

    def lap(name, t=[time.time()]):  # noqa: B006 - deliberate: running timer
        now = time.time()
        stages[name] = round(now - t[0], 1)
        t[0] = now

    reset()
    LOOK.clear()
    LOOK.update(contract.get('look') or {})
    profile = contract['profile']['spec']
    samples = contract['samples']
    n = contract['frames']
    # Characters first: baking their acting evaluates the depsgraph once per frame, which is several times slower
    # once the set (hundreds of meshes) and the keyed lights are in the scene. Nothing in the build reads the set.
    identities, contact_log, motion, body = {}, [], {}, {}
    # parity only (src/cli/parity.ts): loaded by name, so the production cache key, which follows this file's static
    # imports (cyclesSourceHash), does not depend on it; a production render never sets FAE_PARITY_PASSES
    parity, passes = None, None
    if os.environ.get('FAE_PARITY_PASSES'):
        parity = importlib.import_module('parity')
        passes = parity.parse(os.environ['FAE_PARITY_PASSES'])
        if only is None or len(only) != 1:
            raise SystemExit('FAE_PARITY_PASSES needs exactly one frame to render')
    rigs, build_cache, leg_state = {}, {}, {}
    for c in contract['characters']:
        rig, metrics, leg_state[c['cast']] = build_character(c, contract['fps'], contact_log)
        build_cache[c['cast']] = dict(builder.LAST)
        identities[c['cast']] = rig['fae_identity_hash']
        motion[c['cast']] = metrics
        if c.get('_grip_gaps'):
            metrics['grip'] = c['_grip_gaps']
        # secondary motion: belt pouches swing from the measured acceleration of the keyed animation
        metrics['secondaryPeakDeg'] = secondary.swing(secondary.hinge_parts(rig), n, contract['fps'])
        rigs[c['cast']] = rig
        b = rig.data.bones
        body[c['cast']] = {  # rest-pose proportions, for the validator's reach estimate (src/engines/character)
            'height': c['height'],
            'shoulderZ': round(b['upperarm01.L'].head_local.z - leg_state[c['cast']]['measured']['soleZ'], 3),
            'reach': round(acting.arm_length(rig, 'L') + (b['finger2-3.L'].tail_local - b['lowerarm02.L'].tail_local).length, 3),
            'shoulderHalfWidth': round(abs(b['upperarm01.L'].head_local.x - b['upperarm01.R'].head_local.x) / 2 * rig.matrix_world.to_scale().x, 3),
        }
        lap(f"character:{c['cast']}")
    foot_contact = bake_foot_contact(contract, rigs, leg_state)
    lap('footContact')
    if os.environ.get('FAE_CYCLES_BAKE_ONLY') == '1':
        write_report(report_file, {'device': 'none', 'blender': bpy.app.version_string, 'samples': 0, 'width': 0, 'height': 0,
                                   'buildSeconds': round(time.time() - t0, 1), 'buildStages': stages, 'frameSeconds': [],
                                   'identities': identities, 'contactMaxMm': round(max(contact_log) * 1000, 1) if contact_log else None,
                                   'motion': motion, 'body': body, 'footContact': foot_contact, 'warnings': WARN})
        print('FAE_DONE bake-only', flush=True)
        return
    set_objs = import_set(os.path.join(os.path.dirname(contract_file), contract['environment']['setFile']))
    notes = contract['environment'].get('exportNotes') or {}
    for note in notes.get('skipped', []):  # not `n`: that is the frame count the frame loop below reads
        warn(f'set export left out: {note}')
    for note in notes.get('substituted', []):
        warn(f'set export substituted: {note}')
    lap('set')
    apply_lights(samples)
    apply_world(samples)
    fog = apply_fog(samples, set_objs, profile)
    apply_camera(samples)
    lap('lightsCamera')
    device = resolve_device(contract['device'])
    w, h = configure(contract, profile)
    build_s = time.time() - t0
    print(f'FAE_BUILD {build_s:.1f}s device={device} {w}x{h}', flush=True)
    os.makedirs(frames_dir, exist_ok=True)
    sc = bpy.context.scene
    times = []

    def render_to(path):
        t1 = time.time()
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        return round(time.time() - t1, 2)

    parity_report = None
    if parity is not None:
        sample = next((x for x in contract['samples'] if x['frame'] == only[0]), None)
        parity_report = parity.run(passes, rigs, fog, frames_dir, only[0], render_to, sample)
        times = [v['seconds'] for v in parity_report['passes'].values()]
    else:
        for f in (only if only is not None else range(n)):
            sc.frame_set(f + 1)
            times.append(render_to(os.path.join(frames_dir, f'f{f:04d}.png')))
            print(f'FAE_FRAME {f} {times[-1]:.2f}s', flush=True)
    report = {
        'device': device,
        'blender': bpy.app.version_string,
        'samples': profile['samples'],
        'width': w,
        'height': h,
        'buildSeconds': round(build_s, 1),
        'buildStages': stages,
        'buildCache': build_cache,
        # contract 1.4.0: point/spot lights whose Three.js falloff Cycles does not reproduce (falloff.ts)
        'falloff': {'lights': FALLOFF['lights'], 'mismatched': len(FALLOFF['mismatched']), 'examples': FALLOFF['mismatched'][:6]},
        'frameSeconds': times,
        'identities': identities,
        'contactMaxMm': round(max(contact_log) * 1000, 1) if contact_log else None,
        'pointing': {'maxErrorDeg': round(max(e for e, _ in POINT_LOG), 1), 'maxArmExtension': round(max(x for _, x in POINT_LOG), 3)} if POINT_LOG else None,
        'motion': motion,
        'body': body,
        'parity': parity_report,
        'poseSource': (parity_report or {}).get('poseSource'),
        # peak resident memory of this Blender process (Linux reports KiB)
        'peakRssMb': round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
        # contract 2.0.0: every frame's feet from the keyed animation (contact-metrics.ts FootContactSample, the
        # floor and the planned points are applied by the reader, cycles/render-shot.ts)
        'footContact': foot_contact,
        'warnings': WARN,
    }
    write_report(report_file, report)
    print('FAE_DONE', flush=True)


def write_report(report_file, report):
    with open(report_file, 'w') as f:
        json.dump(report, f, indent=1)


def bake_foot_contact(contract, rigs, leg_state):
    """Every frame of the shot (whatever frames this run renders): set the frame, so the keyed animation is what is
    read, and sample each cast member's feet (contact_probe.ContactProbe). Returns {cast: [sample]}."""
    sc = bpy.context.scene
    fps = contract['fps']
    probes, by_frame = {}, {}
    for c in contract['characters']:
        st = leg_state[c['cast']]
        probes[c['cast']] = contact_probe.ContactProbe(rigs[c['cast']], st['measured'], st['rest'])
        by_frame[c['cast']] = {e['f']: e for e in c['locomotion']['frames']}
    out = {c['cast']: [] for c in contract['characters']}
    for f in range(contract['frames']):
        sc.frame_set(f + 1)
        dg = bpy.context.evaluated_depsgraph_get()
        for c in contract['characters']:
            cast = c['cast']
            e = by_frame[cast].get(f)
            st = leg_state[cast]
            if e is None:
                continue
            feet = probes[cast].sample(dg)
            for s in 'LR':
                pf = e['feet'][s]
                feet[s]['ankleTarget'] = pf['ankleTarget']
                feet[s]['miss'] = round(st['misses'].get((f, s), 0.0), 6)
                feet[s]['plan'] = {'phase': pf['phase'], 'contact': pf['contact'], **({'reason': pf['reason']} if pf.get('reason') else {})}
            out[cast].append({'frame': f, 't': f / fps, 'cast': cast, 'drawer': 'identity', 'backend': 'cycles', 'locomotion': c['locomotion']['version'],
                              'root': e['root'], 'heading': e['heading'], 'feet': feet})
    return out


if __name__ == '__main__':
    main()
