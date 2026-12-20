"""
Cycles side of grasp visualization (internal Stage 2 Part IV, global stage 3;
docs/character-system/GRASP_VISUALIZATION.md).

    blender -b --factory-startup --python grasp_views.py -- <scenes.json> <out_dir>

scenes.json: {"light": {...}, "samples": n, "scenes": [{"name": ..., "prims": [...], "views": [...]}]} with primitives
and cameras already in Blender coordinates (src/pipeline/grasp-render.ts). Each scene is built from primitives (oriented
box, cylinder, sphere), lit like appearance_views.py (one sun of strength = irradiance, a uniform world) and rendered
per view to <out_dir>/<scene>/<view>.png. The Three.js side (grasp-view.ts) draws the same primitives.
"""
import bpy, sys, os, json, time
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
SPEC, OUT = argv[0], argv[1]
spec = json.load(open(SPEC))


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(h):
    n = int(h[1:], 16)
    return tuple(srgb_to_linear(((n >> s) & 255) / 255) for s in (16, 8, 0))


MATS = {}


def material(colour, opacity):
    key = (colour, opacity)
    if key in MATS:
        return MATS[key]
    m = bpy.data.materials.new(f'fae_{colour}_{opacity}')
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*hex_linear(colour), 1)
    b.inputs['Roughness'].default_value = 0.6
    b.inputs['Metallic'].default_value = 0
    if opacity < 1:
        b.inputs['Alpha'].default_value = opacity
    MATS[key] = m
    return m


def add_prim(p):
    k = p['kind']
    if k == 'sphere':
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=p['radius'], location=p['centre'])
    elif k == 'cyl':
        a, b = Vector(p['a']), Vector(p['b'])
        d = b - a
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=p['radius'], depth=d.length, location=(a + b) / 2)
        o = bpy.context.active_object
        o.rotation_mode = 'QUATERNION'
        o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d.normalized())
    else:
        bpy.ops.mesh.primitive_cube_add(size=2, location=p['centre'])
        o = bpy.context.active_object
        u, v, w = (Vector(x) for x in p['axes'])
        o.matrix_world = Matrix.LocRotScale(Vector(p['centre']), Matrix((u, v, w)).transposed().to_quaternion(), Vector(p['half']))
    o = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    o.data.materials.append(material(p['colour'], p['opacity']))
    if p['opacity'] < 1:
        o.visible_shadow = False
    return o


def clear():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = spec.get('samples', 64)
scene.cycles.use_denoising = True
scene.cycles.seed = 0
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.view_transform = 'Standard'
scene.view_settings.look = 'None'
light = spec['light']
timing = {}
for sc in spec['scenes']:
    clear()
    world = bpy.data.worlds.new('fae_uniform')
    world.use_nodes = True
    bgn = world.node_tree.nodes['Background']
    bgn.inputs['Color'].default_value = (*light['world'], 1)
    bgn.inputs['Strength'].default_value = 1
    scene.world = world
    sun_d = bpy.data.lights.new('fae_sun', 'SUN')
    sun_d.energy = light['irradiance']
    sun_d.angle = 0.0
    sun = bpy.data.objects.new('fae_sun', sun_d)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (-Vector(light['sun'])).to_track_quat('-Z', 'Y').to_euler()
    for p in sc['prims']:
        add_prim(p)
    cam_d = bpy.data.cameras.new('fae_cam')
    cam_d.type = 'ORTHO'
    cam = bpy.data.objects.new('fae_cam', cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam
    os.makedirs(os.path.join(OUT, sc['name']), exist_ok=True)
    t = time.time()
    for v in sc['views']:
        scene.render.resolution_x, scene.render.resolution_y = v['width'], v['height']
        scene.render.resolution_percentage = 100
        cam_d.ortho_scale = v['orthoScale']
        cam_d.clip_start, cam_d.clip_end = 0.001, 50
        cam.location = v['eye']
        cam.rotation_euler = (Vector(v['target']) - Vector(v['eye'])).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(OUT, sc['name'], f"{v['name']}.png")
        bpy.ops.render.render(write_still=True)
    timing[sc['name']] = round(time.time() - t, 2)
json.dump({'blender': bpy.app.version_string, 'samples': scene.cycles.samples, 'seconds': timing}, open(os.path.join(OUT, 'cycles.json'), 'w'), indent=1)
print('FAE_GRASP_VIEWS_OK')
