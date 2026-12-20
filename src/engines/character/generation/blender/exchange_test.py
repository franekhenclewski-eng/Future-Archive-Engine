"""
Exchange round-trip test (internal Stage 2 Part III, global stage 3; docs/character-system/COMPATIBILITY_MATRIX.md).

Run inside Blender (any supported version), with --factory-startup:

    blender -b --factory-startup --python exchange_test.py -- <out_dir> <skin_diffuse.png> <formats|""> body=<body.blend>
    blender -b --factory-startup --python exchange_test.py -- <out_dir> <skin_diffuse.png> <formats|""> from=<version>

The second form imports the files another Blender version exported (and opens its .blend) in this version.

<body.blend> is a body made by FAE's generator (FAE's own file; third-party .blend files are never opened). The test
adds what a production character carries and the plain body lacks: a textured material, a shape key and an action
(rest frames 1-5, a ramp to a pose at frame 10, held to frame 20; the shape key goes 0 -> 1 on the same ramp). It
then exports the scene to each format, reloads an empty scene, imports the file and compares the import with the
source:

  geometry   vertex/face counts, rest-position error (each imported vertex to the nearest source vertex), height
  uv         layer present; UV error of each imported face corner against the source UVs at its source vertex
  weights    vertex groups; largest weight difference per vertex against the mapped source vertex (bone names
             compared without punctuation: importers rename 'wrist.L')
  skinning   armature and bone count; posed error at frame 15 (pose + shape key), imported vs source, after the
             importer's own frame handling
  shape key  count; whether the posed comparison includes it (it moves the head by 10 mm)
  material   materials on the body; an image texture with pixels
  animation  actions; frame range
  cost       file size, export and import seconds

The source's rest and posed positions are written for the Three.js check (exchange.ts). Nothing here changes the
body file. Results: <out_dir>/exchange-<blender version>.json
"""
import bpy, sys, os, json, time, math, re
import numpy as np
from mathutils import kdtree, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
OUT, SKIN = argv[0], argv[1]
FORMATS = argv[2].split(',') if len(argv) > 2 and argv[2] else ['glb', 'fbx', 'obj', 'usd', 'abc']
# cross-version mode: `from=<version>` imports the files another Blender version exported into this one (and opens
# its .blend), against that version's recorded source positions
FROM = next((a.split('=', 1)[1] for a in argv[3:] if a.startswith('from=')), None)
BODY = next((a.split('=', 1)[1] for a in argv[3:] if a.startswith('body=')), None)
# render=1: render the source and every import at the posed frame in Cycles and Eevee (Eevee needs EGL headless:
# EGL_PLATFORM=surfaceless) and compare silhouettes and mean colour
RENDER = 'render=1' in argv[3:]
ENGINES = ('CYCLES', 'BLENDER_EEVEE')
os.makedirs(OUT, exist_ok=True)
VERSION = '.'.join(map(str, bpy.app.version))
REST_F, POSE_F = 2, 15
POSE = {'upperarm01.L': (60, 0, 0), 'lowerarm01.L': (0, 0, 45), 'spine03': (15, 0, 0), 'head': (0, 20, 0), 'upperleg01.R': (-30, 0, 0)}


def norm_name(n):
    return re.sub(r'[^a-z0-9]', '', n.lower())


def main_mesh():
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    return max(meshes, key=lambda o: len(o.data.vertices)) if meshes else None


def evaluated_positions(obj, frame=None):
    if frame is not None:
        bpy.context.scene.frame_set(frame)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    M = np.array(ev.matrix_world)
    co = co @ M[:3, :3].T + M[:3, 3]
    ev.to_mesh_clear()
    return co


