"""
Head export for the character detail engine (Stage III Part V, docs/character-detail/README.md; global stage 4).

    blender -b --factory-startup --python head_export.py -- <dressed.blend|body.blend> <out.json> [states.json]

Opens a generated (optionally dressed) character read-only (nothing is saved) and writes, for a list of face states
(jaw opening and eye rotation on the rig's own face bones), the posed geometry of everything above the neck that
Part V validates:

  skin      GenBody vertices whose dominant bone is a neck, head or face bone (indices into the full body), with
            their jaw weight, and the faces among them
  teeth     Gen_teeth, with each vertex's jaw weight (lower teeth follow the jaw)
  tongue    Gen_tongue
  eyes      Gen_eyes (two shells per eye), with each vertex's side
  brows, lashes, hair (the App_ hair item if dressed), helmet shell and visor (if dressed with a helmet)

and, per state and per view, a ray-cast visibility measurement: for sampled vertices of each component, whether a
ray from the camera reaches the vertex first (visible), only through the visor (through-transparent), or not at all.
That is the ground truth the TypeScript visibility model is compared with.

Bones are posed with the axis/sign search of appearance_gen.expression_checks (the rig's local axes are not assumed).
The clothes mask is switched off so body vertex indices stay those of the rig export. Coordinates: world, metres,
Z up, the character faces -Y.

1.1.0: the axis search reads its reference tails after the pose reset has been evaluated (view layer update). In
1.0.0 the reference of the eye-pitch search was the last candidate of the eye-yaw search (rotation about local Z,
negative: the eyes already looking up), so the true pitch axis scored -1 (no displacement) and the two X candidates
(yaw) tied up to rounding: e2e-03 got 'X1', the others 'X-1', and every 'lookUp' state of 1.0.0 is a 15 degree yaw.
The search scores of every candidate are now written ('axisSearch'), with the rest matrices of all bones
('bones.rest', world, row-major 4x4), and the default states add jaw30, lookRight and lookDown.
1.2.0: every exported mesh carries 'drivers': per vertex, the normalized skin weight of the jaw chain (jaw and every
bone under it: lower lip, tongue) and of the eye bones, so a check can tell which vertices a jaw or eye state may move.
1.3.0: the 'eyes' driver also takes the bones that follow an eye bone, by a constraint or by a Blender driver that
reads it (the lid follow of the opt-in face correction profile, appearance_gen.py `lid_follow`): the lid skin they
move in a look state is eye-driven. A rig without either (every character built without the profile) exports the same
drivers as 1.2.0. Importing this file builds and exports nothing (main() runs only as the script Blender runs), so a
test can call eye_driven on a rig of its own. Importing it imports vertex_labels.py from the character engine's
generation/blender folder, its one repository import (the skin labels, shared with appearance_gen.py; that module
imports nothing and changes no Blender state). That folder is on sys.path only while it is imported, and a module of
that name already loaded from anywhere else makes the import fail (ImportError) rather than label skin with other code.
1.4.0: the default states add the four diagonal gazes (yaw and pitch together: lookUpLeft, lookUpRight, lookDownLeft,
lookDownRight), which the lid follow has to carry as well as yaw and pitch alone. A combined gaze turns the eye by its
pitch first and then by its yaw, so that the eye looks where the two angles say (the check reads them as elevation and
azimuth); the other order, the only one of the earlier versions, lowers a 20/−15 degree look to −13.3. The states with
one angle are unchanged.

states.json (optional): {"states": [{"name", "jaw": deg, "eyeYaw": deg (+ = character's left), "eyePitch": deg (+ = up)}],
                         "views": [{"name", "azimuth": deg (0 = in front), "elevation": deg, "distance": m}],
                         "samples": int}
Exit 1 on failure (prefix FAE_HX_ERROR).
"""
import json
import math
import os
import re
import sys
import time
import traceback

import bpy
from mathutils import Euler, Vector

# the skin labels: one implementation with the character engine's appearance stage (character-detail depends on the
# character engine); vertex_labels.py imports nothing. Its folder is on sys.path only for this import, and the module
# must be the one in that folder, not one of that name a script run earlier in the same Blender session imported
LABELS_DIR = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'character', 'generation', 'blender'))
sys.path.insert(0, LABELS_DIR)
try:
    import vertex_labels  # noqa: E402
