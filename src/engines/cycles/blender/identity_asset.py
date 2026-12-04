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
Measurements are taken in P0 (a neutral standing pose), never in an animated frame.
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
import materials  # noqa: E402
import mh  # noqa: E402
import pose  # noqa: E402

ASSET_VERSION = 1


def _w(rig, bone, end='head'):
    pb_ = rig.pose.bones[bone]
    return rig.matrix_world @ (pb_.head if end == 'head' else pb_.tail)


def _palm_across(rig, s):
    """Index knuckle minus little-finger knuckle (world): points to the front of the hand when the palm faces in."""
    return _w(rig, f'finger2-1.{s}') - _w(rig, f'finger5-1.{s}')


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
        for _ in range(3):
            bpy.context.view_layer.update()
            a = _palm_across(rig, s)
            ang = math.atan2(a.x, -a.y)  # 0 when `a` points to -Y (front)
            if abs(ang) < 1e-3:
                break
            pose.rot(rig, f'lowerarm02.{s}', (0, 0, 1), math.degrees(ang))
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


def flat_material(src, spec):
    """A plain Principled BSDF carrying exactly the shared specification (what glTF can express)."""
    f = bpy.data.materials.new('fae_' + src.name)
    f.use_nodes = True
    b = f.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*[c * spec.get('albedoScale', 1.0) for c in spec['baseColor']], 1)
    b.inputs['Roughness'].default_value = spec['roughness']
    b.inputs['Metallic'].default_value = spec['metallic']
    if spec.get('transmission'):
        b.inputs['Transmission Weight'].default_value = spec['transmission']
    if spec.get('ior'):
        b.inputs['IOR'].default_value = spec['ior']
    if spec.get('coat'):
        b.inputs['Coat Weight'].default_value = spec['coat']
        b.inputs['Coat Roughness'].default_value = spec.get('coatRoughness', 0.03)
    if spec.get('sheen'):
        b.inputs['Sheen Weight'].default_value = spec['sheen']
        b.inputs['Sheen Roughness'].default_value = spec.get('sheenRoughness', 0.5)
    if 'specular' in spec:
        b.inputs['Specular IOR Level'].default_value = spec['specular']
    if spec.get('emissiveStrength', 0) > 0:
        b.inputs['Emission Color'].default_value = (*spec['emissive'], 1)
        b.inputs['Emission Strength'].default_value = spec['emissiveStrength']
    f['fae_spec'] = json.dumps(spec, sort_keys=True)
    f['fae_source'] = src.name
    return f


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    ident, out_dir = argv[0], argv[1]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rec = builder.load(ident)
    rig, suit, parts = builder.build(ident)
    body = bpy.data.objects[ident]
    reference_pose(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    meas = measure(rig, body, rec)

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
                slot.material = existing or flat_material(m, spec)
    for o in list(bpy.data.objects):
        if o is not rig and o not in worn:
            bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    glb = os.path.join(out_dir, 'model.glb')
    bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True, export_skins=True,
                              export_animations=False, export_rest_position_armature=False, export_extras=True, export_yup=True)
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
