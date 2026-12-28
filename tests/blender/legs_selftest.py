"""
legs.py (src/engines/cycles/blender/legs.py) on a built cinematic rig:
  FAE_MAKEHUMAN_DIR=... blender -b --factory-startup --python-exit-code 1 --python tests/blender/legs_selftest.py [-- <identity>]
Run by tests/cycles-locomotion-blender.test.ts when the production Blender and the MakeHuman assets are installed.
Prints PASS/FAIL <name> per test; exit 1 on any failure.

  rest_stance       the rest pose's own targets give the rest feet and hips; the knees go a few mm into the plane of the plan
  ik_exact          random reachable targets: the evaluated ankle is on its target, the knee where the plan has it, the foot
                    has exactly the plan's sole orientation, the knee is a hinge and the twist bones stay at rest
  toe_bend          the toe segment turns rigidly about the MTP line by the plan's toe angle
  out_of_reach      a target beyond the leg is reported as a miss of exactly the excess, never hidden
  measure           the measured foot and leg are plausible and the probe's reference points sit on the rest sole
  sole_samples      the probe follows two heel, four foot and four toe vertices of the drawn sole, medial before lateral and
                    rear before front, all on the rest sole; a foot that draws nothing has no value anywhere
  not_in_picture    a boot that Cycles does not draw (seven ways to hide it) has no value anywhere
"""
import faulthandler
import math
import os
import random
import sys
import traceback

import bpy
from mathutils import Matrix, Quaternion, Vector

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
faulthandler.dump_traceback_later(240, file=sys.__stderr__)  # a run that stands still says where, before its test ends it (280 s)
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path.insert(0, os.path.join(REPO, 'src/engines/cycles/blender'))
import builder  # noqa: E402
import contact_probe  # noqa: E402
import legs  # noqa: E402
import pose  # noqa: E402

IDENT = (sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [None])[0] or 'researcher-hb04'
results = []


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


bpy.ops.wm.read_factory_settings(use_empty=True)
RIG, _suit, _parts = builder.build(IDENT, name='Probe')
MEAS = legs.measure(RIG)
REST = legs.Rest(RIG, MEAS['soleZ'])
ROOT = [0.3, 0.12, -0.4]
HEADING = 0.7


def sole_quat(h, pitch=0.0, roll=0.0):
    """A contract sole quaternion [x, y, z, w] (y-up), as a print on ground that is tilted sideways makes it (printQuat of
    gait/frame.ts): yaw h about +y, then the roll of the ground, then the pitch of the foot on it (qPitch: -pitch about +x,
    > 0 = toes up)."""
    q = Quaternion((0, 1, 0), h) @ Quaternion((0, 0, 1), roll) @ Quaternion((1, 0, 0), -pitch)
    return [q.x, q.y, q.z, q.w]


def place():
    pose.reset(RIG)
    pelvis = {'offset': [0.0, MEAS['restLeg']['hipHeight'], 0.0], 'yaw': 0.0, 'list': 0.0}
    legs.place(RIG, REST, ROOT, HEADING, pelvis)
    bpy.context.view_layer.update()


def world_y_up(v):
    return Vector((v.x, v.z, -v.y))


def rest_target(s):
    """The ankle and sole of side s in the placed rest pose (world, y-up contract values)."""
    mw = RIG.matrix_world
    ankle = world_y_up(mw @ RIG.data.bones[f'foot.{s}'].head_local)
    return [ankle.x, ankle.y, ankle.z], sole_quat(HEADING)


def evaluated():
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    return RIG.evaluated_get(dg).pose.bones, RIG.matrix_world.copy()


def plan_knee(hip, ankle, yaw, thigh, shin):
    """The knee of the plan (kneeOf, src/engines/character/gait/pelvis.ts), written out here from the contract's values: it
    bends toward the yaw of the print, whatever the ground rolls the foot and however far its heel is up."""
    w = ankle - hip
    d = min(max(w.length, abs(thigh - shin) + 1e-9), thigh + shin)
    w.normalize()
    f = Vector((math.sin(yaw), 0, math.cos(yaw)))
    n = (f - w * f.dot(w)).normalized()
    c = max(-1.0, min(1.0, (thigh * thigh + d * d - shin * shin) / (2 * thigh * d)))
    return hip + (w * c + n * math.sqrt(1 - c * c)) * thigh


