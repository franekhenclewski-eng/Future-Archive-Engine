"""
Production-path character sequence probe (Stage III Part VI, X10): what a Cycles shot really draws of its
characters, frame by frame, without rendering.

  blender -b --factory-startup --python-exit-code 1 --python tests/blender/character_sequence_probe.py -- \
      scene.json OUT.json [--seed N] [--frames a,b,c]

Reads a scene contract (src/core/scene-contract.ts, written by src/cli/character-sequence.ts) and builds its
characters exactly as src/engines/cycles/blender/render_contract.py does (its own build_character and the secondary
swing of the belt pouches, imported from that module, never copied; the set, lights and camera are left out: nothing
in a character's build reads them). Then, for every character, it hashes the evaluated vertex positions of every
mesh object the character owns (descendants of its rig, and meshes deformed by it) at each frame:

  (a) in order: frames 0 … n−1, as a render draws them;
  (b) in a seeded random order (random.Random(seed).shuffle);
  (c) in order again after a scene reset: factory settings and a new build from the contract, as a resumed render in a
      new Blender process builds it (with the scene-build cache, when FAE_BUILD_CACHE names one, as production does).

and, on pass (a), the largest vertex step between adjacent frames (with the object and vertex), the largest step of
any bone's head or tail in the same frame, the step of the rig's origin (the root) and the largest step of the rigid
helmet parts (objects named *Helmet*, bone-parented, no armature modifier). An object whose evaluated vertex count
differs from the frame before has no vertex step there: the change is recorded (frame, object, both counts, its
modifiers) in topologyChanges. The verdict is not taken here: the CLI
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

PROBE_VERSION = '1.0.0'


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
    """render_contract.main's character block: a fresh scene, every character built and its pouches swung."""
    rc.reset()
    rc.LOOK.clear()
    rc.LOOK.update(contract.get('look') or {})
    n, fps = contract['frames'], contract['fps']
    contact_log, chars, cache = [], [], {}
    # build_character writes its solved grips into the character record: every build reads a fresh copy
    for c in json.loads(json.dumps(contract['characters'])):
        rig, _metrics = rc.build_character(c, fps, n, 0.0, contact_log)
        cache[c['cast']] = dict(rc.builder.LAST)
        rc.secondary.swing(rc.secondary.hinge_parts(rig), n, fps)
        chars.append((c['cast'], rig))
    bpy.context.view_layer.update()
    return chars, cache


def owned_meshes(rig):
    """The mesh objects a character draws: every mesh below its rig, and every mesh its armature deforms."""
    objs = {o for o in rig.children_recursive if o.type == 'MESH'}
    objs |= {o for o in bpy.data.objects if o.type == 'MESH' and o.find_armature() == rig}
    return sorted(objs, key=lambda o: o.name)


def is_rigid_helmet(o):
    return 'Helmet' in o.name and o.parent_type == 'BONE' and not any(m.type == 'ARMATURE' for m in o.modifiers)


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


def pass_in_order(chars, frames, stats):
    """Digests of every character at `frames`, in that order; with `stats`, the steps between consecutive entries.
    Also what each character draws (object, evaluated vertex count, rigid helmet part) at the first frame."""
    meshes = {cast: owned_meshes(rig) for cast, rig in chars}
    digests = {cast: [] for cast, _ in chars}
    drawn = {}
    prev = {}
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
            if cast in prev:
                pw, pb, pr = prev[cast]
                step, at, helmet = 0.0, None, 0.0
                for o, a, b in zip(objs, pw, world):
                    if a.shape != b.shape:
                        # the evaluated mesh has another vertex count than in the frame before: no vertex step exists
                        # for it; recorded as found (frame, object, both counts), never skipped silently
                        s['topologyChanges'].append({'frame': f, 'object': o.name, 'from': int(len(a)), 'to': int(len(b)), 'modifiers': [m.type for m in o.modifiers]})
                        continue
                    if not len(a):
                        continue
                    dv = np.linalg.norm(b - a, axis=1)
                    k = int(np.argmax(dv))
                    if dv[k] > step:
                        step, at = float(dv[k]), [o.name, k]
                    if is_rigid_helmet(o):
                        helmet = max(helmet, float(dv[k]))
                s['vertexStep'].append(step)
                s['vertexAt'].append(at)
                s['boneStep'].append(float(np.max(np.linalg.norm(bones - pb, axis=1))))
                s['rootStep'].append(float(np.linalg.norm(root - pr)))
                s['helmetStep'].append(helmet)
            prev[cast] = (world, bones, root)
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
    chars, cache_a = build(contract)
    t_build = time.time() - t0
    stats = {cast: {'vertexStep': [], 'vertexAt': [], 'boneStep': [], 'rootStep': [], 'helmetStep': [], 'topologyChanges': []} for cast, _ in chars}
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
    chars_c, cache_c = build(contract)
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
        'seconds': {'build': round(t_build, 1), 'inOrder': round(t_a, 1), 'randomOrder': round(t_b, 1), 'rebuild': round(t_build_c, 1), 'afterReset': round(t_c, 1)},
        'characters': [],
    }
    for cast in casts:
        out['characters'].append({
            'cast': cast,
            'identityHash': drawn_a[cast]['identityHash'],
            'buildCache': {'first': cache_a.get(cast), 'afterReset': cache_c.get(cast)},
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
