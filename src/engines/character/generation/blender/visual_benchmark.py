"""
FAE character visual benchmark (Stage 2 Part III; docs/character-system/VISUAL_QUALITY_BENCHMARK.md).

  blender -b --factory-startup --python visual_benchmark.py -- <out-dir> <model> [quick=1] [measure=1]

measure=1 writes only the topology, UV and skinning measurements (readiness.json) and renders nothing.

<model> is a generated body (`body.blend`, from body_gen.py) or a dressed character (`dressed.glb`, from
appearance_gen.py). Renders a fixed set of reference views of it in Cycles, under several lights, so a defect hidden
in one camera angle or one light shows in another:

  views     full body front / three-quarter / back, portrait, three-quarter portrait, left hand, feet, torso (cloth);
  lights    studio (key, fill, rim), hard side light, top light, back light;
  inspect   wireframe over the shaded model (topology), a UV checker (stretching, seams), both full body and head;
  postures  the C10 static poses stand, sit and overhead (body_gen.py), grounded, three-quarter view.

The views are fixed by the model's own measurements (bounding box, bone positions), so the same configuration gives
the same framing for any body. Nothing here judges a picture: the numbers written (coverage, mean colour) are for
regression only; visual acceptance (C11, C15) is a person's.

Writes <out-dir>/<view>.png and <out-dir>/benchmark.json. Exit code 1 on failure (prefix FAE_BENCH_ERROR).
"""
import json
import math
import os
import sys
import time
import traceback

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
BENCHMARK_VERSION = '0.1.0'
W, H_PX = 400, 600


def log(*a):
    print('FAE_BENCH', *a, flush=True)


def load(model):
    if model.endswith('.blend'):
        bpy.ops.wm.open_mainfile(filepath=model)
        scene = bpy.context.scene
        for o in bpy.data.objects:
            if o.name not in scene.collection.all_objects:
                scene.collection.objects.link(o)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=model)
    scene = bpy.context.scene
    for o in list(scene.objects):
        if o.type in ('CAMERA', 'LIGHT') or (o.type == 'MESH' and o.name.lower().startswith('icosphere')):
            bpy.data.objects.remove(o)
    rig = next((o for o in scene.objects if o.type == 'ARMATURE'), None)
    meshes = [o for o in scene.objects if o.type == 'MESH']
    return scene, rig, meshes


def bounds(meshes):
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


def bone_world(rig, names):
    if not rig:
        return None
    for n in names:
        b = rig.pose.bones.get(n)
        if b:
            return rig.matrix_world @ b.head
    return None


def floor(scene, z):
    bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, z))
    f = bpy.context.object
    f.name = 'fae_floor'
    m = bpy.data.materials.new('fae_floor')
    m.use_nodes = True
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.18, 0.18, 0.18, 1)
    m.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.8
    f.data.materials.append(m)
    return f


def world(scene, strength):
    w = bpy.data.worlds.get('fae_world') or bpy.data.worlds.new('fae_world')
    w.use_nodes = True
    bgn = w.node_tree.nodes['Background']
    bgn.inputs['Color'].default_value = (0.18, 0.18, 0.19, 1)
    bgn.inputs['Strength'].default_value = strength
    scene.world = w


LIGHTS = {
    # name: world strength, [(azimuth° from the front, elevation°, power per m² of height², size), ...]
    'studio': (0.2, [(-40, 35, 300, 1.2), (50, 15, 90, 2.0), (165, 30, 250, 0.8)]),
    'side': (0.02, [(-90, 10, 500, 0.25)]),
    'top': (0.03, [(0, 85, 550, 0.6)]),
    'back': (0.04, [(180, 25, 600, 0.6), (20, 5, 30, 2.0)]),
}