def weights_of(obj):
    names = {g.index: norm_name(g.name) for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        out.append({names[g.group]: g.weight for g in v.groups if g.weight > 1e-4 and g.group in names})
    return out


def uv_by_vertex(obj):
    me = obj.data
    if not me.uv_layers:
        return None, None
    uv = me.uv_layers.active.data
    per = {}
    corner = []
    for poly in me.polygons:
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            u = tuple(uv[li].uv)
            per.setdefault(vi, []).append(u)
            corner.append((vi, u))
    return per, corner


def image_ok(obj):
    for m in obj.data.materials:
        if m and m.node_tree:
            for n in m.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image is not None and n.image.size[0] > 0:
                    return True
    return False


def render_masks(tag):
    """Render the current scene at the posed frame with a fixed orthographic camera; alpha mask and RGB per engine."""
    sc = bpy.context.scene
    sc.frame_set(POSE_F)
    for o in [o for o in sc.objects if o.type in ('CAMERA', 'LIGHT')]:
        bpy.data.objects.remove(o)
    cam = bpy.data.objects.new('fae_cam', bpy.data.cameras.new('fae_cam'))
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 2.0
    cam.location = (0, -6, 0.95)
    cam.rotation_euler = (math.radians(90), 0, 0)
    sc.collection.objects.link(cam)
    sc.camera = cam
    sun = bpy.data.objects.new('fae_sun', bpy.data.lights.new('fae_sun', 'SUN'))
    sun.rotation_euler = (math.radians(50), 0, math.radians(20))
    sun.data.energy = 3
    sc.collection.objects.link(sun)
    if sc.world is None:
        sc.world = bpy.data.worlds.new('fae_world')
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = 128, 256
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    out = {}
    for eng in ENGINES:
        r = {'engine': eng}
        try:
            sc.render.engine = eng
            if eng == 'CYCLES':
                sc.cycles.samples = 8
                sc.cycles.device = 'CPU'
            path = os.path.join(OUT, f'render-{VERSION}-{tag}-{eng.lower()}.png')
            sc.render.filepath = path
            t = time.time()
            bpy.ops.render.render(write_still=True)
            r['seconds'] = round(time.time() - t, 1)
            img = bpy.data.images.load(path)
            px = np.array(img.pixels[:]).reshape(img.size[1], img.size[0], 4)
            bpy.data.images.remove(img)
            r['mask'] = px[:, :, 3] > 0.5
            r['rgb'] = px[:, :, :3]
        except Exception as e:
            r['error'] = f'{type(e).__name__}: {e}'
        out[eng] = r
    return out


def compare_renders(src, imp):
    res = {}
    for eng, a in src.items():
        b = imp.get(eng, {})
        if 'mask' not in a or 'mask' not in b:
            res[eng] = {'error': b.get('error') or a.get('error') or 'no render'}
            continue
        inter = a['mask'] & b['mask']
        union = a['mask'] | b['mask']
        ca = a['rgb'][inter].mean(axis=0) if inter.any() else np.zeros(3)
        cb = b['rgb'][inter].mean(axis=0) if inter.any() else np.zeros(3)
        res[eng] = {
            'silhouetteIoU': round(float(inter.sum() / max(union.sum(), 1)), 4),
            'coverage': round(float(b['mask'].mean()), 4),
            'meanColourDiff': round(float(np.abs(ca - cb).max()), 4),
            'seconds': b.get('seconds'),
        }
    return res


def stats(v):
    v = np.asarray(v)
    return {'p99': round(float(np.percentile(v, 99)), 3), 'max': round(float(v.max()), 3)} if len(v) else None


def cross_version(src_v):
    ref = json.load(open(os.path.join(OUT, f'source-{src_v}.json')))
    rest, pose = np.array(ref['rest']), np.array(ref['pose'])
    tr = kdtree.KDTree(len(rest))
    for i, p in enumerate(rest):
        tr.insert(p, i)
    tr.balance()
    res = {}
    for fmt in FORMATS + ['blend']:
        r = {'format': fmt, 'exportedBy': src_v}
        path = os.path.join(OUT, f'source-{src_v}.blend' if fmt == 'blend' else f'body-{src_v}.{fmt}')
        try:
            if fmt == 'blend':
                bpy.ops.wm.open_mainfile(filepath=path)
            else:
                bpy.ops.wm.read_homefile(use_empty=True)
                do_import(fmt, path)
            ob = main_mesh()
            arm = next((o for o in bpy.context.scene.objects if o.type == 'ARMATURE'), None)
            r.update(vertices=len(ob.data.vertices), bones=len(arm.data.bones) if arm else 0, shapeKeys=(len(ob.data.shape_keys.key_blocks) - 1) if ob.data.shape_keys else 0, materials=len([x for x in ob.data.materials if x]), textureLoaded=image_ok(ob))
            ir = evaluated_positions(ob, ref['restFrame'])
            m = np.array([tr.find(p)[1] for p in ir])
            r['restErrorMm'] = stats(np.array([tr.find(p)[2] for p in ir]) * 1000)
            bpy.context.scene.frame_set(ref['poseFrame'])
            for md in ob.modifiers:
                if md.type == 'ARMATURE':
                    md.use_deform_preserve_volume = ref.get('preserveVolume', True)
            if ob.data.shape_keys:
                ob.data.shape_keys.key_blocks[-1].value = 1.0
            ip = evaluated_positions(ob)
            if float(np.linalg.norm(ip - ir, axis=1).max()) > 1e-3:
                r['posedErrorMmMatchedSettings'] = stats(np.linalg.norm(ip - pose[m], axis=1) * 1000)
            else:
                r['static'] = True
            r['ok'] = True
        except Exception as e:
            r['ok'] = False
            r['error'] = f'{type(e).__name__}: {e}'
        res[fmt] = r
        print('FAE_EXCHANGE_CROSS', src_v, '->', VERSION, json.dumps(r))
    with open(os.path.join(OUT, f'cross-{src_v}-to-{VERSION}.json'), 'w') as fh:
        json.dump({'exportedBy': src_v, 'importedBy': VERSION, 'results': res}, fh, indent=1)


def export(fmt, path):
    bpy.ops.object.select_all(action='SELECT')
    if fmt == 'glb':
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_animations=True, export_morph=True, export_skins=True, export_apply=False)
    elif fmt == 'fbx':
        bpy.ops.export_scene.fbx(filepath=path, add_leaf_bones=False, bake_anim=True, path_mode='COPY', embed_textures=True)
    elif fmt == 'obj':
        bpy.ops.wm.obj_export(filepath=path, export_materials=True, export_uv=True, export_normals=True, path_mode='COPY')
    elif fmt == 'usd':
        bpy.ops.wm.usd_export(filepath=path, export_animation=True, export_armatures=True, export_shapekeys=True, export_materials=True)
    elif fmt == 'abc':
        bpy.ops.wm.alembic_export(filepath=path, start=1, end=20, uvs=True, normals=True)


