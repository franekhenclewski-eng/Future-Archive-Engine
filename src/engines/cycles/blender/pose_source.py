"""
One authoritative pose for both renderers (cross-renderer parity only).

The Three.js runtime draws a cinematic identity with the shared skinned model (identity asset GLB) whose MakeHuman
skeleton is posed by retargeting the procedural rig (src/engines/character/runtime/skinned.ts). Blender poses the
same skeleton with its own acting library (acting.py, locomotion.py; legs.py on the shared locomotion plan). The two animation systems differ (stance
width, contrapposto, hand IK), so a parity frame compared renderers *and* poses at once: with identical plates the
silhouette IoU stayed at 0.78-0.82 against a 0.85 limit, the difference being the pose (doc 09 §9.2.2).

For a parity frame the Three.js pose is the authority: src/cli/parity.ts saves every bone's world matrix
(SkinnedIdentity.snapshot) and render_contract.py, given FAE_POSE_FILE, sets the Blender rig to exactly that pose
here. Both skeletons are the same MakeHuman armature (the GLB is exported from the builder's rig), so the mapping is
bone for bone:

  world_blender = C · W_three · K_b
    C    Y-up → Z-up, (x, y, z) → (x, -z, y), the mapping glTF and the scene contract use
    K_b  constant per bone: the rotation between the bone's glTF frame and its Blender frame, measured in the
         reference pose P0 (identity_asset.reference_pose — the pose the GLB's joints were exported in) as
         K_b = R(C · ref_b)⁻¹ · R(M_P0_b); a few degrees at most when the exporter keeps bone axes (reported)

Positions come from Three.js; rotations are applied parents first by computing each bone's basis matrix directly
(no depsgraph evaluation per bone). Never used for production renders.
"""
import json
import math
import re

import bpy
from mathutils import Matrix

import identity_asset
import pose

C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))


def _m(a):
    """Three.js column-major 16 floats → mathutils Matrix."""
    return Matrix([[a[c * 4 + r] for c in range(4)] for r in range(4)])


def sanitize(name):
    """THREE.PropertyBinding.sanitizeNodeName: spaces → '_', reserved characters [ ] . : / removed."""
    return re.sub(r'[\[\]\.:/]', '', re.sub(r'\s', '_', name))


def _rot(m):
    return m.to_3x3().normalized().to_4x4()


def load(path):
    with open(path) as f:
        return json.load(f)


def apply(rig, snap, frame):
    """Pose `rig` from a Three.js PoseSnapshot ({model, bones: {name: {world, ref}}}) and keep it for every frame.
    Returns a report: bones matched/missing, max |K| (deg), max P0 position mismatch (mm, after scale)."""
    sc = bpy.context.scene
    sc.frame_set(frame + 1)
    world = rig.matrix_world.copy()
    if rig.animation_data:
        rig.animation_data.action = None  # the snapshot replaces the keyed acting; the object stays where it is now
    rig.matrix_world = world
    muted = 0
    for pb in rig.pose.bones:
        for con in pb.constraints:
            if con.enabled:
                con.enabled = False
                muted += 1
    by_key = {sanitize(pb.name): pb for pb in rig.pose.bones}
    src = {by_key[k].name: v for k, v in snap['bones'].items() if k in by_key}
    missing = [pb.name for pb in rig.pose.bones if pb.name not in src]

    # K from the reference pose P0: Blender armature-space matrices vs the GLB joints' model-space matrices
    identity_asset.reference_pose(rig)
    bpy.context.view_layer.update()
    m_p0 = {pb.name: pb.matrix.copy() for pb in rig.pose.bones}
    K, k_max = {}, 0.0
    for name, b in src.items():
        k = _rot(C @ _m(b['ref'])).inverted() @ _rot(m_p0[name])
        K[name] = k
        k_max = max(k_max, math.degrees(k.to_quaternion().angle))
    # P0 position agreement (checks the mapping): bone heads relative to 'root', GLB model space vs armature space
    p_err = float('nan')
    if 'root' in src:
        r3, rb = (C @ _m(src['root']['ref'])).translation, m_p0['root'].translation
        p_err = max(((C @ _m(b['ref'])).translation - r3 - (m_p0[n].translation - rb)).length for n, b in src.items())
    pose.reset(rig)

    # wanted armature-space matrices (unit scale): position from Three.js, rotation C·W·K, both into the rig's frame
    inv = world.inverted()
    rig_rot = _rot(world).inverted()
    want = {}
    for name, b in src.items():
        w = C @ _m(b['world'])
        r = rig_rot @ _rot(w) @ K[name]
        r.translation = inv @ w.translation
        want[name] = r
    # basis matrices parents first: pose = parent_pose · (parent_rest⁻¹ · rest) · basis
    done = {}
    for pb in _parents_first(rig):
        bone = pb.bone
        m = want.get(pb.name)
        if m is None:  # not in the snapshot: keep its rest relation to the parent
            m = (done[pb.parent.name] @ (pb.parent.bone.matrix_local.inverted() @ bone.matrix_local)) if pb.parent else bone.matrix_local.copy()
        if pb.parent:
            rest_rel = pb.parent.bone.matrix_local.inverted() @ bone.matrix_local
            basis = rest_rel.inverted() @ done[pb.parent.name].inverted() @ m
        else:
            basis = bone.matrix_local.inverted() @ m
        pb.matrix_basis = basis
        done[pb.name] = m
    bpy.context.view_layer.update()
    # check: evaluated head positions against the wanted ones
    err = max((pb.matrix.translation - want[pb.name].translation).length for pb in rig.pose.bones if pb.name in want)
    rep = {'bones': len(src), 'missing': len(missing), 'mutedConstraints': muted, 'kMaxDeg': round(k_max, 2),
           'p0PositionErrorMm': round(p_err * 1000, 1), 'headErrorMm': round(err * 1000, 2)}
    print('FAE_POSE_SOURCE ' + ' '.join(f'{k}={v}' for k, v in rep.items()), flush=True)
    return rep


def _parents_first(rig):
    out = []

    def walk(pb):
        out.append(pb)
        for ch in pb.children:
            walk(ch)

    for pb in rig.pose.bones:
        if pb.parent is None:
            walk(pb)
    return out
