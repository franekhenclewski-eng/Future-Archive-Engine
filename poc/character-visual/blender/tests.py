"""
Tests of the Blender character PoC. Run headless (about 1–2 minutes on 4 vCPU):
  blender -b --factory-startup --python poc/character-visual/blender/tests.py
Exit code 0 = all passed. Each test prints PASS/FAIL with its measured value; nothing here is a visual judgement.
"""
import hashlib
import json
import math
import os
import sys
import tempfile
import time
import traceback

import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'src', 'engines', 'cycles', 'blender'))  # character library
import costume  # noqa: E402
import identity  # noqa: E402
import materials  # noqa: E402
import mh  # noqa: E402
import pose  # noqa: E402
import scenes  # noqa: E402

REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
results = []


def test(fn):
    def run():
        t0 = time.time()
        try:
            msg = fn() or ''
            results.append((fn.__name__, True, msg))
            print(f'PASS {fn.__name__} {msg} ({time.time() - t0:.1f}s)', flush=True)
        except Exception as e:  # noqa: BLE001
            results.append((fn.__name__, False, str(e)))
            print(f'FAIL {fn.__name__}: {e}', flush=True)
            traceback.print_exc()
    run.__name__ = fn.__name__
    return run


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials._cache.clear()


@test
def test_assets_match_manifest():
    man = json.load(open(os.path.join(os.path.join(REPO, 'src', 'engines', 'cycles'), 'assets.manifest.json')))
    n = 0
    for a in man['assets']:
        for f in a.get('files', []):
            path = os.path.join(REPO, f['path'])
            assert os.path.exists(path), f'missing {f["path"]} (run scripts/fetch-makehuman.sh)'
            h = hashlib.sha256(open(path, 'rb').read()).hexdigest()
            assert h == f['sha256'], f'sha256 mismatch {f["path"]}'
            n += 1
        assert a['licence'], f'no licence for {a["id"]}'
    return f'{n} files verified'


@test
def test_skeleton_and_weights():
    fresh()
    rig, body = mh.build(name='T', gender=0.5)
    bones = rig.data.bones
    assert len(bones) == 163, f'{len(bones)} bones'
    for b in ('head', 'neck01', 'spine05', 'upperarm01.L', 'lowerarm02.R', 'wrist.L', 'finger2-3.R', 'upperleg01.L', 'lowerleg02.R', 'foot.L'):
        assert b in bones, f'missing bone {b}'
    assert bones['lowerarm01.L'].parent.name == 'upperarm02.L'
    unweighted = [v.index for v in body.data.vertices if sum(g.weight for g in v.groups) < 1e-3]
    assert not unweighted, f'{len(unweighted)} unweighted vertices'
    h = mh.height_of(body)
    assert 1.5 < h < 2.05, f'height {h:.2f} m'
    return f'163 bones, all {len(body.data.vertices)} vertices weighted, height {h:.3f} m'


@test
def test_costume_roles():
    out = []
    for role in costume.ROLES:
        fresh()
        rig, body = mh.build(name='T', gender=0.5)
        suit, parts = costume.dress(rig, body, role)
        assert suit.parent == rig and any(m.type == 'ARMATURE' for m in suit.modifiers)
        assert body.hide_render, 'naked body must not render under the suit'
        for p in parts:
            assert p.parent == rig, f'{p.name} not attached to the rig'
            assert p.parent_type == 'BONE' or any(m.type == 'ARMATURE' for m in getattr(p, 'modifiers', [])), f'{p.name} neither bone-parented nor skinned'
            for slot in getattr(p.data, 'materials', []):
                assert slot is not None, f'{p.name} has an empty material slot'
        used = {p.material_index for p in suit.data.polygons}
        assert {0, 1, 2, 4} <= used, f'suit material zones {used}'
        out.append(f'{role}:{len(parts)} parts')
    return ', '.join(out)


@test
def test_materials_have_flat_fallback():
    fresh()
    ms = [materials.fabric('f', (0.5, 0.5, 0.5)), materials.rubber('r', (0.1, 0.1, 0.1)), materials.painted('p', (0.6, 0.6, 0.6)),
          materials.metal('m', (0.6, 0.6, 0.6)), materials.visor('v', 'gold'), materials.emissive('e', (0, 1, 1), 3)]
    for m in ms:
        assert m.use_nodes and any(n.type == 'BSDF_PRINCIPLED' for n in m.node_tree.nodes), m.name
        assert 'fae_emit' in m, f'{m.name} lacks the flat PBR record used for glTF export'
    assert materials.fabric('f', (0.1, 0.1, 0.1)) is ms[0], 'material cache'
    return f'{len(ms)} materials'


@test
def test_identity_hash():
    a1 = identity.identity_hash('researcher-hb04')
    a2 = identity.identity_hash('researcher-hb04')
    b = identity.identity_hash('operator-ops11')
    assert a1 == a2, 'hash not deterministic'
    assert a1 != b, 'different characters share a hash'
    return f'researcher {a1}, operator {b}'


@test
def test_placement_ground_contact():
    fresh()
    rig, suit = scenes.character('Researcher', 'researcher-hb04')
    scenes.place(rig, suit, 1.0, 2.0, 40)
    scenes.stand(rig, 'R', t=0.3)
    scenes.ground_all(rig)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    low = min(min((o.evaluated_get(dg).matrix_world @ v.co).z for v in o.evaluated_get(dg).data.vertices)
              for o in bpy.data.objects if o.type == 'MESH' and o.parent == rig and not o.hide_render)
    assert abs(low) < 0.001, f'lowest point at {low * 1000:.1f} mm'
    assert abs(rig.location.x - 1.0) < 1e-6 and abs(rig.location.y - 2.0) < 1e-6
    return f'lowest worn point {low * 1000:.2f} mm'


