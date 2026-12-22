"""
Identity asset: one cinematic character, built once by the shared builder, exported for every other renderer.

  blender -b --factory-startup --python identity_asset.py -- <identity-id> <out-dir>

Writes into <out-dir>:
  model.glb          skinned body + costume + helmet (MakeHuman CC0 rig), materials from the shared material
                     specification (materials._flat), joint nodes in the reference pose P0 below
  measurements.json  reference measurements of the body in P0 and segment lengths (metres), the reference pose's
                     purpose, the identity hash, and the per-material specifications

P0 (reference pose) is the rest pose of the Three.js procedural rig: standing straight, arms hanging straight down
with the palms towards the thighs, fingers straight, legs straight. A renderer that drives this model from its own
skeleton applies its joint rotations relative to P0 (world-space delta retargeting), so P0 is part of the contract.
Measurements are taken in P0 (a neutral standing pose), never in an animated frame. The exceptions are `foot` and
`restLeg` (legs.measure): the locomotion plan's foot in its sole frame and the leg's joint distances, taken in the
rig's rest pose, the frame the Cycles adapter solves the legs in (legs.py).
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import acting  # noqa: E402
import builder  # noqa: E402
import legs  # noqa: E402
import materials  # noqa: E402
import mh  # noqa: E402
import pose  # noqa: E402

ASSET_VERSION = 4  # 2: sheen colour = tint x weight (sheen_from_spec); 3: P0 palms towards the thighs (twist sign fixed);
# 4: the measurements carry the rest-pose foot and leg of the locomotion plan (legs.measure: `foot`, `restLeg`)


def _w(rig, bone, end='head'):
    pb_ = rig.pose.bones[bone]
    return rig.matrix_world @ (pb_.head if end == 'head' else pb_.tail)


def _palm_across(rig, s):
    """Index knuckle minus little-finger knuckle in the rig's own frame (the model faces -Y): points to the front of
    the hand when the palm faces in. Armature space, not world: a rig turned in its scene (a parity frame of a
    character facing the camera) must get the same P0 — in world space the palm twist came out up to 180 degrees
    wrong and the pose mapping K with it (pose_source.py)."""
    b = rig.pose.bones
    return b[f'finger2-1.{s}'].head - b[f'finger5-1.{s}'].head


def reference_pose(rig):
    """P0: the Three.js rig's rest pose (see module docstring)."""
    pose.reset(rig)
    for s in 'LR':
        for b in ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist'):
            pose.aim(rig, f'{b}.{s}', (0, 0, -1))
        for i in range(1, 6):  # the thumb too: the Three.js hand's zero pose has it straight along the palm
            for j in (1, 2, 3):
                pose.aim(rig, f'finger{i}-{j}.{s}', (0, 0, -1))
        # palm towards the thigh: twist the forearm until the index knuckle is in front of the little one (-Y)
        for _ in range(6):
            bpy.context.view_layer.update()
            a = _palm_across(rig, s)
            ang = math.atan2(a.x, -a.y)  # 0 when `a` points to -Y (front)
            if abs(ang) < 1e-3:
                break
            # minus: a positive turn about +Z moves the knuckle line further from -Y (measured; the old sign doubled
            # the error each pass, leaving the P0 palms twisted ~34 degrees)
            pose.rot(rig, f'lowerarm02.{s}', (0, 0, 1), -math.degrees(ang))
        else:
            # every pass used (the MakeHuman rig needs one): a pose with the palms still turned is not P0, and what is
            # measured or exported in it would be wrong without a sign of it
            bpy.context.view_layer.update()
            a = _palm_across(rig, s)
            left = math.atan2(a.x, -a.y)
            if abs(left) >= 1e-3:
                raise RuntimeError(f'reference pose: the {s} palm twist did not converge ({math.degrees(left):.2f} degrees left after 6 passes)')
        for b in ('upperleg01', 'upperleg02', 'lowerleg01', 'lowerleg02'):
            pose.aim(rig, f'{b}.{s}', (0, 0, -1))
    bpy.context.view_layer.update()


def measure(rig, body, rec):
    bpy.context.view_layer.update()
    m = {}
    for s in 'LR':
        sh, el = _w(rig, f'upperarm01.{s}'), _w(rig, f'lowerarm01.{s}')
        wr = _w(rig, f'lowerarm02.{s}', 'tail')
        idx, mid = _w(rig, f'finger2-3.{s}', 'tail'), _w(rig, f'finger3-3.{s}', 'tail')
        hip, kn = _w(rig, f'upperleg01.{s}'), _w(rig, f'lowerleg01.{s}')
        an = _w(rig, f'lowerleg02.{s}', 'tail')
        m[s] = {
            'shoulder': [round(v, 4) for v in sh],
            'upperArm': (el - sh).length,
            'forearm': (wr - el).length,
            'handIndex': (idx - wr).length,
            'handMiddle': (mid - wr).length,
            'hip': [round(v, 4) for v in hip],
            'thigh': (kn - hip).length,
            'shin': (an - kn).length,
            'ankleHeight': an.z,
            'kneeHeight': kn.z,
        }
    L, R = m['L'], m['R']
    avg = lambda k: round((L[k] + R[k]) / 2, 4)  # noqa: E731
    eye = None
    for name in ('eye.L', 'eye01.L', 'eye.R'):
        if name in rig.pose.bones:
            eye = round(_w(rig, name).z, 4)
            break
    H = rec['height']
    out = {
        'height': H,
        'bodyMeshHeight': round(mh.height_of(body), 4),
        'shoulderHeight': round((L['shoulder'][2] + R['shoulder'][2]) / 2, 4),
        'shoulderHalfWidth': round((abs(L['shoulder'][0]) + abs(R['shoulder'][0])) / 2, 4),
        'shoulderForward': round(-(L['shoulder'][1] + R['shoulder'][1]) / 2, 4),
        'upperArm': avg('upperArm'),
        'forearm': avg('forearm'),
        'handIndex': avg('handIndex'),
        'handMiddle': avg('handMiddle'),
        'hipHeight': round((L['hip'][2] + R['hip'][2]) / 2, 4),
        'hipHalfWidth': round((abs(L['hip'][0]) + abs(R['hip'][0])) / 2, 4),
        'thigh': avg('thigh'),
        'shin': avg('shin'),
        'kneeHeight': avg('kneeHeight'),
        'ankleHeight': avg('ankleHeight'),
        'eyeHeight': eye,
    }
    # straight-arm reach to the index fingertip: what the press/reach/type contact solvers can extend to
    out['reach'] = round(out['upperArm'] + out['forearm'] + out['handIndex'], 4)
    return out


