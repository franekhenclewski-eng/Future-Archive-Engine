"""Rig export and authoritative C10 measurement for the deformation engine (Stage III Part III, global stage 4).

Rebuilds a generated body exactly as body_gen.py builds it (request.json + the proportioning factors in result.json),
then either

  export:  writes rig.json + rig.bin (schema fae.deformation.rig-export/1): bones, parents, rest matrices, skin weights
           (all influences, as stored), bind positions, faces, dominant-bone labels, and per C10 pose the posed bone
           matrices and Blender's own deformed positions with and without "preserve volume" (DQS / LBS), for the
           generated body and its unproportioned reference; plus the C10 numbers re-measured by body_gen.deformation;
  measure: measures C10 with body_gen.deformation itself on positions computed outside Blender (the deformation
           engine's output) for the generated body: the rig is posed by Blender as usual, only the vertex positions
           read for each pose are replaced. The uncorrected generated and reference bodies are measured in the same run.

Usage (src/cli/deformation.ts runs it):
  blender -b --factory-startup --python rig_tool.py -- export  <request.json> <result.json> <out-dir>
  blender -b --factory-startup --python rig_tool.py -- measure <request.json> <result.json> <positions.json> <out.json>

Nothing is saved to any .blend; the scene is built in memory. Reimplemented here are only file I/O and the position
substitution; building and measuring are body_gen's own functions.
"""
import json
import os
import sys
import time

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:]
mode = argv[0]
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..'))
sys.path.insert(0, os.path.join(REPO, 'src/engines/character/generation/blender'))
import body_gen as bg  # noqa: E402
import identity_asset as ia  # noqa: E402

bg.ia = ia
req_path, result_path = argv[1:3]
req = json.load(open(req_path))
res = json.load(open(result_path))
t0 = time.time()
bpy.ops.wm.read_factory_settings(use_empty=True)
B0, uvs, faces, groups, body_faces, body_ids, applied, surface = bg.shaped_base(req)
sk = bg.Skeleton(B0)
if bg.REST_SMOOTHING:
    sk.Wd, _rest = bg.rest_weights(sk, faces, body_faces, bg.REST_SMOOTHING)
sm = bg.SKIN_SMOOTHING
skin, _sv = bg.smoothed_skin(sk, faces, body_faces, sm['iterations'], sm['alpha'], sm['maxInfluences'])
fac = res['factors']
used = sorted({i for k in body_faces for i in faces[k][0]})
labels = [sk.names[int(np.argmax(sk.W[i]))] if sk.weighted[i] else '-' for i in used]

blobs = []
manifest = {'schema': 'fae.deformation.rig-export/1', 'request': req.get('id'), 'generatorVersion': res.get('generatorVersion'),
            'blender': bpy.app.version_string, 'bodies': {}}


def add(name, arr, dtype):
    a = np.ascontiguousarray(np.asarray(arr, dtype=dtype))
    off = sum(len(b) for b in blobs)
    blobs.append(a.tobytes())
    return {'name': name, 'dtype': str(a.dtype), 'shape': list(a.shape), 'offset': off}


def build(key, B, heads, tails, planes):
    bg.clear_scene()
    rig, body, _ = bg.build_objects('GenBody' if key == 'generated' else 'RefBody', B, uvs, faces, groups, body_faces, sk,
                                    heads, tails, planes, skin)
    bpy.context.view_layer.update()
    return rig, body


def export_body(key, B, heads, tails, planes):
    rig, body = build(key, B, heads, tails, planes)
    mod = next(m for m in body.modifiers if m.type == 'ARMATURE')
    faces_local = [list(p.vertices) for p in body.data.polygons]
    names = [b.name for b in rig.data.bones]
    idx = {n: i for i, n in enumerate(names)}
    parents = [idx[b.parent.name] if b.parent else -1 for b in rig.data.bones]
    rest = np.array([np.array(b.matrix_local) for b in rig.data.bones])
    nv = len(body.data.vertices)
    # weights from the vertex groups (bone index, weight); groups that are not bones are ignored
    gname = {g.index: g.name for g in body.vertex_groups}
    W = [[(idx[gname[g.group]], g.weight) for g in v.groups if gname[g.group] in idx and g.weight > 0] for v in body.data.vertices]
    maxk = max(len(w) for w in W)
    wi = np.full((nv, maxk), -1, dtype=np.int32)
    ww = np.zeros((nv, maxk), dtype=np.float64)
    for i, w in enumerate(W):
        for k, (b, x) in enumerate(w):
            wi[i, k] = b
            ww[i, k] = x
    ia.pose.reset(rig)
    bpy.context.view_layer.update()
    P_bind = bg.world_verts(body)
    # the stored C10 numbers, re-measured (must equal result.json)
    c10 = bg.deformation(rig, body, P_bind, faces_local, labels)
    poses = {}
    for name, fn in bg.C10_POSES:
        ia.pose.reset(rig)
        if name == 'P0':
            bg.reference_pose(rig)
        else:
            fn(rig)
        bpy.context.view_layer.update()
        mats = np.array([np.array(rig.pose.bones[n].matrix) for n in names])
        P_dqs = bg.world_verts(body)
        mod.use_deform_preserve_volume = False
        bpy.context.view_layer.update()
        P_lbs = bg.world_verts(body)
        mod.use_deform_preserve_volume = True
        bpy.context.view_layer.update()
        poses[name] = {'boneMatrices': add(f'{key}.{name}.boneMatrices', mats, np.float64),
                       'dqs': add(f'{key}.{name}.dqs', P_dqs, np.float64),
                       'lbs': add(f'{key}.{name}.lbs', P_lbs, np.float64)}
    ia.pose.reset(rig)
    bpy.context.view_layer.update()
    rig_world = np.array(rig.matrix_world).tolist()
    # geometry hash as body_gen computes it (P0 grounded, generated body only); last, because grounding moves the rig
    ghash = None
    if key == 'generated':
        bg.reference_pose(rig)
        ia.acting.ground_all(rig)
        bpy.context.view_layer.update()
        ghash = bg.geometry_hash(bg.world_verts(body), faces_local, rig)
    tri = [(f[0], f[i], f[i + 1]) for f in faces_local for i in range(1, len(f) - 1)]
    manifest['bodies'][key] = {
        'vertices': nv, 'maxInfluences': int(maxk), 'bones': names, 'parents': parents,
        'rigWorld': rig_world,
        'restMatrices': add(f'{key}.rest', rest, np.float64),
        'bind': add(f'{key}.bind', P_bind, np.float64),
        'weightIndex': add(f'{key}.wi', wi, np.int32), 'weightValue': add(f'{key}.ww', ww, np.float64),
        'faces': faces_local, 'triangles': len(tri),
        'poses': poses, 'c10': c10, 'geometryHash': ghash,
    }