@test
def test_interaction_contact():
    """Every key press of the typing sequence (iteration 2; iteration 1 has one press) lands within 5 mm."""
    errs = []
    times = [tp + 0.07 for tp, _ in scenes.TYPING] if costume.ITER >= 2 else [1.5]
    for t in times:
        fresh()
        scenes.scene_b(t)
        errs.append(bpy.data.objects['ResearcherRig']['fae_contact_mm'])
    assert max(errs) < 5.0, f'fingertip-to-key {errs} mm'
    return 'fingertip-to-key ' + ', '.join(f'{e:.1f}' for e in errs) + ' mm'


@test
def test_walk_footlock_and_knees():
    fresh()
    rig, suit = scenes.character('Researcher', 'researcher-hb04')
    ws = scenes.walk(rig, suit, start=(0, 0, 0), heading_deg=0, frames=(1, 52))
    assert ws['fae_footlock_mm'] < 5.0, f'foot drift {ws["fae_footlock_mm"]:.1f} mm'
    assert ws['fae_reach_contact_mm'] < 5.0, f'leg reach in contact {ws["fae_reach_contact_mm"]:.1f} mm'
    bad = 0
    for fr in range(1, 53):
        bpy.context.scene.frame_set(fr)
        P = rig.pose.bones
        for s in 'LR':
            hip, knee, ank = P[f'upperleg01.{s}'].head, P[f'lowerleg01.{s}'].head, P[f'foot.{s}'].head
            axis = (ank - hip).normalized()
            off = (knee - hip) - axis * (knee - hip).dot(axis)
            if off.length > 0.01 and off.y > 0:  # rig faces -Y: a bent knee must point forward
                bad += 1
    assert bad == 0, f'{bad} knee frames point backwards'
    return f'drift {ws["fae_footlock_mm"]:.1f} mm, contact reach {ws["fae_reach_contact_mm"]:.1f} mm, knees forward in 104/104 leg-frames'


@test
def test_camera_frames_character():
    from bpy_extras.object_utils import world_to_camera_view
    fresh()
    scenes.scene_a(0.0)
    sc = bpy.context.scene
    scenes.render_settings(8)
    cam = sc.camera
    assert cam.data.sensor_fit == 'VERTICAL' and sc.render.resolution_x == 1080 and sc.render.resolution_y == 1920
    assert cam.data.dof.use_dof and cam.data.dof.focus_object is not None
    rig = bpy.data.objects['ResearcherRig']
    bpy.context.view_layer.update()  # camera/rig world matrices are stale until the depsgraph is evaluated
    for b in ('head', 'foot.L', 'foot.R'):
        p = world_to_camera_view(sc, cam, rig.matrix_world @ rig.pose.bones[b].head)
        assert 0.02 < p.x < 0.98 and 0.02 < p.y < 0.98 and p.z > 0, f'{b} outside the frame {tuple(round(c, 2) for c in p)}'
    return 'head and both feet inside the 9:16 frame'


@test
def test_renderer_smoke():
    fresh()
    scenes.scene_a(0.0)
    scenes.render_settings(1, 54, 96)
    sc = bpy.context.scene
    out = os.path.join(tempfile.mkdtemp(), 'smoke.png')
    sc.render.filepath = out
    bpy.ops.render.render(write_still=True)
    assert os.path.getsize(out) > 1000, 'empty render'
    return f'Cycles CPU rendered {os.path.getsize(out)} bytes'


@test
def test_version_compatibility():
    assert bpy.app.version >= (4, 5, 0), f'Blender {bpy.app.version_string}; the PoC targets 4.5 LTS'
    fresh()
    m = bpy.data.materials.new('x')
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    for i in ('Sheen Weight', 'Coat Weight', 'Transmission Weight', 'Emission Strength', 'Specular IOR Level'):
        assert i in b.inputs, f'Principled BSDF lacks {i}'
    bpy.context.scene.view_settings.view_transform = 'AgX'  # raises if the transform is unavailable
    assert json.load(open(os.path.join(os.path.join(REPO, 'src', 'engines', 'cycles'), 'assets.manifest.json')))['schema'] == 1
    assert json.load(open(os.path.join(os.path.join(REPO, 'src', 'engines', 'cycles'), 'blender', 'identities.json')))['schema'] == 2
    return f'Blender {bpy.app.version_string}'


