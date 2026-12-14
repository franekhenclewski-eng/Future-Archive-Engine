"""
Behaviour of the face correction profile's rig parts in Blender, on a small armature built here (no assets):
  blender -b --factory-startup --python-exit-code 1 --python tests/blender/face_corrections.py
Run by tests/face-corrections-blender.test.ts when Blender is installed. Prints PASS/FAIL <name> per test; exit 1 on
any failure.
"""
import json
import math
import os
import sys
import traceback
import types

import bpy
from mathutils import Vector

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
for d in ('src/engines/cycles/blender', 'src/engines/character-detail/blender'):
    sys.path.insert(0, os.path.join(REPO, d))
import head_export as hx  # noqa: E402  (first: it finds the character engine's vertex_labels.py by itself, as in the CLI)
sys.path.insert(0, os.path.join(REPO, 'src/engines/character/generation/blender'))
import appearance_gen as ag  # noqa: E402
import pose  # noqa: E402  (identity_asset's pose.reset: removes every constraint)

ag.ia = types.SimpleNamespace(pose=pose)
results = []
PARAMS = {'lidFollow': {'upper': {'up': 0.7, 'down': 0.75}, 'lower': {'up': 0.25, 'down': 0.4}}}


def test(fn):
    try:
        msg = fn() or ''
        results.append(True)
        print(f'PASS {fn.__name__} {msg}', flush=True)
    except Exception as e:  # noqa: BLE001
        results.append(False)
        print(f'FAIL {fn.__name__}: {e}', flush=True)
        traceback.print_exc()
    return fn


