"""
Build a cinematic character from its identity record (identities.json, generated from the shared character
library src/engines/character/characters.ts). One function, used by the Cycles backend and by the look-dev labs.

  rig, suit, parts = builder.build('researcher-hb04')

The rig carries custom properties fae_identity, fae_identity_hash (the library's hash of the whole definition) and
fae_height, so a render report can prove which character it drew.

Build cache (docs/PERFORMANCE.md, "Scene-build cache"). Building the body and the costume is most of a Blender scene
build (about 40 s), and it depends only on the identity record, the object name and the builder itself. With
FAE_BUILD_CACHE=<dir> the objects of a fresh build are written to <dir>/<key>.blend and later builds with the same
key append them instead of rebuilding. The key (cache_key) covers the record, the name, the builder's Python sources,
the MakeHuman asset files, FAE_CHAR_ITER, the Blender version and the cache format. Unset (the default) or "0": every
build is fresh, exactly as before. A file that cannot be read is ignored and rebuilt. A file being written carries its
process id; what a stopped Blender left of one is removed by the next build that writes to the cache.

Generated bodies (record cinematic.generated, set by the pipeline from a production's cast[].body;
docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md): instead of the MakeHuman macro build, the rig and body the
internal Stage 2 (global stage 3) body generator saved (body.blend) are appended and dressed with the same costume.
The record carries the generation request hash and the keys of the generator's sources and assets, so the cache key
changes with the body. It names body.blend under output/, which is the run's output directory (run_path).
"""
import hashlib
import json
import os
import re
import tempfile

import bpy

import costume
import mh
import pose

HERE = os.path.dirname(os.path.abspath(__file__))
IDENTITIES = os.path.join(HERE, 'identities.json')
SYSTEM_MAJOR = {'sealed-suit': 0}


def load(ident, path=IDENTITIES):
    with open(path) as f:
        data = json.load(f)
    assert data.get('schema') == 2, f'{path}: identity schema {data.get("schema")} (expected 2)'
    if ident not in data['characters']:
        raise KeyError(f'unknown identity {ident!r} (known: {", ".join(sorted(data["characters"]))})')
    return data['characters'][ident]


def check_record(rec):
    cin = rec['cinematic']
    if cin['system'] not in SYSTEM_MAJOR:
        raise ValueError(f"costume system {cin['system']!r} is not implemented")
    major = int(cin['systemVersion'].split('.')[0])
    if major != SYSTEM_MAJOR[cin['system']]:
        raise ValueError(f"{cin['system']} {cin['systemVersion']}: this builder implements major {SYSTEM_MAJOR[cin['system']]}")
    if cin['preset'] not in costume.ROLES:
        raise ValueError(f"unknown preset {cin['preset']!r}")


CACHE_FORMAT = 1
# every module whose code runs during build(); a change to any of them is a new key
BUILD_SOURCES = ('builder.py', 'costume.py', 'mh.py', 'pose.py', 'materials.py')
_HASHES = {}
# what the last build() did: off (no cache directory), hit, miss (built and written) or unreadable (rebuilt)
LAST = {'status': 'off', 'key': None}


def _hash_files(paths):
    h = hashlib.sha256()
    for p in paths:
        h.update(os.path.basename(p).encode() if p.startswith(HERE) else os.path.relpath(p, mh.ROOT).encode())
        h.update(b'\0')
        with open(p, 'rb') as f:
            h.update(f.read())
        h.update(b'\0')
    return h.hexdigest()


def sources_hash():
    if 'sources' not in _HASHES:
        _HASHES['sources'] = _hash_files([os.path.join(HERE, n) for n in BUILD_SOURCES])
    return _HASHES['sources']


def assets_hash(root=None):
    root = root or mh.ROOT
    if root not in _HASHES:
        files = sorted(os.path.join(d, f) for d, _, fs in os.walk(root) for f in fs)
        _HASHES[root] = _hash_files(files)
    return _HASHES[root]