def _eval_points(ob):
    """World-space vertices of the evaluated (modifiers applied, posed) mesh of `ob`."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = ev.to_mesh()
    pts = [ob.matrix_world @ v.co for v in me.vertices]
    ev.to_mesh_clear()
    return pts


@test
def test_gloves_cover_separated_fingers():
    """Iteration 2: the glove is its own mesh, covers every fingertip, keeps the fingers apart (no webbing between
    index and middle finger), and the suit sleeve no longer reaches into the hand."""
    from mathutils.kdtree import KDTree
    if costume.ITER < 2:
        return 'skipped (FAE_CHAR_ITER=1)'
    fresh()
    rig, body = mh.build(name='T', gender=0.5)
    suit, parts = costume.dress(rig, body, 'researcher')
    bpy.context.view_layer.update()
    mw = rig.matrix_world
    P = rig.pose.bones
    out = []
    for s in 'LR':
        g = bpy.data.objects[f'Glove{s}']
        assert g in parts and any(m.type == 'ARMATURE' for m in g.modifiers), f'Glove{s} not skinned'
        pts = _eval_points(g)
        kd = KDTree(len(pts))
        for i, p in enumerate(pts):
            kd.insert(p, i)
        kd.balance()
        worst_tip = max(kd.find(mw @ P[f'finger{i}-3.{s}'].tail)[2] for i in range(1, 6))
        assert worst_tip < 0.012, f'Glove{s}: a fingertip is {worst_tip * 1000:.1f} mm from the glove'
        mid = (mw @ P[f'finger2-3.{s}'].center + mw @ P[f'finger3-3.{s}'].center) / 2
        gap = kd.find(mid)[2]
        assert gap > 0.002, f'Glove{s}: webbing between index and middle finger ({gap * 1000:.1f} mm)'
        sp = _eval_points(suit)
        palm = mw @ P[f'metacarpal3.{s}'].center
        near = min((p - palm).length for p in sp)
        assert near > 0.03, f'suit reaches into hand {s} ({near * 1000:.0f} mm from the palm)'
        out.append(f'{s}: tips <= {worst_tip * 1000:.1f} mm, finger gap {gap * 1000:.1f} mm, suit {near * 1000:.0f} mm from palm')
    return '; '.join(out)


@test
def test_helmet_variants():
    """Three coherent helmet variants: each has shell, visor, frame, seal ring and lights; respiratory kit and chin
    guard follow the variant table; the variants differ in their part sets."""
    if costume.ITER < 2:
        return 'skipped (FAE_CHAR_ITER=1)'
    sets = {}
    for variant, H in costume.HELMETS.items():
        fresh()
        rig, body = mh.build(name='T', gender=0.5)
        suit, parts = costume.dress(rig, body, 'operator', variant=variant)
        names = {p.name.rstrip('.0123456789') for p in parts if p.name.startswith('Helmet')}
        for req in ('Helmet', 'HelmetVisor', 'HelmetFrame', 'HelmetBrow'):
            assert req in names, f'{variant}: missing {req}'
        for p in parts:
            if p.name.startswith('Helmet') and p.type == 'MESH':
                assert len(_eval_points(p)) > 0, f'{variant}: {p.name} is empty'
        assert ('HelmetChin' in names) == bool(H['chin']), f'{variant}: chin guard'
        assert (('HelmetMask' in names) or ('HelmetResp' in names)) == bool(H['resp']), f'{variant}: respirator'
        sets[variant] = names
    vs = list(sets)
    for i in range(len(vs)):
        for j in range(i + 1, len(vs)):
            assert sets[vs[i]] != sets[vs[j]], f'{vs[i]} and {vs[j]} have the same parts'
    return ', '.join(f'{v}:{len(n)} parts' for v, n in sets.items())


@test
def test_locomotion_planned_walk():
    """Footstep-planned walk (idle, start, cruise, turn, stop): planted feet do not slide, legs reach their targets,
    the soles never go through the floor, and no joint jumps between frames."""
    if costume.ITER < 2:
        return 'skipped (FAE_CHAR_ITER=1)'
    import locomotion_v1 as LO
    fresh()
    rig, suit = scenes.character('Walker', 'researcher-hb04')
    scenes.ground_all(rig)
    path = LO.Path([(0.0, 0.0), (0.0, -2.5), (0.6, -4.5), (2.0, -6.0)])
    P, m = LO.animate(rig, path, LO.Gait(), scenes.FPS)
    assert m['steps'] >= 6, f'only {m["steps"]} steps'
    assert m['drift_mm'] < 3.0, f'planted foot slides {m["drift_mm"]:.1f} mm'
    assert m['reach_contact_mm'] < 3.0, f'leg cannot reach a planted foot ({m["reach_contact_mm"]:.1f} mm)'
    assert m['reach_swing_mm'] < 15.0, f'swing reach error {m["reach_swing_mm"]:.1f} mm'
    assert m['float_mm'] < 3.0, f'planted foot floats {m["float_mm"]:.1f} mm'
    sc = bpy.context.scene
    track = ('foot.L', 'foot.R', 'toe1-1.L', 'toe1-1.R', 'head', 'metacarpal3.L', 'metacarpal3.R', 'spine05')
    track = [b for b in track if b in rig.pose.bones]
    feet = {b for b in track if b.startswith(('foot', 'toe'))}
    prev = prev2 = None
    worst = {'feet': (0.0, None), 'body': (0.0, None)}
    lowest = 1.0
    dt = 1.0 / scenes.FPS
    for fr in range(1, m['frames'] + 1):
        sc.frame_set(fr)
        cur = {b: rig.matrix_world @ rig.pose.bones[b].head for b in track}
        for s in 'LR':
            for b in (f'foot.{s}', f'toe1-1.{s}'):
                if b in rig.pose.bones:
                    lowest = min(lowest, (rig.matrix_world @ rig.pose.bones[b].tail).z)
        if prev2 is not None:
            for b in track:
                acc = (cur[b] - 2 * prev[b] + prev2[b]).length / dt ** 2
                key = 'feet' if b in feet else 'body'
                if acc > worst[key][0]:
                    worst[key] = (acc, (fr, b))
        prev2, prev = prev, cur
    # A pop of 1 cm in one frame at 30 fps is ~18 m/s^2. Hands, head and pelvis of a walk stay well below that;
    # feet legitimately decelerate hard at heel strike, so they get a looser bound (a 2 cm foot pop still fails).
    assert worst['body'][0] < 15.0, f'discontinuity: {worst["body"][0]:.1f} m/s^2 at frame {worst["body"][1]}'
    assert worst['feet'][0] < 40.0, f'foot discontinuity: {worst["feet"][0]:.1f} m/s^2 at frame {worst["feet"][1]}'
    assert lowest > -0.01, f'foot goes {-lowest * 1000:.0f} mm under the floor'
    return (f'{m["steps"]} steps, {m["frames"]} frames, drift {m["drift_mm"]:.1f} mm, float {m["float_mm"]:.1f} mm, '
            f'swing reach {m["reach_swing_mm"]:.1f} mm, peak accel body {worst["body"][0]:.1f} m/s^2 ({worst["body"][1][1]}), '
            f'feet {worst["feet"][0]:.1f} m/s^2, lowest foot bone {lowest * 1000:.0f} mm')


@test
def test_locomotion_drive_partial_walk():
    """A walk driven by an external track (scene contract) that ends mid-path, on a raised floor: the root follows
    the track (not stretched over the whole path) and planted feet stay on the floor. Regression: the drive was
    scaled by the distance driven, so a shot ending at 2 m of a 4.85 m path ran 2.4x ahead and the feet floated.
    The ease-in drive matches the contract tracks (evaluateLocomotion)."""
    if costume.ITER < 2:
        return 'skipped (FAE_CHAR_ITER=1)'
    import locomotion_v1 as LO
    fresh()
    rig, suit = scenes.character('Driven', 'researcher-hb04')
    scenes.ground_all(rig)
    floor = 0.7
    rig.location.z += floor
    pts = [(0.0, 0.0), (0.0, -1.9), (2.6, -3.3)]
    path = LO.Path(pts)
    fps, n = scenes.FPS, int(2.5 * scenes.FPS)
    # the shared solver's shape: ease in over 0.5 s (speed 0 -> 1 m/s, s = t^2), then 1 m/s, along the control polyline
    drive = [(f / fps, (f / fps) ** 2 if f / fps < 0.5 else f / fps - 0.25) for f in range(n)]
    P, m = LO.animate(rig, path, LO.Gait(speed=1.0, drive=drive), fps, ground_z=floor, n_frames=n)
    sc = bpy.context.scene
    sc.frame_set(n)
    want = drive[-1][1] * path.length / path.poly_length
    near = min(range(len(path.pts)), key=lambda i: (path.pts[i].xy - rig.location.xy).length)
    got = path.s[near]
    assert abs(got - want) < 0.12, f'root at {got:.2f} m along the path, track says {want:.2f} m'
    assert m['float_mm'] < 5.0, f'planted foot floats {m["float_mm"]:.1f} mm'
    assert m['drift_mm'] < 5.0, f'planted foot slides {m["drift_mm"]:.1f} mm'
    # Regression: steps were timed by the cadence at the speed where they started; during the ease-in the first
    # step landed ~1 s in while the body was already 0.6 m ahead, and the stance leg over-stretched by ~130 mm.
    assert m['reach_contact_mm'] < 20.0, f'stance leg over-stretched by {m["reach_contact_mm"]:.1f} mm'
    return f'root {got:.2f} m vs track {want:.2f} m, float {m["float_mm"]:.1f} mm, drift {m["drift_mm"]:.1f} mm, reach {m["reach_contact_mm"]:.1f} mm'


@test
def test_identity_records_v2():
    """Every identity exported from the shared library uses sealed-suit 0.x with a preset and helmet that exist,
    passes the builder's checks, and hashes uniquely."""
    import builder
    data = json.load(open(os.path.join(os.path.join(REPO, 'src', 'engines', 'cycles'), 'blender', 'identities.json')))['characters']
    hashes = {}
    for cid, c in data.items():
        builder.check_record(c)
        assert c['cinematic']['helmet'] in costume.HELMETS, f'{cid} helmet {c["cinematic"]["helmet"]}'
        hashes[identity.identity_hash(cid)] = cid
    assert len(hashes) == len(data), 'identity hash collision'
    return ', '.join(f'{v}:{k}' for k, v in hashes.items())