@test
def rest_stance():
    """The rest stance: hips, ankles, feet and toes stay where they are; the knees move into the plane of the plan."""
    place()
    rest_knee = {s: world_y_up(RIG.matrix_world @ REST.side[s]['K']) for s in 'LR'}
    for s in 'LR':
        ankle, q = rest_target(s)
        miss = legs.solve_leg(RIG, REST, s, ankle, q, 0.0)
        assert miss < 1e-7, f'{s}: miss {miss}'
    pb, mw = evaluated()
    worst = moved = turned = 0.0
    for b in RIG.data.bones:
        delta = pb[b.name].matrix @ b.matrix_local.inverted()
        if any(b.name.startswith(k) for k in ('upperleg', 'lowerleg')):
            turned = max(turned, math.degrees(delta.to_quaternion().angle))
            continue
        worst = max(worst, max(abs(x - y) for ra, rb in zip(delta, Matrix.Identity(4)) for x, y in zip(ra, rb)))
    for s in 'LR':
        moved = max(moved, (world_y_up(mw @ pb[f'lowerleg01.{s}'].head) - rest_knee[s]).length)
    assert worst < 1e-5, f'a bone beside the legs is off its rest by {worst}'
    # the leg is nearly straight at rest, so its plane turns it by little, and it is not twisted
    assert moved < 0.012 and turned < 2.0, f'the knee moves by {moved * 1000:.1f} mm, the leg turns by {turned:.2f} deg'
    return f'max deviation {worst:.2e}, knees {moved * 1000:.1f} mm and {turned:.2f} deg from the rest rig'


@test
def ik_exact():
    rnd = random.Random(7)
    worst_pos = worst_rot = worst_hinge = worst_knee = 0.0
    for k in range(40):
        place()
        # the hips list by up to 6 degrees in a walk: the plane of the knee is upright in the world, not in the pelvis
        RIG.rotation_euler.y = math.radians((k % 5 - 2) * 3)
        bpy.context.view_layer.update()
        for s in 'LR':
            ankle, _q = rest_target(s)
            # within reach: up to 25 cm forward/back, 8 cm sideways, 22 cm up; pitch -30..45 deg, roll +-6 deg, yaw +-25
            fwd = Vector((math.sin(HEADING), 0, math.cos(HEADING)))
            left = Vector((math.cos(HEADING), 0, -math.sin(HEADING)))
            t = Vector(ankle) + fwd * rnd.uniform(-0.25, 0.25) + left * rnd.uniform(-0.08, 0.08) + Vector((0, rnd.uniform(0.0, 0.22), 0))
            # the rest leg is nearly straight: keep the target within 97 % of the leg's length from the hip
            hip = world_y_up(RIG.matrix_world @ REST.side[s]['H'])
            reach = 0.97 * (REST.side[s]['l1'] + REST.side[s]['l2'])
            if (t - hip).length > reach:
                t = hip + (t - hip).normalized() * reach
            yaw = HEADING + math.radians(rnd.uniform(-25, 25))
            q = sole_quat(yaw, math.radians(rnd.uniform(-30, 45)), math.radians(rnd.uniform(-6, 6)))
            miss = legs.solve_leg(RIG, REST, s, list(t), q, 0.0)
            assert miss == 0.0, f'{s}: reachable target reported as a miss of {miss}'
            pb, mw = evaluated()
            got = world_y_up(mw @ pb[f'foot.{s}'].head)
            worst_pos = max(worst_pos, (got - t).length)
            knee = world_y_up(mw @ pb[f'lowerleg01.{s}'].head)
            worst_knee = max(worst_knee, (knee - plan_knee(hip, t, yaw, REST.side[s]['l1'], REST.side[s]['l2'])).length)
            # foot orientation: the posed foot relative to its rest equals the sole rotation relative to the rest sole
            R_foot = (mw.to_3x3() @ pb[f'foot.{s}'].matrix.to_3x3() @ RIG.data.bones[f'foot.{s}'].matrix_local.to_3x3().inverted())
            # the plan: sole coordinates -> world is Y_TO_Z q; at rest they map to armature S0, so rest -> posed is
            # Y_TO_Z q S0^T (both map rest armature directions to posed world directions): compare on the three axes
            R_plan = legs.Y_TO_Z @ legs.quat_matrix(q) @ legs.S0.transposed()
            for ax in (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))):
                worst_rot = max(worst_rot, math.degrees((R_foot @ ax).angle(R_plan @ ax, 0.0)))
            # hinge: the shin turns about the thigh's hinge axis only (no knee twist)
            th = (pb[f'lowerleg01.{s}'].head - pb[f'upperleg01.{s}'].head).normalized()
            sh = (pb[f'foot.{s}'].head - pb[f'lowerleg01.{s}'].head).normalized()
            hinge = pb[f'upperleg01.{s}'].matrix.to_3x3() @ RIG.data.bones[f'upperleg01.{s}'].matrix_local.to_3x3().inverted() @ REST.side[s]['n0']
            worst_hinge = max(worst_hinge, abs(math.degrees(math.asin(max(-1.0, min(1.0, sh.dot(hinge.normalized())))))) if th.cross(sh).length > 1e-4 else 0.0)
            for twist in (f'upperleg02.{s}', f'lowerleg02.{s}'):
                assert RIG.pose.bones[twist].matrix_basis == Matrix.Identity(4), f'{twist} is not at rest'
    assert worst_pos < 1e-5, f'ankle off its target by {worst_pos * 1000:.4f} mm'
    assert worst_rot < 0.01, f'foot orientation off the plan by {worst_rot:.4f} deg'
    assert worst_knee < 1e-5, f'knee off the plan by {worst_knee * 1000:.2f} mm'
    assert worst_hinge < 0.05, f'shin leaves the knee hinge plane by {worst_hinge:.4f} deg'
    return f'80 legs: ankle {worst_pos * 1000:.5f} mm, knee {worst_knee * 1000:.5f} mm, foot {worst_rot:.5f} deg, hinge {worst_hinge:.5f} deg'


