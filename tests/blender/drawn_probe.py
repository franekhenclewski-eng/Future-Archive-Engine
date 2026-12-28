"""
Bake a scene contract with render_contract.main() (FAE_CYCLES_BAKE_ONLY=1) and read, from the same keyed animation, what
its report does not carry: the evaluated sole of every boot and the direction of the head. Read by
tests/cycles-locomotion-blender.test.ts.

  blender -b --python drawn_probe.py -- scene.json frames/ report.json     (writes report.json and report.json.drawn.json)

Per cast member:
  sole.{L,R}   each stance (the frames the plan does not call a swing): its frames and how far a tread vertex travels
               over the floor while it is within 0.5 mm / 2 mm of it (mm, the worst vertex, from its first contact)
  lowest       every frame: the lowest vertex of each boot above the floor (mm; below 0 = in the floor)
  knee         every frame: the lowest vertex each knee draws (the thigh, the upper shin, the guard) above the floor (mm)
  head         every frame: yaw of the head from the character's heading (degrees, > 0 = to the left) and its pitch (> 0 = up)
  upper        every frame: where the joints of UPPER are, in the axes of the contract (m; x, up, z)
  headAt       every frame: where the head joint is (mm, world)
  elbow, tip   every frame, per side: where the elbow and the tip of the index finger are (mm, world)
  cuts         with FAE_PROBE_HANDS=n, every n-th frame, per side: how many pairs of triangles the drawn hand and forearm share
               with the drawn trunk, hips, thighs and helmet
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

PY_DIR = os.environ.get('FAE_CYCLES_PY_DIR') or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'src', 'engines', 'cycles', 'blender')
sys.path[:0] = [os.path.abspath(PY_DIR), os.path.dirname(os.path.abspath(__file__))]
import render_contract  # noqa: E402
from drawn_parts import drawn_parts  # noqa: E402  (beside this file)

REPORT = sys.argv[sys.argv.index('--') + 1:][2]
HANDS = int(os.environ.get('FAE_PROBE_HANDS', '0'))
BANDS = {'mm05': 0.0005, 'mm2': 0.002}
UPPER = ['spine05', 'neck01', 'upperarm01.L', 'lowerarm01.L', 'wrist.L', 'upperarm01.R', 'lowerarm01.R', 'wrist.R']
KNEE = {s: {f'{b}.{s}' for b in ('upperleg01', 'upperleg02', 'lowerleg01')} for s in 'LR'}
bake = render_contract.bake_foot_contact


def travel(rows, band):
    """Longest way of one vertex from its first contact while it is within `band` of the floor. rows: [[(x, z up, y)]]"""
    worst = 0.0
    for k in range(len(rows[0]) if rows else 0):
        first = None
        for r in rows:
            x, h, y = r[k]
            if h > band:
                first = None
                continue
            first = first or (x, y)
            worst = max(worst, math.hypot(x - first[0], y - first[1]))
    return round(worst * 1000, 3)


def tread_of(rig, ob):
    """Vertices of the evaluated sole at the bottom of the undeformed boot."""
    rig.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    z = [v.co.z for v in ev.data.vertices]
    rig.data.pose_position = 'POSE'
    return [i for i, h in enumerate(z) if h < min(z) + 0.0015]


def knee_of(rig, s):
    """What the knee of side s draws: per evaluated object, its vertices whose strongest bone is the thigh or the upper
    shin. Shapes that bend with the leg keep their vertices, so the choice at rest holds in every frame."""
    out = []
    dg = bpy.context.evaluated_depsgraph_get()
    for o in bpy.data.objects:
        if o.type != 'MESH' or o.hide_render or o.parent != rig:
            continue
        me = o.evaluated_get(dg).data
        names = {g.index: g.name for g in o.vertex_groups if g.name in rig.data.bones}
        if o.parent_type == 'BONE' and o.parent_bone in KNEE[s]:  # a rigid part: the guard
            out.append((o, range(len(me.vertices))))
        elif set(names.values()) & KNEE[s]:
            own = [max((g for g in v.groups if g.group in names), key=lambda g: g.weight, default=None) for v in me.vertices]
            out.append((o, [i for i, g in enumerate(own) if g is not None and names[g.group] in KNEE[s]]))
    return out


def probe(contract, rigs):
    sc = bpy.context.scene
    out = {}
    for c in contract['characters']:
        rig = rigs[c['cast']]
        soles = {s: next(o for o in bpy.data.objects if o.type == 'MESH' and o.parent == rig and o.name.startswith(f'Sole{s}')) for s in 'LR'}
        tread = {s: tread_of(rig, o) for s, o in soles.items()}
        frames = [e for e in c['locomotion']['frames'] if float(e['f']).is_integer()]
        rest = rig.data.bones['head'].matrix_local.to_3x3().inverted() @ Vector((0, -1, 0))  # the face, in the head bone
        knees = {s: knee_of(rig, s) for s in 'LR'}
        paths, low, knee, head, upper = {'L': [], 'R': []}, {'L': [], 'R': []}, {'L': [], 'R': []}, [], []
        head_at, elbow, tip, cuts = [], {'L': [], 'R': []}, {'L': [], 'R': []}, {'L': {}, 'R': {}}
        for e in frames:
            sc.frame_set(int(e['f']) + 1)
            dg = bpy.context.evaluated_depsgraph_get()
            floor = e['root'][1]
            for s, o in soles.items():
                ev = o.evaluated_get(dg)
                w = [ev.matrix_world @ v.co for v in ev.data.vertices]
                low[s].append(round((min(p.z for p in w) - floor) * 1000, 3))
                paths[s].append([(w[i].x, w[i].z - floor, w[i].y) for i in tread[s]])
                z = []
                for k, own in knees[s]:
                    ev = k.evaluated_get(dg)
                    z += [(ev.matrix_world @ ev.data.vertices[i].co).z for i in own]
                knee[s].append(round((min(z) - floor) * 1000, 3))
            face = (rig.matrix_world @ rig.evaluated_get(dg).pose.bones['head'].matrix).to_3x3() @ rest
            yaw = math.atan2(face.x, -face.y) - e['heading']
            head.append({'yaw': round(math.degrees(math.atan2(math.sin(yaw), math.cos(yaw))), 3), 'pitch': round(math.degrees(math.atan2(face.z, math.hypot(face.x, face.y))), 3)})
            bones = rig.evaluated_get(dg).pose.bones
            at = {n: rig.matrix_world @ bones[n].head for n in UPPER}
            upper.append({n: [round(v.x, 5), round(v.z, 5), round(-v.y, 5)] for n, v in at.items()})
            mm = [[round(1000 * v, 2) for v in rig.matrix_world @ p] for p in
                  (bones['head'].head, *(q for s in 'LR' for q in (bones[f'lowerarm01.{s}'].head, bones[f'finger2-3.{s}'].tail)))]
            head_at.append(mm[0])
            for s, at in (('L', mm[1:3]), ('R', mm[3:5])):
                elbow[s].append(at[0])
                tip[s].append(at[1])
            if HANDS and int(e['f']) % HANDS == 0:
                parts = drawn_parts(rig)
                for s in 'LR':
                    cuts[s][int(e['f'])] = sum(len(parts[s].overlap(parts[k])) for k in ('body', 'helmet'))
        stances = {'L': [], 'R': []}
        for s in 'LR':
            i = 0
            while i < len(frames):
                j = i
                while j < len(frames) and frames[j]['feet'][s]['phase'] != 'swing':
                    j += 1
                if j > i:
                    stances[s].append({'frames': [int(frames[i]['f']), int(frames[j - 1]['f'])], **{k: travel(paths[s][i:j], b) for k, b in BANDS.items()}})
                i = j + 1
        out[c['cast']] = {'sole': stances, 'lowest': low, 'knee': knee, 'head': head, 'upper': upper, 'headAt': head_at, 'elbow': elbow, 'tip': tip, 'cuts': cuts}
    return out


def wrapped(contract, rigs, leg_state):
    report = bake(contract, rigs, leg_state)
    with open(REPORT + '.drawn.json', 'w') as f:
        json.dump(probe(contract, rigs), f)
    return report


render_contract.bake_foot_contact = wrapped
render_contract.main()
