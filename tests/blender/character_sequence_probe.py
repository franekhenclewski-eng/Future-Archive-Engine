"""
Production-path character sequence probe (Stage III Part VI, global stage 4; X10): what a Cycles shot really draws
of its characters, frame by frame, without rendering.

  blender -b --factory-startup --python-exit-code 1 --python tests/blender/character_sequence_probe.py -- \
      scene.json OUT.json [--seed N] [--frames a,b,c]

Reads a scene contract (src/core/scene-contract.ts, written by src/cli/character-sequence.ts) and builds its
characters exactly as src/engines/cycles/blender/render_contract.py does (its own build_character and the secondary
swing of the belt pouches, imported from that module, never copied; the set, lights and camera are left out: nothing
in a character's build reads them). Then, for every character, it hashes the evaluated vertex positions of every
object the character draws in a render (drawn_objects: the render-visible meshes, curves and text below its rig, and
the meshes its armature deforms; evaluated with the render's settings, use_render_settings: the render's subdivision
levels, for one) at each frame:

  (a) in order: frames 0 … n−1, as a render draws them;
  (b) in a seeded random order (random.Random(seed).shuffle);
  (c) in order again after a scene reset: factory settings and a new build from the contract, as a resumed render
      builds it (with the scene-build cache, when FAE_BUILD_CACHE names one, as production does). The Python modules
      stay loaded in this process; their module state (warnings, the material cache, which checks that its materials
      survived the reset) does not change what is built.

and, on pass (a), the largest vertex step between adjacent frames (with the object and vertex), the largest step of
any bone's head or tail in the same frame, the step of the rig's origin (the root) and the largest step of the rigid
helmet parts (objects named *Helmet*, bone-parented, no armature modifier). An object whose evaluated vertex count
differs from the frame before has no vertex step there: the change is recorded (frame, object, both counts, its
modifiers) in topologyChanges.

Carried or not (probe 2.0.0, CF11): the bone step is read at the bones' heads and tails, and a part beyond the last bone
point (a sole, a knee guard) turns on a longer lever than any of them, so a large step alone does not say that a part
left its bones. For every drawn vertex the probe therefore also computes the step that the bones it belongs to give it by
its weights (carried_steps, linear blend skinning from its rest position), and names per frame the largest step of a
vertex that moved further than that (strayStep: 0 when every vertex was carried). The bones it belongs to are its own bone,
which is the one with most of its weight if that is the bone nearest to it at rest or one joined to it, else the nearest,
and the bones joined to its own: skin at a joint is shared between them. A weight on any other bone, small or large, moves
the vertex away from its bones and does not excuse it: it counts for its own bone. The parts of a hinge that
secondary.py swings are carried by a pendulum, not by bones alone: they are measured by the hinge's angle step against
the bone (swingDeg) and its limit, the largest step a swing of secondary.MAX_DEG at secondary.FREQ_HZ makes in a frame.

The verdict is not taken here: the CLI
applies the pre-registered rule (docs/production/CHARACTER_CARRYOVER.md) to the numbers this writes. Nothing is
smoothed and nothing is rendered; the adapter directory is only read (no __pycache__ is written there).
"""
import hashlib
import json
import os
import random
import sys
import time

import bpy
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path.insert(0, os.path.join(REPO, 'src', 'engines', 'cycles', 'blender'))
import render_contract as rc  # noqa: E402

# 1.1.0: measures what a render draws (render-visible meshes, curves and text, at the render's subdivision levels);
# 1.0.0 measured every mesh below the rig at the viewport's levels, including the render-hidden body. 2.0.0: the step the
# bones of a vertex give it (carried, stray), the swing of hinged parts, and the bone of the largest bone step
PROBE_VERSION = '2.0.0'
# a vertex is carried when its step is at most this many times the step its bones give it: thickness, bevel and subdivision
# follow the armature, so an evaluated vertex is an average of carried ones, not one of them
CARRY_TOLERANCE = 1.02
CARRY_FLOOR = 1e-5  # metres: float32 vertex positions a few metres from the origin


def args():
    argv = sys.argv[sys.argv.index('--') + 1:]
    contract_file, out_file = argv[:2]
    seed, frames = 1, None
    rest = argv[2:]
    for i, a in enumerate(rest):
        if a == '--seed':
            seed = int(rest[i + 1])
        elif a == '--frames':
            frames = [int(x) for x in rest[i + 1].split(',') if x != '']
    return contract_file, out_file, seed, frames