def do_import(fmt, path):
    if fmt == 'glb':
        bpy.ops.import_scene.gltf(filepath=path)
    elif fmt == 'fbx':
        bpy.ops.import_scene.fbx(filepath=path)
    elif fmt == 'obj':
        bpy.ops.wm.obj_import(filepath=path)
    elif fmt == 'usd':
        bpy.ops.wm.usd_import(filepath=path)
    elif fmt == 'abc':
        bpy.ops.wm.alembic_import(filepath=path)


if FROM is not None:
    cross_version(FROM)
    print('FAE_EXCHANGE_DONE', VERSION)
    sys.exit(0)

# ---------------------------------------------------------------------------------------------------------------------
# source: the body plus a material, a shape key and an action

if BODY and BODY.lower().endswith(('.glb', '.gltf')):
    # a body another provider exported (MPFB writes GLB only): it is the source as imported
    bpy.ops.wm.read_homefile(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=BODY)
    for o in bpy.context.scene.objects:
        if o.type == 'MESH' and o.data.shape_keys:
            o.shape_key_clear()
elif BODY:
    bpy.ops.wm.open_mainfile(filepath=BODY)
# the generator saves the body and rig as data; link them into the scene so exporters see them
for o in bpy.data.objects:
    if o.name not in bpy.context.scene.objects:
        bpy.context.scene.collection.objects.link(o)
body = main_mesh()
rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 1, 20
scene.render.fps = 24

mat = bpy.data.materials.new('fae_skin')
mat.use_nodes = True
bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
tex.image = bpy.data.images.load(SKIN)
mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
body.data.materials.clear()
body.data.materials.append(mat)

body.shape_key_add(name='Basis')
key = body.shape_key_add(name='fae_test_head')
head_gi = body.vertex_groups['head'].index
for v in body.data.vertices:
    w = next((g.weight for g in v.groups if g.group == head_gi), 0.0)
    if w > 0.5:
        key.data[v.index].co = v.co + v.normal * 0.010
for f, val in ((1, 0.0), (5, 0.0), (10, 1.0), (20, 1.0)):
    key.value = val
    key.keyframe_insert('value', frame=f)

bpy.context.view_layer.objects.active = rig
for f, on in ((1, False), (5, False), (10, True), (20, True)):
    for bn, (rx, ry, rz) in POSE.items():
        pb = rig.pose.bones.get(bn)
        if pb is None:
            continue
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = tuple(math.radians(a) if on else 0.0 for a in (rx, ry, rz))
        pb.keyframe_insert('rotation_euler', frame=f)