def measure(positions_path, out_path):
    spec = json.load(open(positions_path))
    raw = np.fromfile(os.path.join(os.path.dirname(positions_path), spec['bin']), dtype=np.float64)
    nv = spec['vertexCount']
    poses = {}
    for i, name in enumerate(spec['poses']):
        poses[name] = raw[i * nv * 3:(i + 1) * nv * 3].reshape(nv, 3)
    out = {'schema': 'fae.deformation.c10-measure/1', 'request': req.get('id'), 'blender': bpy.app.version_string, 'source': spec.get('source')}
    B_ref, h_ref, t_ref, pl_ref = sk.deform(B0, {}, {})
    rig, body = build('reference', B_ref, h_ref, t_ref, pl_ref)
    faces_local = [list(p.vertices) for p in body.data.polygons]
    ia.pose.reset(rig)
    bpy.context.view_layer.update()
    out['reference'] = bg.deformation(rig, body, bg.world_verts(body), faces_local, labels)
    B, h, t, pl = sk.deform(B0, fac['axial'], fac['uniform'], fac.get('vertical'))
    rig, body = build('generated', B, h, t, pl)
    ia.pose.reset(rig)
    bpy.context.view_layer.update()
    P_bind = bg.world_verts(body)
    if len(P_bind) != nv:
        raise SystemExit(f'measure: {nv} positions per pose for a body of {len(P_bind)} vertices')
    out['generated'] = bg.deformation(rig, body, P_bind, faces_local, labels)
    order = [name for name, _fn in bg.C10_POSES]
    missing = [p for p in order if p not in poses]
    if missing:
        raise SystemExit(f'measure: positions missing for poses {missing}')
    # body_gen.deformation reads the deformed positions once per pose, in C10_POSES order, with the rig posed by
    # Blender; substitute the engine's positions for those reads only
    queue = [poses[p] for p in order]
    real = bg.world_verts
    bg.world_verts = lambda obj: np.array(queue.pop(0), dtype=np.float64)
    try:
        out['corrected'] = bg.deformation(rig, body, P_bind, faces_local, labels)
    finally:
        bg.world_verts = real
    if queue:
        raise SystemExit('measure: body_gen.deformation read fewer poses than expected')
    out['seconds'] = round(time.time() - t0, 1)
    with open(out_path, 'w') as f:
        json.dump(out, f, indent=1)
    print(f"MEASURE_OK {req.get('id')} t={out['seconds']}s", flush=True)


def write_export(out_dir, blobs, manifest):
    """rig.json comes last and whole: a stopped export leaves none, not half of one nor the earlier one beside a new rig.bin."""
    json_path = os.path.join(out_dir, 'rig.json')
    if os.path.exists(json_path):
        os.remove(json_path)
    with open(os.path.join(out_dir, 'rig.bin'), 'wb') as f:
        for b in blobs:
            f.write(b)
    with open(json_path + '.tmp', 'w') as f:
        json.dump(manifest, f)
    os.replace(json_path + '.tmp', json_path)


if mode == 'export':
    out_dir = argv[3]
    os.makedirs(out_dir, exist_ok=True)
    B_ref, h_ref, t_ref, pl_ref = sk.deform(B0, {}, {})
    export_body('reference', B_ref, h_ref, t_ref, pl_ref)
    B, h, t, pl = sk.deform(B0, fac['axial'], fac['uniform'], fac.get('vertical'))
    export_body('generated', B, h, t, pl)
    manifest['labels'] = labels
    manifest['geometryHashStored'] = res.get('geometryHash')
    manifest['seconds'] = round(time.time() - t0, 1)
    write_export(out_dir, blobs, manifest)
    g = manifest['bodies']['generated']
    same = all(g['c10'][p] == res['deformation']['generated'][p] for p in res['deformation']['generated'])
    same_ref = all(manifest['bodies']['reference']['c10'][p] == res['deformation']['reference'][p] for p in res['deformation']['reference'])
    print(f"EXPORT_OK {req.get('id')} hash={g['geometryHash']} stored={res.get('geometryHash')} c10_same={same} c10_ref_same={same_ref} "
          f"maxk={g['maxInfluences']} t={manifest['seconds']}s", flush=True)
elif mode == 'measure':
    measure(argv[3], argv[4])
else:
    raise SystemExit(f'rig_tool: unknown mode {mode}')
