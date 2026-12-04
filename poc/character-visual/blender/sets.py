"""
Procedural sets for the character benchmark: a containment laboratory (scenes A, B) and a large research hall
(scene C). Everything is generated: geometry, materials and screen graphics (no third-party textures).
"""
import math
import random

import bmesh
import bpy
from mathutils import Vector

import materials as M


def box(name, size, loc, mat, bevel=0.0, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = rot
    if mat:
        me.materials.append(mat)
    if bevel:
        b = ob.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = 2
        b.harden_normals = True
        for p in me.polygons:
            p.use_smooth = True
    return ob


def cylinder(name, r, h, loc, mat, verts=48, cap=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=cap, segments=verts, radius1=r, radius2=r, depth=h)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.location = loc
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = True
    return ob


def area(name, loc, target, energy, size, color=(1, 1, 1), shape='RECTANGLE', size_y=None, spread=180):
    l = bpy.data.lights.new(name, 'AREA')
    l.energy = energy
    l.color = color
    l.shape = shape
    l.size = size
    if size_y:
        l.size_y = size_y
    l.spread = math.radians(spread)
    ob = bpy.data.objects.new(name, l)
    bpy.context.collection.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return ob


def spot(name, loc, target, energy, angle=40, blend=0.4, color=(1, 1, 1), radius=0.05):
    l = bpy.data.lights.new(name, 'SPOT')
    l.energy = energy
    l.color = color
    l.spot_size = math.radians(angle)
    l.spot_blend = blend
    l.shadow_soft_size = radius
    ob = bpy.data.objects.new(name, l)
    bpy.context.collection.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return ob


def screen_image(name, w, h, seed, hue=(0.35, 0.95, 1.0), kind='graph'):
    """A procedural monitor graphic: grid, traces, text-like bars."""
    import numpy as np

    rng = np.random.default_rng(seed)
    img = np.zeros((h, w, 4), dtype=np.float32)
    img[..., 3] = 1
    base = np.array([0.006, 0.012, 0.016])
    img[..., :3] = base
    c = np.array(hue)
    # grid
    img[:: max(4, h // 12), :, :3] += c * 0.06
    img[:, :: max(4, w // 16), :3] += c * 0.06
    if kind == 'graph':
        for k in range(3):
            y0 = h * (0.25 + 0.25 * k)
            amp = h * 0.07 * (1 + k * 0.4)
            xs = np.arange(w)
            ys = y0 + amp * np.sin(xs / w * (6 + 5 * k) + rng.uniform(0, 6)) * np.exp(-((xs - w * rng.uniform(0.3, 0.7)) / (w * 0.25)) ** 2 * (k == 1))
            ys += rng.normal(0, h * 0.006, w)
            for x, y in zip(xs, ys.astype(int)):
                y = min(max(y, 1), h - 2)
                img[y - 1 : y + 2, x, :3] = c * (0.9 if k != 1 else 1.4) * (np.array([1.0, 0.55, 0.3]) if k == 1 else 1)
    # text-like rows
    for r in range(int(h * 0.06), int(h * 0.2), max(3, h // 40)):
        x = int(w * 0.05)
        while x < w * 0.6:
            L = int(rng.integers(2, max(3, w // 14)))
            img[r : r + max(1, h // 80), x : x + L, :3] = c * 0.7
            x += L + int(rng.integers(2, 6))
    # status blocks
    for k in range(4):
        x0 = int(w * (0.68 + 0.07 * k))
        img[int(h * 0.06) : int(h * 0.12), x0 : x0 + int(w * 0.05), :3] = c * (0.5 if k != 2 else 0.0) + (np.array([1.0, 0.4, 0.1]) * 0.9 if k == 2 else 0)
    # vignette
    yy, xx = np.mgrid[0:h, 0:w]
    v = 1 - 0.35 * (((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
    img[..., :3] *= v[..., None]
    im = bpy.data.images.new(name, w, h, float_buffer=True)
    im.pixels.foreach_set(img[::-1].ravel())
    im.pack()
    return im


def screen_material(name, image, strength=2.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = image
    nt.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
    bsdf.inputs['Emission Strength'].default_value = strength
    bsdf.inputs['Base Color'].default_value = (0.0, 0.0, 0.0, 1)
    bsdf.inputs['Roughness'].default_value = 0.12
    return m


def screen(name, size, loc, rot, image, strength=2.5, frame_mat=None):
    """A monitor: bezel box with an emissive screen face (UV-mapped image)."""
    w, h = size
    bz = box(name + 'Bezel', (w + 0.04, 0.035, h + 0.04), loc, frame_mat or M.painted('bezel', (0.03, 0.032, 0.035), 0.4, space='Object'), bevel=0.006, rot=rot)
    bpy.ops.mesh.primitive_plane_add(size=1)
    pl = bpy.context.active_object
    pl.name = name
    pl.scale = (w, h, 1)
    pl.data.materials.append(screen_material(name + 'Mat', image, strength))
    pl.parent = bz
    pl.location = (0, 0.0185, 0)  # the front face of the bezel (+Y, into the room)
    pl.rotation_euler = (math.radians(-90), 0, 0)
    pl.scale = (w, h, 1)
    return bz


def haze(name, size, loc, density=0.012, anisotropy=0.55, color=(0.8, 0.88, 0.95)):
    ob = box(name, size, loc, None)
    m = bpy.data.materials.new(name + 'Vol')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    v = nt.nodes.new('ShaderNodeVolumePrincipled')
    v.inputs['Density'].default_value = density
    v.inputs['Anisotropy'].default_value = anisotropy
    v.inputs['Color'].default_value = (*color, 1)
    # uneven: drifting layers
    tc = nt.nodes.new('ShaderNodeTexCoord')
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = 0.6
    n.inputs['Detail'].default_value = 2
    nt.links.new(tc.outputs['Object'], n.inputs['Vector'])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['To Min'].default_value = density * 0.4
    mr.inputs['To Max'].default_value = density * 1.6
    nt.links.new(n.outputs['Fac'], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], v.inputs['Density'])
    nt.links.new(v.outputs[0], nt.nodes['Material Output'].inputs['Volume'])
    ob.data.materials.append(m)
    ob.display_type = 'BOUNDS'
    return ob


def floor_material(name, color, rough=(0.22, 0.5)):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = 0.8
    n.inputs['Detail'].default_value = 8
    n.inputs['Roughness'].default_value = 0.6
    nt.links.new(tc.outputs['Object'], n.inputs['Vector'])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = 0.35
    mr.inputs['From Max'].default_value = 0.7
    mr.inputs['To Min'].default_value = rough[0]
    mr.inputs['To Max'].default_value = rough[1]
    nt.links.new(n.outputs['Fac'], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], b.inputs['Roughness'])
    # slab joints every 2 m
    w = nt.nodes.new('ShaderNodeTexBrick')
    w.inputs['Scale'].default_value = 0.5
    w.inputs['Mortar Size'].default_value = 0.004
    w.inputs['Color1'].default_value = (*color, 1)
    w.inputs['Color2'].default_value = (*[c * 0.9 for c in color], 1)
    w.inputs['Mortar'].default_value = (*[c * 0.35 for c in color], 1)
    w.offset = 0
    w.squash = 1
    nt.links.new(tc.outputs['Object'], w.inputs['Vector'])
    nt.links.new(w.outputs['Color'], b.inputs['Base Color'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.3
    inv = nt.nodes.new('ShaderNodeMath')
    inv.operation = 'SUBTRACT'
    inv.inputs[0].default_value = 1
    nt.links.new(w.outputs['Fac'], inv.inputs[1])
    nt.links.new(inv.outputs[0], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


def wall_panels(prefix, x0, x1, y, z0, z1, mat, gap=0.012, pw=1.2, ph=1.0, face=1):
    """A wall of inset panels along X at depth y (face = +1 faces +Y)."""
    out = []
    nx = max(1, round((x1 - x0) / pw))
    nz = max(1, round((z1 - z0) / ph))
    w = (x1 - x0) / nx
    h = (z1 - z0) / nz
    for i in range(nx):
        for j in range(nz):
            out.append(box(f'{prefix}{i}_{j}', (w - gap, 0.04, h - gap), (x0 + w * (i + 0.5), y, z0 + h * (j + 0.5)), mat, bevel=0.004))
    back = box(prefix + 'Back', (x1 - x0, 0.02, z1 - z0), (x0 + (x1 - x0) / 2, y - face * 0.03, z0 + (z1 - z0) / 2), M.plain('gapdark', (0.01, 0.01, 0.012), 0.8))
    out.append(back)
    return out


def lab(seed=4):
    """Containment laboratory, about 11 × 9 m. Origin at the room centre; back wall (tanks) at y = +3.6."""
    random.seed(seed)
    wall = M.painted('labwall', (0.085, 0.095, 0.1), rough=0.38, space='Object')
    trim = M.painted('trim', (0.03, 0.033, 0.036), rough=0.4, space='Object')
    steel = M.metal('steel', (0.5, 0.51, 0.52), rough=0.25, space='Object')
    floor = box('Floor', (14, 12, 0.1), (0, 0, -0.05), floor_material('labfloor', (0.075, 0.08, 0.085), (0.12, 0.42)))
    ceiling = box('Ceiling', (14, 12, 0.1), (0, 0, 3.45), M.plain('ceil', (0.03, 0.032, 0.035), 0.7))
    wall_panels('BackWall', -6, 6, 4.4, 0, 3.4, wall, face=-1)
    wall_panels('LeftWall', -6, 6, -4.6, 0, 3.4, wall, face=1)
    for x, face in ((-6.0, 1), (6.0, -1)):
        side = box(f'SideWall{x}', (0.1, 12, 3.4), (x, 0, 1.7), wall)
    # floor safety strip and skirting
    box('SafetyLine', (11, 0.08, 0.002), (0, 2.55, 0.001), M.paint_mark('yellow', (0.75, 0.55, 0.05)))
    box('Skirting', (12, 0.06, 0.12), (0, 4.36, 0.06), trim)
    # ceiling light bars and their area lights (cool, soft)
    # night shift: only a few ceiling bars are on, dimmed; the tanks and screens carry the room
    lightmat = M.emissive('ceilbar', (0.85, 0.93, 1.0), 4)
    offmat = M.plain('ceilbaroff', (0.15, 0.16, 0.17), 0.3)
    for x in (-3.0, 0.0, 3.0):
        for y in (-2.2, 1.4):
            on = (x, y) in ((-3.0, -2.2), (3.0, 1.4))
            box(f'Bar{x}_{y}', (2.2, 0.12, 0.04), (x, y, 3.38), lightmat if on else offmat)
            box(f'BarHousing{x}_{y}', (2.3, 0.2, 0.06), (x, y, 3.41), trim)
            if on:
                area(f'BarLight{x}_{y}', (x, y, 3.33), (x, y, 0), 35, 2.2, (0.82, 0.9, 1.0), size_y=0.15, spread=100)
    # specimen tanks against the back wall: glass, frames, glowing medium
    glass = bpy.data.materials.new('tankglass')
    glass.use_nodes = True
    g = glass.node_tree.nodes['Principled BSDF']
    g.inputs['Transmission Weight'].default_value = 1.0
    g.inputs['Roughness'].default_value = 0.03
    g.inputs['IOR'].default_value = 1.45
    g.inputs['Base Color'].default_value = (0.85, 0.95, 0.97, 1)
    liquid = tank_liquid('tankliquid')
    for k, x in enumerate((-3.2, 0.0, 3.2)):
        cylinder(f'TankGlass{k}', 0.55, 2.3, (x, 3.6, 1.35), glass, cap=False)
        cylinder(f'TankLiquid{k}', 0.5, 2.0, (x, 3.6, 1.3), liquid)
        cylinder(f'TankBase{k}', 0.68, 0.32, (x, 3.6, 0.16), trim)
        cylinder(f'TankCap{k}', 0.68, 0.36, (x, 3.6, 2.68), trim)
        cylinder(f'TankRing{k}', 0.6, 0.05, (x, 3.6, 0.33), steel)
        cylinder(f'TankRingTop{k}', 0.6, 0.05, (x, 3.6, 2.5), steel)
        # pipes into the ceiling
        cylinder(f'TankPipe{k}', 0.07, 0.6, (x + 0.3, 3.6, 3.1), steel)
        cylinder(f'TankPipe2{k}', 0.05, 0.6, (x - 0.3, 3.6, 3.1), steel)
        p = bpy.data.lights.new(f'TankGlow{k}', 'POINT')
        p.energy = 70
        p.color = (0.25, 0.95, 0.85)
        p.shadow_soft_size = 0.45
        po = bpy.data.objects.new(f'TankGlow{k}', p)
        bpy.context.collection.objects.link(po)
        po.location = (x, 3.6, 1.4)
        # a specimen silhouette inside: an organic dark shape
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=3, radius=0.22)
        for v in bm.verts:
            v.co *= 1 + 0.35 * math.sin(v.co.x * 23 + k) * math.cos(v.co.z * 17)
            v.co.z *= 2.3
        me = bpy.data.meshes.new(f'Specimen{k}')
        bm.to_mesh(me)
        bm.free()
        sp = bpy.data.objects.new(f'Specimen{k}', me)
        bpy.context.collection.objects.link(sp)
        sp.location = (x, 3.6, 1.35)
        me.materials.append(M.plain('specimen', (0.01, 0.025, 0.02), 0.35))
        for p_ in me.polygons:
            p_.use_smooth = True
    # monitoring console along the left wall (scene B)
    desk = M.painted('desk', (0.05, 0.053, 0.056), rough=0.38, space='Object')
    box('Console', (3.4, 0.8, 0.9), (-2.4, -3.9, 0.45), desk, bevel=0.01)
    box('ConsoleTop', (3.5, 0.9, 0.04), (-2.4, -3.85, 0.92), M.painted('desktop', (0.03, 0.032, 0.034), rough=0.3, space='Object'), bevel=0.01)
    box('ConsolePanel', (3.3, 0.35, 0.05), (-2.4, -3.65, 0.98), trim, bevel=0.01, rot=(math.radians(-18), 0, 0))
    for i in range(18):
        for j in range(3):
            col = (0.9, 0.5, 0.1) if (i * 7 + j) % 11 == 0 else (0.2, 0.8, 0.9)
            box(f'Key{i}_{j}', (0.05, 0.045, 0.012), (-3.85 + i * 0.17, -3.62 + j * 0.09, 1.0 + j * 0.03), M.emissive(f'key{col}', col, 1.2) if (i + j) % 4 == 0 else M.plain('keydark', (0.02, 0.02, 0.022), 0.5), rot=(math.radians(-18), 0, 0))
    for i, x in enumerate((-3.5, -2.4, -1.3)):
        screen(f'Monitor{i}', (0.95, 0.56), (x, -4.18, 1.55), (math.radians(-6), 0, 0), screen_image(f'mon{i}', 640, 380, seed + i, kind='graph'), 2.6)
    screen('WallDisplay', (2.6, 1.2), (-2.4, -4.5, 2.55), (0, 0, 0), screen_image('wall', 1024, 470, seed + 9, hue=(0.3, 0.85, 1.0)), 1.6)
    # lab bench in the middle with equipment
    box('Bench', (2.6, 0.9, 0.06), (2.6, -1.6, 0.92), M.painted('benchtop', (0.3, 0.31, 0.32), rough=0.3, space='Object'), bevel=0.01)
    for x in (1.0, 3.4):
        box(f'BenchLeg{x}', (0.08, 0.8, 0.9), (x + 0.4, -1.6, 0.45), steel, bevel=0.005)
    box('Centrifuge', (0.5, 0.45, 0.3), (3.2, -1.65, 1.1), M.painted('equip', (0.5, 0.51, 0.5), rough=0.3, space='Object'), bevel=0.03)
    box('Analyser', (0.6, 0.5, 0.45), (2.0, -1.6, 1.17), M.painted('equip2', (0.08, 0.085, 0.09), rough=0.35, space='Object'), bevel=0.02)
    screen('AnalyserScreen', (0.3, 0.18), (2.0, -1.86, 1.25), (math.radians(-10), 0, 0), screen_image('an', 320, 190, seed + 3, hue=(1.0, 0.6, 0.2)), 2.0)
    # a glass partition with a door frame on the right
    for k, x in enumerate((4.0, 5.6)):
        box(f'Mullion{k}', (0.08, 0.08, 3.4), (x, 1.0, 1.7), trim)
    pane = box('Partition', (1.5, 0.02, 3.3), (4.8, 1.0, 1.7), glass)
    haze('LabHaze', (12, 9.5, 3.4), (0, 0, 1.7), density=0.02)
    world('lab', (0.006, 0.008, 0.01), 0.4)


def hall(seed=7, length=46):
    """Large research hall: portal frames every 5 m, catwalk, containment pods, high light, deep haze.
    The walking axis runs along -Y from y = +4 towards the far end."""
    random.seed(seed)
    concrete = M.painted('hallconcrete', (0.14, 0.145, 0.15), rough=0.75, space='Object')
    steel = M.painted('hallsteel', (0.06, 0.064, 0.068), rough=0.45, space='Object')
    floor = box('HallFloor', (24, length + 10, 0.1), (0, -length / 2 + 4, -0.05), floor_material('hallfloor', (0.06, 0.063, 0.066), (0.2, 0.55)))
    W = 18
    H = 14
    for k in range(0, length // 5 + 2):
        y = 6 - k * 5
        for x in (-W / 2, W / 2):
            box(f'Column{k}{x}', (0.7, 0.9, H), (x, y, H / 2), steel, bevel=0.01)
        box(f'Beam{k}', (W + 0.7, 0.9, 1.0), (0, y, H - 0.5), steel, bevel=0.01)
        # light strips on the beams
        box(f'BeamLight{k}', (W - 2, 0.25, 0.05), (0, y, H - 1.03), M.emissive('hallstrip', (0.9, 0.95, 1.0), 1.5))
        if k % 2 == 0:
            area(f'BeamArea{k}', (0, y, H - 1.1), (0, y, 0), 60, W - 2, (0.85, 0.92, 1.0), size_y=0.3, spread=70)
    # walls
    for x in (-W / 2 - 0.6, W / 2 + 0.6):
        box(f'HallWall{x}', (0.3, length + 10, H), (x, -length / 2 + 4, H / 2), concrete)
    box('HallRoof', (W + 2, length + 10, 0.3), (0, -length / 2 + 4, H + 0.15), M.plain('roof', (0.02, 0.02, 0.022), 0.8))
    # far end: a huge bright gate (back light for silhouettes)
    box('Gate', (10, 0.2, 9), (0, -length + 3.8, 4.5), M.emissive('gatelight', (0.95, 0.85, 0.7), 2.2))
    area('GateLight', (0, -length + 4.5, 5), (0, 0, 1), 700, 9, (1.0, 0.85, 0.68), size_y=8, spread=100)
    # catwalk along the left side at 6 m
    box('Catwalk', (2.0, length + 4, 0.12), (-W / 2 + 1.4, -length / 2 + 4, 6.0), steel)
    box('CatwalkRail', (0.05, length + 4, 0.05), (-W / 2 + 2.35, -length / 2 + 4, 7.05), steel)
    for k in range(0, length, 2):
        box(f'Post{k}', (0.05, 0.05, 1.05), (-W / 2 + 2.35, 4 - k, 6.55), steel)
    # containment pods along the right side
    podglass = bpy.data.materials.new('podglass')
    podglass.use_nodes = True
    g = podglass.node_tree.nodes['Principled BSDF']
    g.inputs['Transmission Weight'].default_value = 1.0
    g.inputs['Roughness'].default_value = 0.05
    pod_light = M.emissive('podglow', (0.2, 0.75, 0.9), 1.2)
    for k in range(8):
        y = 1.5 - k * 5
        x = W / 2 - 2.6
        cylinder(f'PodBase{k}', 1.1, 0.6, (x, y, 0.3), steel)
        cylinder(f'PodGlass{k}', 0.95, 3.6, (x, y, 2.4), podglass, cap=False)
        cylinder(f'PodCore{k}', 0.75, 3.2, (x, y, 2.3), pod_light)
        cylinder(f'PodCap{k}', 1.1, 0.5, (x, y, 4.45), steel)
        p = bpy.data.lights.new(f'PodLight{k}', 'POINT')
        p.energy = 120
        p.color = (0.3, 0.8, 0.95)
        p.shadow_soft_size = 0.8
        po = bpy.data.objects.new(f'PodLight{k}', p)
        bpy.context.collection.objects.link(po)
        po.location = (x - 1.2, y, 2.4)
    # floor markings: walking lane
    for x in (-1.6, 1.6):
        box(f'Lane{x}', (0.1, length, 0.002), (x, -length / 2 + 4, 0.001), M.paint_mark('lane', (0.6, 0.45, 0.06)))
    # equipment crates and carts in the foreground for depth
    for k, (x, y) in enumerate(((-3.6, 2.2), (-4.4, -6.5), (3.8, -11), (-3.9, -17))):
        box(f'Crate{k}', (1.2, 0.9, 0.9 + 0.3 * (k % 2)), (x, y, 0.45 + 0.15 * (k % 2)), M.painted('crate', (0.12, 0.135, 0.125), rough=0.5, space='Object'), bevel=0.02)
    haze('HallHaze', (W + 1, length + 8, H), (0, -length / 2 + 4, H / 2), density=0.0035, anisotropy=0.7, color=(0.85, 0.88, 0.92))
    world('hall', (0.01, 0.012, 0.015), 0.5)


def tank_liquid(name):
    """Glowing culture medium: brighter towards the bottom, drifting cloudy density, rising streaks."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = 2.2
    n.inputs['Detail'].default_value = 4
    n.inputs['Distortion'].default_value = 0.3
    st = nt.nodes.new('ShaderNodeMapping')
    st.inputs['Scale'].default_value = (2.5, 2.5, 0.35)  # vertical streaks: rising medium
    nt.links.new(tc.outputs['Object'], st.inputs['Vector'])
    nt.links.new(st.outputs['Vector'], n.inputs['Vector'])
    grad = nt.nodes.new('ShaderNodeMapRange')
    grad.inputs['To Min'].default_value = 1.0
    grad.inputs['To Max'].default_value = 0.25
    nt.links.new(sep.outputs['Z'], grad.inputs['Value'])
    mul = nt.nodes.new('ShaderNodeMath')
    mul.operation = 'MULTIPLY'
    nt.links.new(grad.outputs['Result'], mul.inputs[0])
    cl = nt.nodes.new('ShaderNodeMapRange')
    cl.inputs['From Min'].default_value = 0.3
    cl.inputs['From Max'].default_value = 0.75
    cl.inputs['To Min'].default_value = 0.15
    cl.inputs['To Max'].default_value = 1.1
    nt.links.new(n.outputs['Fac'], cl.inputs['Value'])
    nt.links.new(cl.outputs['Result'], mul.inputs[1])
    b.inputs['Base Color'].default_value = (0.01, 0.05, 0.045, 1)
    b.inputs['Emission Color'].default_value = (0.1, 0.8, 0.7, 1)
    nt.links.new(mul.outputs[0], b.inputs['Emission Strength'])
    b.inputs['Roughness'].default_value = 0.15
    return m


def world(name, color, strength):
    w = bpy.data.worlds.new(name)
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs[0].default_value = (*color, 1)
    bg.inputs[1].default_value = strength