def set_lights(scene, rig_name, centre, H):
    for o in list(scene.objects):
        if o.type == 'LIGHT':
            bpy.data.objects.remove(o)
    strength, lamps = LIGHTS[rig_name]
    world(scene, strength)
    for i, (az, el, power, size) in enumerate(lamps):
        a, e = math.radians(az), math.radians(el)
        d = 2.2 * H
        # the character faces −Y (MakeHuman, glTF): the front is at −Y
        loc = centre + Vector((math.sin(a) * math.cos(e) * d, -math.cos(a) * math.cos(e) * d, math.sin(e) * d))
        ld = bpy.data.lights.new(f'fae_{rig_name}_{i}', 'AREA')
        ld.energy = power * H * H
        ld.size = size * H
        lo = bpy.data.objects.new(ld.name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (centre - loc).to_track_quat('-Z', 'Y').to_euler()


def camera(scene):
    cd = bpy.data.cameras.new('fae_cam')
    cam = bpy.data.objects.new('fae_cam', cd)
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam, cd


def shoot(scene, cam, cd, target, azimuth, elevation, size, lens, path):
    """Frame a region of height `size` m around `target` from `azimuth`° (0 = front) with a `lens` mm lens."""
    cd.lens = lens
    cd.sensor_fit = 'VERTICAL'
    cd.sensor_height = 24
    dist = size / 2 / math.tan(math.atan(12 / lens)) * 1.08
    a, e = math.radians(azimuth), math.radians(elevation)
    loc = target + Vector((math.sin(a) * math.cos(e) * dist, -math.cos(a) * math.cos(e) * dist, math.sin(e) * dist))
    cam.location = loc
    cam.rotation_euler = (target - loc).to_track_quat('-Z', 'Y').to_euler()
    cd.clip_start = 0.01
    scene.render.filepath = path
    t = time.time()
    bpy.ops.render.render(write_still=True)
    return round(time.time() - t, 2)


def override(kind):
    m = bpy.data.materials.new(f'fae_{kind}')
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.6
    if kind == 'wire':
        wire = nt.nodes.new('ShaderNodeWireframe')
        wire.use_pixel_size = True
        wire.inputs['Size'].default_value = 1.0
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.inputs['A'].default_value = (0.62, 0.62, 0.6, 1)
        mix.inputs['B'].default_value = (0.02, 0.05, 0.12, 1)
        nt.links.new(wire.outputs['Fac'], mix.inputs['Factor'])
        nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    else:
        tc = nt.nodes.new('ShaderNodeTexCoord')
        ch = nt.nodes.new('ShaderNodeTexChecker')
        ch.inputs['Scale'].default_value = 40.0
        ch.inputs['Color1'].default_value = (0.85, 0.85, 0.85, 1)
        ch.inputs['Color2'].default_value = (0.08, 0.25, 0.55, 1)
        nt.links.new(tc.outputs['UV'], ch.inputs['Vector'])
        nt.links.new(ch.outputs['Color'], bsdf.inputs['Base Color'])
    return m


def readiness(o):
    """Topology, UV and skinning measurements of one mesh in its rest state (docs/character-system/
    TOPOLOGY_UV_DEFORMATION_READINESS.md). Numbers only; the rules are in readiness.ts."""
    me = o.data
    nv, nf = len(me.vertices), len(me.polygons)
    sizes = np.array([len(p.vertices) for p in me.polygons]) if nf else np.zeros(0)
    edge_faces = {}
    for p in me.polygons:
        for k in p.edge_keys:
            edge_faces[k] = edge_faces.get(k, 0) + 1
    valence = np.zeros(nv, int)
    for e in me.edges:
        valence[e.vertices[0]] += 1
        valence[e.vertices[1]] += 1
    used = np.zeros(nv, bool)
    for p in me.polygons:
        used[list(p.vertices)] = True
    boundary = sum(1 for c in edge_faces.values() if c == 1)
    nonman = sum(1 for c in edge_faces.values() if c > 2)
    out = {
        'object': o.name,
        'vertices': nv,
        'faces': nf,
        'quads': int((sizes == 4).sum()),
        'triangles': int((sizes == 3).sum()),
        'ngons': int((sizes > 4).sum()),
        'boundaryEdges': boundary,
        'nonManifoldEdges': nonman,
        'looseVertices': int((~used).sum()),
        # vertices whose valence is not 4: where quad edge flow turns (3 and 5 are normal at joints and corners)
        'poles': {'3': int(((valence == 3) & used).sum()), '5': int(((valence == 5) & used).sum()), '6+': int(((valence > 5) & used).sum())},
        'uvLayers': len(me.uv_layers),
    }
    if me.uv_layers and nf:
        uv = np.zeros(len(me.loops) * 2)
        me.uv_layers.active.data.foreach_get('uv', uv)
        uv = uv.reshape(-1, 2)
        co = np.zeros(nv * 3)
        me.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        out['uvOutside01'] = round(float(((uv < -1e-4) | (uv > 1 + 1e-4)).any(axis=1).mean()), 5)
        # per triangle (fan): UV area against 3D area, flipped UVs, and coverage on a 512² raster for overlaps
        ratios, flipped, area3, tris = [], 0, [], []
        for p in me.polygons:
            ls = list(p.loop_indices)
            for i in range(1, len(ls) - 1):
                a, b, c = ls[0], ls[i], ls[i + 1]
                A, B, C = uv[a], uv[b], uv[c]
                ua = ((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) / 2
                va, vb, vc = co[me.loops[a].vertex_index], co[me.loops[b].vertex_index], co[me.loops[c].vertex_index]
                a3 = float(np.linalg.norm(np.cross(vb - va, vc - va)) / 2)
                if ua < 0:
                    flipped += 1
                area3.append(a3)
                ratios.append(abs(ua))
                tris.append((A, B, C))
        area3, ratios = np.array(area3), np.array(ratios)
        ok = area3 > 1e-12
        dens = ratios[ok] / area3[ok]
        dens = dens / (ratios[ok].sum() / area3[ok].sum())  # 1 = the mesh's mean texel density
        ld = np.log2(np.clip(dens, 1e-6, None))
        out['uvFlippedTriangles'] = flipped
        out['uvZeroAreaTriangles'] = int((ratios < 1e-10).sum())
        out['texelDensityLog2'] = {'p5': round(float(np.percentile(ld, 5)), 3), 'p95': round(float(np.percentile(ld, 95)), 3)}
        R = 512
        cov = np.zeros((R, R), np.int16)
        for A, B, C in tris:
            xs, ys = np.array([A[0], B[0], C[0]]) * R, np.array([A[1], B[1], C[1]]) * R
            x0, x1 = max(0, int(xs.min())), min(R - 1, int(xs.max()))
            y0, y1 = max(0, int(ys.min())), min(R - 1, int(ys.max()))
            if x1 < x0 or y1 < y0:
                continue
            gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            d = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2])
            if abs(d) < 1e-12:
                continue
            l1 = ((ys[1] - ys[2]) * (gx - xs[2]) + (xs[2] - xs[1]) * (gy - ys[2])) / d
            l2 = ((ys[2] - ys[0]) * (gx - xs[2]) + (xs[0] - xs[2]) * (gy - ys[2])) / d
            inside = (l1 >= 0) & (l2 >= 0) & (l1 + l2 <= 1)
            cov[y0 : y1 + 1, x0 : x1 + 1] += inside
        filled = (cov > 0).sum()
        out['uvCoverage'] = round(float(filled / R / R), 4)
        out['uvOverlapFraction'] = round(float((cov > 1).sum() / max(filled, 1)), 4)
    # duplicates, degenerate faces, winding
    co3 = np.zeros(nv * 3)
    me.vertices.foreach_get('co', co3)
    co3 = co3.reshape(-1, 3)
    keys = np.round(co3[used] * 1e6).astype(np.int64)
    out['duplicateVertices'] = int(len(keys) - len(np.unique(keys, axis=0))) if len(keys) else 0
    fkeys = {tuple(sorted(p.vertices)) for p in me.polygons}
    out['duplicateFaces'] = nf - len(fkeys)
    out['degenerateFaces'] = sum(1 for p in me.polygons if p.area < 1e-10)
    directed = {}
    for p in me.polygons:
        vs = list(p.vertices)
        for i in range(len(vs)):
            k = (vs[i], vs[(i + 1) % len(vs)])
            directed[k] = directed.get(k, 0) + 1
    out['inconsistentWindingEdges'] = sum(1 for c in directed.values() if c > 1)
    # materials and textures
    mats = [m for m in me.materials]
    out['materials'] = [m.name if m else None for m in mats]
    out['facesWithoutMaterial'] = sum(1 for p in me.polygons if p.material_index >= len(mats) or mats[p.material_index] is None) if nf else 0
    nodes = [n for m in mats if m and m.use_nodes for n in m.node_tree.nodes]
    out['normalMap'] = any(n.type == 'NORMAL_MAP' for n in nodes)
    out['textures'] = sorted({f'{os.path.basename(n.image.filepath or n.image.name)} {n.image.size[0]}x{n.image.size[1]}' for n in nodes if n.type == 'TEX_IMAGE' and n.image})
    # density in deformation-sensitive regions: mean edge length there against the whole mesh
    groups = {g.index: g.name for g in o.vertex_groups}
    if groups and me.edges:
        import re

        regions = {
            'shoulder': r'^(clavicle|shoulder01|upperarm01)\.',
            'elbow': r'^(upperarm02|lowerarm01)\.',
            'wrist-hand': r'^(wrist|metacarpal\d|finger\d-\d)\.',
            'hip': r'^(pelvis|upperleg01)\.',
            'knee': r'^(upperleg02|lowerleg01)\.',
            'neck': r'^neck0\d$',
            'face': r'^(jaw|levator|oris|risorius|orbicularis|eye|cheek|temporalis|nose|tongue|special|mandible)',
        }
        ev = np.zeros(len(me.edges) * 2, int)
        me.edges.foreach_get('vertices', ev)
        ev = ev.reshape(-1, 2)
        el = np.linalg.norm(co3[ev[:, 0]] - co3[ev[:, 1]], axis=1)
        def region_mask(rx):
            pat = re.compile(rx)
            gidx = {i for i, n in groups.items() if pat.match(n)}
            w = np.zeros(nv)
            for v in me.vertices:
                for g in v.groups:
                    if g.group in gidx:
                        w[v.index] += g.weight
            return w > 0.5

        # reference: the mesh without the deliberately dense face and hands
        dense = region_mask(regions['face']) | region_mask(regions['wrist-hand'])
        rest = ~dense[ev[:, 0]] & ~dense[ev[:, 1]]
        mean_all = float(el[rest].mean() if rest.sum() > 10 else el.mean())
        out['edgeLengthMeanMm'] = round(mean_all * 1000, 2)
        out['regions'] = {}
        for rname, rx in regions.items():
            inr = region_mask(rx)
            sel = inr[ev[:, 0]] & inr[ev[:, 1]]
            if sel.sum() < 4:
                continue
            out['regions'][rname] = {'vertices': int(inr.sum()), 'edgeLengthRelative': round(float(el[sel].mean() / mean_all), 3)}
    arm = next((m.object for m in o.modifiers if m.type == 'ARMATURE' and m.object), None) or (o.parent if o.parent and o.parent.type == 'ARMATURE' else None)
    if arm:
        bones = set(b.name for b in arm.data.bones)
        infl, sums = np.zeros(nv, int), np.zeros(nv)
        for v in me.vertices:
            for g in v.groups:
                if groups.get(g.group) in bones and g.weight > 1e-4:
                    infl[v.index] += 1
                    sums[v.index] += g.weight
        u = used
        out['skin'] = {
            'armature': arm.name,
            'bones': len(bones),
            'deformingGroups': sum(1 for n in groups.values() if n in bones),
            'unweightedVertices': int(((infl == 0) & u).sum()),
            'maxInfluences': int(infl.max()) if nv else 0,
            'over4Influences': int((infl > 4).sum()),
            'weightSumError': round(float(np.abs(sums[u & (infl > 0)] - 1).max()) if (u & (infl > 0)).any() else 0.0, 4),
            'preserveVolume': any(m.type == 'ARMATURE' and m.use_deform_preserve_volume for m in o.modifiers),
        }
    return out