def build(contract):
    """render_contract.main's character block: a fresh scene, every character built and its pouches swung; then the
    drawn objects set to evaluate as a render does (use_render_settings, per character: what it changed)."""
    rc.reset()
    rc.LOOK.clear()
    rc.LOOK.update(contract.get('look') or {})
    n, fps = contract['frames'], contract['fps']
    contact_log, chars, cache, settings = [], [], {}, {}
    # build_character writes its solved grips into the character record: every build reads a fresh copy
    for c in json.loads(json.dumps(contract['characters'])):
        rig, _metrics, _legs = rc.build_character(c, fps, contact_log)
        cache[c['cast']] = dict(rc.builder.LAST)
        rc.secondary.swing(rc.secondary.hinge_parts(rig), n, fps)
        chars.append((c['cast'], rig))
    bpy.context.view_layer.update()
    for cast, rig in chars:
        settings[cast] = use_render_settings(drawn_objects(rig))
    return chars, cache, settings


DRAWN_TYPES = ('MESH', 'CURVE', 'SURFACE', 'META', 'FONT')  # what Cycles draws as geometry (parity.py reads the same)


def drawn_objects(rig):
    """The objects a character draws in a render: every render-visible geometry object below its rig (meshes, and the
    curve and text parts: hoses, ridges, light strips, markings), and every render-visible mesh its armature deforms.
    The MakeHuman body under the suit is hidden from the render (costume.py) and is not drawn, so it is not measured."""
    objs = {o for o in rig.children_recursive if o.type in DRAWN_TYPES and not o.hide_render}
    objs |= {o for o in bpy.data.objects if o.type == 'MESH' and not o.hide_render and o.find_armature() == rig}
    return sorted(objs, key=lambda o: o.name)


def use_render_settings(objs):
    """Evaluate the drawn objects as a render does. The probe reads the viewport depsgraph, which uses the viewport
    settings; a render uses the render ones (a Subdivision Surface's render_levels, one level above the viewport on the
    costume's suit, gloves and boots; a curve's render resolution; a modifier shown only in renders). Copies the render
    settings onto the viewport ones of these objects (nothing is saved: the scene-build cache was written by the build)
    and returns what it changed."""
    changed = []
    for o in objs:
        if o.hide_viewport:
            o.hide_viewport = False
            changed.append(f'{o.name}: shown in the viewport')
        for m in o.modifiers:
            if m.show_viewport != m.show_render:
                m.show_viewport = m.show_render
                changed.append(f'{o.name}/{m.name}: shown as in renders')
            if m.type in ('SUBSURF', 'MULTIRES') and m.levels != m.render_levels:
                changed.append(f'{o.name}/{m.name}: levels {m.levels} -> {m.render_levels}')
                m.levels = m.render_levels
        d = o.data
        if o.type in ('CURVE', 'SURFACE', 'FONT') and d.render_resolution_u and d.render_resolution_u != d.resolution_u:
            changed.append(f'{o.name}: resolution_u {d.resolution_u} -> {d.render_resolution_u}')
            d.resolution_u = d.render_resolution_u
        if o.type == 'SURFACE' and d.render_resolution_v and d.render_resolution_v != d.resolution_v:
            changed.append(f'{o.name}: resolution_v {d.resolution_v} -> {d.render_resolution_v}')
            d.resolution_v = d.render_resolution_v
    bpy.context.view_layer.update()
    return changed


def is_rigid_helmet(o):
    return 'Helmet' in o.name and o.parent_type == 'BONE' and not any(m.type == 'ARMATURE' for m in o.modifiers)


def swing_limit_deg(fps):
    """The largest angle a hinge of secondary.py turns in one frame: a swing of MAX_DEG at FREQ_HZ, at its fastest."""
    return rc.secondary.MAX_DEG * 2 * np.pi * rc.secondary.FREQ_HZ / fps


def hinge_of(o, rig):
    """The swinging hinge above `o` (an animated empty between it and the rig, secondary.hinge_parts), or None."""
    p = o.parent
    while p is not None and p != rig:
        if p.type == 'EMPTY' and p.animation_data and p.animation_data.action:
            return p
        p = p.parent
    return None


def bone_worlds(rig, deps):
    """World matrix of every pose bone (n_bones x 4 x 4), and of the armature's rest pose."""
    re = rig.evaluated_get(deps)
    rm = np.array(re.matrix_world, dtype=np.float64)
    return rm @ np.array([np.array(pb.matrix) for pb in re.pose.bones], dtype=np.float64)


