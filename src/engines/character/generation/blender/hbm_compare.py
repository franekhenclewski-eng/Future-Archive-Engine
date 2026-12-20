"""
Technology audit (internal Stage 2 Part V, F1; global stage 3): Blender Human Base Meshes against the FAE generator,
head and hand.

    blender -b --factory-startup --python hbm_compare.py -- <human_base_meshes_bundle.blend> <fae dressed.blend> <out_dir>

Read-only on both files. Reports, for every mesh asset of the bundle, its licence and author as stored in the asset
metadata, its size (vertices, faces, share of quads), UV layers, shape keys, armature, and renders the bundle's
realistic head and hand next to the FAE head and hand: grey clay under one soft key light, then wireframe over clay, at
the same framing (each part framed by its own bounding box). It compares geometry and topology only: neither side gets
its skin material, so what differs is the shape and the mesh, not the shading.

Writes <out>/hbm.json and <out>/<part>_<side>_<mode>.png.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
BUNDLE, FAE, OUT = (os.path.abspath(a) for a in argv[:3])
os.makedirs(OUT, exist_ok=True)


def mesh_info(o):
    me = o.data
    quads = sum(1 for p in me.polygons if len(p.vertices) == 4)
    ad = o.asset_data
    return {
        'object': o.name,
        'vertices': len(me.vertices),
        'faces': len(me.polygons),
        'quadShare': round(quads / max(1, len(me.polygons)), 3),
        'uvLayers': [u.name for u in me.uv_layers],
        'shapeKeys': len(me.shape_keys.key_blocks) if me.shape_keys else 0,
        'armature': any(m.type == 'ARMATURE' for m in o.modifiers),
        'asset': {'license': ad.license, 'copyright': ad.copyright, 'author': ad.author, 'description': ad.description} if ad else None,
    }


# 1. the bundle: every object, with its asset metadata (and the collections/node groups marked as assets)
bpy.ops.wm.open_mainfile(filepath=BUNDLE)
bundle = {'file': os.path.basename(BUNDLE), 'blender': bpy.app.version_string, 'meshes': [], 'assets': []}
for idb in list(bpy.data.objects) + list(bpy.data.collections):
    if getattr(idb, 'asset_data', None):
        ad = idb.asset_data
        bundle['assets'].append({'name': idb.name, 'type': type(idb).__name__, 'license': ad.license, 'copyright': ad.copyright, 'author': ad.author})
for o in bpy.data.objects:
    if o.type == 'MESH':
        bundle['meshes'].append(mesh_info(o))


def pick(words):
    c = [o for o in bpy.data.objects if o.type == 'MESH' and all(w in o.name.lower() for w in words)]
    return sorted(c, key=lambda o: -len(o.data.vertices))[0].name if c else None


hbm_parts = {'head': pick(['realistic', 'head']) or pick(['head']), 'hand': pick(['realistic', 'hand']) or pick(['hand'])}
bundle['compared'] = hbm_parts


def evaluated(o):
    dg = bpy.context.evaluated_depsgraph_get()
    e = o.evaluated_get(dg)
    m = e.to_mesh()
    V = [o.matrix_world @ v.co for v in m.vertices]
    F = [list(p.vertices) for p in m.polygons]
    e.to_mesh_clear()
    return V, F


def grab_hbm():
    out = {}
    for part, name in hbm_parts.items():
        if name:
            out[part] = evaluated(bpy.data.objects[name])
    return out


H = grab_hbm()

# 2. FAE: the dressed character's skin, head and left hand cut out by their bone weights (stand pose), with the
# eyes, brows and lashes for the head
bpy.ops.wm.open_mainfile(filepath=FAE)
body = bpy.data.objects['GenBody']
for m in body.modifiers:
    if m.type == 'MASK':
        m.show_viewport = m.show_render = False
bpy.context.view_layer.update()
names = {g.index: g.name for g in body.vertex_groups}
import re  # noqa: E402

HAND = re.compile(r'^(wrist|metacarpal\d|finger\d-\d)\.L$')
V, F = evaluated(body)
w = []
for v in body.data.vertices:
    d = {names[g.group]: g.weight for g in v.groups}
    w.append(d)


def cut(rx, thr=0.5):
    keep = {i for i, d in enumerate(w) if sum(x for n, x in d.items() if rx.match(n)) > thr}
    faces = [f for f in F if all(i in keep for i in f)]
    used = sorted({i for f in faces for i in f})
    idx = {i: k for k, i in enumerate(used)}
    return [V[i] for i in used], [[idx[i] for i in f] for f in faces]


def cut_head():
    # everything above the bottom of the neck02 bone, within the head's width: the bone-name cut left holes where
    # face bones the pattern does not name (brows) carry the weight
    rig = bpy.data.objects['GenBodyRig']
    nb = rig.pose.bones['neck02']
    z0 = (rig.matrix_world @ nb.head).z
    keep = {i for i, v in enumerate(V) if v.z >= z0 and abs(v.x) < 0.13}
    faces = [f for f in F if all(i in keep for i in f)]
    used = sorted({i for f in faces for i in f})
    idx = {i: k for k, i in enumerate(used)}
    return [V[i] for i in used], [[idx[i] for i in f] for f in faces]


fae_parts = {'head': cut_head(), 'hand': cut(HAND)}
quads = lambda Fs: round(sum(1 for f in Fs if len(f) == 4) / max(1, len(Fs)), 3)
fae_info = {p: {'vertices': len(v), 'faces': len(f), 'quadShare': quads(f)} for p, (v, f) in fae_parts.items()}
hbm_info = {p: {'vertices': len(v), 'faces': len(f), 'quadShare': quads(f)} for p, (v, f) in H.items()}

# 3. renders: an empty scene with the two parts, clay and wire
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 32
scene.cycles.use_denoising = True
scene.view_settings.view_transform = 'AgX'
scene.render.resolution_x, scene.render.resolution_y = 480, 600
world = bpy.data.worlds.new('w')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.2, 0.2, 0.21, 1)
world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.35
scene.world = world


def material(kind):
    m = bpy.data.materials.new(kind)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Roughness'].default_value = 0.55
    b.inputs['Base Color'].default_value = (0.62, 0.6, 0.57, 1)
    if kind == 'wire':
        wire = nt.nodes.new('ShaderNodeWireframe')
        wire.use_pixel_size = True
        wire.inputs['Size'].default_value = 1.0
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.inputs['A'].default_value = (0.62, 0.6, 0.57, 1)
        mix.inputs['B'].default_value = (0.02, 0.05, 0.12, 1)
        nt.links.new(wire.outputs['Fac'], mix.inputs['Factor'])
        nt.links.new(mix.outputs['Result'], b.inputs['Base Color'])
    return m


mats = {'clay': material('clay'), 'wire': material('wire')}
cd = bpy.data.cameras.new('cam')
cam = bpy.data.objects.new('cam', cd)
scene.collection.objects.link(cam)
scene.camera = cam
ld = bpy.data.lights.new('key', 'AREA')
ld.size = 0.6
key = bpy.data.objects.new('key', ld)
scene.collection.objects.link(key)
fill = bpy.data.objects.new('fill', bpy.data.lights.new('fill', 'AREA'))
fill.data.size = 1.2
scene.collection.objects.link(fill)
VIEW = {'head': (25, 5), 'hand': (60, 25)}

renders = []
for part in ('head', 'hand'):
    for side, src in (('hbm', H.get(part)), ('fae', fae_parts.get(part))):
        if not src or not src[0]:
            continue
        Vs, Fs = src
        me = bpy.data.meshes.new(f'{side}_{part}')
        lo = Vector(map(min, *Vs))
        hi = Vector(map(max, *Vs))
        c = (lo + hi) / 2
        me.from_pydata([tuple(v - c) for v in Vs], [], Fs)
        me.validate()
        for p in me.polygons:
            p.use_smooth = True
        ob = bpy.data.objects.new(me.name, me)
        scene.collection.objects.link(ob)
        size = max((hi - lo).length, 0.01)
        az, el = VIEW[part]
        # the bundle faces -Y like MakeHuman; a hand is framed from the back of the hand side
        a, e = math.radians(az), math.radians(el)
        cd.lens = 85
        cd.sensor_fit = 'VERTICAL'
        cd.sensor_height = 24
        cd.clip_start = 0.001
        dist = size * 0.95 / 2 / math.tan(math.atan(12 / 85))
        cam.location = Vector((math.sin(a) * math.cos(e) * dist, -math.cos(a) * math.cos(e) * dist, math.sin(e) * dist))
        cam.rotation_euler = (-cam.location).to_track_quat('-Z', 'Y').to_euler()
        key.location = Vector((-1.2, -1.6, 1.2)) * size * 2.5
        key.rotation_euler = (-key.location).to_track_quat('-Z', 'Y').to_euler()
        ld.energy = 60 * size * size * 25
        fill.location = Vector((1.6, -1.0, 0.2)) * size * 2.5
        fill.rotation_euler = (-fill.location).to_track_quat('-Z', 'Y').to_euler()
        fill.data.energy = 15 * size * size * 25
        for mode, m in mats.items():
            me.materials.clear()
            me.materials.append(m)
            scene.render.filepath = os.path.join(OUT, f'{part}_{side}_{mode}.png')
            bpy.ops.render.render(write_still=True)
            renders.append(os.path.basename(scene.render.filepath))
        bpy.data.objects.remove(ob)

json.dump({'schema': '0.1.0', 'bundle': bundle, 'fae': {'file': FAE, 'parts': fae_info}, 'hbm': hbm_info, 'renders': renders}, open(os.path.join(OUT, 'hbm.json'), 'w'), indent=1)
print('FAE_HBM_OK', flush=True)
