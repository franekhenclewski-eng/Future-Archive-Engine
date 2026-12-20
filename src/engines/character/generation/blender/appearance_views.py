"""
Cycles side of the appearance comparison (internal Stage 2 Part IV, global stage 3;
docs/character-system/THREEJS_APPEARANCE.md).

    blender -b --factory-startup --python appearance_views.py -- <dressed.blend> <views.json> <out_dir>

Opens a dressed character the appearance stage saved (FAE's own file), and renders the views of views.json under its
light: one sun (strength = irradiance, W/m^2) and a uniform world (radiance), view transform Standard, transparent
film. The Three.js side (appearance-view.ts) draws the same views from dressed.glb with the same light. Nothing in the
.blend is changed (it is not saved).
"""
import bpy, sys, os, json, time
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
BLEND, VIEWS, OUT = argv[0], argv[1], argv[2]
spec = json.load(open(VIEWS))
os.makedirs(OUT, exist_ok=True)
bpy.ops.wm.open_mainfile(filepath=BLEND)
scene = bpy.context.scene
for o in list(scene.objects):
    if o.type in ('LIGHT', 'CAMERA'):
        bpy.data.objects.remove(o)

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
scene.view_settings.exposure = 0
scene.view_settings.gamma = 1

light = spec['light']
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
# a sun shines along its local -Z: aim -Z away from the light direction
sun.rotation_euler = (-Vector(light['sun'])).to_track_quat('-Z', 'Y').to_euler()

cam_d = bpy.data.cameras.new('fae_cam')
cam_d.type = 'ORTHO'
cam = bpy.data.objects.new('fae_cam', cam_d)
scene.collection.objects.link(cam)
scene.camera = cam

timing = {}
for v in spec['views']:
    scene.render.resolution_x, scene.render.resolution_y = v['width'], v['height']
    scene.render.resolution_percentage = 100
    cam_d.ortho_scale = v['orthoScale']
    cam_d.clip_start, cam_d.clip_end = 0.01, 50
    cam.location = v['eye']
    cam.rotation_euler = (Vector(v['target']) - Vector(v['eye'])).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(OUT, f"{v['name']}.png")
    t = time.time()
    bpy.ops.render.render(write_still=True)
    timing[v['name']] = round(time.time() - t, 2)
json.dump({'blender': bpy.app.version_string, 'samples': scene.cycles.samples, 'seconds': timing}, open(os.path.join(OUT, 'cycles.json'), 'w'), indent=1)
print('FAE_VIEWS_OK')