def nearest_bones(rest, segments):
    """Index of the bone segment nearest to each rest position. segments: m x 2 x 3 (head, tail)."""
    head, along = segments[:, 0], segments[:, 1] - segments[:, 0]
    out = np.empty(len(rest), dtype=np.int32)
    for i in range(0, len(rest), 8192):
        d = rest[i:i + 8192, None, :] - head
        u = np.clip((d * along).sum(axis=2) / np.maximum((along * along).sum(axis=1), 1e-12), 0, 1)
        out[i:i + 8192] = np.argmin(np.linalg.norm(d - u[:, :, None] * along, axis=2), axis=1)
    return out


def carriers(rig, objs):
    """What carries each drawn object, read once in the rest pose: [(weights, rest)] with weights = (vertex, bone, weight),
    three arrays of one entry per vertex and bone it belongs to (a vertex's weights add up to 1), and rest the n x 3 rest
    positions in the world, for the parts its armature deforms and the parts parented to a bone. The own bone of a
    deformed vertex is the one with most of its weight when that is the nearest to it (of the bones that carry any of the
    character's skin or clothes) or a parent or child of the nearest; otherwise the nearest, whatever its weights say. It
    belongs to that bone and to the parents and children of it by its weights; a weight on any other bone counts for its
    own. None for a swinging part, which has its own limit (swingDeg); weights None for a part that no bone carries: any
    step of it counts as stray."""
    index = {b.name: i for i, b in enumerate(rig.pose.bones)}
    before = rig.data.pose_position
    rig.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    rest_bones = bone_worlds(rig, deps)
    rm = np.array(rig.evaluated_get(deps).matrix_world, dtype=np.float64)
    ends = np.array([[tuple(b.bone.head_local), tuple(b.bone.tail_local)] for b in rig.pose.bones], dtype=np.float64) @ rm[:3, :3].T + rm[:3, 3]
    joined = np.eye(len(index), dtype=bool)
    for b in rig.pose.bones:
        if b.parent:
            joined[index[b.name], index[b.parent.name]] = joined[index[b.parent.name], index[b.name]] = True
    out, weighted, used = [], {}, set()
    for o in objs:
        if hinge_of(o, rig):
            out.append(None)
            continue
        oe = o.evaluated_get(deps)
        me = oe.to_mesh(preserve_all_data_layers=True, depsgraph=deps)
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get('co', co)
        m = np.array(oe.matrix_world, dtype=np.float64)
        rest = co.astype(np.float64).reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
        by = None
        if o.type == 'MESH' and any(x.type == 'ARMATURE' and x.object == rig for x in o.modifiers):
            names = [index.get(g.name) for g in o.vertex_groups]
            most, entries = [], []
            for k, v in enumerate(me.vertices):
                weights = [(g.weight, names[g.group]) for g in v.groups if g.weight > 0 and names[g.group] is not None]
                used.update(b for _, b in weights)
                most.append(max(weights, default=(0, -1))[1])
                entries += [(k, b, w) for w, b in weights]
            if most and min(most) >= 0:
                weighted[len(out)] = np.array(most, dtype=np.int32), [np.array(x) for x in zip(*entries)]
        elif o.parent == rig and o.parent_type == 'BONE':
            by = np.arange(len(rest)), np.full(len(rest), index[o.parent_bone]), np.ones(len(rest))
        oe.to_mesh_clear()
        out.append((by, rest))
    used = np.array(sorted(used), dtype=np.int32)
    for i, (most, (vertex, bone, weight)) in weighted.items():
        rest = out[i][1]
        near = used[nearest_bones(rest, ends[used])]
        own = np.where(joined[most, near], most, near)[vertex]
        out[i] = (vertex, np.where(joined[bone, own], bone, own), weight / np.bincount(vertex, weight)[vertex]), rest
    rig.data.pose_position = before
    bpy.context.view_layer.update()
    return out, np.linalg.inv(rest_bones)


def carried_steps(carrier, prev, now):
    """Per vertex, the step the bones it belongs to give it. prev, now: the bones' world matrices times their inverse rest
    matrices (n_bones x 4 x 4) at the two frames."""
    by, rest = carrier
    if by is None:
        return np.zeros(len(rest))
    vertex, bone, weight = by
    d = (now - prev)[bone, :3, :]  # the step of a point fixed to a bone is linear in its rest position
    steps = (np.einsum('nij,nj->ni', d[:, :, :3], rest[vertex]) + d[:, :, 3]) * weight[:, None]
    return np.linalg.norm([np.bincount(vertex, steps[:, i], len(rest)) for i in range(3)], axis=0)