def cache_key(name, rec):
    """Everything a build depends on. Equal keys build equal objects (tests/blender: build cache)."""
    facts = {
        'format': CACHE_FORMAT,
        'blender': bpy.app.version_string,
        'iter': costume.ITER,
        'name': name,
        'record': rec,
        'sources': sources_hash(),
        'assets': assets_hash(),
    }
    return hashlib.sha256(json.dumps(facts, sort_keys=True, separators=(',', ':')).encode()).hexdigest()[:32]


def _cache_dir():
    d = os.environ.get('FAE_BUILD_CACHE', '')
    return None if d in ('', '0') else d


#: a cache file being written: tmp-<pid>-<random>.blend (Blender writes <name>@ first), and its .json index
TMP_FILE = re.compile(r'^tmp-(\d+)-')


def _running(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _sweep(folder):
    """Remove the temporary files of ended processes: a Blender stopped while it wrote (an abort, a kill) left them."""
    for name in os.listdir(folder):
        m = TMP_FILE.match(name)
        if m and not _running(int(m.group(1))):
            try:
                os.remove(os.path.join(folder, name))
            except FileNotFoundError:  # another build removed it first
                pass


def _save(path, rig, suit, parts, created):
    """Write the objects a build created (and everything they reference) to path, atomically, with an index."""
    own = [p for p in parts if p not in (rig, suit)]
    order = [rig, suit] + own
    order += sorted((o for o in created if o not in order), key=lambda o: o.name)
    active = bpy.context.view_layer.objects.active
    index = {
        'format': CACHE_FORMAT,
        'objects': [o.name for o in order],
        'parts': len(own),
        'active': order.index(active) if active in order else None,
        'selected': [i for i, o in enumerate(order) if o.select_get()],
    }
    os.makedirs(os.path.dirname(path), exist_ok=True)
    _sweep(os.path.dirname(path))
    fd, tmp = tempfile.mkstemp(prefix=f'tmp-{os.getpid()}-', suffix='.blend', dir=os.path.dirname(path))
    os.close(fd)
    bpy.data.libraries.write(tmp, set(order), fake_user=False, compress=False)
    with open(tmp + '.json', 'w') as f:
        json.dump(index, f)
    os.replace(tmp + '.json', path + '.json')
    os.replace(tmp, path)


def _load(path):
    """Append a cached build into the current scene. Returns (rig, suit, parts) or raises."""
    with open(path + '.json') as f:
        index = json.load(f)
    if index.get('format') != CACHE_FORMAT:
        raise ValueError(f'cache format {index.get("format")}')
    names = index['objects']
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        missing = [n for n in names if n not in src.objects]
        if missing:
            raise ValueError(f'objects missing from the cache file: {missing[:3]}')
        dst.objects = list(names)
    objs = list(dst.objects)  # appended copies, in index order (renamed by Blender on a name clash, like a fresh build)
    if len(objs) != len(names) or any(o is None for o in objs):
        raise ValueError('append returned fewer objects than indexed')
    for o in objs:
        bpy.context.collection.objects.link(o)
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for i in index['selected']:
        objs[i].select_set(True)
    if index['active'] is not None:
        bpy.context.view_layer.objects.active = objs[index['active']]
    bpy.context.view_layer.update()
    lib = bpy.data.libraries.get(os.path.basename(path))
    if lib is not None:
        bpy.data.libraries.remove(lib)
    return objs[0], objs[1], objs[2:2 + index['parts']]


def build(ident, name=None, record=None):
    """Body (MakeHuman CC0, scaled to the identity's height) + sealed-suit costume. Returns (rig, suit, parts)."""
    rec = record or load(ident)
    check_record(rec)
    name = name or ident
    cache = _cache_dir()
    key = cache_key(name, rec) if cache else None
    path = os.path.join(cache, key + '.blend') if cache else None
    LAST.update(status='off', key=key)
    if path and os.path.exists(path) and os.path.exists(path + '.json'):
        try:
            rig, suit, parts = _load(path)
            print(f"IDENTITY {ident} {rec['identityHash']}", flush=True)
            print(f'FAE_BUILD_CACHE hit {os.path.basename(path)}', flush=True)
            LAST['status'] = 'hit'
            return rig, suit, parts
        except Exception as e:  # a damaged or foreign file is not trusted: rebuild and overwrite
            print(f'FAE_BUILD_CACHE unreadable {os.path.basename(path)}: {e}', flush=True)
            LAST['status'] = 'unreadable'
    before = set(bpy.data.objects)
    rig, suit, parts = _fresh(ident, name, rec)
    if path:
        scene = bpy.context.scene.objects
        # only what the build linked into the scene; helpers it left unlinked come along as references, unlinked
        _save(path, rig, suit, parts, [o for o in bpy.data.objects if o not in before and scene.get(o.name) == o])
        print(f'FAE_BUILD_CACHE miss {os.path.basename(path)}', flush=True)
        if LAST['status'] == 'off':
            LAST['status'] = 'miss'
    return rig, suit, parts


def run_path(p):
    """
    The file a record names: absolute, or relative to the checkout, where `output/...` is the run's output directory
    (FAE_OUTPUT_DIR, which FAE sets for every Blender it starts; output/ in the checkout without it). The record names
    the same path wherever that directory is, so the keys made from the record do not depend on it.
    """
    out = os.environ.get('FAE_OUTPUT_DIR')
    if out and p.startswith('output/'):
        return os.path.join(out, p[len('output/'):])
    return p if os.path.isabs(p) else os.path.join(mh.REPO, p)


def generated_body(gen, name):
    """Append the generated rig and body (body.blend written by body_gen.py), named as mh.build names its objects."""
    path = run_path(gen['blend'])
    if not os.path.exists(path):
        raise FileNotFoundError(f"generated body {gen['spec']} (request {gen['requestHash']}) is not built: {path} is missing "
                                f"(npx tsx src/cli/character.ts generate {gen['spec']})")
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        dst.objects = [n for n in src.objects]
    rig = next((o for o in dst.objects if o is not None and o.type == 'ARMATURE'), None)
    body = next((o for o in dst.objects if o is not None and o.type == 'MESH'), None)
    if rig is None or body is None or len(dst.objects) != 2:
        raise ValueError(f'{path}: expected one armature and one mesh, got {[o.name for o in dst.objects if o]}')
    for o in (rig, body):
        bpy.context.collection.objects.link(o)
    rig.name = name + 'Rig'
    body.name = name
    body.data.name = name
    lib = bpy.data.libraries.get(os.path.basename(path))
    if lib is not None:
        bpy.data.libraries.remove(lib)
    mod = next((m for m in body.modifiers if m.type == 'ARMATURE'), None)
    if mod is None or mod.object is not rig or body.parent is not rig:
        raise ValueError(f'{path}: the body is not skinned to the rig')
    bpy.context.view_layer.update()
    return rig, body


def _fresh(ident, name, rec):
    cin = rec['cinematic']
    if cin.get('generated'):
        rig, body = generated_body(cin['generated'], name)
    else:
        b = cin['body']
        rig, body = mh.build(name=name, target_height=rec['height'], gender=b['gender'], muscle=b['muscle'], weight=b['weight'],
                             proportions=b.get('proportions', 0.5), height=0.5)
    suit, parts = costume.dress(rig, body, cin['preset'], cin['helmet'], marking=cin.get('marking'))
    pose.reset(rig)
    rig['fae_identity'] = ident
    rig['fae_identity_hash'] = rec['identityHash']
    rig['fae_height'] = rec['height']
    print(f"IDENTITY {ident} {rec['identityHash']}", flush=True)
    return rig, suit, parts