@test
def toe_bend():
    worst = 0.0
    for toe in (-0.5, -0.2, 0.3, 0.7):
        place()
        for s in 'LR':
            ankle, q = rest_target(s)
            legs.solve_leg(RIG, REST, s, ankle, q, toe)
        pb, mw = evaluated()
        for s in 'LR':
            for name in REST.side[s]['toes']:
                rest_m = RIG.data.bones[name].matrix_local
                got = pb[name].matrix @ rest_m.inverted()  # rest armature -> posed armature for the toe segment
                want = legs._tr(REST.side[s]['mtp']) @ Matrix.Rotation(-toe, 4, 'X') @ legs._tr(-REST.side[s]['mtp'])
                d = max(abs(a - b) for ra, rb in zip(got, want) for a, b in zip(ra, rb))
                worst = max(worst, d)
    assert worst < 1e-5, f'toe segment off the MTP rotation by {worst}'
    return f'max matrix deviation {worst:.2e}'


@test
def out_of_reach():
    place()
    s = 'L'
    ankle, q = rest_target(s)
    H = RIG.matrix_world @ REST.side[s]['H']
    hip = world_y_up(H)
    d = Vector(ankle) - hip
    far = hip + d.normalized() * (REST.side[s]['l1'] + REST.side[s]['l2'] + 0.05)
    miss = legs.solve_leg(RIG, REST, s, list(far), q, 0.0)
    assert abs(miss - 0.05) < 1e-4, f'miss {miss}, expected 0.05'
    return f'miss {miss * 1000:.2f} mm for a target 50 mm beyond the leg'


