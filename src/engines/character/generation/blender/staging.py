"""
Staging props for still frames of a posed character (internal Stage 2 Part IV, global stage 3): a seat under a sitting
body and a desk in front of it, sized from the posed rig and mesh. Used by the visual benchmark (the sit posture) and
the storyboard test (storyboard_frames.py). Props for the picture, not contact solves: the pose is never changed to meet
them (docs/character-system/STORYBOARD_TEST.md).
"""
import bpy
from mathutils import Vector


def box(name, lo, hi, colour, roughness=0.7):
    """An axis-aligned box from corner lo to corner hi, with a plain material (linear RGB)."""
    V = [(x, y, z) for z in (lo[2], hi[2]) for y in (lo[1], hi[1]) for x in (lo[0], hi[0])]
    F = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(V, [], F)
    ob = bpy.data.objects.new(name, me)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*colour, 1)
    bsdf.inputs['Roughness'].default_value = roughness
    me.materials.append(m)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def bounds(meshes):
    """World-space bounds (lo, hi) of the meshes as posed (evaluated)."""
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


def posed_points(meshes):
    dg = bpy.context.evaluated_depsgraph_get()
    out = []
    for o in meshes:
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        out.extend(ev.matrix_world @ v.co for v in me.vertices)
        ev.to_mesh_clear()
    return out


def hips_knees(rig):
    pb = rig.pose.bones
    mw = rig.matrix_world
    hips = [mw @ pb[f'upperleg01.{s}'].head for s in ('L', 'R') if f'upperleg01.{s}' in pb]
    knees = [mw @ pb[f'lowerleg01.{s}'].head for s in ('L', 'R') if f'lowerleg01.{s}' in pb]
    if len(hips) < 2 or len(knees) < 2:
        return None
    return hips, knees


def seat_for(rig, meshes, z_floor):
    """A block under the back of the thighs, its top at the lowest point of the posed body there (contact, no gap),
    from the floor up. It is sampled under the thighs only and is no wider than them: the hands hang beside the thighs
    in the sit pose and the seat must not swallow them. Returns (object, info) or None."""
    hk = hips_knees(rig)
    if hk is None:
        return None
    hips, knees = hk
    hip = (hips[0] + hips[1]) / 2
    knee = (knees[0] + knees[1]) / 2
    half_s = abs(hips[0].x - hips[1].x) / 2 + 0.05
    half_w = half_s + 0.02
    # the character faces -Y: behind the hips is +Y, the knees are at -Y
    y_back, y_front = hip.y + 0.12, hip.y + 0.6 * (knee.y - hip.y)
    lo_y, hi_y = min(y_back, y_front), max(y_back, y_front)
    zs = [p.z for p in posed_points(meshes) if abs(p.x - hip.x) < half_s and lo_y < p.y < hi_y and p.z > z_floor + 0.05]
    if not zs:
        return None
    top = min(zs)
    ob = box('fae_seat', (hip.x - half_w, lo_y, z_floor), (hip.x + half_w, hi_y, top), (0.09, 0.09, 0.095))
    return ob, {'topZ': round(top - z_floor, 4), 'widthM': round(2 * half_w, 3), 'depthM': round(hi_y - lo_y, 3)}


def desk_for(rig, meshes, z_floor, pose):
    """Furniture in front of the character, from its posed mesh. Sitting: a desk in front of the knees, its top 0.17 m
    above the thighs, a slab on a panel at its far edge. Reaching: a wall panel 4 cm beyond the fingertips of the
    reaching right hand, centred on the hand (a control to reach for). Returns (objects, info) or None."""
    pts = posed_points(meshes)
    mw = rig.matrix_world
    pb = rig.pose.bones
    colour = (0.32, 0.30, 0.27)
    if pose == 'reach' and 'wrist.R' in pb:
        w = mw @ pb['wrist.R'].head
        hand = [p for p in pts if (p - w).length < 0.25 and p.y < w.y]
        if not hand:
            return None
        tip = min(p.y for p in hand)
        y1 = tip - 0.04
        panel = box('fae_panel', (w.x - 0.4, y1 - 0.05, z_floor), (w.x + 0.4, y1, w.z + 0.5), colour, 0.5)
        return [panel], {'kind': 'wall panel', 'gapToFingertipsM': 0.04, 'centre': [round(w.x, 3), round(w.z - z_floor, 3)]}
    hk = hips_knees(rig)
    if hk is None:
        return None
    _, knees = hk
    knee = (knees[0] + knees[1]) / 2
    thigh_top = max(p.z for p in pts if abs(p.y - knee.y) < 0.12 and abs(p.x - knee.x) < 0.25)
    top = thigh_top + 0.17
    front = min(p.y for p in pts if thigh_top - 0.1 < p.z < top + 0.3)
    y_near = front - 0.04
    slab = box('fae_desk', (knee.x - 0.6, y_near - 0.7, top - 0.04), (knee.x + 0.6, y_near, top), colour, 0.5)
    leg = box('fae_desk_panel', (knee.x - 0.6, y_near - 0.7, z_floor), (knee.x + 0.6, y_near - 0.66, top - 0.04), colour, 0.5)
    return [slab, leg], {'kind': 'desk', 'topZ': round(top - z_floor, 4), 'clearOverThighsM': 0.13}