finally:
    sys.path.remove(LABELS_DIR)
if os.path.realpath(os.path.dirname(os.path.abspath(vertex_labels.__file__ or ''))) != os.path.realpath(LABELS_DIR):
    raise ImportError(f'vertex_labels was loaded from {vertex_labels.__file__}, not from {LABELS_DIR}')
dominant_labels = vertex_labels.dominant_labels

HEAD_EXPORT_VERSION = '1.4.0'
SCHEMA = 'fae.character-detail.head-export/1'
HEAD_BONE = re.compile(r'^(neck|head|jaw|eye|levator|oculi|oris|orbicularis|risorius|special|temporalis|tongue)')
HAIR_IDS = ('short01', 'short02', 'short03', 'short04', 'bob01', 'bob02', 'ponytail01', 'afro01', 'long01', 'braid01')

DEFAULT_STATES = [
    {'name': 'neutral', 'jaw': 0, 'eyeYaw': 0, 'eyePitch': 0},
    {'name': 'jaw8', 'jaw': 8, 'eyeYaw': 0, 'eyePitch': 0},
    {'name': 'jaw15', 'jaw': 15, 'eyeYaw': 0, 'eyePitch': 0},
    {'name': 'jaw22', 'jaw': 22, 'eyeYaw': 0, 'eyePitch': 0},
    {'name': 'jaw30', 'jaw': 30, 'eyeYaw': 0, 'eyePitch': 0},
    {'name': 'lookLeft', 'jaw': 0, 'eyeYaw': 20, 'eyePitch': 0},
    {'name': 'lookRight', 'jaw': 0, 'eyeYaw': -20, 'eyePitch': 0},
    {'name': 'lookUp', 'jaw': 0, 'eyeYaw': 0, 'eyePitch': 15},
    {'name': 'lookDown', 'jaw': 0, 'eyeYaw': 0, 'eyePitch': -15},
    {'name': 'lookUpLeft', 'jaw': 0, 'eyeYaw': 20, 'eyePitch': 15},
    {'name': 'lookUpRight', 'jaw': 0, 'eyeYaw': -20, 'eyePitch': 15},
    {'name': 'lookDownLeft', 'jaw': 0, 'eyeYaw': 20, 'eyePitch': -15},
    {'name': 'lookDownRight', 'jaw': 0, 'eyeYaw': -20, 'eyePitch': -15},
]
DEFAULT_VIEWS = [
    {'name': 'front', 'azimuth': 0, 'elevation': 0, 'distance': 0.7},
    {'name': 'three-quarter', 'azimuth': 40, 'elevation': 5, 'distance': 0.7},
    {'name': 'profile', 'azimuth': 90, 'elevation': 0, 'distance': 0.7},
    {'name': 'back', 'azimuth': 180, 'elevation': 0, 'distance': 0.7},
    {'name': 'below', 'azimuth': 0, 'elevation': -35, 'distance': 0.7},
]


def log(*a):
    print('FAE_HX', *a, flush=True)


def world_verts(obj, depsgraph):
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    M = ev.matrix_world
    out = [M @ v.co for v in me.vertices]
    ev.to_mesh_clear()
    return out


def faces_of(obj, depsgraph=None):
    if depsgraph is None:
        return [list(p.vertices) for p in obj.data.polygons]
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    f = [list(p.vertices) for p in me.polygons]
    ev.to_mesh_clear()
    return f


def group_weights(obj, names):
    """Per vertex: weight in each named group (0 when absent)."""
    idx = {g.index: g.name for g in obj.vertex_groups if g.name in names}
    out = {n: [0.0] * len(obj.data.vertices) for n in names}
    for v in obj.data.vertices:
        for g in v.groups:
            n = idx.get(g.group)
            if n:
                out[n][v.index] = round(g.weight, 5)
    return out


EYE_BONES = ('eye.L', 'eye.R')