def make_rig():
    """head, eye.L/R (pointing forward, -Y) and the lid bones orbicularis03/04 with their heads at the eye centre."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm = bpy.data.armatures.new('Rig')
    rig = bpy.data.objects.new('Rig', arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    head = arm.edit_bones.new('head')
    head.head, head.tail = (0, 0, 1.5), (0, 0, 1.7)
    for s, x in (('L', 0.03), ('R', -0.03)):
        for name, tail in ((f'eye.{s}', (x, -0.1, 1.6)), (f'orbicularis03.{s}', (x, -0.095, 1.612)), (f'orbicularis04.{s}', (x, -0.095, 1.588))):
            b = arm.edit_bones.new(name)
            b.head, b.tail, b.parent = (x, -0.08, 1.6), tail, head
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig


def follow(c=PARAMS):
    rig = make_rig()
    r = ag.lid_follow(rig, c)
    return rig, r


def twist_x(rig, bone):
    """Signed rotation of a pose bone about world X against its rest (degrees; + turns -Y towards +Z: up)."""
    pb = rig.pose.bones[bone]
    q = (pb.matrix.to_3x3() @ pb.bone.matrix_local.to_3x3().inverted()).to_quaternion()
    return -2 * math.degrees(math.atan2(q.x, q.w))


def look(rig, deg, mode):
    """Both eyes pitched by deg (+ = up) about the axis the expression checks find, in the given rotation mode."""
    ax, sg = ag.axis_for(rig, ['eye.L', 'eye.R'], (0, 0, 1 if deg > 0 else -1))
    for s in ('L', 'R'):
        pb = rig.pose.bones[f'eye.{s}']
        e = [0.0, 0.0, 0.0]
        e['XYZ'.index(ax)] = math.radians(abs(deg)) * sg
        if mode == 'XYZ':
            pb.rotation_mode = 'XYZ'
            pb.rotation_euler = e
        else:
            pb.rotation_mode = 'QUATERNION'
            from mathutils import Euler
            pb.rotation_quaternion = Euler(e).to_quaternion()
    bpy.context.view_layer.update()


@test
def lid_follow_survives_pose_reset():
    # identity_asset pose.reset removes every constraint (IK and the like): the lid follow must not be one
    rig, _ = follow()
    rows = []
    for reset in ('pose.reset', 'euler reset'):
        if reset == 'pose.reset':
            pose.reset(rig)
        else:  # head_export / detail_views: every bone to Euler XYZ, zero
            for pb in rig.pose.bones:
                pb.rotation_mode = 'XYZ'
                pb.rotation_euler = (0, 0, 0)
        for deg, mode in ((15, 'QUATERNION'), (-15, 'XYZ')):
            look(rig, deg, mode)
            e, u, lo = twist_x(rig, 'eye.L'), twist_x(rig, 'orbicularis03.L'), twist_x(rig, 'orbicularis04.L')
            want_u = PARAMS['lidFollow']['upper']['up' if deg > 0 else 'down']
            want_l = PARAMS['lidFollow']['lower']['up' if deg > 0 else 'down']
            assert abs(e - deg) < 1e-3, f'eye {e} for {deg}'
            assert abs(u / e - want_u) < 1e-3, f'after {reset}, {deg} deg ({mode}): upper lid {u:.3f} deg, ratio {u / e:.3f}, want {want_u}'
            assert abs(lo / e - want_l) < 1e-3, f'after {reset}, {deg} deg ({mode}): lower lid {lo:.3f} deg, ratio {lo / e:.3f}, want {want_l}'
            rows.append(f'{reset} {deg:+d}: {round(u / e, 3)}/{round(lo / e, 3)}')
    return '; '.join(rows)


@test
def lid_follow_ignores_yaw():
    rig, _ = follow()
    ax, sg = ag.axis_for(rig, ['eye.L'], (1, 0, 0))
    ag.rotate_bone(rig, 'eye.L', ax, 20 * sg)
    bpy.context.view_layer.update()
    q = rig.pose.bones['orbicularis03.L'].matrix.to_3x3() @ rig.pose.bones['orbicularis03.L'].bone.matrix_local.to_3x3().inverted()
    a = math.degrees(q.to_quaternion().angle)
    assert a < 0.5, f'upper lid turned {a:.3f} deg for a 20 deg yaw'
    return f'upper lid {a:.4f} deg for a 20 deg yaw'


@test
def measure_lid_follow_is_signed():
    # a lid that turns against the eye must read negative (the unsigned angle ratio read it as following)
    c = {'lidFollow': {'upper': {'up': 0.7, 'down': 0.75}, 'lower': {'up': 0.25, 'down': -0.4}}}
    rig, _ = follow(c)
    m = ag.measure_lid_follow(rig)
    assert m['orbicularis04.L']['down'] == -0.4, m['orbicularis04.L']
    assert m['orbicularis03.L']['up'] == 0.7 and m['orbicularis03.R']['down'] == 0.75, m
    return json.dumps({k: (v['up'], v['down']) for k, v in m.items()})


@test
def axis_for_reads_the_rest_pose():
    # the eyes left posed by a previous state (10 deg down, one of the search's own candidates): the down search must
    # still find down, scored against the rest pose (the 1.0.0 bug read the reference from the posed rig)
    rig = make_rig()
    up = ag.axis_for(rig, ['eye.L', 'eye.R'], (0, 0, 1))
    for b in ('eye.L', 'eye.R'):
        ag.rotate_bone(rig, b, up[0], -10 * up[1])
    bpy.context.view_layer.update()
    down = ag.axis_for(rig, ['eye.L', 'eye.R'], (0, 0, -1))
    assert down[0] == up[0] and down[1] == -up[1], f'up {up}, down {down}'
    t0 = rig.pose.bones['eye.L'].tail.z
    ag.rotate_bone(rig, 'eye.L', down[0], 10 * down[1])
    bpy.context.view_layer.update()
    assert rig.pose.bones['eye.L'].tail.z < t0, 'the down axis does not lower the gaze'
    return f'up {up}, down {down}'


@test
def head_export_counts_driven_lids_as_eye_driven():
    plain = make_rig()
    assert hx.eye_driven(plain) == {'eye.L', 'eye.R'}, hx.eye_driven(plain)
    rig, _ = follow()
    got = hx.eye_driven(rig)
    assert got == {'eye.L', 'eye.R', 'orbicularis03.L', 'orbicularis03.R', 'orbicularis04.L', 'orbicularis04.R'}, got
    return ', '.join(sorted(got))


@test
def dominant_labels_is_shared():
    """One dominant_labels (vertex_labels.py) for appearance_gen's mouth pocket and head_export's skin subset: largest
    weight wins, a tie keeps the group listed first on the vertex, a vertex in no group gets ''. A membership of weight
    0 labels nothing (PR #6 review; the two copies it replaced labelled it): '' when it is the vertex's only one, and
    the group of positive weight when that is listed after it."""
    import vertex_labels
    assert ag.dominant_labels is vertex_labels.dominant_labels and hx.dominant_labels is vertex_labels.dominant_labels
    bpy.ops.wm.read_factory_settings(use_empty=True)
    me = bpy.data.meshes.new('labels')
    me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0), (2, 0, 0), (2, 1, 0), (3, 0, 0)], [], [(0, 1, 3, 2)])
    obj = bpy.data.objects.new('labels', me)
    bpy.context.scene.collection.objects.link(obj)
    a, b = obj.vertex_groups.new(name='head'), obj.vertex_groups.new(name='jaw')
    a.add([0], 0.3, 'REPLACE')
    b.add([0], 0.7, 'REPLACE')
    a.add([1], 0.5, 'REPLACE')
    b.add([1], 0.5, 'REPLACE')
    b.add([2], 0.5, 'REPLACE')
    a.add([2], 0.5, 'REPLACE')
    a.add([3], 0.0, 'REPLACE')
    a.add([5], 0.0, 'REPLACE')
    b.add([5], 0.0, 'REPLACE')
    a.add([6], 0.0, 'REPLACE')
    b.add([6], 0.2, 'REPLACE')
    assert [g.group for g in me.vertices[6].groups] == [a.index, b.index]
    got = vertex_labels.dominant_labels(obj)
    assert got == ['jaw', 'head', 'jaw', '', '', '', 'jaw'], got
    return ', '.join(repr(x) for x in got)


@test
def lid_follow_rule_is_data_on_the_rig():
    plain = make_rig()
    assert ag.LID_FOLLOW_PROPERTY not in plain.keys()
    rig, _ = follow()
    rule = json.loads(rig[ag.LID_FOLLOW_PROPERTY])
    assert sorted(r['lid'] for r in rule) == ['orbicularis03.L', 'orbicularis03.R', 'orbicularis04.L', 'orbicularis04.R'], rule
    return f'{len(rule)} rules'


@test
def sweep_poses_carry_the_lid_follow():
    states = ag.sweep_states({'yawDeg': 25, 'pitchDeg': 20, 'stepDeg': 5})
    assert states[0] == (0.0, 0.0) and len(states) == 19, states
    for want in ((20, 0), (-20, 0), (0, 15), (0, -15), (25, 0), (0, -20)):
        assert want in states, want
    rig, _ = follow()
    rows = []
    for pitch in (15, -15):
        ag.pose_eyes(rig, 0, pitch)
        e, u = twist_x(rig, 'eye.L'), twist_x(rig, 'orbicularis03.L')
        want = PARAMS['lidFollow']['upper']['up' if pitch > 0 else 'down']
        assert abs(e - pitch) < 1e-3, f'eye {e} for pitch {pitch}'
        assert abs(u / e - want) < 1e-3, f'upper lid ratio {u / e} for pitch {pitch}, want {want}'
        rows.append(f'pitch {pitch:+d}: upper {u / e:.3f}')
    ag.pose_eyes(rig, 20, 0)
    g = rig.pose.bones['eye.L'].matrix.to_3x3().col[1]
    assert abs(math.degrees(math.atan2(g.x, -g.y))) > 19.9 and abs(g.z) < 1e-6, f'yaw 20 gaze {tuple(g)}'
    pose.reset(rig)
    return '; '.join(rows)


def eye_scene(pivot_back):
    """make_rig plus an eye mesh (per side an inner sphere r 12 mm and an outer one r 12.1 mm, centred `pivot_back` in
    front of the eye bone head, so a yaw moves the eye sideways) and a skin mesh on the head: vertex 0 just temporal of
    the left eye (0.3 mm off the outer sphere), and a large triangle in front of the eye whose corners are 0.2 mm off the
    sphere and whose middle dips into it."""
    import bmesh
    from mathutils import Matrix
    rig = make_rig()
    me = bpy.data.meshes.new('eyes')
    bm = bmesh.new()
    centres = {}
    for s, x in (('L', 0.03), ('R', -0.03)):
        c = Vector((x, -0.08 - pivot_back, 1.6))
        centres[s] = c
        for r in (0.012, 0.0121):
            bmesh.ops.create_uvsphere(bm, u_segments=96, v_segments=48, radius=r, matrix=Matrix.Translation(c))
    bm.to_mesh(me)
    bm.free()
    eyes = bpy.data.objects.new('eyes', me)
    bpy.context.scene.collection.objects.link(eyes)
    for s in ('L', 'R'):
        eyes.vertex_groups.new(name=f'eye.{s}').add([v.index for v in me.vertices if (v.co.x > 0) == (s == 'L')], 1.0, 'REPLACE')
    c, ro = centres['L'], 0.0121
    side = c + Vector((ro + 0.0003, 0, 0))
    # a triangle 8 mm across in front of the eye, its corners 0.2 mm off the sphere
    corners = []
    for k in range(3):
        a = math.radians(90 + 120 * k)
        d = Vector((0.0046 * math.cos(a), 0, 0.0046 * math.sin(a)))
        n = Vector((d.x, -math.sqrt(ro * ro - d.length_squared), d.z)).normalized()
        corners.append(c + n * (ro + 0.0002))
    skin = bpy.data.meshes.new('skin')
    skin.from_pydata([side, side + Vector((0.004, 0, 0.002)), side + Vector((0.004, 0, -0.002))] + corners, [], [(0, 1, 2), (3, 4, 5)])
    body = bpy.data.objects.new('body', skin)
    bpy.context.scene.collection.objects.link(body)
    body.parent = rig
    body.vertex_groups.new(name='head').add(list(range(6)), 1.0, 'REPLACE')
    body.modifiers.new('Armature', 'ARMATURE').object = rig
    proxies = {'eyes': {'obj': eyes, 'faces': [tuple(p.vertices) for p in me.polygons]}}
    return rig, body, proxies, centres


def swept_clearance(rig, body, centre, r, yaws, tri=None):
    """The smallest distance (mm) of the skin vertices, or of the triangle's samples, outside the posed sphere (centre
    turned with the left eye bone) over the yaws."""
    pb = rig.pose.bones['eye.L']
    X = [Vector(v.co) for v in body.data.vertices]
    if tri is not None:
        n = 8
        X = [sum((X[t] * w for t, w in zip(tri, (i / n, j / n, (n - i - j) / n))), Vector()) for i in range(n + 1) for j in range(n + 1 - i)]
    best = math.inf
    for yaw in yaws:
        ag.pose_eyes(rig, yaw, 0)
        M = pb.matrix @ pb.bone.matrix_local.inverted()
        cc = M @ centre
        best = min(best, min((x - cc).length - r for x in X))
    pose.reset(rig)
    return best * 1000


@test
def lid_lining_clears_the_eye_over_the_sweep():
    # rest-only (the 1.1.0 draft: sweep of the neutral pose only) leaves the skin inside the eye turned 20 deg; with the
    # sweep it stays outside in every yaw up to 20 deg (checked at 1 deg steps), and the triangle's middle clears too
    yaws = range(-20, 21)
    rig, body, proxies, centres = eye_scene(0.002)
    before = swept_clearance(rig, body, centres['L'], 0.0121, yaws)
    rest_only = {'lidLining': {'clearanceMm': 0.1, 'falloffMm': 0, 'sweep': {'yawDeg': 0, 'pitchDeg': 0, 'stepDeg': 5}}}
    ag.correct_lid_lining(body, proxies, rig, rest_only)
    after_rest = swept_clearance(rig, body, centres['L'], 0.0121, yaws)
    assert after_rest < -0.2, f'rest-only correction left {after_rest:.3f} mm (expected the yaw to reach into the skin)'
    rig, body, proxies, centres = eye_scene(0.002)
    tri_before = swept_clearance(rig, body, centres['L'], 0.0121, [0], tri=(3, 4, 5))
    assert tri_before < -0.5, f'the test triangle does not dip into the eye ({tri_before:.3f} mm)'
    swept = {'lidLining': {'clearanceMm': 0.1, 'falloffMm': 0, 'sweep': {'yawDeg': 20, 'pitchDeg': 0, 'stepDeg': 5}}}
    out = ag.correct_lid_lining(body, proxies, rig, swept)
    after = swept_clearance(rig, body, centres['L'], 0.0121, yaws)
    tri_after = swept_clearance(rig, body, centres['L'], 0.0121, yaws, tri=(3, 4, 5))
    assert after > 0.0, f'skin still {after:.3f} mm inside the turned eye ({out})'
    assert tri_after > 0.0, f'triangle middle {tri_after:.3f} mm inside the eye ({out})'
    assert out['L']['sweptMinAfterMm'] >= 0.09, out
    return f'vertices {before:.2f} -> rest-only {after_rest:.2f} / swept {after:.2f} mm; triangle {tri_before:.2f} -> {tri_after:.2f} mm; {out["L"]}'


def socket_scene(pivot_back):
    """make_rig plus eye_scene's eyes and a socket lining around the left eye: a 2 mm quad nasal of it (toward the
    midline, -X) 80 deg off the gaze and 3 mm off the outer sphere, facing the eye centre, and the same quad temporal
    (+X). Returns rig, body, proxies, eye centre."""
    rig, body, proxies, centres = eye_scene(pivot_back)
    c, ro = centres['L'], 0.0121
    g = Vector((0, -1, 0))
    quads = []
    for lat in (Vector((-1, 0, 0)), Vector((1, 0, 0))):
        a = math.radians(80)
        d = (g * math.cos(a) + lat * math.sin(a)).normalized()
        u = Vector((0, 0, 1))
        w = d.cross(u).normalized()
        q = [c + d * (ro + 0.003) + (u * su + w * sw) * 0.001 for su, sw in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        n = sum((q[i].cross(q[(i + 1) % 4]) for i in range(4)), Vector())
        if n.dot(c - sum(q, Vector()) / 4) < 0:
            q.reverse()
        quads.append(q)
    me = bpy.data.meshes.new('socket')
    me.from_pydata(quads[0] + quads[1], [], [(0, 1, 2, 3), (4, 5, 6, 7)])
    body.data = me
    body.vertex_groups.clear()
    body.vertex_groups.new(name='head').add(list(range(8)), 1.0, 'REPLACE')
    return rig, body, proxies, c


SOCKET_PULL = {'lidLining': {'clearanceMm': 0.1, 'falloffMm': 2, 'sweep': {'yawDeg': 25, 'pitchDeg': 20, 'stepDeg': 5}},
               'socketPull': {'reachMm': 5, 'facingCos': 0.85, 'nasalDeg': [45, 90], 'targetMm': 0.6, 'maxPullMm': 3.5,
                              'falloffMm': 1.5, 'clearanceMm': 0.25, 'backoff': 0.6, 'rounds': 6}}


@test
def socket_pull_closes_the_nasal_gap_within_the_sweep():
    # eye centred on its pivot (a turn does not move the sphere): the nasal lining comes to the target gap, the
    # temporal one stays where it was
    rig, body, proxies, c = socket_scene(0.0)
    X0 = [Vector(v.co) for v in body.data.vertices]
    out = ag.socket_pull(body, proxies, rig, SOCKET_PULL)
    X1 = [Vector(v.co) for v in body.data.vertices]
    gaps = [((x - c).length - 0.012) * 1000 for x in X1]
    assert all(abs(g - 0.6) < 0.02 for g in gaps[:4]), f'nasal gaps {gaps[:4]} ({out})'
    assert all((a - b).length < 1e-9 for a, b in zip(X0[4:], X1[4:])), f'temporal lining moved ({out})'
    # eye centre 2 mm in front of the pivot: a nasal turn moves the globe toward the lining, so the pull stops short
    # and the lining stays clear of the eye over the whole sweep (1 deg steps)
    rig, body, proxies, c = socket_scene(0.002)
    out2 = ag.socket_pull(body, proxies, rig, SOCKET_PULL)
    X2 = [Vector(v.co) for v in body.data.vertices]
    g2 = [((x - c).length - 0.012) * 1000 for x in X2[:4]]
    swept = swept_clearance(rig, body, c, 0.0121, range(-25, 26))
    assert out2['reducedVertices'] > 0, out2
    assert all(0.6 < g < 2.9 for g in g2), f'nasal gaps {g2} ({out2})'
    assert swept >= 0.2, f'lining {swept:.3f} mm off the turned eye ({out2})'
    return f'centred: nasal gap 3.1 -> {min(gaps[:4]):.2f} mm; offset pivot: -> {min(g2):.2f}-{max(g2):.2f} mm, swept clearance {swept:.2f} mm, reduced {out2["reducedVertices"]}'


@test
def socket_pull_holds_the_lid_margin():
    # the nasal quad's upper edge is also the edge of a face that is not lining (a 2 mm strip standing radially out
    # from the eye, its normal across the gaze): those two vertices are the lid margin and must not move; the quad's
    # lower edge, 2 mm behind the margin (beyond falloffMm 1.5), is pulled to the target gap as without a margin
    rig, body, proxies, c = socket_scene(0.0)
    me = body.data
    X0 = [Vector(v.co) for v in me.vertices]
    top = sorted(range(4), key=lambda i: X0[i].z)[2:]
    low = sorted(range(4), key=lambda i: X0[i].z)[:2]
    out_dirs = [(X0[i] - c).normalized() for i in top]
    verts = [tuple(v) for v in X0] + [tuple(X0[i] + d * 0.002) for i, d in zip(top, out_dirs)]
    faces = [tuple(p.vertices) for p in me.polygons] + [(top[0], top[1], 9, 8)]
    me2 = bpy.data.meshes.new('socket-margin')
    me2.from_pydata(verts, [], faces)
    body.data = me2
    body.vertex_groups.clear()
    body.vertex_groups.new(name='head').add(list(range(len(verts))), 1.0, 'REPLACE')
    out = ag.socket_pull(body, proxies, rig, SOCKET_PULL)
    X1 = [Vector(v.co) for v in body.data.vertices]
    assert out['L']['marginVertices'] == 2, out
    moved_margin = max((X1[i] - X0[i]).length for i in top) * 1000
    assert moved_margin < 1e-6, f'margin moved {moved_margin:.4f} mm ({out})'
    g_low = [((X1[i] - c).length - 0.012) * 1000 for i in low]
    assert all(abs(g - 0.6) < 0.02 for g in g_low), f'lower edge gaps {g_low} ({out})'
    assert all((X1[i] - X0[i]).length < 1e-9 for i in range(4, len(X0))), f'temporal lining moved ({out})'
    return f'margin vertices {out["L"]["marginVertices"]}, moved {moved_margin:.4f} mm; lower edge gap -> {min(g_low):.2f}-{max(g_low):.2f} mm'


ok = all(results) and len(results) == 11
print(f'FAE_FACE_CORRECTIONS {"OK" if ok else "FAILED"} {sum(results)}/{len(results)}', flush=True)
sys.exit(0 if ok else 1)