@test
def test_material_spec():
    """Every procedural material records the shared specification (materials._flat) that the identity asset exports
    and Three.js draws: version, family, linear base colour, roughness, metallic; glass visors carry transmission."""
    fresh()
    ms = {'fabric': materials.fabric('f', (0.5, 0.4, 0.3)), 'rubber': materials.rubber('r', (0.1, 0.1, 0.1)),
          'painted': materials.painted('p', (0.6, 0.6, 0.6)), 'metal': materials.metal('m', (0.6, 0.6, 0.6)),
          'visor:gold': materials.visor('vg', 'gold'), 'visor:tinted': materials.visor('vt', 'tinted'),
          'emissive': materials.emissive('e', (0, 1, 1), 3), 'paint-mark': materials.paint_mark('pm', (0.8, 0.1, 0.1)),
          'plain': materials.plain('pl', (0.2, 0.2, 0.2))}
    for fam, m in ms.items():
        sp = materials.spec_of(m)
        assert sp is not None, f'{m.name} has no fae_spec'
        assert sp['version'] == materials.MATERIAL_SPEC_VERSION, sp
        assert sp['family'] == fam, (fam, sp['family'])
        assert len(sp['baseColor']) == 3 and all(0 <= c <= 1 for c in sp['baseColor']), sp
        assert 0 <= sp['roughness'] <= 1 and 0 <= sp['metallic'] <= 1, sp
        assert 0 < sp.get('albedoScale', 1.0) <= 1, sp
    assert materials.spec_of(ms['fabric'])['baseColor'] == [0.5, 0.4, 0.3]
    assert materials.spec_of(ms['metal'])['metallic'] == 1.0
    assert materials.spec_of(ms['visor:tinted'])['transmission'] > 0.5, 'tinted visor must be see-through in every renderer'
    assert materials.spec_of(ms['visor:gold']).get('transmission', 0) == 0, 'gold visor is opaque'
    assert materials.spec_of(ms['emissive'])['emissiveStrength'] == 3 and materials.spec_of(ms['emissive'])['emissive'] == [0, 1, 1]
    assert materials.spec_of(ms['fabric'])['emissiveStrength'] == 0
    return f'{len(ms)} families'


