"""Stage III Part I (global stage 4) technology audit: Blender's cloth solver on the cloth scenes of run-rapier-ext.mjs.

    blender --factory-startup -b --python-exit-code 1 --python scripts/physics-audit/blender_cloth.py -- <out.json>

Scenes: a 1 m square of 25x25 vertices (200 g) pinned at two corners, hanging 4 s; the same square draped over a
fixed sphere (r = 0.3 m, centre 1 m up). Blender is Z-up: the cloth lies in the XY plane.
Reports the largest structural edge strain every 0.25 s, sphere clearance, wall time, and a repeat-run hash.
"""

import hashlib
import json
import math
import struct
import sys
import time

import bpy

FPS = 24
SECONDS = 4
N = 25


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.fps = FPS
    s.frame_start = 1
    s.frame_end = FPS * SECONDS + 1
    s.gravity = (0, 0, -9.81)
    return s


def grid(z, pinned):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=N - 1, y_subdivisions=N - 1, size=1, location=(0, 0, z))
    ob = bpy.context.object
    if pinned:
        g = ob.vertex_groups.new(name="pin")
        corners = [i for i, v in enumerate(ob.data.vertices) if v.co.y > 0.499 and abs(abs(v.co.x) - 0.5) < 1e-6]
        g.add(corners, 1.0, "REPLACE")
    m = ob.modifiers.new("cloth", "CLOTH")
    c = m.settings
    c.mass = 0.2 / (N * N)  # kg per vertex: 200 g/m²
    c.quality = 5
    c.tension_stiffness = 15
    c.compression_stiffness = 15
    c.shear_stiffness = 5
    c.bending_stiffness = 0.5
    c.air_damping = 0  # no air drag: the other candidates have none, and a light cloth would barely fall
    if pinned:
        c.vertex_group_mass = "pin"
    m.collision_settings.use_self_collision = True
    m.collision_settings.distance_min = 0.005
    m.point_cache.frame_end = FPS * SECONDS + 1
    return ob


def edges_rest(ob):
    me = ob.data
    out = []
    for e in me.edges:
        a, b = e.vertices
        out.append((a, b, (me.vertices[a].co - me.vertices[b].co).length))
    return out


def run(ob, rest, sphere=None):
    s = bpy.context.scene
    strains = []
    t0 = time.perf_counter()
    last = None
    for f in range(1, s.frame_end + 1):
        s.frame_set(f)
        if f % (FPS // 4) == 1 and f > 1:
            dg = bpy.context.evaluated_depsgraph_get()
            me = ob.evaluated_get(dg).to_mesh()
            co = [ob.matrix_world @ v.co for v in me.vertices]
            worst = max((co[a] - co[b]).length / r - 1 for a, b, r in rest)
            strains.append(round(worst, 4))
            last = co
            ob.evaluated_get(dg).to_mesh_clear()
    wall = time.perf_counter() - t0
    flat = [c for v in last for c in v]
    out = {
        "maxStructuralStrainEverySecondQuarter": strains,
        "wallMs": round(wall * 1000),
        "minZ": min(v.z for v in last),
        "hash": hashlib.sha256(struct.pack(f"<{len(flat)}d", *flat)).hexdigest()[:16],
        "nan": any(not math.isfinite(c) for c in flat),
    }
    if sphere:
        out["minClearanceToSphere"] = min((v - sphere).length for v in last) - 0.3
    return out


def hang():
    reset()
    ob = grid(2.0, True)
    return run(ob, edges_rest(ob))


def drape():
    from mathutils import Vector

    reset()
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.3, location=(0, 0, 1), segments=48, ring_count=24)
    sp = bpy.context.object
    sp.modifiers.new("collision", "COLLISION")
    sp.collision.thickness_outer = 0.005
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
    bpy.context.object.modifiers.new("collision", "COLLISION")
    ob = grid(1.45, False)
    return run(ob, edges_rest(ob), Vector((0, 0, 1)))


res = {"blender": bpy.app.version_string, "fps": FPS, "quality": 5, "scenes": {}}
res["scenes"]["clothHang"] = hang()
res["scenes"]["clothHangRepeat"] = hang()
res["scenes"]["clothDrapeSphere"] = drape()
out = sys.argv[sys.argv.index("--") + 1]
with open(out, "w") as fh:
    json.dump(res, fh, indent=2)
print(json.dumps(res))