def hand_box(meshes, side='L'):
    """Centre and size (m) of a hand from the vertices weighted to its bones (wrist, metacarpals, fingers)."""
    import re

    pat = re.compile(rf'^(wrist|metacarpal\d|finger\d-\d)\.{side}$')
    dg = bpy.context.evaluated_depsgraph_get()
    pts = []
    for o in meshes:
        idx = {g.index for g in o.vertex_groups if pat.match(g.name)}
        if not idx:
            continue
        e = o.evaluated_get(dg)
        for v in o.data.vertices:
            if sum(g.weight for g in v.groups if g.group in idx) > 0.5:
                pts.append(e.matrix_world @ e.data.vertices[v.index].co if len(e.data.vertices) == len(o.data.vertices) else o.matrix_world @ v.co)
        if pts:
            break
    if not pts:
        return None
    lo = Vector(map(min, *pts)) if len(pts) > 1 else pts[0]
    hi = Vector(map(max, *pts)) if len(pts) > 1 else pts[0]
    return (lo + hi) / 2, max((hi - lo).length, 0.05)


def ground(rig, meshes, z_floor):
    lo, _ = bounds(meshes)
    if rig:
        rig.location.z += z_floor - lo.z
        bpy.context.view_layer.update()


def main():
    argv = sys.argv[sys.argv.index('--') + 1 :]
    out, model = os.path.abspath(argv[0]), os.path.abspath(argv[1])
    quick = 'quick=1' in argv[2:]
    os.makedirs(out, exist_ok=True)
    scene, rig, meshes = load(model)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 8 if quick else 32
    scene.cycles.use_denoising = True
    scene.cycles.seed = 0
    scene.view_settings.view_transform = 'AgX'
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = W, H_PX, 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    if rig:
        import body_gen as bg  # noqa: E402  (puts the Cycles helpers on sys.path)
        import identity_asset as ia  # noqa: E402  (pose helpers; after the file is loaded)

        bg.ia = ia
    t0 = time.time()
    ready = [readiness(o) for o in sorted(meshes, key=lambda o: o.name)]
    log('readiness', len(ready), round(time.time() - t0, 1))
    if 'measure=1' in argv[2:]:
        with open(os.path.join(out, 'readiness.json'), 'w') as f:
            json.dump({'schema': '0.1.0', 'blender': bpy.app.version_string, 'model': model, 'meshes': ready}, f, indent=1)
        return
    lo, hi = bounds(meshes)
    H = hi.z - lo.z
    centre = Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z + H / 2))
    head = bone_world(rig, ('head',)) or Vector((centre.x, centre.y, lo.z + 0.93 * H))
    head = Vector((head.x, head.y, head.z + 0.06 * H))
    hb = hand_box(meshes)
    hand, hand_size = hb if hb else (bone_world(rig, ('wrist.L', 'hand.L')) or Vector((centre.x + 0.2 * H, centre.y, lo.z + 0.5 * H)), 0.13 * H)
    feet = Vector((centre.x, centre.y - 0.03 * H, lo.z + 0.06 * H))
    torso = bone_world(rig, ('spine03', 'spine02')) or Vector((centre.x, centre.y, lo.z + 0.68 * H))
    floor(scene, lo.z)
    cam, cd = camera(scene)

    VIEWS = {
        'full-front': (centre, 0, 4, 1.12 * H, 50),
        'full-34': (centre, 35, 4, 1.12 * H, 50),
        'full-back': (centre, 180, 4, 1.12 * H, 50),
        'portrait': (head, 0, 0, 0.2 * H, 85),
        'portrait-34': (head, 35, 3, 0.2 * H, 85),
        'hand-left': (hand, 60, 10, 1.15 * hand_size, 85),
        'feet': (feet, 20, 15, 0.34 * H, 50),
        'torso': (torso, 25, 5, 0.42 * H, 85),
    }
    plan = [('studio', v) for v in VIEWS]
    if not quick:
        plan += [(light, v) for light in ('side', 'top', 'back') for v in ('full-34', 'portrait', 'portrait-34', 'hand-left')]
    shots = []
    current = None
    for light, v in plan:
        if light != current:
            set_lights(scene, light, centre, H)
            current = light
        target, az, el, size, lens = VIEWS[v]
        name = f'{light}-{v}'
        s = shoot(scene, cam, cd, target, az, el, size, lens, os.path.join(out, f'{name}.png'))
        shots.append({'name': name, 'kind': 'view', 'light': light, 'view': v, 'seconds': s})
        log('shot', name, s)

    set_lights(scene, 'studio', centre, H)
    fl = scene.objects['fae_floor']
    fl.hide_render = True  # the override would cover the floor too
    for kind in ('wire', 'uv'):
        scene.view_layers[0].material_override = override(kind)
        for v in ('full-34', 'portrait-34'):
            target, az, el, size, lens = VIEWS[v]
            name = f'{kind}-{v}'
            s = shoot(scene, cam, cd, target, az, el, size, lens, os.path.join(out, f'{name}.png'))
            shots.append({'name': name, 'kind': 'topology' if kind == 'wire' else 'uv', 'light': 'studio', 'view': v, 'seconds': s})
            log('shot', name, s)
    scene.view_layers[0].material_override = None
    fl.hide_render = False

    if rig:
        import body_gen as bg  # noqa: E402
        import staging  # noqa: E402

        for pname, fn in (('stand', bg.pose_stand), ('sit', bg.pose_sit), ('overhead', bg.pose_overhead)):
            bg.ia.pose.reset(rig)
            fn(rig)
            bpy.context.view_layer.update()
            z0 = rig.location.z
            ground(rig, meshes, lo.z)
            # a staging seat under the thighs (staging.py): sitting on nothing read as a defect in review (Part IV)
            seat = staging.seat_for(rig, meshes, lo.z) if pname == 'sit' else None
            plo, phi = bounds(meshes)
            pc = Vector(((plo.x + phi.x) / 2, (plo.y + phi.y) / 2, (plo.z + phi.z) / 2))
            name = f'posture-{pname}'
            s = shoot(scene, cam, cd, pc, 35, 4, 1.12 * max(H, phi.z - plo.z), 50, os.path.join(out, f'{name}.png'))
            shots.append({'name': name, 'kind': 'posture', 'light': 'studio', 'view': 'full-34', 'pose': pname, 'seconds': s, **({'seat': seat[1]} if seat else {})})
            log('shot', name, s)
            if seat:
                bpy.data.objects.remove(seat[0])
            rig.location.z = z0
        bg.ia.pose.reset(rig)

    meta = {
        'schema': '0.1.0',
        'benchmark': BENCHMARK_VERSION,
        'blender': bpy.app.version_string,
        'model': model,
        'quick': quick,
        'samples': scene.cycles.samples,
        'resolution': [W, H_PX],
        'heightM': round(H, 4),
        'rig': bool(rig),
        'meshes': sorted(o.name for o in meshes),
        'lights': {k: {'world': v[0], 'lamps': v[1]} for k, v in LIGHTS.items()},
        'views': {k: {'azimuth': v[1], 'elevation': v[2], 'sizeOfHeight': round(v[3] / H, 3), 'lens': v[4]} for k, v in VIEWS.items()},
        'shots': shots,
        'readiness': ready,
    }
    with open(os.path.join(out, 'benchmark.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    log('done', len(shots))


try:
    main()
except Exception:
    print('FAE_BENCH_ERROR', traceback.format_exc(), flush=True)
    sys.exit(1)
