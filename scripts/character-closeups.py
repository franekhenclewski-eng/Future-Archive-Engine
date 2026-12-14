# Clay close-ups of the left hand (back of the hand, from outside) and the left foot (side and sole) of a generated
# body GLB, at a fixed orthographic scale so that bodies compare at true size (docs/character-system/HANDS_AND_FEET.md).
# Usage: blender -b --factory-startup -P scripts/character-closeups.py -- output/_characters/…/body.glb <out-dir>
import sys, os, bpy
from mathutils import Vector
glb, out = sys.argv[sys.argv.index('--') + 1:]
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
sc = bpy.context.scene
arm = next(o for o in sc.objects if o.type == 'ARMATURE')
meshes = [o for o in sc.objects if o.type == 'MESH']
mat = bpy.data.materials.new('clay'); mat.use_nodes = True
bsdf = mat.node_tree.nodes['Principled BSDF']; bsdf.inputs['Base Color'].default_value = (0.62, 0.6, 0.57, 1); bsdf.inputs['Roughness'].default_value = 0.6
for o in meshes:
    o.data.materials.clear(); o.data.materials.append(mat)
sc.render.engine = 'CYCLES'; sc.cycles.samples = 24; sc.cycles.device = 'CPU'
sc.view_settings.view_transform = 'AgX'
sc.render.resolution_x = sc.render.resolution_y = 400
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; w.node_tree.nodes['Background'].inputs[0].default_value = (0.18, 0.18, 0.2, 1)
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sun.data.energy = 3.0; sun.rotation_euler = (0.9, 0.2, -0.6); sc.collection.objects.link(sun)
fill = bpy.data.objects.new('fill', bpy.data.lights.new('fill', 'SUN')); fill.data.energy = 2.0; fill.rotation_euler = (3.0, 0.3, 0.4); sc.collection.objects.link(fill)
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.type = 'ORTHO'; sc.collection.objects.link(cam); sc.camera = cam
bpy.context.view_layer.update()
def region(pred):
    pts = []
    for o in meshes:
        names = {g.index: g.name for g in o.vertex_groups}
        for v in o.data.vertices:
            if any(w.weight > 0.5 and pred(names.get(w.group, '')) for w in v.groups):
                pts.append(o.matrix_world @ v.co)
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return (lo + hi) / 2, hi - lo
def shot(name, target, direction, scale):
    cam.data.ortho_scale = scale
    cam.location = target + direction.normalized() * 2.0
    cam.rotation_euler = (-direction).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(out, name + '.png'); bpy.ops.render.render(write_still=True)
is_hand = lambda n: n.endswith('.L') and (n.startswith('finger') or n.startswith('metacarpal') or n == 'wrist.L')
is_foot = lambda n: n.endswith('.L') and (n.startswith('toe') or n == 'foot.L')
hc, hs = region(is_hand)
fc, fs = region(is_foot)
shot('hand', hc, Vector((1, 0, 0)), 0.32)
shot('foot_side', fc, Vector((1, 0, 0)), 0.36)
shot('foot_sole', fc, Vector((0, 0, -1)), 0.36)
print('HF_OK', tuple(round(x, 4) for x in hs), tuple(round(x, 4) for x in fs))