@test
def test_identity_reference_pose():
    """P0 (identity_asset.reference_pose) is the Three.js rig's rest pose: arms straight down, palms facing the
    thighs, thumbs along the palm, legs straight, feet on the floor. Measurements from it are neutral-pose values."""
    import acting
    import builder
    import identity_asset
    fresh()
    rec = builder.load('operator-ops11')
    rig, _suit, _parts = builder.build('operator-ops11')
    body = bpy.data.objects['operator-ops11']
    identity_asset.reference_pose(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    w = identity_asset._w
    for s in 'LR':
        sh, el, wr = w(rig, f'upperarm01.{s}'), w(rig, f'lowerarm01.{s}'), w(rig, f'lowerarm02.{s}', 'tail')
        tip = w(rig, f'finger2-3.{s}', 'tail')
        for a, b, what in ((sh, el, 'upper arm'), (el, wr, 'forearm'), (wr, tip, 'hand')):
            d = (b - a).normalized()
            assert d.z < -0.99, f'{s} {what} not straight down: {tuple(round(x, 3) for x in d)}'
        across = identity_asset._palm_across(rig, s)
        assert abs(math.atan2(across.x, -across.y)) < math.radians(3), f'{s} palm not facing the thigh'
        th = (w(rig, f'finger1-3.{s}', 'tail') - w(rig, f'finger1-1.{s}')).normalized()
        assert th.z < -0.9, f'{s} thumb not along the palm: {tuple(round(x, 3) for x in th)}'
        hip, an = w(rig, f'upperleg01.{s}'), w(rig, f'lowerleg02.{s}', 'tail')
        assert (an - hip).normalized().z < -0.99, f'{s} leg not straight'
    # the same P0 for a rig turned in its scene (armature space; it was measured in world space, wrong when turned)
    p0 = {pb.name: pb.matrix.copy() for pb in rig.pose.bones}
    saved = rig.matrix_world.copy()
    rig.matrix_world = Matrix.Rotation(math.pi, 4, 'Z') @ saved
    identity_asset.reference_pose(rig)
    bpy.context.view_layer.update()
    turned_deg = max(math.degrees((p0[pb.name].to_quaternion().rotation_difference(pb.matrix.to_quaternion())).angle) for pb in rig.pose.bones)
    turned_mm = max((p0[pb.name].translation - pb.matrix.translation).length for pb in rig.pose.bones) * 1000
    assert turned_deg < 0.5 and turned_mm < 1, f'P0 depends on the rig turn: {turned_deg:.1f} deg, {turned_mm:.1f} mm'
    rig.matrix_world = saved
    identity_asset.reference_pose(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    m = identity_asset.measure(rig, body, rec)
    H = m['height']
    assert abs(m['bodyMeshHeight'] - H) < 0.03, (m['bodyMeshHeight'], H)
    assert 0.78 < m['shoulderHeight'] / H < 0.86, m['shoulderHeight'] / H
    assert 0.38 < m['reach'] / H < 0.46, m['reach'] / H
    assert 0.40 < m['hipHeight'] / H < 0.60, m['hipHeight'] / H
    assert m['eyeHeight'] is not None and 0.9 < m['eyeHeight'] / H < 0.97, m['eyeHeight']
    return f"H {H}, shoulder {m['shoulderHeight']}, reach {m['reach']}, hip {m['hipHeight']}, eye {m['eyeHeight']}"


@test
def test_seated_legs():
    """acting.seated_legs is the same geometry as posture.ts seatedLegs (golden values in tests/posture.test.ts), and
    acting.sit really seats a rig: hips over the seat at hipY, feet on the floor, knees in front of the hips."""
    import acting
    import builder
    chain = (0.9764, 0.4171, 0.4475, 0.1107)
    golden = [(0.51, 0.5959, 0.0906, 0.0, 0.4154, False), (0.65, 0.7359, 0.4402, 0.0, 0.3773, False),
              (0.2, 0.2859, -0.35, 0.7797, 0.7064, False), (0.8, 0.8859, 0.6, 0.0, 0.3442, True)]
    for seat, hip_y, pitch, tilt, foot, problem in golden:
        r = acting.seated_legs(*chain, seat, 1.79)
        for k, want in (('hipY', hip_y), ('thighPitch', pitch), ('shinTilt', tilt), ('footForward', foot)):
            assert abs(r[k] - want) < 1e-4, (seat, k, r[k], want)
        assert (r['problem'] is not None) == problem, (seat, r['problem'])
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    acting.idle2(rig, 0.0)
    acting.ground_all(rig)
    own = acting.leg_chain(rig, 0.0)
    legs = acting.seated_legs(*own, 0.51, 1.79)
    acting.sit(rig, legs, (0.0, 0.0), 0.0)
    w = lambda n, e='head': rig.matrix_world @ getattr(rig.pose.bones[n], e)
    fwd = rig.matrix_world.to_3x3() @ Vector((0, -1, 0))
    for s in 'LR':
        hip, knee, ankle = w(f'upperleg01.{s}'), w(f'lowerleg01.{s}'), w(f'lowerleg02.{s}', 'tail')
        assert abs(hip.z - legs['hipY']) < 0.02, (s, hip.z, legs['hipY'])
        assert abs(ankle.z - own[3]) < 0.04, (s, 'ankle off the floor', ankle.z)
        assert (knee - hip).dot(fwd) > 0.3, (s, 'knee not in front of the hip')
    hips = (w('upperleg01.L') + w('upperleg01.R')) / 2
    assert hips.xy.length < 0.01, tuple(hips)
    return f"hipY {legs['hipY']:.3f}, pitch {math.degrees(legs['thighPitch']):.1f} deg, foot {legs['footForward']:.3f} m"



@test
def test_tablet_grip():
    """Grip first: the tablet is placed from the posed hand. Every finger pad of 2-5 is on the back face (none through
    it, the closest touching), the thumb tip is on the front face and no thumb joint passes through the board; the
    grip re-applied on another frame gives the same hand-to-board geometry."""
    import acting
    import builder
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    acting.stand(rig)
    acting.ground_all(rig)
    pose.arms_down(rig, 'L', out=0.15, back=0.0, flex=14)
    board, grip, gaps = acting.hold_tablet(rig, 'L')
    fingers = [gaps[f'finger{i}'] for i in range(2, 6)]
    assert min(fingers) >= -0.0005, f'a finger pad is inside the board: {gaps}'
    assert min(fingers) < 0.001, f'no finger touches the board: {gaps}'
    assert max(fingers) < 0.012, f'a finger floats more than 12 mm off the board: {gaps}'
    assert abs(gaps['thumb']) < 0.004, f'thumb tip not on the front face: {gaps}'
    assert gaps['thumbInside'] >= -0.001, f'thumb passes through the board: {gaps}'
    # replay on a different arm pose: the board follows the hand, the grip is identical
    bpy.context.view_layer.update()
    rel0 = rig.pose.bones['metacarpal3.L'].matrix.inverted() @ (rig.matrix_world.inverted() @ board.matrix_world)
    pose.reset(rig)
    pose.arms_down(rig, 'L', out=0.3, back=0.2, flex=40)
    acting.apply_grip(rig, grip)
    bpy.context.view_layer.update()
    rel1 = rig.pose.bones['metacarpal3.L'].matrix.inverted() @ (rig.matrix_world.inverted() @ board.matrix_world)
    drift = (rel1.translation - rel0.translation).length
    assert drift < 1e-4, f'board moved relative to the hand by {drift * 1000:.2f} mm'
    return 'gaps mm ' + ', '.join(f'{k} {v * 1000:.1f}' for k, v in gaps.items() if not k.startswith('flex'))


@test
def test_pointing_reads():
    """A point at a target 2 m away: the index finger lies within 12 degrees of the line to the target and the arm
    is not locked straight (shoulder-to-wrist below 0.97 of the arm's length)."""
    import acting
    import builder
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    acting.stand(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    errs = []
    for tgt in (Vector((1.2, -1.6, 1.4)), Vector((0.4, -2.0, 0.9)), Vector((1.8, -0.8, 2.0))):
        pose.reset(rig)
        acting.stand(rig)
        ext = acting.point_at(rig, 'L', tgt, 1.0)
        err = acting.pointing_error_deg(rig, 'L', tgt)
        errs.append((round(err, 1), round(ext, 3)))
        for c in rig.pose.bones['lowerarm02.L'].constraints:
            rig.pose.bones['lowerarm02.L'].constraints.remove(c)
    assert all(e < 12 for e, _ in errs), f'index finger off the line to the target (deg, extension): {errs}'
    assert all(x < 0.97 for _, x in errs), f'arm locked straight (deg, extension): {errs}'
    return 'error deg / arm extension: ' + ', '.join(f'{e} / {x}' for e, x in errs)


@test
def test_secondary_motion_deterministic():
    """Belt pouches swing from the measured acceleration of a walk: subtle (peak within MAX_DEG, above zero) and
    exactly the same on a second build of the same animation."""
    import acting
    import builder
    import locomotion_v1 as locomotion
    import secondary
    peaks = []
    for _ in range(2):
        fresh()
        rig, _suit, _parts = builder.build('security-sec02')
        acting.stand(rig)
        acting.ground_all(rig)
        path = locomotion.Path([(0.0, 0.0), (0.0, -3.0)])
        locomotion.animate(rig, path, locomotion.Gait(speed=1.1, seed=7), frames_fps=30, ground_z=0.0, n_frames=90)
        hinges = secondary.hinge_parts(rig)
        assert hinges, 'no belt pouches found on security-sec02'
        peaks.append(secondary.swing(hinges, 90, 30))
    assert peaks[0] == peaks[1], f'not deterministic: {peaks}'
    vals = list(peaks[0].values())
    assert all(0.05 < v < secondary.MAX_DEG for v in vals), f'swing peaks (deg) {peaks[0]}: zero or clamped'
    return 'peak deg ' + ', '.join(f'{v}' for v in vals)

@test
def test_reach_lean():
    """acting.reach_lean has posture.ts reachLean's golden values; lean_torso brings the shoulders forward and down
    as the shared model in posture.ts says (effective pitch about the hip 0.75 x lean standing, TORSO_PITCH_PER_LEAN;
    Three.js measured 0.108 m at full lean), the feet stay put."""
    import acting
    import builder
    for d, want in ((0.5, 0.0), (0.9, 0.105975), (1.0, 0.177484), (1.3, 0.32)):
        assert abs(acting.reach_lean(d, 1.79) - want) < 1e-6, (d, acting.reach_lean(d, 1.79), want)
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    acting.stand(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    w = lambda n, e='head': rig.matrix_world @ getattr(rig.pose.bones[n], e)
    sh0, ank0, hip = w('upperarm01.L'), w('lowerleg02.L', 'tail'), w('upperleg01.L')
    acting.lean_torso(rig, 0.32)
    bpy.context.view_layer.update()
    sh1, ank1 = w('upperarm01.L'), w('lowerleg02.L', 'tail')
    fwd = rig.matrix_world.to_3x3() @ Vector((0, -1, 0))
    moved = (sh1 - sh0).dot(fwd)
    span = sh0.z - hip.z
    expect = span * math.sin(0.75 * 0.32)  # posture.ts TORSO_PITCH_PER_LEAN.standing
    assert (ank1 - ank0).length < 0.005, f'feet moved {(ank1 - ank0).length * 1000:.1f} mm'
    assert sh1.z < sh0.z, 'shoulder did not come down'
    assert abs(moved - expect) < 0.02, f'shoulder forward {moved:.3f} m, expected about {expect:.3f} m'
    return f'shoulder forward {moved:.3f} m (model {expect:.3f}), down {sh0.z - sh1.z:.3f} m'


@test
def test_press_reaches_low_key():
    """A standing press on a desk key 0.38 m in front at 0.815 m (testbed-hybrid-control S03, operator): the
    fingertip lands on the key (within 5 mm) because the torso bends until the shoulder is within reach, and the
    head turns down towards the key as the Three.js rig's gaze does. Regression: the arm alone fell 75 mm short."""
    import acting
    import builder
    import render_contract as rc
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    acting.stand(rig)
    acting.ground_all(rig)
    bpy.context.view_layer.update()
    fwd = rig.matrix_world.to_3x3() @ Vector((0, -1, 0))
    goal = rig.matrix_world.translation + fwd * 0.38
    goal.z = 0.815
    three = [goal.x, goal.z, -goal.y]  # contract coordinates (Y-up)
    c = {'cast': 'operator', 'height': 1.79, 'actions': [{'type': 'press', 'start': 0.4, 'target': three}]}
    head0 = (rig.matrix_world @ rig.pose.bones['head'].tail).copy()
    log = []
    rc.act(rig, c, 0.9, log)  # the press moment (start + 0.5 s), full weight
    bpy.context.view_layer.update()
    ev = rig.evaluated_get(bpy.context.evaluated_depsgraph_get()).pose.bones
    head1 = rig.matrix_world @ ev['head'].tail
    assert log, 'no contact measured at full weight'
    assert log[-1] < 0.005, f'fingertip {log[-1] * 1000:.1f} mm from the key'
    assert head1.z < head0.z - 0.02, f'head did not come down towards the key ({(head0.z - head1.z) * 1000:.0f} mm)'
    return f'fingertip-to-key {log[-1] * 1000:.1f} mm, head down {(head0.z - head1.z) * 1000:.0f} mm'


@test
def test_parity_passes_restore():
    """cycles/blender/parity.py: a plate, a matte and each lighting experiment (shadows, direct, noemit, neutral)
    rendered between two frames leave the scene as it was (the second frame is pixel-identical to the first; each
    experiment changes its frame), and the matte classifies like the Three.js matte: character white (a
    see-through visor included), an opaque box in front black, a glass pane in front not drawn, background black."""
    import builder
    import parity
    from bpy_extras.object_utils import world_to_camera_view
    fresh()
    rig, _suit, _parts = builder.build('operator-ops11')
    sc = bpy.context.scene
    sc.world = bpy.data.worlds.new('W')
    cam = bpy.data.objects.new('Cam', bpy.data.cameras.new('Cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.location = (0, -5, 1.0)
    cam.rotation_euler = (math.radians(90), 0, 0)
    cam.data.lens = 40

    def mat(name, **inputs):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = m.node_tree.nodes['Principled BSDF']
        for k, v in inputs.items():
            b.inputs[k].default_value = v
        return m
    bpy.context.view_layer.update()
    chest = rig.matrix_world @ rig.pose.bones['spine03'].head
    shin = rig.matrix_world @ rig.pose.bones['lowerleg02.L'].head
    bpy.ops.mesh.primitive_cube_add(size=0.35, location=(0, -1.0, shin.z))  # hides the shins
    box = bpy.context.active_object
    box.data.materials.append(mat('box', **{'Base Color': (0.8, 0.2, 0.2, 1)}))
    bpy.ops.mesh.primitive_plane_add(size=0.3, location=(0, -1.0, chest.z), rotation=(math.radians(90), 0, 0))  # glass over the chest
    glass = bpy.context.active_object
    glass.data.materials.append(mat('glass', **{'Transmission Weight': 1.0, 'Roughness': 0.0}))
    light = bpy.data.objects.new('L', bpy.data.lights.new('L', 'POINT'))
    light.data.energy = 800
    light.location = (1.5, -3, 3)
    sc.collection.objects.link(light)
    sc.render.engine = 'CYCLES'
    sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 60, 100, 100
    sc.cycles.samples, sc.cycles.use_denoising, sc.cycles.seed = 8, False, 7
    sc.view_settings.view_transform = 'AgX'
    sc.render.image_settings.file_format, sc.render.image_settings.color_mode = 'PNG', 'RGB'
    tmp = tempfile.mkdtemp()

    def render(name):
        path = os.path.join(tmp, name + '.png')
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(path)
        px = list(img.pixels)
        bpy.data.images.remove(img)
        return px

    # an emissive panel beside the character (a screen) and a keyed exposure, for the lighting experiments
    bpy.ops.mesh.primitive_plane_add(size=0.6, location=(-0.7, -0.3, chest.z), rotation=(math.radians(90), 0, math.radians(-30)))
    screen = bpy.context.active_object
    em = bpy.data.materials.new('screen')
    em.use_nodes = True
    em.node_tree.nodes['Principled BSDF'].inputs['Emission Color'].default_value = (0.2, 1.0, 0.3, 1)
    em.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 20.0
    screen.data.materials.append(em)
    sc.frame_set(1)
    sc.view_settings.exposure = 0.3
    sc.view_settings.keyframe_insert('exposure', frame=1)
    sample = {'exposure': 1.5, 'lights': [{'id': 'L', 'castShadow': False}]}

    rigs = {'operator': rig}
    f1 = render('f1')
    undo = parity._plate(rigs)
    plate = render('plate')
    undo()
    undo, counts = parity._matte(rigs, None)
    matte = render('matte')
    undo()
    lit = {}
    for name, make in (('shadows', lambda: parity._shadows(sample)), ('direct', parity._direct), ('noemit', lambda: parity._noemit(rigs)), ('neutral', lambda: parity._neutral(sample))):
        undo = make()
        if name == 'shadows':
            assert not light.data.use_shadow, 'shadows: the light Three.js does not shadow still casts shadows'
        if name == 'noemit':
            assert not screen.visible_diffuse, 'noemit: the screen still lights by diffuse bounce'
        if name == 'neutral':
            assert sc.view_settings.view_transform == 'Khronos PBR Neutral' and abs(sc.view_settings.exposure - math.log2(1.5)) < 1e-6
        lit[name] = render(name)
        undo()
        assert lit[name] != f1, f'{name}: the experiment changed nothing'
    assert light.data.use_shadow and screen.visible_diffuse and sc.view_settings.view_transform == 'AgX'
    f2 = render('f2')
    assert f1 == f2, f'the scene changed: max diff {max(abs(a - b) for a, b in zip(f1, f2)):.4f}'
    assert abs(sc.view_settings.exposure - 0.3) < 1e-6, 'keyed exposure not restored'
    assert plate != f1, 'the plate still shows the character'
    assert counts['hidden'] == 1 and counts['occluders'] == 2, counts  # the box and the screen
    W, H = 60, 100

    def at(img, p):
        v = world_to_camera_view(sc, cam, Vector(p))
        x, y = min(W - 1, int(v.x * W)), min(H - 1, int(v.y * H))  # Blender images start at the bottom row
        return img[(y * W + x) * 4]
    head = rig.matrix_world @ rig.pose.bones['head'].tail
    assert at(matte, head) > 0.99, 'helmet not white in the matte'
    assert at(matte, chest) > 0.99, 'chest behind the glass pane not white (glass must not occlude)'
    assert at(matte, (0, -1.0, shin.z)) < 0.01, 'the box in front of the shins is not black'
    assert at(matte, (0.9, 0, 1.0)) < 0.01, 'background not black'
    vals = set(round(v, 3) for v in matte[0::4])
    white = sum(1 for v in matte[0::4] if v > 0.5)
    return f'restore exact ({len(f1) // 4} px) after plate, matte and {", ".join(lit)}; matte {white} px white, values {sorted(vals)[:2]}…{sorted(vals)[-1:]}, {counts}'

if __name__ == '__main__':
    only = sys.argv[sys.argv.index('--') + 1 :] if '--' in sys.argv else []
    for t in (test_assets_match_manifest, test_skeleton_and_weights, test_costume_roles, test_materials_have_flat_fallback,
              test_identity_hash, test_placement_ground_contact, test_interaction_contact, test_walk_footlock_and_knees,
              test_camera_frames_character, test_renderer_smoke, test_version_compatibility, test_gloves_cover_separated_fingers,
              test_helmet_variants, test_locomotion_planned_walk, test_locomotion_drive_partial_walk, test_identity_records_v2,
              test_material_spec, test_identity_reference_pose, test_seated_legs, test_tablet_grip, test_pointing_reads,
              test_secondary_motion_deterministic, test_reach_lean, test_press_reaches_low_key, test_parity_passes_restore):
        if not only or t.__name__ in only:
            t()
    failed = [r for r in results if not r[1]]
    print(f'RESULT {len(results) - len(failed)}/{len(results)} passed', flush=True)
    sys.exit(1 if failed else 0)
