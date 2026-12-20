"""
FAE body provider `mpfb` (comparison adapter, internal Stage 2 Part II, global stage 3): the same generation request
built by MPFB, the MakeHuman Plugin For Blender, and measured with the same code as `mh-skeletal`, so the two can be
compared one to one.

  BLENDER_USER_EXTENSIONS=~/.cache/fae/blender-extensions blender -b --factory-startup --python mpfb_gen.py -- <request.json> <out-dir>

MPFB is GPL-3.0-or-later and is not part of this repository (scripts/setup-mpfb.sh installs the pinned 2.0.18 into a
separate extensions directory). This script only calls its public services; it ships none of its code.

What MPFB is asked for: its macro sliders (gender, age, muscle, weight, proportions, an equal ethnic blend) from the
request's `macro`, its default rig with its own weights, then a uniform scale to the requested stature. MPFB has no
per-segment control, so the fae-anthro segment targets (C1) are not something it can meet: that difference is the
point of the comparison (docs/character-system/MPFB_ADAPTER.md). Face, hand and shape targets are not applied.
"""
import json
import os
import resource
import sys
import time
import traceback

import addon_utils
import bmesh
import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import body_gen as bg  # noqa: E402  (measurement, C10 poses, views, hashes: the mh-skeletal code, unchanged)

GENERATOR = 'mpfb'
GENERATOR_VERSION = '1.0.0'  # adapter version; the MPFB version used is recorded as mpfbVersion
MPFB_MODULE = 'bl_ext.user_default.mpfb'


def log(*a):
    print(*a, flush=True)


def mpfb():
    mod = addon_utils.enable(MPFB_MODULE, default_set=True, handle_error=None)
    if mod is None:
        raise RuntimeError('MPFB is not installed for this Blender (run scripts/setup-mpfb.sh; BLENDER_USER_EXTENSIONS must point at its directory)')
    from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402
    version = None
    for m in addon_utils.modules():
        if m.__name__ == MPFB_MODULE:
            version = '.'.join(str(x) for x in addon_utils.module_bl_info(m).get('version', ()))
    return HumanService, version


def age_slider(age):
    """MakeHuman's age slider: 0.5 = 25 years, 1 = 90 years (adults only here)."""
    return 0.5 if age is None or age <= 25 else min(1.0, 0.5 + (age - 25) / 65 * 0.5)


def main():
    t0 = time.time()
    argv = sys.argv[sys.argv.index('--') + 1:]
    req = json.load(open(argv[0]))
    out_dir = argv[1]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import identity_asset as ia  # noqa: E402
    bg.ia = ia
    HumanService, mpfb_version = mpfb()
    m = req['macro']
    macro = {'gender': m['gender'], 'age': age_slider(m.get('age')), 'muscle': m['muscle'], 'weight': m['weight'],
             'proportions': m['proportions'], 'height': 0.5, 'cupsize': 0.5, 'firmness': 0.5,
             'race': {'asian': 1 / 3, 'caucasian': 1 / 3, 'african': 1 / 3}}
    body = HumanService.create_human(mask_helpers=False, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True,
                                     scale=0.1, macro_detail_dict=macro)
    rig = HumanService.add_builtin_rig(body, 'default', import_weights=True)
    stages = {'create': round(time.time() - t0, 2)}
    # bake the shape keys, then keep the body surface only (MPFB keeps helper geometry for proxies)
    bpy.context.view_layer.objects.active = body
    if body.data.shape_keys:
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    gi = body.vertex_groups['body'].index
    bm = bmesh.new()
    bm.from_mesh(body.data)
    dl = bm.verts.layers.deform.active
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if gi not in v[dl] or v[dl][gi] < 0.5], context='VERTS')
    bm.to_mesh(body.data)
    bm.free()
    body.data.update()
    # skeleton description (bone tree, names) for the measurement's bone groups; its joint positions are not used
    base, _, _, _ = bg.mh.read_obj(os.path.join(bg.mh.ROOT, 'base.obj'))
    sk = bg.Skeleton(np.array([bg.mh._to_blender(*v) for v in base]))

    def scale_all(k):
        ia.pose.reset(rig)
        rig.scale = [s * k for s in rig.scale]
        if body.parent is not rig:
            body.scale = [s * k for s in body.scale]
        bpy.context.view_layer.update()
        for o in (rig, body):
            bpy.ops.object.select_all(action='DESELECT')
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bpy.context.view_layer.update()

    # uniform scale to the requested stature: first by the bind mesh, then corrected by the stature C1 measures (P0,
    # legs straight), which the bind pose's slightly bent legs make about 0.5 % taller
    bpy.context.view_layer.update()
    P = bg.world_verts(body)
    k = req['height'] / float(P[:, 2].max() - P[:, 2].min())
    scale_all(k)
    for _ in range(2):
        m0, _ = bg.measure_body(rig, body, sk, req, ia)
        kk = req['height'] / m0['stature']
        k *= kk
        scale_all(kk)
    ia.pose.reset(rig)
    # measure exactly as mh-skeletal does (the skeleton is MakeHuman's default one in both)
    t1 = time.time()
    P_bind = bg.world_verts(body)
    faces = [list(p.vertices) for p in body.data.polygons]
    names = {g.index: g.name for g in body.vertex_groups}
    labels = []
    for v in body.data.vertices:
        gs = [(g.weight, names[g.group]) for g in v.groups if names[g.group] in rig.data.bones]
        labels.append(max(gs)[1] if gs else '-')
    c10 = bg.deformation(rig, body, P_bind, faces, labels)
    meas, P = bg.measure_body(rig, body, sk, req, ia)
    seg = bg.segment_measures(rig, ia)
    meas['sides'] = {s: {kk: round(v, 4) for kk, v in seg[s].items()} for s in bg.SIDES}
    ghash = bg.geometry_hash(P, faces, rig)
    stages['measure'] = round(time.time() - t1, 2)
    t1 = time.time()
    glb = os.path.join(out_dir, 'body.glb')
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True, export_skins=True,
                              export_animations=False, export_yup=True)
    stages['export'] = round(time.time() - t1, 2)
    t1 = time.time()
    ia.pose.reset(rig)
    ia.acting.ground_all(rig)
    views = bg.render_views(body, out_dir, req) if req.get('views', {}).get('enabled', True) else {}
    stages['views'] = round(time.time() - t1, 2)
    doc = {
        'generator': GENERATOR, 'generatorVersion': GENERATOR_VERSION, 'mpfbVersion': mpfb_version,
        'blender': bpy.app.version_string, 'requestHash': req.get('requestHash'), 'id': req.get('id'),
        'mpfbMacro': macro, 'statureScale': round(k, 5),
        'measurements': meas, 'geometryHash': ghash,
        'integrity': {'vertices': len(body.data.vertices), 'faces': len(body.data.polygons)},
        'deformationAbsolute': c10,
        'files': {'glb': 'body.glb', 'glbBytes': os.path.getsize(glb), 'views': views},
        'timing': {**stages, 'total': round(time.time() - t0, 2)},
        'peakRssMb': round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
    }
    with open(os.path.join(out_dir, 'result.json'), 'w') as f:
        json.dump(doc, f, indent=2, sort_keys=True)
    log(f'FAE_GEN_OK {req.get("id")} provider=mpfb hash={ghash} total={doc["timing"]["total"]}s')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        print(f'FAE_GEN_ERROR {type(e).__name__}: {e}', flush=True)
        sys.exit(1)
