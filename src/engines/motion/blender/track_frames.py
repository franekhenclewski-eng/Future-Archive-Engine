# Motion track diagnostic frames (Stage III Part IV, global stage 4): renders sampled frames of a motion track in
# Blender's Workbench engine, headless, from a JSON file the motion CLI writes (src/cli/motion.ts `sheet`). Diagnostics
# only: bones are drawn as sticks between head and tail, objects as their collision shapes, surfaces as boxes, contact
# points as dots; nothing here is a character render.
#
#   blender -b --factory-startup --python track_frames.py -- <frames.json> <out dir>
#
# frames.json: { "resolution": int,
#                "frames": [{ "label": str, "camera": {"location": [..], "target": [..], "lens": mm},
#                             "segments": [[hx, hy, hz, tx, ty, tz, radius, group]], "objects": [{"kind": "cylinder" |
#                             "box", "size": [..], "t": [..], "q": [w, x, y, z], "group": "object" | "surface"}], "points": [[x, y, z]] }] }
# Writes <out dir>/frame_000.png … and prints FRAMES_OK <count>.
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector

COLOURS = {
    'body': (0.55, 0.62, 0.72, 1.0),
    'hand': (0.95, 0.55, 0.15, 1.0),
    'foot': (0.35, 0.55, 0.35, 1.0),
    'object': (0.85, 0.15, 0.15, 1.0),
    'surface': (0.78, 0.70, 0.58, 1.0),
    'floor': (0.92, 0.92, 0.92, 1.0),
    'point': (0.1, 0.1, 0.1, 1.0),
}


def args():
    a = sys.argv[sys.argv.index('--') + 1:]
    return a[0], a[1]


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    shading = scene.display.shading
    shading.light = 'STUDIO'
    shading.color_type = 'OBJECT'
    shading.show_shadows = True
    shading.show_cavity = True
    scene.display.shadow_focus = 0.6
    scene.render.film_transparent = False
    world = bpy.data.worlds.new('world')
    world.color = (1.0, 1.0, 1.0)
    scene.world = world
    scene.view_settings.view_transform = 'Standard'
    return scene


def obj_from_bmesh(name, bm, colour):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    ob.color = colour
    bpy.context.scene.collection.objects.link(ob)
    return ob


def add_prism(bm, a, b, r, sides=8):
    a, b = Vector(a), Vector(b)
    d = b - a
    if d.length < 1e-6:
        return
    z = d.normalized()
    x = z.orthogonal().normalized()
    y = z.cross(x)
    ring_a, ring_b = [], []
    for i in range(sides):
        t = 2 * math.pi * i / sides
        off = (x * math.cos(t) + y * math.sin(t)) * r
        ring_a.append(bm.verts.new(a + off))
        ring_b.append(bm.verts.new(b + off))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new((ring_a[i], ring_a[j], ring_b[j], ring_b[i]))
    bm.faces.new(list(reversed(ring_a)))
    bm.faces.new(ring_b)


def add_sphere(bm, c, r):
    m = Matrix.Translation(Vector(c))
    bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=r, matrix=m)


def add_box(bm, centre, size, rot):
    m = Matrix.Translation(Vector(centre)) @ rot.to_matrix().to_4x4() @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def static_scene(data):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40.0)
    obj_from_bmesh('floor', bm, COLOURS['floor'])
    cam_data = bpy.data.cameras.new('cam')
    cam = bpy.data.objects.new('cam', cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    return cam


def frame_objects(fr):
    made = []
    groups = {}
    for seg in fr['segments']:
        groups.setdefault(seg[7], []).append(seg)
    for g, segs in groups.items():
        bm = bmesh.new()
        for s in segs:
            add_prism(bm, s[0:3], s[3:6], s[6])
            add_sphere(bm, s[0:3], s[6] * 1.15)
        made.append(obj_from_bmesh('bones_' + g, bm, COLOURS.get(g, COLOURS['body'])))
    for i, o in enumerate(fr.get('objects', [])):
        bm = bmesh.new()
        q = Quaternion(o['q'])
        if o['kind'] == 'cylinder':
            # cylinder along the object's local axis (default +Y), centred on t
            r, length = o['size'][0], o['size'][1]
            axis = q @ Vector(o.get('axis', (0, 1, 0)))
            c = Vector(o['t'])
            add_prism(bm, c - axis * (length / 2), c + axis * (length / 2), r, sides=20)
        else:
            add_box(bm, o['t'], o['size'], q)
        made.append(obj_from_bmesh('object%d' % i, bm, COLOURS.get(o.get('group', 'object'), COLOURS['object'])))
    if fr.get('points'):
        bm = bmesh.new()
        for p in fr['points']:
            add_sphere(bm, p, 0.006)
        made.append(obj_from_bmesh('points', bm, COLOURS['point']))
    return made


def place_camera(cam, c):
    loc, target = Vector(c['location']), Vector(c['target'])
    cam.location = loc
    cam.rotation_mode = 'QUATERNION'
    cam.rotation_quaternion = (target - loc).to_track_quat('-Z', 'Y')
    cam.data.lens = c.get('lens', 35)
    cam.data.clip_start = 0.01


def label(cam, text):
    curve = bpy.data.curves.new('label', 'FONT')
    curve.body = text
    curve.size = 0.045
    ob = bpy.data.objects.new('label', curve)
    ob.color = (0.0, 0.0, 0.0, 1.0)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = cam
    # top-left of a 35 mm-ish view at 1 m in front of the camera
    w = 36.0 / cam.data.lens / 2
    ob.location = (-w * 0.95, w * 0.85, -1.0)
    return ob


def main():
    src, out = args()
    with open(src) as f:
        data = json.load(f)
    os.makedirs(out, exist_ok=True)
    scene = reset_scene()
    res = int(data.get('resolution', 400))
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    cam = static_scene(data)
    for i, fr in enumerate(data['frames']):
        place_camera(cam, fr['camera'])
        made = frame_objects(fr) + [label(cam, fr.get('label', ''))]
        scene.render.filepath = os.path.join(out, 'frame_%03d.png' % i)
        bpy.ops.render.render(write_still=True)
        for ob in made:
            data_block = ob.data
            bpy.data.objects.remove(ob, do_unlink=True)
            if isinstance(data_block, bpy.types.Mesh):
                bpy.data.meshes.remove(data_block)
            elif isinstance(data_block, bpy.types.Curve):
                bpy.data.curves.remove(data_block)
    print('FRAMES_OK %d' % len(data['frames']))


main()