def eye_driven(rig):
    """The eye bones and every bone that follows one of them on this rig (1.3.0): a bone with a constraint that targets
    an eye bone, or whose pose channels have a driver that reads one (the lid follow of the opt-in face correction
    profile, appearance_gen.py `lid_follow`)."""
    out = set(EYE_BONES)
    for pb in rig.pose.bones:
        for c in pb.constraints:
            if getattr(c, 'target', None) == rig and getattr(c, 'subtarget', '') in EYE_BONES and not c.mute:
                out.add(pb.name)
    ad = rig.animation_data
    for fc in (ad.drivers if ad else []):
        if fc.mute or not fc.data_path.startswith('pose.bones["'):
            continue
        bone = fc.data_path.split('"')[1]
        for v in fc.driver.variables:
            if any(t.id == rig and t.bone_target in EYE_BONES for t in v.targets):
                out.add(bone)
    return out


def driver_weights(obj, groups):
    """Per vertex and driver: the summed weight of the driver's bones over the vertex's total bone weight (the
    armature modifier normalizes the same way). `groups` maps a driver name to a set of bone names."""
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    bones = {b.name for b in rig.data.bones}
    names = {g.index: g.name for g in obj.vertex_groups}
    out = {k: [0.0] * len(obj.data.vertices) for k in groups}
    for v in obj.data.vertices:
        tot = sum(g.weight for g in v.groups if names.get(g.group) in bones)
        if tot <= 0:
            continue
        for k, members in groups.items():
            w = sum(g.weight for g in v.groups if names.get(g.group) in members)
            out[k][v.index] = round(w / tot, 4)
    return out