src_rest = evaluated_positions(body, REST_F)
src_pose = evaluated_positions(body, POSE_F)
SRC_PV = any(md.use_deform_preserve_volume for md in body.modifiers if md.type == 'ARMATURE')
for md in body.modifiers:
    if md.type == 'ARMATURE':
        md.use_deform_preserve_volume = False
src_pose_lbs = evaluated_positions(body, POSE_F)
for md in body.modifiers:
    if md.type == 'ARMATURE':
        md.use_deform_preserve_volume = SRC_PV
shaped = np.array([(key.data[i].co - body.data.vertices[i].co).length > 1e-6 for i in range(len(body.data.vertices))])
infl = np.array([len([g for g in v.groups if g.weight > 1e-4]) for v in body.data.vertices])
src_w = weights_of(body)
src_uv, _ = uv_by_vertex(body)
# a source already split at UV seams (a GLB) has several vertices at one position: any of their UVs is correct there
_groups = {}
for i, p in enumerate(np.round(src_rest * 1e5).astype(np.int64)):
    _groups.setdefault(tuple(p), []).append(i)
for g in _groups.values():
    if len(g) > 1:
        merged = [u for i in g for u in src_uv.get(i, [])]
        for i in g:
            src_uv[i] = merged
src_h = float(src_rest[:, 2].max() - src_rest[:, 2].min())
tree = kdtree.KDTree(len(src_rest))
for i, p in enumerate(src_rest):
    tree.insert(p, i)
tree.balance()
source = {
    'vertices': len(body.data.vertices),
    'faces': len(body.data.polygons),
    'bones': len(rig.data.bones),
    'vertexGroups': len(body.vertex_groups),
    'shapeKeys': len(body.data.shape_keys.key_blocks) - 1,
    'materials': 1,
    'heightM': round(src_h, 4),
    'poseMoveMaxMm': round(float(np.linalg.norm(src_pose - src_rest, axis=1).max() * 1000), 1),
    'shapedVertices': int(shaped.sum()),
    'verticesOver4Influences': int((infl > 4).sum()),
    'maxInfluences': int(infl.max()),
}
with open(os.path.join(OUT, f'source-{VERSION}.json'), 'w') as fh:
    json.dump({'rest': np.round(src_rest, 5).tolist(), 'pose': np.round(src_pose, 5).tolist(), 'poseLinear': np.round(src_pose_lbs, 5).tolist(), 'restFrame': REST_F, 'poseFrame': POSE_F, 'fps': 24, 'preserveVolume': SRC_PV}, fh)

# exporters that bake the evaluated mesh (OBJ) take the current frame: leave the file at the rest frame
scene.frame_set(1)
src_file = os.path.join(OUT, f'source-{VERSION}.blend')
bpy.ops.wm.save_as_mainfile(filepath=src_file, copy=True)


src_renders = None
if RENDER:
    bpy.ops.wm.open_mainfile(filepath=src_file)
    src_renders = render_masks('source')
    source['render'] = {e: {'coverage': round(float(r['mask'].mean()), 4), 'seconds': r.get('seconds')} if 'mask' in r else {'error': r.get('error')} for e, r in src_renders.items()}

