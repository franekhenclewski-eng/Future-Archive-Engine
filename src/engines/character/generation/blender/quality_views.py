"""
Human visual-quality views (internal Stage 2 Part V, global stage 3;
docs/character-system/STAGE2_VISUAL_QUALITY_REPORT.md).

    blender -b --factory-startup --python quality_views.py -- <dressed.blend> <plan.json> <out_dir>

Opens a dressed character (appearance_gen's dressed.blend; nothing is saved), puts it in a pose, and renders every
camera distance of plan.json under every lighting setup of plan.json in Cycles. For each camera it also renders an ID
mask (Workbench, flat object colours, no anti-aliasing), so the TypeScript side can measure each picture per class:
skin, eyes, hair, garment, equipment, other. The cameras are placed from the character's own geometry: bounding
box, bones, the hand's vertices, the first equipment part.

plan.json (src/engines/character/system/visual-quality.ts → qualityPlan):
  { pose, samples, width, height, distances: [{id, target, size, lens, azimuth, elevation}],
    lights: [{id, world: [r,g,b], worldStrength, sky?: {sunElevation, sunRotation, strength},
              lamps: [{azimuth, elevation, power, size}]}],
    classes: {name: [r,g,b]} }

Writes <out>/<light>__<distance>.png, <out>/id__<distance>.png and <out>/views.json. Exit 1 on failure
(prefix FAE_QV_ERROR).
"""
import json
import math
import os
import sys
import time
import traceback

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.abspath(os.path.join(HERE, '..', '..', '..', 'cycles', 'blender')))
QUALITY_VIEWS_VERSION = '0.1.0'


def log(*a):
    print('FAE_QV', *a, flush=True)