def flat(points, digits=6):
    r = []
    for p in points:
        r.extend((round(p[0], digits), round(p[1], digits), round(p[2], digits)))
    return r


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    out_path = argv[1]
    cfg = {}
    if len(argv) > 2:
        with open(argv[2]) as f:
            cfg = json.load(f)
    states = cfg.get('states', DEFAULT_STATES)
    views = cfg.get('views', DEFAULT_VIEWS)
    samples = int(cfg.get('samples', 300))
    t0 = time.time()

    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    body = bpy.data.objects['GenBody']
    for m in body.modifiers:
        if m.type == 'MASK':
            m.show_viewport = False
            m.show_render = False
    objs = {
        'teeth': bpy.data.objects.get('Gen_teeth'),
        'tongue': bpy.data.objects.get('Gen_tongue'),
        'eyes': bpy.data.objects.get('Gen_eyes'),
        'brows': bpy.data.objects.get('Gen_eyebrows'),
        'lashes': bpy.data.objects.get('Gen_eyelashes'),
        'helmet': bpy.data.objects.get('Eq_helmet_shell'),
        'visor': bpy.data.objects.get('Eq_helmet_visor'),
    }
    hair = next((o for o in bpy.data.objects if o.type == 'MESH' and o.name.startswith('App_') and o.name[4:] in HAIR_IDS), None)
    objs['hair'] = hair
    objs = {k: v for k, v in objs.items() if v is not None}

    # skin subset: vertices dominated by a neck/head/face bone
    labels = dominant_labels(body)
    keep = [i for i, l in enumerate(labels) if HEAD_BONE.match(l)]
    keep_set = set(keep)
    local = {v: k for k, v in enumerate(keep)}
    skin_faces = [[local[i] for i in p.vertices] for p in body.data.polygons if all(i in keep_set for i in p.vertices)]
    jaw_w = group_weights(body, ['jaw'])['jaw']

    def reset():
        for pb in rig.pose.bones:
            pb.rotation_mode = 'XYZ'
            pb.rotation_euler = (0, 0, 0)
            pb.location = (0, 0, 0)
            pb.scale = (1, 1, 1)

    def rotate(bone, axis, deg):
        pb = rig.pose.bones[bone]
        pb.rotation_mode = 'XYZ'
        e = Euler((0, 0, 0))
        e['XYZ'.index(axis)] = math.radians(deg)
        pb.rotation_euler = e

    def axis_for(bones, want, deg=10):
        """The local axis and sign whose rotation moves the bones' tails most along `want` (world). The reference tails
        are read after the reset pose has been evaluated (1.1.0; see the module docstring). Returns (axis, sign, scores)."""
        w = Vector(want).normalized()
        reset()
        bpy.context.view_layer.update()
        t0_ = [(rig.matrix_world @ rig.pose.bones[b].tail).copy() for b in bones]
        best = None
        scores = []
        for ax in 'XZ':
            for sgn in (1, -1):
                reset()
                for b in bones:
                    rotate(b, ax, deg * sgn)
                bpy.context.view_layer.update()
                score = 0.0
                for b, t in zip(bones, t0_):
                    dv = (rig.matrix_world @ rig.pose.bones[b].tail) - t
                    score += dv.dot(w) / dv.length if dv.length > 1e-7 else -1.0
                score /= len(bones)
                scores.append({'axis': ax, 'sign': sgn, 'score': round(score, 6)})
                if best is None or score > best[2]:
                    best = (ax, sgn, score)
        reset()
        bpy.context.view_layer.update()
        return best[0], best[1], scores

    has_jaw = 'jaw' in rig.pose.bones
    eyes = [b for b in ('eye.L', 'eye.R') if b in rig.pose.bones]
    jaw_axis = axis_for(['jaw'], (0, 0.5, -1)) if has_jaw else None
    yaw_axis = axis_for(eyes, (1, 0, 0)) if eyes else None
    pitch_axis = axis_for(eyes, (0, 0, 1)) if eyes else None

    axis_search = {'jaw': jaw_axis[2] if jaw_axis else None, 'eyeYaw': yaw_axis[2] if yaw_axis else None, 'eyePitch': pitch_axis[2] if pitch_axis else None}
    MW = rig.matrix_world
    rest = []
    for b in rig.data.bones:
        R = MW @ b.matrix_local
        rest.extend(round(R[r][c], 7) for r in range(4) for c in range(4))

    def bone_frame(name):
        pb = rig.pose.bones[name]
        M = rig.matrix_world @ pb.matrix
        return {'head': [round(x, 6) for x in (rig.matrix_world @ pb.head)], 'tail': [round(x, 6) for x in (rig.matrix_world @ pb.tail)],
                'matrix': [round(M[r][c], 7) for r in range(4) for c in range(4)]}

    jaw_chain = {b.name for b in rig.data.bones if b.name == 'jaw' or any(p.name == 'jaw' for p in b.parent_recursive)}
    drivers = {'jawChain': jaw_chain, 'eyes': eye_driven(rig)}
    dw = driver_weights(body, drivers)
    static = {'skin': {'indices': keep, 'faces': skin_faces, 'labels': [labels[i] for i in keep], 'jaw': [round(jaw_w[i], 5) for i in keep],
                       'drivers': {k: [w[i] for i in keep] for k, w in dw.items()}}}
    for k, o in objs.items():
        entry = {'object': o.name}
        if o.vertex_groups and k not in ('helmet', 'visor'):
            entry['drivers'] = driver_weights(o, drivers)
        if k in ('helmet', 'visor'):
            entry['faces'] = None  # evaluated (solidify): taken per state
        else:
            entry['faces'] = faces_of(o)
        if k in ('teeth', 'tongue'):
            entry['jaw'] = group_weights(o, ['jaw'])['jaw']
        if k == 'eyes':
            g = group_weights(o, ['eye.L', 'eye.R'])
            entry['side'] = ['L' if g['eye.L'][i] >= g['eye.R'][i] else 'R' for i in range(len(o.data.vertices))]
        if k in ('helmet', 'visor'):
            mat = o.active_material
            entry['material'] = mat.name if mat else None
        static[k] = entry

    depsgraph = bpy.context.evaluated_depsgraph_get()
    scene = bpy.context.scene
    out_states = []
    for st in states:
        reset()
        if has_jaw and st.get('jaw'):
            rotate('jaw', jaw_axis[0], st['jaw'] * jaw_axis[1])
        if eyes and (st.get('eyeYaw') or st.get('eyePitch')):
            for b in eyes:
                pb = rig.pose.bones[b]
                e = [0.0, 0.0, 0.0]
                if st.get('eyeYaw'):
                    e['XYZ'.index(yaw_axis[0])] += math.radians(st['eyeYaw'] * yaw_axis[1])
                if st.get('eyePitch'):
                    e['XYZ'.index(pitch_axis[0])] += math.radians(st['eyePitch'] * pitch_axis[1])
                # pitch first, then yaw (Blender applies an Euler order's first letter first); one axis for both: XYZ
                pb.rotation_mode = pitch_axis[0] + 'Y' + yaw_axis[0] if pitch_axis[0] != yaw_axis[0] else 'XYZ'
                pb.rotation_euler = e
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        geo = {}
        P = world_verts(body, depsgraph)
        geo['skin'] = flat([P[i] for i in keep])
        for k, o in objs.items():
            geo[k] = flat(world_verts(o, depsgraph))
            if k in ('helmet', 'visor'):
                geo[k + 'Faces'] = faces_of(o, depsgraph)
        frames = {b: bone_frame(b) for b in ['head', 'neck03', 'jaw'] + eyes if b in rig.pose.bones}

        # ray-cast visibility per view
        head = rig.matrix_world @ rig.pose.bones['head'].head
        target = head + Vector((0, -0.02, 0.07))
        vis = {}
        transparent = {objs['visor'].name} if 'visor' in objs else set()
        for view in views:
            az, el = math.radians(view['azimuth']), math.radians(view['elevation'])
            # azimuth 0: in front of the character (−Y); positive towards the character's left (+X)
            d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
            cam = target + d * view['distance']
            def measure(obj, pts):
                step = max(1, len(pts) // samples)
                seen = through = blocked = 0
                for p in pts[::step]:
                    ray = p - cam
                    L = ray.length
                    ray.normalize()
                    origin = cam
                    via_glass = False
                    state = 'clear'
                    for _ in range(4):
                        hit, loc, _n, _i, ob, _m = scene.ray_cast(depsgraph, origin, ray, distance=L - (origin - cam).length + 1e-3)
                        if not hit:
                            break
                        if ob.name == obj.name and (loc - p).length < 0.003:
                            break
                        if ob.name in transparent:
                            via_glass = True
                            origin = loc + ray * 1e-4
                            continue
                        state = 'blocked'
                        break
                    if state == 'blocked':
                        blocked += 1
                    elif via_glass:
                        through += 1
                    else:
                        seen += 1
                n = seen + through + blocked
                return {'samples': n, 'visible': round(seen / n, 4) if n else 0, 'throughTransparent': round(through / n, 4) if n else 0}

            per = {k: measure(o, world_verts(o, depsgraph)) for k, o in objs.items() if k not in ('helmet', 'visor')}
            # the skin of the head subset as one component
            per['skin'] = measure(body, [P[i] for i in keep])
            vis[view['name']] = {'camera': [round(x, 5) for x in cam], 'target': [round(x, 5) for x in target], 'components': per}
        out_states.append({**st, 'geometry': geo, 'bones': frames, 'visibility': vis})
        log('state', st['name'], 'done', round(time.time() - t0, 1), 's')
    reset()

    out = {
        'schema': SCHEMA,
        'exporter': HEAD_EXPORT_VERSION,
        'blender': bpy.app.version_string,
        'source': os.path.abspath(bpy.data.filepath),
        'objects': {k: o.name for k, o in objs.items()},
        'axes': {'jaw': ''.join(map(str, jaw_axis[:2])) if jaw_axis else None, 'eyeYaw': ''.join(map(str, yaw_axis[:2])) if yaw_axis else None, 'eyePitch': ''.join(map(str, pitch_axis[:2])) if pitch_axis else None},
        'axisSearch': axis_search,
        'bones': {'present': [b.name for b in rig.data.bones], 'parents': [b.parent.name if b.parent else None for b in rig.data.bones], 'rest': rest},
        'static': static,
        'states': out_states,
        'views': views,
        'seconds': round(time.time() - t0, 1),
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp = out_path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    os.replace(tmp, out_path)  # readers never see a half-written file
    log('wrote', out_path, round(time.time() - t0, 1), 's')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        traceback.print_exc()
        print('FAE_HX_ERROR', flush=True)
        sys.exit(1)
