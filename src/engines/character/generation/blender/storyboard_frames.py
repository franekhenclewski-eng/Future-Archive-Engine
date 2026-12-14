"""
Storyboard test frames of a dressed generated character (Stage 2 Part IV, docs/character-system/STORYBOARD_TEST.md).

    blender -b --factory-startup --python storyboard_frames.py -- <request.json> <out_dir>

request.json (src/pipeline/storyboard-test.ts): the dressed character (`model`, a dressed.blend from
appearance_gen.py), the set's surfaces (Principled inputs of look-library presets), the light (one sun of strength =
irradiance and a uniform world, as the comparison views), the render size and samples, and the frames. Each frame: a
pose of the rig (body_gen.py's C10 poses, or `present` = P0), staging props (staging.py), a framing (full, medium,
close; Part V: clothing = the left sleeve and shoulder seam, equipment = the first worn part), its light (`lightSpec`,
Part V; the request's `light` when absent) and a camera (azimuth and elevation around the target, focal length in mm on a 36 mm sensor across the
frame's height: a vertical 9:16 frame).

Per frame it writes <out>/cycles/<id>.png (Cycles, Standard view transform, no tone mapping, as the Three.js side),
<out>/glb/<id>.glb (the posed character with the set and props, modifiers applied: what the Three.js side draws) and
the camera in <out>/frames.json. Prints FAE_STORYBOARD_OK at the end.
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


def log(*a):
    print('FAE_STORYBOARD', *a, flush=True)


def character_bounds(meshes):
    dg = bpy.context.evaluated_depsgraph_get()
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in meshes:
        e = o.evaluated_get(dg)
        m = e.to_mesh()
        for v in m.vertices:
            p = e.matrix_world @ v.co
            lo = Vector(map(min, lo, p))
            hi = Vector(map(max, hi, p))
        e.to_mesh_clear()
    return lo, hi


def plain(name, inputs):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    for k, v in inputs['cycles'].items():
        if k in b.inputs:
            b.inputs[k].default_value = v
    m['fae_surface'] = inputs['preset']
    m['fae_class'] = 'set'
    m['fae_alpha'] = 'opaque'
    return m


def build_set(st):
    """A floor and two walls (behind the character, +Y, and to its right, +X: the character faces -Y)."""
    objs = []
    for name, V, mat in (
        ('fae_set_floor', [(-4, -4, 0), (4, -4, 0), (4, 4, 0), (-4, 4, 0)], 'floor'),
        ('fae_set_wall_back', [(-4, 2.2, 0), (4, 2.2, 0), (4, 2.2, 3.2), (-4, 2.2, 3.2)], 'wall'),
        ('fae_set_wall_side', [(2.6, -4, 0), (2.6, 2.2, 0), (2.6, 2.2, 3.2), (2.6, -4, 3.2)], 'wall'),
    ):
        me = bpy.data.meshes.new(name)
        me.from_pydata(V, [], [(0, 1, 2, 3)])
        me.materials.append(plain(name, st[mat]))
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        objs.append(ob)
    return objs


def hold(rig, meshes, kind):
    """The right hand holds a tablet through the existing grip contract, unchanged: `tablet-carry` is
    acting.hold_tablet (pinch of the top edge, the arm as posed), `tablet-read` is grip.read_tablet (the arm solved once
    to the reading position, the board on the palm). Returns the board objects and the contract's measured gaps, plus
    the board's clearance to the character (body and clothes, the holding hand excluded): the board vertex nearest to
    them, and how many board vertices are inside them (none expected)."""
    import acting
    import grip
    import pose
    from mathutils.bvhtree import BVHTree
    if kind == 'tablet-carry':
        # the carrying arm's posture of the contract (locomotion.py, "carried at the side", at rest: no swing, no
        # breath), then the grip: the same order as render_contract.py
        pose.arms_down(rig, 'R', out=0.15, back=0.0, flex=14)
        pose.rot(rig, 'upperarm01.R', (1, 0, 0), -3)
        pose._upd()
        board, _g, gaps = acting.hold_tablet(rig, 'R')
    else:
        board, _g, _arm, gaps = grip.read_tablet(rig, 'R')
    bpy.context.view_layer.update()
    held = [o for o in bpy.data.objects if o.type == 'MESH' and o.name.startswith('Tablet')]
    # the clothes mask removes covered skin from the evaluated body, so its vertex indices no longer match the vertex
    # groups: switched off for the measurement and restored before the frame is rendered
    masks = [m for o in meshes for m in o.modifiers if m.type == 'MASK' and m.show_viewport]
    for m in masks:
        m.show_viewport = False
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    V, F = [], []
    for o in meshes:
        # the holding hand touches the board by design (the contract measures that contact): its skin is left out
        hand = set()
        if o.vertex_groups:
            gi = {g.index: g.name for g in o.vertex_groups}
            for v in o.data.vertices:
                if v.groups:
                    top = gi[max(v.groups, key=lambda g: g.weight).group]
                    if top.endswith('.R') and top.startswith(('finger', 'metacarpal', 'wrist')):
                        hand.add(v.index)
        e = o.evaluated_get(dg)
        m = e.to_mesh()
        off = len(V)
        V += [tuple(e.matrix_world @ v.co) for v in m.vertices]
        F += [tuple(i + off for i in p.vertices) for p in m.polygons if not any(i in hand for i in p.vertices)]
        e.to_mesh_clear()
    for m in masks:
        m.show_viewport = True
    bpy.context.view_layer.update()
    bvh = BVHTree.FromPolygons(V, F)
    nearest, inside = 1e9, 0
    for v in board.data.vertices:
        p = board.matrix_world @ v.co
        loc, n, _, d = bvh.find_nearest(p, 0.5)
        if loc is None:
            continue
        sd = d if (p - loc).dot(n) >= 0 else -d
        nearest = min(nearest, sd)
        inside += sd < 0
    return held, {'kind': kind, 'hand': 'R', 'contact': gaps, 'boardToCharacterMinM': round(nearest, 4), 'boardVerticesInside': int(inside)}


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    with open(argv[0]) as fh:
        req = json.load(fh)
    out = os.path.abspath(argv[1])
    for d in ('cycles', 'glb'):
        os.makedirs(os.path.join(out, d), exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=req['model'])
    scene = bpy.context.scene
    for o in bpy.data.objects:
        if o.name not in scene.collection.all_objects:
            scene.collection.objects.link(o)
    for o in list(scene.objects):
        if o.type in ('CAMERA', 'LIGHT'):
            bpy.data.objects.remove(o)
    rig = next(o for o in scene.objects if o.type == 'ARMATURE')
    meshes = [o for o in scene.objects if o.type == 'MESH']
    import body_gen as bg
    import identity_asset as ia
    import staging

    bg.ia = ia
    poses = {'stand': bg.pose_stand, 'walk': bg.pose_walk, 'sit': bg.pose_sit, 'reach': bg.pose_reach, 'overhead': bg.pose_overhead, 'present': bg.reference_pose}

    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = req.get('samples', 32)
    scene.cycles.use_denoising = True
    scene.cycles.seed = 0
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    # no stamp metadata (date, time, host, memory) in the PNG. Cycles still writes its own timing text chunks
    # (render_time, total_time), so two renders of the same picture differ in bytes: storyboard-test.ts compares pixels
    for k in dir(scene.render):
        if k.startswith('use_stamp'):
            try:
                setattr(scene.render, k, False)
            except (AttributeError, TypeError):
                pass
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = req['width'], req['height'], 100
    light = req['light']
    world = bpy.data.worlds.new('fae_uniform')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (*light['world'], 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1
    scene.world = world
    sun_d = bpy.data.lights.new('fae_sun', 'SUN')
    sun_d.energy = light['irradiance']
    sun_d.angle = math.radians(light.get('angleDeg', 0.0))
    sun = bpy.data.objects.new('fae_sun', sun_d)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (-Vector(light['sun'])).to_track_quat('-Z', 'Y').to_euler()
    set_objs = build_set(req['set'])
    cam_d = bpy.data.cameras.new('fae_cam')
    cam_d.sensor_fit = 'VERTICAL'
    cam_d.sensor_height = 36
    cam_d.clip_start, cam_d.clip_end = 0.05, 100
    cam = bpy.data.objects.new('fae_cam', cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    def set_light(L):
        world.node_tree.nodes['Background'].inputs['Color'].default_value = (*L['world'], 1)
        sun_d.energy = L['irradiance']
        sun_d.angle = math.radians(L.get('angleDeg', 0.0))
        sun.rotation_euler = (-Vector(L['sun'])).to_track_quat('-Z', 'Y').to_euler()

    def equipment_part():
        # the first worn equipment part, a belt radio preferred; the helmet is a head close-up, not a detail
        eq = sorted((o for o in scene.objects if o.type == 'MESH' and o.name.startswith('Eq_') and 'helmet' not in o.name.lower()), key=lambda o: o.name)
        radio = [o for o in eq if 'radio' in o.name.lower()]
        return (radio or eq or [None])[0]

    def object_bounds(o):
        dg = bpy.context.evaluated_depsgraph_get()
        e = o.evaluated_get(dg)
        m = e.to_mesh()
        P = [o.matrix_world @ v.co for v in m.vertices]
        e.to_mesh_clear()
        return Vector(map(min, *P)), Vector(map(max, *P))

    frames = []
    for f in req['frames']:
        t0 = time.time()
        set_light(f.get('lightSpec', light))
        ia.pose.reset(rig)
        rig.location = (0, 0, 0)
        poses[f['pose']](rig)
        held, hold_info = [], None
        if f.get('hold'):
            held, hold_info = hold(rig, meshes, f['hold'])
        bpy.context.view_layer.update()
        lo, _ = character_bounds(meshes)
        rig.location.z -= lo.z  # stand (or sit, with the feet) on the floor at z = 0
        bpy.context.view_layer.update()
        lo, hi = character_bounds(meshes)
        props, info = [], {}
        if 'seat' in f.get('props', []):
            r = staging.seat_for(rig, meshes, 0.0)
            if r:
                props.append(r[0])
                info['seat'] = r[1]
        if 'desk' in f.get('props', []):
            r = staging.desk_for(rig, meshes, 0.0, f['pose'])
            if r:
                props.extend(r[0])
                info['desk'] = r[1]
        if hold_info is not None:
            info['hold'] = hold_info
        H = req['height_m']
        pb = rig.pose.bones
        mw = rig.matrix_world
        if f['framing'] == 'close':
            target = mw @ pb['head'].head
            target = Vector((target.x, target.y, target.z + 0.06 * H))
            size = 0.26 * H
        elif f['framing'] == 'medium':
            # head to hips: the frame's top 4 % of stature above the crown (the highest point of the mesh within 0.15 m of
            # the head bone, horizontally: hair included, a raised hand not), centred on the chest
            size = 0.62 * H
            hb = mw @ pb['head'].head
            crown_z = max(p.z for p in staging.posed_points(meshes) if math.hypot(p.x - hb.x, p.y - hb.y) < 0.15 and p.z > hb.z)
            crown = Vector((hb.x, hb.y, crown_z))
            chest = mw @ pb['spine02'].head if 'spine02' in pb else (lo + hi) / 2
            target = Vector((chest.x, chest.y, crown.z + 0.04 * H - size / 2))
        elif f['framing'] == 'clothing':
            # the left sleeve and shoulder seam: the middle of the upper arm, a frame of a fifth of the stature
            ub = pb['upperarm01.L']
            target = mw @ ub.head.lerp(ub.tail, 0.35)
            size = 0.2 * H
        elif f['framing'] == 'equipment':
            part = equipment_part()
            if part is None:
                raise RuntimeError(f"{f['id']}: an equipment frame, but the character wears no equipment part")
            plo, phi = object_bounds(part)
            target = (plo + phi) / 2
            size = max(3.0 * max(phi - plo), 0.18 * H)
        else:
            target = (lo + hi) / 2
            size = 1.12 * (hi.z - lo.z)
        cam_d.lens = f['lens']
        dist = size / 2 / math.tan(math.atan(18 / f['lens'])) * 1.05
        a, e = math.radians(f['azimuth']), math.radians(f.get('elevation', 0))
        eye = target + Vector((math.sin(a) * math.cos(e) * dist, -math.cos(a) * math.cos(e) * dist, math.sin(e) * dist))
        cam.location = eye
        cam.rotation_euler = (target - eye).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(out, 'cycles', f"{f['id']}.png")
        tr = time.time()
        bpy.ops.render.render(write_still=True)
        render_s = round(time.time() - tr, 2)
        # the posed scene for Three.js: character (modifiers applied: the pose, the clothes mask), set and props. A held
        # board is parented to a hand bone; the rig is not exported, so it is unparented in place first
        for o in held:
            mw = o.matrix_world.copy()
            o.parent = None
            o.matrix_world = mw
        bpy.context.view_layer.update()
        for o in scene.objects:
            o.select_set(o.type == 'MESH')
        bpy.ops.export_scene.gltf(filepath=os.path.join(out, 'glb', f"{f['id']}.glb"), export_format='GLB', use_selection=True, export_apply=True,
                                  export_skins=False, export_animations=False, export_yup=True, export_extras=True, export_vertex_color='ACTIVE')
        frames.append({'id': f['id'], 'pose': f['pose'], 'framing': f['framing'], 'eye': [round(x, 5) for x in eye], 'target': [round(x, 5) for x in target],
                       'lens': f['lens'], 'width': req['width'], 'height': req['height'], 'props': info, 'renderSeconds': render_s,
                       'seconds': round(time.time() - t0, 2), 'characterHeightM': round(hi.z - lo.z, 4)})
        log('frame', f['id'], render_s)
        for o in props + held:
            bpy.data.objects.remove(o)
    del set_objs
    with open(os.path.join(out, 'frames.json'), 'w') as fh:
        json.dump({'schema': '0.1.0', 'blender': bpy.app.version_string, 'samples': scene.cycles.samples, 'frames': frames}, fh, indent=1)
    print('FAE_STORYBOARD_OK', flush=True)


try:
    main()
except Exception:
    traceback.print_exc()
    print('FAE_STORYBOARD_ERROR', flush=True)
    sys.exit(1)