def patch_glb(path, fn):
    """Rewrite the JSON chunk of a GLB in place: fn(doc) edits the glTF document."""
    import struct
    with open(path, 'rb') as f:
        data = f.read()
    magic, version, _ = struct.unpack_from('<III', data, 0)
    jlen, jtype = struct.unpack_from('<II', data, 12)
    assert magic == 0x46546C67 and jtype == 0x4E4F534A, 'not a GLB with a JSON chunk'
    doc = json.loads(data[20:20 + jlen])
    fn(doc)
    js = json.dumps(doc, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    rest = data[20 + jlen:]
    out = struct.pack('<III', magic, version, 12 + 8 + len(js) + len(rest)) + struct.pack('<II', len(js), jtype) + js + rest
    with open(path, 'wb') as f:
        f.write(out)


def sheen_from_spec(specs):
    """glTF KHR_materials_sheen has no weight: the sheen colour IS the weight (tint x weight). Blender 4.5's exporter
    writes the Sheen Tint (white) and drops Sheen Weight, so a 0.35 fabric sheen became a full white sheen that
    Three.js draws as a light-grey suit (parity run 2026-12-04, renderer luminance ratio 1.6). Set it from the spec."""
    def fix(doc):
        for m in doc.get('materials', []):
            ext = m.get('extensions', {})
            if 'KHR_materials_sheen' not in ext:
                continue
            spec = specs.get(m['name']) or specs.get(m['name'][4:] if m['name'].startswith('fae_') else '') or {}
            w = float(spec.get('sheen', 0.0))
            if w <= 0:
                del ext['KHR_materials_sheen']
                continue
            tint = ext['KHR_materials_sheen'].get('sheenColorFactor', [1.0, 1.0, 1.0])
            ext['KHR_materials_sheen']['sheenColorFactor'] = [round(c * w, 4) for c in tint]
    return fix


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    ident, out_dir = argv[0], argv[1]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # a generated body (cast[].body) is not in identities.json: its record comes with the call
    rec = json.load(open(argv[2])) if len(argv) > 2 else builder.load(ident)
    rig, suit, parts = builder.build(ident, record=rec)
    body = bpy.data.objects[ident]
    # the locomotion plan's identity drawer (scene contract 2.0.0): the leg's joint distances and the sole-frame foot
    # of this build, from the rest pose (whatever pose the rig is in; legs.measure evaluates the rest position)
    gait = legs.measure(rig)
    reference_pose(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    meas = measure(rig, body, rec)
    meas['foot'] = gait['foot']
    meas['restLeg'] = gait['restLeg']

    # everything worn by this rig: skinned meshes (armature modifier) and rigid parts parented to bones
    worn = [o for o in bpy.data.objects if o.type in ('MESH', 'CURVE', 'FONT') and not o.hide_render and (o.parent == rig or o.find_armature() == rig)]
    specs, missing = {}, []
    for o in worn:
        # subdivision: the viewport level (the costume system's light setting) is exported; Cycles renders the full one
        if o.type != 'MESH':
            continue
        for slot in o.material_slots:
            m = slot.material
            if m is None:
                continue
            spec = materials.spec_of(m)
            if spec is None:
                missing.append(m.name)
                continue
            specs[m.name] = spec
            if not m.name.startswith('fae_'):
                existing = bpy.data.materials.get('fae_' + m.name)
                slot.material = existing or materials.spec_material(m, spec)
    for o in list(bpy.data.objects):
        if o is not rig and o not in worn:
            bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    glb = os.path.join(out_dir, 'model.glb')
    bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True, export_skins=True,
                              export_animations=False, export_rest_position_armature=False, export_extras=True, export_yup=True)
    patch_glb(glb, sheen_from_spec(specs))
    tris = 0
    dg = bpy.context.evaluated_depsgraph_get()
    for o in worn:
        if o.type == 'MESH':
            ev = o.evaluated_get(dg)
            tris += sum(len(p.vertices) - 2 for p in ev.data.polygons)
    doc = {
        'assetVersion': ASSET_VERSION,
        'materialSpecVersion': materials.MATERIAL_SPEC_VERSION,
        'identity': ident,
        'identityHash': rec['identityHash'],
        'blender': bpy.app.version_string,
        'referencePose': 'P0: standing, arms straight down, palms towards the thighs, fingers and legs straight (the Three.js rig rest pose)',
        'measurements': meas,
        'triangles': tris,
        'bones': [b.name for b in rig.data.bones],
        'materials': specs,
        'materialsWithoutSpec': sorted(set(missing)),
    }
    with open(os.path.join(out_dir, 'measurements.json'), 'w') as f:
        json.dump(doc, f, indent=2, sort_keys=True)
    print(f'FAE_ASSET {ident} parts={len(worn)} triangles={tris} glb={os.path.getsize(glb)} missingSpec={len(set(missing))}', flush=True)


if __name__ == '__main__':
    main()
