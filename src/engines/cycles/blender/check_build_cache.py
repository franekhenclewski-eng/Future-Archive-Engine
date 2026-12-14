"""
Verification of the build cache (builder.py): a cached build must equal a fresh one.

  blender -b --factory-startup --python check_build_cache.py -- <identity> <cache dir> <report.json>

In one Blender process, from an empty scene each time:
  fresh   FAE_BUILD_CACHE unset: the build as it always was
  cold    with the cache directory (a miss: builds and writes the file)
  warm    again (a hit: appends the file)
  clash   a warm build into a scene that already holds the same identity (name clashes, as with two figures)
and a corrupted file (rebuilt, not trusted). Each scene is reduced to a digest of everything a render reads (faces compared as a set, see mesh_digest):
object names, types, parents, transforms, custom properties, modifiers, mesh geometry, UVs, vertex groups and
weights, armature bones, pose, materials and their node trees. Not imported by render_contract.py, so it is not part
of the production cache key.
"""
import hashlib
import json
import os
import sys
import time

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import builder  # noqa: E402


def r6(x):
    return round(float(x), 6)


def vec(v):
    return [r6(c) for c in v]


def mat(m):
    return [vec(row) for row in m]


def props(idb):
    out = {}
    for k in idb.keys():
        v = idb[k]
        out[k] = v if isinstance(v, (int, float, str)) else str(list(v)) if hasattr(v, '__len__') else str(v)
    return out


def node_tree(nt):
    if nt is None:
        return None
    nodes = []
    for n in sorted(nt.nodes, key=lambda n: n.name):
        ins = {}
        for i in n.inputs:
            if hasattr(i, 'default_value') and not i.is_linked:
                dv = i.default_value
                ins[i.identifier] = vec(dv) if hasattr(dv, '__len__') else r6(dv) if isinstance(dv, float) else str(dv)
        extra = {a: str(getattr(n, a)) for a in ('operation', 'blend_type', 'data_type') if hasattr(n, a)}
        if getattr(n, 'node_tree', None):
            extra['group'] = n.node_tree.name.split('.')[0]
            extra['groupTree'] = node_tree(n.node_tree)
        nodes.append([n.bl_idname, n.name, ins, extra])
    links = sorted([l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier] for l in nt.links)
    return [nodes, links]


def mesh_digest(me):
    h = hashlib.sha256()
    for v in me.vertices:
        h.update(json.dumps(vec(v.co)).encode())
        h.update(json.dumps([[g.group, r6(g.weight)] for g in v.groups]).encode())
    # faces as a set: a fresh build's bmesh operations do not keep face order from run to run (measured: two fresh
    # builds have the same faces in a different order). Each face starts at its lowest vertex, winding kept; its UVs
    # follow it.
    uvs = [(uv.name, uv.data) for uv in me.uv_layers]
    faces = []
    for p in me.polygons:
        vs = list(p.vertices)
        loops = list(p.loop_indices)
        k = vs.index(min(vs))
        vs, loops = vs[k:] + vs[:k], loops[k:] + loops[:k]
        faces.append(json.dumps([vs, p.material_index, p.use_smooth, [[n, [vec(data[li].uv) for li in loops]] for n, data in uvs]]))
    for f in sorted(faces):
        h.update(f.encode())
    for a in me.attributes:
        h.update(f'{a.name}:{a.domain}:{a.data_type}'.encode())
    sk = me.shape_keys
    if sk:
        for kb in sk.key_blocks:
            h.update(kb.name.encode())
            for d in kb.data:
                h.update(json.dumps(vec(d.co)).encode())
    return {'verts': len(me.vertices), 'polys': len(me.polygons), 'hash': h.hexdigest()[:16]}


def base(name):
    """Blender's clash suffix (.001) depends on what else is in the file; the digest compares the base names."""
    return name.split('.')[0] if name else name