def hinge_turns(rig, objs, deps):
    """Attitude of every swinging hinge in its bone's frame (rotation matrices by hinge name)."""
    re = rig.evaluated_get(deps)
    out = {}
    for h in {h for h in (hinge_of(o, rig) for o in objs) if h is not None}:
        bone = (re.matrix_world @ re.pose.bones[h.parent_bone].matrix).to_3x3().normalized()
        out[h.name] = bone.transposed() @ h.evaluated_get(deps).matrix_world.to_3x3().normalized()
    return out


def evaluate(rig, objs, deps):
    """(digest of the frame, world positions per object as float64 n×3, bone head/tail points in the world, root)."""
    h = hashlib.sha256()
    world = []
    for o in objs:
        oe = o.evaluated_get(deps)
        me = oe.to_mesh()
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get('co', co)
        oe.to_mesh_clear()
        m = np.array(oe.matrix_world, dtype=np.float64)
        h.update(o.name.encode())
        h.update(np.int64(co.size).tobytes())
        h.update(co.tobytes())
        h.update(m.tobytes())
        p = co.astype(np.float64).reshape(-1, 3)
        world.append(p @ m[:3, :3].T + m[:3, 3])
    re = rig.evaluated_get(deps)
    rm = np.array(re.matrix_world, dtype=np.float64)
    pts = []
    for pb in re.pose.bones:
        pts.append(tuple(pb.head))
        pts.append(tuple(pb.tail))
    bones = np.array(pts, dtype=np.float64) @ rm[:3, :3].T + rm[:3, 3]
    return h.hexdigest(), world, bones, rm[:3, 3].copy()


def frame_set(f):
    bpy.context.scene.frame_set(f + 1)  # render_contract renders frame f at scene frame f + 1
    return bpy.context.evaluated_depsgraph_get()


def new_stats():
    lists = ('vertexStep', 'vertexAt', 'vertexCarried', 'strayStep', 'strayAt', 'strayCarried', 'swingDeg', 'boneStep', 'boneAt', 'rootStep', 'helmetStep', 'topologyChanges')
    return {k: [] for k in lists}


def pass_in_order(chars, frames, stats):
    """Digests of every character at `frames`, in that order; with `stats`, the steps between consecutive entries.
    Also what each character draws (object, evaluated vertex count, rigid helmet part) at the first frame."""
    meshes = {cast: drawn_objects(rig) for cast, rig in chars}
    digests = {cast: [] for cast, _ in chars}
    drawn = {}
    prev = {}
    carry = {cast: carriers(rig, meshes[cast]) for cast, rig in chars} if stats is not None else {}
    for f in frames:
        deps = frame_set(f)
        for cast, rig in chars:
            objs = meshes[cast]
            d, world, bones, root = evaluate(rig, objs, deps)
            digests[cast].append(d)
            if cast not in drawn:
                drawn[cast] = {
                    'identityHash': rig.get('fae_identity_hash'),
                    'objects': [{'name': o.name, 'vertices': len(w), 'rigidHelmet': is_rigid_helmet(o)} for o, w in zip(objs, world)],
                }
            if stats is None:
                continue
            s = stats[cast]
            carried, rest_inv = carry[cast]
            skin = bone_worlds(rig, deps) @ rest_inv
            hinges = hinge_turns(rig, objs, deps)
            if cast in prev:
                pw, pb, pr, pskin, ph = prev[cast]
                step, at, helmet, own = 0.0, None, 0.0, None
                stray, stray_at, stray_own = 0.0, None, None
                for o, a, b, by in zip(objs, pw, world, carried):
                    if a.shape != b.shape:
                        # the evaluated mesh has another vertex count than in the frame before: no vertex step exists
                        # for it; recorded as found (frame, object, both counts), never skipped silently
                        s['topologyChanges'].append({'frame': f, 'object': o.name, 'from': int(len(a)), 'to': int(len(b)), 'modifiers': [m.type for m in o.modifiers]})
                        continue
                    if not len(a):
                        continue
                    dv = np.linalg.norm(b - a, axis=1)
                    k = int(np.argmax(dv))
                    rigid = carried_steps(by, pskin, skin) if by is not None and len(by[1]) == len(dv) else None
                    if dv[k] > step:
                        step, at, own = float(dv[k]), [o.name, k], None if rigid is None else float(rigid[k])
                    if rigid is not None:
                        off = np.where(dv > CARRY_TOLERANCE * rigid + CARRY_FLOOR, dv, 0.0)
                        j = int(np.argmax(off))
                        if off[j] > stray:
                            stray, stray_at, stray_own = float(off[j]), [o.name, j], float(rigid[j])
                    if is_rigid_helmet(o):
                        helmet = max(helmet, float(dv[k]))
                s['vertexStep'].append(step)
                s['vertexAt'].append(at)
                s['vertexCarried'].append(own)
                s['strayStep'].append(stray)
                s['strayAt'].append(stray_at)
                s['strayCarried'].append(stray_own)
                s['swingDeg'].append(max([float(np.degrees((ph[h].transposed() @ m).to_quaternion().angle)) for h, m in hinges.items()], default=0.0))
                bs = np.linalg.norm(bones - pb, axis=1)
                w = int(np.argmax(bs))
                s['boneStep'].append(float(bs[w]))
                s['boneAt'].append(f"{rig.pose.bones[w // 2].name} {'head' if w % 2 == 0 else 'tail'}")
                s['rootStep'].append(float(np.linalg.norm(root - pr)))
                s['helmetStep'].append(helmet)
            prev[cast] = (world, bones, root, skin, hinges)
    return digests, drawn


