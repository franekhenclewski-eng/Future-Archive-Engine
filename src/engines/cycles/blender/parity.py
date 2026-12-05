"""
Cross-renderer parity passes (src/cli/parity.ts) — never used by a production render.

render_contract.py imports this module only when FAE_PARITY_PASSES is set (importlib, not a static import), so the
production Cycles cache key (src/engines/cycles/render-shot.ts cyclesSourceHash: the static import closure of
render_contract.py) does not depend on it, and editing it cannot invalidate production renders.

One Blender process renders every pass of a parity frame, in order, from one built scene (the character build is
~90 % of a pass, docs/PERFORMANCE.md):

  FAE_PARITY_PASSES   comma list of `<pose>:<mode>` (output: FRAMES_DIR/<pose>-<mode>/fNNNN.png)
      pose  own      Blender's own acting (acting.py / locomotion.py)
            shared   the Three.js model's bone matrices (FAE_POSE_FILE, pose_source.py); applied once, after every
                     `own` pass (the keyed acting is dropped), so `own` passes must come first
      mode  frame    the frame as rendered
            plate    the characters cast shadows and show in reflections but the camera does not see them
            matte    object-ID mask: characters flat white, opaque set surfaces flat black (they still hide what is
                     behind them), see-through set surfaces, lights, fog, world and post left out — the same
                     classification as the Three.js matte (render/runtime/matte.ts)
  FAE_POSE_FILE       pose.json from the Three.js session (needed by `shared` passes)

Every pass restores what it changed, so a pass renders exactly what a process of its own would (checked by
`test_parity_passes_restore` in poc/character-visual/blender/tests.py).
"""
import os

import bpy

import pose_source

POSES = ('own', 'shared')
MODES = ('frame', 'plate', 'matte')
MATTE_STRENGTH = 10.0  # emission well above 1 so any view transform or exposure clips it to white


def parse(spec):
    passes = []
    for item in (x.strip() for x in spec.split(',') if x.strip()):
        p, _, m = item.partition(':')
        if p not in POSES or m not in MODES:
            raise SystemExit(f'FAE_PARITY_PASSES: bad pass {item!r} (pose {POSES}, mode {MODES})')
        passes.append((p, m))
    if not passes:
        raise SystemExit('FAE_PARITY_PASSES is empty')
    seen_shared = False
    for p, _ in passes:
        if p == 'shared':
            seen_shared = True
        elif seen_shared:
            raise SystemExit('FAE_PARITY_PASSES: `own` passes must come before `shared` ones (the shared pose replaces the acting)')
    return passes


def worn(rig):
    """Everything that draws the character: the rig, what is parented to it at any depth, and every skinned mesh."""
    out = {rig, *rig.children_recursive}
    out.update(o for o in bpy.data.objects if o.find_armature() == rig)
    return out


# ---------------------------------------------------------------- modes

def _plate(rigs):
    objs = set().union(*(worn(r) for r in rigs.values()))
    prev = {o: o.visible_camera for o in objs}
    for o in objs:
        o.visible_camera = False

    def undo():
        for o, v in prev.items():
            o.visible_camera = v
    return undo


def _flat(name, rgb):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        for n in list(nt.nodes):
            nt.nodes.remove(n)
        em = nt.nodes.new('ShaderNodeEmission')
        em.inputs['Color'].default_value = (*rgb, 1)
        em.inputs['Strength'].default_value = MATTE_STRENGTH if any(rgb) else 0.0
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
    return m


def _clear():
    m = bpy.data.materials.get('FAE_MATTE_CLEAR')
    if m is None:
        m = bpy.data.materials.new('FAE_MATTE_CLEAR')
        m.use_nodes = True
        nt = m.node_tree
        for n in list(nt.nodes):
            nt.nodes.remove(n)
        tr = nt.nodes.new('ShaderNodeBsdfTransparent')
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        nt.links.new(tr.outputs['BSDF'], out.inputs['Surface'])
    return m


def see_through(mat):
    """A set surface the camera sees through (the Three.js rule: opacity < 0.98 or transmission > 0.5)."""
    if mat is None or not mat.use_nodes:
        return False
    for n in mat.node_tree.nodes:
        if n.type == 'BSDF_PRINCIPLED':
            a = n.inputs['Alpha']
            t = n.inputs.get('Transmission Weight') or n.inputs.get('Transmission')
            if (not a.is_linked and a.default_value < 0.98) or (t is not None and not t.is_linked and t.default_value > 0.5):
                return True
    return False