def digest():
    bpy.context.view_layer.update()  # world matrices of bone-parented parts follow the evaluated pose
    objs = []
    for o in sorted(bpy.context.scene.objects, key=lambda o: o.name):
        d = {
            'name': o.name,
            'type': o.type,
            'parent': o.parent.name if o.parent else None,
            'parentType': o.parent_type,
            'parentBone': o.parent_bone,
            'world': mat(o.matrix_world),
            'hide': [o.hide_render, o.hide_viewport],
            'props': props(o),
            'modifiers': [[m.type, m.name, getattr(getattr(m, 'object', None), 'name', None)] +
                          [str(getattr(m, a)) for a in ('thickness', 'offset', 'levels', 'render_levels', 'vertex_group', 'use_deform_preserve_volume') if hasattr(m, a)]
                          for m in o.modifiers],
            'constraints': [[c.type, c.name] for c in o.constraints],
            'vgroups': [g.name for g in o.vertex_groups],
            'materials': [base(s.material.name) if s.material else None for s in o.material_slots],
        }
        if o.type == 'MESH':
            d['mesh'] = mesh_digest(o.data)
        elif o.type == 'ARMATURE':
            d['bones'] = hashlib.sha256(json.dumps([[b.name, vec(b.head_local), vec(b.tail_local), mat(b.matrix_local), b.parent.name if b.parent else None]
                                                    for b in o.data.bones]).encode()).hexdigest()[:16]
            d['pose'] = hashlib.sha256(json.dumps([[p.name, mat(p.matrix_basis), [[c.type, c.name] for c in p.constraints]] for p in o.pose.bones]).encode()).hexdigest()[:16]
        elif o.type == 'CURVE' or o.type == 'FONT':
            d['data'] = str(o.data.bl_rna.identifier)
        objs.append(d)
    mats = {}
    for o in bpy.context.scene.objects:
        for s in o.material_slots:
            m = s.material
            if m and base(m.name) not in mats:
                mats[base(m.name)] = {'props': props(m), 'blend': str(getattr(m, 'blend_method', '')), 'nodes': node_tree(m.node_tree) if m.use_nodes else None}
    return {'objects': objs, 'materials': mats}


def summary(d):
    return hashlib.sha256(json.dumps(d, sort_keys=True).encode()).hexdigest()[:16]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def build(ident, name, cache):
    if cache:
        os.environ['FAE_BUILD_CACHE'] = cache
    else:
        os.environ.pop('FAE_BUILD_CACHE', None)
    t = time.time()
    builder.build(ident, name=name)
    return round(time.time() - t, 2)


def diff(a, b):
    """First differences between two digests, for the report."""
    out = []
    for x, y in zip(a['objects'], b['objects']):
        for k in x:
            if x[k] != y.get(k):
                out.append(f"{x['name']}.{k}")
    if len(a['objects']) != len(b['objects']):
        out.append(f"objects {len(a['objects'])} vs {len(b['objects'])}")
    for k in set(a['materials']) | set(b['materials']):
        if a['materials'].get(k) != b['materials'].get(k):
            out.append(f'material {k}')
    return out[:12]


def main():
    ident, cache, report = sys.argv[sys.argv.index('--') + 1:][:3]
    os.makedirs(cache, exist_ok=True)
    for f in os.listdir(cache):
        if f.endswith('.blend') or f.endswith('.blend.json'):
            os.remove(os.path.join(cache, f))
    out = {'identity': ident, 'blender': bpy.app.version_string, 'runs': {}}
    digests = {}
    for run, use in (('fresh', None), ('cold', cache), ('warm', cache)):
        reset()
        s = build(ident, 'lead', use)
        digests[run] = digest()
        out['runs'][run] = {'seconds': s, 'digest': summary(digests[run]), 'objects': len(digests[run]['objects'])}
    # two figures of the same identity: the second build clashes with the first one's names
    for run, use in (('clash-fresh', None), ('clash-warm', cache)):
        reset()
        build(ident, 'lead', use)
        os.environ['FAE_BUILD_CACHE'] = cache
        s = build(ident, 'lead', use)
        digests[run] = digest()
        out['runs'][run] = {'seconds': s, 'digest': summary(digests[run]), 'objects': len(digests[run]['objects'])}
    # a damaged cache file is not trusted
    files = [f for f in os.listdir(cache) if f.endswith('.blend')]
    with open(os.path.join(cache, files[0]), 'wb') as f:
        f.write(b'not a blend file')
    reset()
    s = build(ident, 'lead', cache)
    digests['corrupt'] = digest()
    out['runs']['corrupt'] = {'seconds': s, 'digest': summary(digests['corrupt']), 'objects': len(digests['corrupt']['objects'])}
    out['equal'] = {
        'cold=fresh': digests['cold'] == digests['fresh'],
        'warm=fresh': digests['warm'] == digests['fresh'],
        'corrupt=fresh': digests['corrupt'] == digests['fresh'],
        'clash-warm=clash-fresh': digests['clash-warm'] == digests['clash-fresh'],
    }
    out['differences'] = {k: diff(digests['fresh'], digests[k]) for k in ('cold', 'warm', 'corrupt')}
    out['differences']['clash'] = diff(digests['clash-fresh'], digests['clash-warm'])
    out['key'] = builder.cache_key('lead', builder.load(ident))
    with open(report, 'w') as f:
        json.dump(out, f, indent=1)
    print('FAE_CHECK ' + json.dumps(out['equal']), flush=True)
    if not all(out['equal'].values()):
        raise SystemExit(1)


main()