@test
def measure():
    f, leg = MEAS['foot'], MEAS['restLeg']
    assert 0.06 < f['ankleSole'] < 0.13, f
    assert -0.09 < f['heelPivot'][0] < 0.0 and f['heelPivot'][1] < 0.03, f['heelPivot']
    assert 0.08 < f['mtp'][0] < 0.18 and 0.0 < f['mtp'][1] < 0.08, f['mtp']
    assert f['tip'][0] > f['ball'][0] >= f['mtp'][0] - 1e-6, (f['ball'], f['tip'])
    assert 0 <= f['ball'][1] < 0.001 and 0 <= f['tip'][1] < 0.001, 'ball and tip rest on the sole plane (within 1 mm)'
    assert 0.03 < f['halfWidth'] < 0.09, f['halfWidth']
    assert len(f['envelope']['foot']) >= 2 and len(f['envelope']['toe']) >= 1
    assert 0.7 < leg['hipHeight'] < 1.1 and 0.3 < leg['thigh'] < 0.5 and 0.3 < leg['shin'] < 0.5, leg
    # the bone-attached reference points sit on the rest sole at their measured heights: the toe region's lowest point
    # can be a fraction of a millimetre above the sole plane (the lowest vertex of both feet, often the heel)
    place()
    probe = contact_probe.ContactProbe(RIG, MEAS, REST)
    for s in 'LR':
        ankle, q = rest_target(s)
        legs.solve_leg(RIG, REST, s, ankle, q, 0.0)
    bpy.context.view_layer.update()
    smp = probe.sample(bpy.context.evaluated_depsgraph_get())
    floor = world_y_up(RIG.matrix_world @ REST.side['L']['origin']).y
    lows = {}
    for s in 'LR':
        for k in ('ball', 'tip'):
            off = smp[s][k][1] - floor - f[k][1]
            assert abs(off) < 1e-4, f'{s} {k} {off:.5f} m off its measured height {f[k][1]:.5f} above the sole plane'
        lows[s] = min(smp[s]['meshMin'][1], *(v[1] for v in smp[s]['regionMin'].values())) - floor
        # the rest boots are not exactly symmetric (security-sec02's right sole rests 0.4 mm higher): the sole plane is
        # the lower of the two, and neither foot sits more than 1 mm above it
        assert -1e-4 < lows[s] < 0.001, f'{s}: the lowest foot vertex is {1000 * lows[s]:.2f} mm off the sole plane'
    assert abs(min(lows.values())) < 1e-4, f'the lower foot is {1000 * min(lows.values()):.2f} mm off the sole plane'
    return (f"ankle {f['ankleSole']:.4f} heel {f['heelPivot']} mtp {f['mtp']} ball {f['ball']} tip {f['tip']} "
            f"half {f['halfWidth']:.4f} hip {leg['hipHeight']:.4f} thigh {leg['thigh']:.4f} shin {leg['shin']:.4f}")


@test
def sole_samples():
    place()
    probe = contact_probe.ContactProbe(RIG, MEAS, REST)
    for s in 'LR':
        ankle, q = rest_target(s)
        legs.solve_leg(RIG, REST, s, ankle, q, 0.0)
    bpy.context.view_layer.update()
    inv = RIG.matrix_world.inverted()
    # world y-up list -> armature coordinates (x to the character's left, -y forward)
    local = lambda v: inv @ Vector((v[0], -v[2], v[1]))  # noqa: E731
    smp = probe.sample(bpy.context.evaluated_depsgraph_get())
    floor = world_y_up(RIG.matrix_world @ REST.side['L']['origin']).y
    highest, longest = 0.0, 0.0
    for s in 'LR':
        sole = smp[s]['sole']
        assert [len(sole[k]) for k in ('heel', 'foot', 'toe')] == [2, 4, 4], (s, {k: len(v) for k, v in sole.items()})
        inner = 1 if s == 'R' else -1  # the side of the other foot
        for k, pts in sole.items():
            highest = max(highest, *(abs(p[1] - floor) for p in pts))
            P = [local(p) for p in pts]
            for i in range(0, len(P), 2):
                width = (P[i].x - P[i + 1].x) * inner  # the heel is round: its two vertices are the ones at the pivot
                assert width > (0.001 if k == 'heel' else 0.05), f'{s} {k}: medial and lateral ({i}, {i + 1}) are {width * 1000:.1f} mm apart'
            if len(P) == 4:
                assert min(-P[2].y, -P[3].y) > max(-P[0].y, -P[1].y), f'{s} {k}: the rear pair is not first'
        pivot = local(smp[s]['heel'])
        away = max(math.hypot(p.y - pivot.y, p.z - pivot.z) for p in map(local, sole['heel']))
        assert away < 0.005, f'{s} heel: {away * 1000:.1f} mm from the heel-strike pivot'
        longest = max(longest, -local(sole['toe'][2]).y + local(sole['heel'][0]).y)
        assert smp[s]['edges'] == {'medial': sole['toe'][0], 'lateral': sole['toe'][1]}, s
    # every followed vertex lies under the boot (its tread is flat to a millimetre)
    assert highest < 0.0015, f'a followed vertex is {highest * 1000:.2f} mm off the rest sole'
    assert longest > 0.2, f'the followed vertices span {longest:.3f} m of the sole'
    # boots drawn 60 mm beside the legs that carry them: their vertices are read where they are drawn
    boots = {o.name: o for f in 'LR' for o, _on, _regions in probe.meshes[f]}.values()
    keep = [o.location.copy() for o in boots]
    for o in boots:
        o.location.x += 0.06
    bpy.context.view_layer.update()
    beside = probe.sample(bpy.context.evaluated_depsgraph_get())
    for o, at in zip(boots, keep):
        o.location = at
    bpy.context.view_layer.update()
    for s in 'LR':
        assert beside[s]['ankle'] == smp[s]['ankle'], f'{s}: the ankle moved'
        for k, pts in smp[s]['sole'].items():
            for p, q in zip(pts, beside[s]['sole'][k]):
                assert abs(math.dist(p, q) - 0.06) < 1e-5, f'{s} {k}: {math.dist(p, q) * 1000:.2f} mm instead of 60'
    probe.meshes['L'] = []
    probe.sole['L'] = {k: [] for k in ('heel', 'foot', 'toe')}
    bare = probe.sample(bpy.context.evaluated_depsgraph_get())['L']
    assert bare['meshMin'] is None and bare['edges'] is None and set(bare['regionMin'].values()) == {None}, bare
    assert bare['sole'] == {'heel': [], 'foot': [], 'toe': []}, bare['sole']
    return f'{highest * 1000:.2f} mm off the rest sole at most, {longest * 1000:.0f} mm from heel to tip'