def _matte(rigs, fog):
    sc = bpy.context.scene
    undo = []
    character = set().union(*(worn(r) for r in rigs.values()))
    white, black, clear = _flat('FAE_MATTE_WHITE', (1, 1, 1)), _flat('FAE_MATTE_BLACK', (0, 0, 0)), _clear()
    counts = {'character': 0, 'occluders': 0, 'hidden': 0}
    for o in list(sc.objects):
        if o.type == 'LIGHT' or o is fog:
            if not o.hide_render:
                o.hide_render = True
                undo.append(lambda o=o: setattr(o, 'hide_render', False))
            continue
        if o.type not in ('MESH', 'CURVE', 'SURFACE', 'META', 'FONT') or o.hide_render:
            continue
        own = o in character
        slots = o.material_slots
        if not own and slots and all(see_through(s.material) for s in slots):
            o.hide_render = True
            undo.append(lambda o=o: setattr(o, 'hide_render', False))
            counts['hidden'] += 1
            continue
        counts['character' if own else 'occluders'] += 1
        flat = white if own else black
        if not slots:
            o.data.materials.append(flat)
            undo.append(lambda o=o: o.data.materials.pop())
            continue
        for s in slots:
            prev, link = s.material, s.link
            # an object-linked override leaves shared mesh data (instanced set pieces) untouched
            s.link = 'OBJECT'
            s.material = clear if (not own and see_through(prev)) else flat
            undo.append(lambda s=s, prev=prev, link=link: (setattr(s, 'material', prev if link == 'OBJECT' else None), setattr(s, 'link', link)))
    world = sc.world
    black_world = bpy.data.worlds.get('FAE_MATTE_WORLD') or bpy.data.worlds.new('FAE_MATTE_WORLD')
    black_world.use_nodes = True
    black_world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0
    sc.world = black_world
    undo.append(lambda: setattr(sc, 'world', world))
    vs, cy, cam = sc.view_settings, sc.cycles, sc.camera.data
    saved = (vs.view_transform, vs.look, cy.use_denoising, cy.max_bounces, sc.render.use_compositing, cam.dof.use_dof)
    vs.view_transform, vs.look = 'Standard', 'None'
    cy.use_denoising, cy.max_bounces, sc.render.use_compositing, cam.dof.use_dof = False, 0, False, False

    def restore_settings():
        vs.view_transform, vs.look, cy.use_denoising, cy.max_bounces, sc.render.use_compositing, cam.dof.use_dof = saved
    undo.append(restore_settings)
    print(f"FAE_PARITY_MATTE character={counts['character']} occluders={counts['occluders']} hidden={counts['hidden']}", flush=True)

    def run_undo():
        for u in reversed(undo):
            u()
    return run_undo, counts


# ---------------------------------------------------------------- driver

def run(passes, rigs, fog, frames_dir, frame, render_frame):
    """Render `passes` (parse()) at `frame`. `render_frame(path)` renders the current scene to a PNG.
    Returns the report block: pose source per cast, matte counts, seconds per pass."""
    report = {'passes': {}, 'poseSource': None}
    shared_applied = False
    for p, m in passes:
        if p == 'shared' and not shared_applied:
            path = os.environ.get('FAE_POSE_FILE')
            if not path:
                raise SystemExit('FAE_PARITY_PASSES has `shared` passes but no FAE_POSE_FILE')
            snaps = pose_source.load(path)
            report['poseSource'] = {}
            for cast, rig in rigs.items():
                if cast not in snaps:
                    raise SystemExit(f'FAE_POSE_FILE has no pose for {cast}')
                report['poseSource'][cast] = pose_source.apply(rig, snaps[cast], frame)
            shared_applied = True
        bpy.context.scene.frame_set(frame + 1)
        undo, info = (lambda: None), None
        if m == 'plate':
            undo = _plate(rigs)
        elif m == 'matte':
            undo, info = _matte(rigs, fog)
        out_dir = os.path.join(frames_dir, f'{p}-{m}')
        os.makedirs(out_dir, exist_ok=True)
        seconds = render_frame(os.path.join(out_dir, f'f{frame:04d}.png'))
        undo()
        report['passes'][f'{p}-{m}'] = {'seconds': seconds, **({'matte': info} if info else {})}
        print(f'FAE_PARITY_PASS {p}-{m} {seconds:.2f}s', flush=True)
    return report