def main():
    contract_file, out_file, seed, only = args()
    with open(contract_file) as f:
        contract = json.load(f)
    major = int(contract['contractVersion'].split('.')[0])
    if major != rc.CONTRACT_MAJOR:
        raise SystemExit(f'scene contract {contract["contractVersion"]}: the adapter reads major {rc.CONTRACT_MAJOR}')
    n = contract['frames']
    frames = only if only is not None else list(range(n))
    t0 = time.time()
    chars, cache_a, settings_a = build(contract)
    t_build = time.time() - t0
    stats = {cast: new_stats() for cast, _ in chars}
    t1 = time.time()
    a, drawn_a = pass_in_order(chars, frames, stats)
    casts = [cast for cast, _ in chars]
    t_a = time.time() - t1
    order = list(frames)
    random.Random(seed).shuffle(order)
    t1 = time.time()
    b_shuffled, _ = pass_in_order(chars, order, None)
    t_b = time.time() - t1
    b = {cast: [None] * len(frames) for cast in b_shuffled}
    pos = {f: i for i, f in enumerate(frames)}
    for cast, ds in b_shuffled.items():
        for f, d in zip(order, ds):
            b[cast][pos[f]] = d
    t1 = time.time()
    # the first build's objects are gone after the reset: nothing of `chars` is read below this line
    chars_c, cache_c, _ = build(contract)
    t_build_c = time.time() - t1
    t1 = time.time()
    c, drawn_c = pass_in_order(chars_c, frames, None)
    t_c = time.time() - t1
    out = {
        'probe': PROBE_VERSION,
        'blender': bpy.app.version_string,
        'project': contract.get('project'),
        'shot': contract.get('shot'),
        'contractVersion': contract['contractVersion'],
        'fps': contract['fps'],
        'frames': frames,
        'seed': seed,
        'randomOrder': order,
        'swingLimitDeg': swing_limit_deg(contract['fps']),
        'seconds': {'build': round(t_build, 1), 'inOrder': round(t_a, 1), 'randomOrder': round(t_b, 1), 'rebuild': round(t_build_c, 1), 'afterReset': round(t_c, 1)},
        'characters': [],
    }
    for cast in casts:
        out['characters'].append({
            'cast': cast,
            'identityHash': drawn_a[cast]['identityHash'],
            'buildCache': {'first': cache_a.get(cast), 'afterReset': cache_c.get(cast)},
            'renderSettings': settings_a.get(cast, []),
            'objects': drawn_a[cast]['objects'],
            'sameObjectsAfterReset': drawn_c.get(cast) == drawn_a[cast],
            'digests': {'inOrder': a[cast], 'randomOrder': b[cast], 'afterReset': c.get(cast)},
            'steps': stats[cast],
        })
    with open(out_file, 'w') as f:
        json.dump(out, f)
    print(f'FAE_PROBE_DONE {out_file}', flush=True)


if __name__ == '__main__':
    main()