results = {}
for fmt in FORMATS:
    r = {'format': fmt}
    path = os.path.join(OUT, f'body-{VERSION}.{fmt}')
    try:
        bpy.ops.wm.open_mainfile(filepath=src_file)
        t = time.time()
        export(fmt, path)
        r['exportS'] = round(time.time() - t, 2)
        r['fileBytes'] = os.path.getsize(path)
        bpy.ops.wm.read_homefile(use_empty=True)
        t = time.time()
        do_import(fmt, path)
        r['importS'] = round(time.time() - t, 2)
        sc = bpy.context.scene
        ob = main_mesh()
        if ob is None:
            raise RuntimeError('no mesh imported')
        arm = next((o for o in sc.objects if o.type == 'ARMATURE'), None)
        r['vertices'] = len(ob.data.vertices)
        r['faces'] = len(ob.data.polygons)
        r['bones'] = len(arm.data.bones) if arm else 0
        r['vertexGroups'] = len(ob.vertex_groups)
        r['shapeKeys'] = (len(ob.data.shape_keys.key_blocks) - 1) if ob.data.shape_keys else 0
        r['modifiers'] = [m.type for m in ob.modifiers]
        r['meshObjects'] = sorted(o.name for o in sc.objects if o.type == 'MESH')
        r['actions'] = len(bpy.data.actions)
        r['frameRange'] = [sc.frame_start, sc.frame_end]
        r['materials'] = len([m for m in ob.data.materials if m])
        r['textureLoaded'] = image_ok(ob)
        # the importer may leave the scene at another frame rate or range; evaluate at the source's frames
        imp_rest = evaluated_positions(ob, REST_F)
        r['heightM'] = round(float(imp_rest[:, 2].max() - imp_rest[:, 2].min()), 4)
        m = np.empty(len(imp_rest), dtype=np.int64)
        d = np.empty(len(imp_rest))
        for i, p in enumerate(imp_rest):
            _, j, dist = tree.find(p)
            m[i], d[i] = j, dist
        r['restErrorMm'] = stats(d * 1000)
        r['unmappedSourceVertices'] = int(len(src_rest) - len(set(m.tolist())))
        imp_pose = evaluated_positions(ob, POSE_F)
        moved = float(np.linalg.norm(imp_pose - imp_rest, axis=1).max() * 1000)
        r['poseMoveMaxMm'] = round(moved, 1)
        perr = np.linalg.norm(imp_pose - src_pose[m], axis=1) * 1000
        if moved < 1:
            # nothing in the file moves (no rig, no cache): a static mesh; there is no pose to compare
            r['static'] = True
            perr = np.zeros(0)
        r['posedErrorMm'] = stats(perr)
        sh = shaped[m]
        if len(perr):
            r['posedErrorMmShapeKeyRegion'] = stats(perr[sh]) if sh.any() else None
            r['posedErrorMmElsewhere'] = stats(perr[~sh])
            r['posedErrorMmOver4Influences'] = stats(perr[infl[m] > 4]) if (infl[m] > 4).any() else None
        if ob.data.shape_keys:
            bpy.context.scene.frame_set(POSE_F)
            r['shapeKeyValueAtPose'] = round(ob.data.shape_keys.key_blocks[-1].value, 3)
        # the source deforms with preserve volume (dual quaternions), which no exchange format carries; measure again
        # with the importer's modifier set the same way and the shape key at its posed value, to separate what the
        # format lost from what the file kept
        arms = [md for md in ob.modifiers if md.type == 'ARMATURE']
        if arms and r['poseMoveMaxMm'] > 1:
            r['importedPreserveVolume'] = any(md.use_deform_preserve_volume for md in arms)
            r['sourcePreserveVolume'] = SRC_PV
            bpy.context.scene.frame_set(POSE_F)
            for md in arms:
                md.use_deform_preserve_volume = SRC_PV
            if ob.data.shape_keys:
                ob.data.shape_keys.key_blocks[-1].value = 1.0
            matched = np.linalg.norm(evaluated_positions(ob) - src_pose[m], axis=1) * 1000
            r['posedErrorMmMatchedSettings'] = stats(matched)
        if ob.vertex_groups:
            iw = weights_of(ob)
            diffs = []
            for i, w in enumerate(iw):
                sw = src_w[m[i]]
                diffs.append(max([abs(w.get(k, 0) - sw.get(k, 0)) for k in set(w) | set(sw)] or [0]))
            r['weightDiff'] = stats(diffs)
        iuv, corners = uv_by_vertex(ob)
        if corners:
            errs = [min(math.dist(u, su) for su in src_uv.get(int(m[vi]), [(9, 9)])) for vi, u in corners]
            r['uvError'] = stats(errs)
        else:
            r['uvError'] = None
        if src_renders is not None:
            for md in ob.modifiers:
                if md.type == 'ARMATURE':
                    md.use_deform_preserve_volume = SRC_PV
            r['render'] = compare_renders(src_renders, render_masks(fmt))
        r['ok'] = True
    except Exception as e:  # recorded, not hidden
        r['ok'] = False
        r['error'] = f'{type(e).__name__}: {e}'
    results[fmt] = r
    print('FAE_EXCHANGE', VERSION, json.dumps(r))

with open(os.path.join(OUT, f'exchange-{VERSION}.json'), 'w') as fh:
    json.dump({'blender': VERSION, 'source': source, 'results': results, 'pose': POSE, 'restFrame': REST_F, 'poseFrame': POSE_F}, fh, indent=1)
print('FAE_EXCHANGE_DONE', VERSION)
