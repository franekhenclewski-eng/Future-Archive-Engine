"""What Blender draws of a built character, as search trees over the triangles: which part goes through which (read by
acting_selftest.py and drawn_probe.py)."""
import bpy
from mathutils.bvhtree import BVHTree


def drawn_parts(rig):
    """The drawn helmet, the drawn trunk, hips and thighs with the belt and its pouches, and per side the drawn hand and
    forearm, as search trees over their triangles."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    parts = {'helmet': ([], []), 'body': ([], []), 'L': ([], []), 'R': ([], [])}
    for o in rig.children_recursive:
        if o.type != 'MESH' or o.hide_render or o.name.startswith('Tablet'):
            continue
        names = {g.index: g.name for g in o.vertex_groups if g.name in rig.data.bones}
        helmet = 'Helmet' in o.name or 'Visor' in o.name
        holder = o
        while holder.parent_type != 'BONE' and holder.parent and holder.parent != rig:
            holder = holder.parent
        held = holder.parent_bone if holder.parent_type == 'BONE' else ''
        ev = o.evaluated_get(dg)
        me = ev.to_mesh(preserve_all_data_layers=True, depsgraph=dg)
        me.calc_loop_triangles()
        part = []
        for v in me.vertices:
            g = max((g for g in v.groups if g.group in names), key=lambda g: g.weight, default=None)
            bone = names[g.group] if g else held
            arm = bone.startswith(('lowerarm', 'wrist', 'metacarpal', 'finger'))
            body = bone.startswith(('root', 'spine', 'pelvis', 'breast', 'upperleg'))
            part.append('helmet' if helmet else bone[-1] if arm else 'body' if body else None)
        for key, (vs, fs) in parts.items():
            tris = [t.vertices for t in me.loop_triangles if all(part[i] == key for i in t.vertices)]
            index = {i: len(vs) + k for k, i in enumerate(sorted({i for t in tris for i in t}))}
            vs.extend(ev.matrix_world @ me.vertices[i].co for i in index)
            fs.extend(tuple(index[i] for i in t) for t in tris)
        ev.to_mesh_clear()
    return {k: BVHTree.FromPolygons(v, f, all_triangles=True) for k, (v, f) in parts.items()}