def evaluated_points(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    pts = []
    for o in objs:
        e = o.evaluated_get(dg)
        m = e.to_mesh()
        pts += [o.matrix_world @ v.co for v in m.vertices]
        e.to_mesh_clear()
    return pts


def box(pts):
    lo = Vector(map(min, *pts))
    hi = Vector(map(max, *pts))
    return lo, hi


def weighted_points(o, pattern, min_w=0.5):
    """Posed positions of the vertices of `o` weighted to bones matching `pattern` (a regex)."""
    import re

    pat = re.compile(pattern)
    idx = {g.index for g in o.vertex_groups if pat.match(g.name)}
    # the clothes mask removes covered skin from the evaluated mesh: switch it off so indices match
    masks = [m for m in o.modifiers if m.type == 'MASK' and m.show_viewport]
    for m in masks:
        m.show_viewport = False
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    e = o.evaluated_get(dg)
    me = e.to_mesh()
    pts = [o.matrix_world @ me.vertices[v.index].co for v in o.data.vertices if sum(g.weight for g in v.groups if g.group in idx) > min_w]
    e.to_mesh_clear()
    for m in masks:
        m.show_viewport = True
    bpy.context.view_layer.update()
    return pts


def classify(o, items):
    """The ID class of an object: GenBody skin, Gen_eyes eyes, brows/lashes and hair items hair, App_ garments,
    Eq_ equipment, the rest other (teeth, tongue)."""
    n = o.name
    if n == 'GenBody':
        return 'skin'
    if n == 'Gen_eyes':
        return 'eyes'
    if n in ('Gen_eyebrows', 'Gen_eyelashes'):
        return 'hair'
    if n.startswith('App_'):
        return 'hair' if items.get(n[4:], {}).get('kind') == 'hair' else 'garment'
    if n.startswith('Eq_'):
        return 'equipment'
    return 'other'


def set_world(scene, L):
    w = bpy.data.worlds.get('fae_qv_world') or bpy.data.worlds.new('fae_qv_world')
    w.use_nodes = True
    nt = w.node_tree
    for nd in list(nt.nodes):
        if nd.type not in ('OUTPUT_WORLD',):
            nt.nodes.remove(nd)
    out = next(nd for nd in nt.nodes if nd.type == 'OUTPUT_WORLD')
    bgn = nt.nodes.new('ShaderNodeBackground')
    nt.links.new(bgn.outputs['Background'], out.inputs['Surface'])
    if L.get('sky'):
        # Blender's procedural sky (no image asset): an environment light with a sun disc
        sky = nt.nodes.new('ShaderNodeTexSky')
        sky.sun_elevation = math.radians(L['sky']['sunElevation'])
        sky.sun_rotation = math.radians(L['sky']['sunRotation'])
        nt.links.new(sky.outputs['Color'], bgn.inputs['Color'])
        bgn.inputs['Strength'].default_value = L['sky']['strength']
    else:
        bgn.inputs['Color'].default_value = (*L['world'], 1)
        bgn.inputs['Strength'].default_value = L['worldStrength']
    scene.world = w


def set_lights(scene, L, centre, H):
    for o in list(scene.objects):
        if o.type == 'LIGHT':
            bpy.data.objects.remove(o)
    set_world(scene, L)
    for i, lp in enumerate(L['lamps']):
        a, e = math.radians(lp['azimuth']), math.radians(lp['elevation'])
        d = 2.2 * H
        # the character faces −Y: azimuth 0 is the front, positive towards the character's left (+X)
        loc = centre + Vector((math.sin(a) * math.cos(e) * d, -math.cos(a) * math.cos(e) * d, math.sin(e) * d))
        ld = bpy.data.lights.new(f"fae_qv_{L['id']}_{i}", 'AREA')
        ld.energy = lp['power'] * H * H
        ld.size = lp['size'] * H
        lo = bpy.data.objects.new(ld.name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (centre - loc).to_track_quat('-Z', 'Y').to_euler()


def place_camera(cam, cd, target, azimuth, elevation, size, lens):
    cd.lens = lens
    cd.sensor_fit = 'VERTICAL'
    cd.sensor_height = 24
    cd.clip_start = 0.01
    dist = size / 2 / math.tan(math.atan(12 / lens)) * 1.08
    a, e = math.radians(azimuth), math.radians(elevation)
    loc = target + Vector((math.sin(a) * math.cos(e) * dist, -math.cos(a) * math.cos(e) * dist, math.sin(e) * dist))
    cam.location = loc
    cam.rotation_euler = (target - loc).to_track_quat('-Z', 'Y').to_euler()


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    blend, plan_file, out = os.path.abspath(argv[0]), os.path.abspath(argv[1]), os.path.abspath(argv[2])
    plan = json.load(open(plan_file))
    os.makedirs(out, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=blend)
    import body_gen as bg  # noqa: E402
    import identity_asset as ia  # noqa: E402

    bg.ia = ia
    scene = bpy.context.scene
    for o in list(scene.objects):
        if o.type in ('CAMERA', 'LIGHT'):
            bpy.data.objects.remove(o)
    report = json.load(open(os.path.join(os.path.dirname(blend), 'appearance.json')))
    items = report.get('items', {})
    rig = bpy.data.objects['GenBodyRig']
    body = bpy.data.objects['GenBody']
    meshes = [o for o in scene.objects if o.type == 'MESH']

    ia.pose.reset(rig)
    poses = {'bind': lambda r: None, 'stand': bg.pose_stand, 'present': bg.reference_pose}
    poses[plan['pose']](rig)
    bpy.context.view_layer.update()
    lo, hi = box(evaluated_points(meshes))
    H = hi.z - lo.z
    centre = Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z + H / 2))

    def bone(name, at=0.5):
        b = rig.pose.bones[name]
        return rig.matrix_world @ (b.head + (b.tail - b.head) * at)

    # the head close-up is framed on the skin weighted to the head and jaw, so chin and mouth are in frame
    # (Part V: centring on the head bone cut the frame at the mouth)
    head_pts = weighted_points(body, r'^(head|jaw)$')
    if head_pts:
        klo, khi = box(head_pts)
        head, head_size = (klo + khi) / 2, (khi.z - klo.z) * 1.35
    else:
        head, head_size = bone('head', 0.6), None
    hand_pts = weighted_points(body, r'^(wrist|metacarpal\d|finger\d-\d)\.L$')
    hlo, hhi = box(hand_pts)
    hand, hand_size = (hlo + hhi) / 2, max((hhi - hlo).length, 0.05)
    eq = sorted((o for o in scene.objects if o.type == 'MESH' and o.name.startswith('Eq_') and not o.name.startswith('Eq_helmet')), key=lambda o: o.name)
    eq = [o for o in eq if 'radio' in o.name] or eq
    if eq:
        elo, ehi = box(evaluated_points([eq[0]]))
        equip, equip_size, equip_name = (elo + ehi) / 2, max((ehi - elo).length * 2.2, 0.18), eq[0].name[3:]
    else:
        # nothing worn: the left belt line, where a radio would sit
        equip, equip_size, equip_name = bone('pelvis.L', 0.6), 0.25, None
    # clothing detail: where the sleeve meets the torso on the left (a seam, a fold and a hem in one frame)
    shoulder = bone('upperarm01.L', 0.9)
    targets = {
        'body': centre,
        'chest': bone('spine02', 0.3),
        'upper': (bone('spine01', 0.9) + bone('head', 0.6)) / 2,
        'head': head,
        'hand': hand,
        'garment': shoulder,
        'equipment': equip,
    }
    sizes = {'body': 1.1 * H, 'hand': 1.25 * hand_size, 'equipment': equip_size}
    if head_size:
        sizes['head'] = head_size

    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = plan['width'], plan['height'], 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    cd = bpy.data.cameras.new('fae_qv_cam')
    cam = bpy.data.objects.new('fae_qv_cam', cd)
    scene.collection.objects.link(cam)
    scene.camera = cam

    # floor (shadow catcher look: a mid grey plane under the feet)
    bpy.ops.mesh.primitive_plane_add(size=12, location=(centre.x, centre.y, lo.z))
    fl = bpy.context.active_object
    fl.name = 'fae_qv_floor'
    fm = bpy.data.materials.new('fae_qv_floor')
    fm.use_nodes = True
    fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.18, 0.18, 0.18, 1)
    fm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
    fl.data.materials.append(fm)

    framing = {}
    for d in plan['distances']:
        size = sizes.get(d['target'], d['size'] * H)
        framing[d['id']] = (targets[d['target']], d['azimuth'], d['elevation'], size, d['lens'])

    # 1. ID masks: Workbench, flat colour per class, no anti-aliasing, floor hidden
    scene.render.engine = 'BLENDER_WORKBENCH'
    sh = scene.display.shading
    sh.light = 'FLAT'
    sh.color_type = 'OBJECT'
    sh.show_shadows = sh.show_cavity = sh.show_object_outline = False
    scene.display.render_aa = 'OFF'
    scene.view_settings.view_transform = 'Standard'
    sh.background_type = 'VIEWPORT'
    sh.background_color = (0, 0, 0)
    fl.hide_render = True
    classes = {}
    for o in meshes:
        c = classify(o, items)
        classes.setdefault(c, []).append(o.name)
        o.color = (*plan['classes'][c], 1)
    scene.world = None
    for did, (target, az, el, size, lens) in framing.items():
        place_camera(cam, cd, target, az, el, size, lens)
        scene.render.filepath = os.path.join(out, f'id__{did}.png')
        bpy.ops.render.render(write_still=True)
    fl.hide_render = False

    # 2. Cycles: every lighting setup × every distance
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = plan['samples']
    scene.cycles.use_denoising = True
    scene.cycles.seed = 0
    scene.view_settings.view_transform = 'AgX'
    timing = {}
    for L in plan['lights']:
        set_lights(scene, L, centre, H)
        for did, (target, az, el, size, lens) in framing.items():
            place_camera(cam, cd, target, az, el, size, lens)
            name = f"{L['id']}__{did}"
            scene.render.filepath = os.path.join(out, f'{name}.png')
            t = time.time()
            bpy.ops.render.render(write_still=True)
            timing[name] = round(time.time() - t, 2)
            log('shot', name, timing[name])
    json.dump({'schema': '0.1.0', 'version': QUALITY_VIEWS_VERSION, 'blender': bpy.app.version_string, 'blend': blend, 'pose': plan['pose'], 'stature': round(H, 4),
               'equipment': equip_name, 'classes': classes, 'framing': {k: {'target': [round(x, 4) for x in v[0]], 'azimuth': v[1], 'elevation': v[2], 'size': round(v[3], 4), 'lens': v[4]} for k, v in framing.items()},
               'seconds': timing}, open(os.path.join(out, 'views.json'), 'w'), indent=1)
    log('ok')


try:
    main()
except Exception:
    print('FAE_QV_ERROR', traceback.format_exc().replace('\n', ' | '), flush=True)
    sys.exit(1)