@test
def not_in_picture():
    """A boot that Cycles does not draw is not measured (contact_probe.in_picture), whatever its vertices do."""
    place()
    probe = contact_probe.ContactProbe(RIG, MEAS, REST)
    boots = sorted({o.name for s in 'LR' for o, _on, _regions in probe.meshes[s]})
    objects = [bpy.data.objects[n] for n in boots]

    def counts():
        bpy.context.view_layer.update()
        smp = probe.sample(bpy.context.evaluated_depsgraph_get())
        return [(sum(v is not None for v in smp[s]['regionMin'].values()), smp[s]['meshMin'] is not None, [len(v) for v in smp[s]['sole'].values()], smp[s]['edges'] is not None) for s in 'LR']

    drawn, gone = [(3, True, [2, 4, 4], True)] * 2, [(0, False, [0, 0, 0], False)] * 2
    assert counts() == drawn, counts()
    clear = bpy.data.materials.new('clear')
    clear.use_nodes = True
    nodes = clear.node_tree.nodes
    out = next(n for n in nodes if n.type == 'OUTPUT_MATERIAL')
    clear.node_tree.links.new(nodes.new('ShaderNodeBsdfTransparent').outputs[0], out.inputs['Surface'])

    def attr(name, value):
        def change():
            keep = [tuple(v) if isinstance(v, Vector) else v for v in (getattr(o, name) for o in objects)]
            for o in objects:
                setattr(o, name, value)
            return lambda: [setattr(o, name, k) for o, k in zip(objects, keep)]
        return change

    def materials():
        keep = [(slot, slot.material) for o in objects for slot in o.material_slots]
        assert keep, 'the boots have no material'
        for slot, _ in keep:
            slot.material = clear
        return lambda: [setattr(slot, 'material', m) for slot, m in keep]

    def collections():
        cs = [c for c in bpy.data.collections if any(o.name in c.objects for o in objects)]
        moved = [] if cs else objects
        if moved:  # (in the scene's own collection, which cannot be hidden)
            cs = [bpy.data.collections.new('boots')]
            bpy.context.scene.collection.children.link(cs[0])
            for o in moved:
                cs[0].objects.link(o)
                bpy.context.scene.collection.objects.unlink(o)
        for c in cs:
            c.hide_render = True

        def back():
            for c in cs:
                c.hide_render = False
            for o in moved:
                bpy.context.scene.collection.objects.link(o)
                cs[0].objects.unlink(o)
        return back

    ways = {'hide_render': attr('hide_render', True), 'visible_camera': attr('visible_camera', False), 'holdout': attr('is_holdout', True),
            'shadow_catcher': attr('is_shadow_catcher', True), 'scale': attr('scale', (0, 0, 0)), 'materials': materials, 'collections': collections}
    for what, hide in ways.items():
        show = hide()
        assert counts() == gone, f'{what}: {counts()}'
        show()
        assert counts() == drawn, f'after {what}: {counts()}'
    return f'{len(ways)} ways of hiding {", ".join(boots)}: nothing is measured'


ok = all(results) and len(results) == 7
print(f'FAE_LEGS_SELFTEST {"OK" if ok else "FAILED"} {sum(results)}/{len(results)}', flush=True)
sys.exit(0 if ok else 1)
