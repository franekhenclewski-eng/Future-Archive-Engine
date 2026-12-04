"""
Export a dressed, posed benchmark character to GLB for the Three.js renderer comparison (renderer vs asset).
  blender -b --factory-startup --python export_glb.py -- --scene A --out output/poc-character/glb/researcher_A.glb
The geometry is the evaluated (posed, subdivided at render level) mesh of every worn part; materials are the flat
PBR approximations recorded by materials._flat (procedural Cycles node trees cannot be expressed in glTF).
"""
import argparse
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'src', 'engines', 'cycles', 'blender'))  # character library
import scenes  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index('--') + 1 :] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--scene', default='A')
    ap.add_argument('--out', required=True)
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rig = (scenes.scene_a if a.scene == 'A' else scenes.scene_b)(0.0)
    rigs = [o for o in bpy.data.objects if o.type == 'ARMATURE']
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    flat = {}
    keep = []
    for o in list(bpy.data.objects):
        if o.type not in ('MESH', 'CURVE', 'FONT') or o.hide_render or o.parent not in rigs:
            continue
        ev = o.evaluated_get(dg)
        me = bpy.data.meshes.new_from_object(ev, depsgraph=dg)
        me.transform(o.matrix_world)
        for i, m in enumerate(me.materials):
            if m is None:
                continue
            if m.name not in flat:
                f = bpy.data.materials.new('flat_' + m.name)
                f.use_nodes = True
                b = f.node_tree.nodes['Principled BSDF']
                b.inputs['Base Color'].default_value = m.diffuse_color
                b.inputs['Roughness'].default_value = m.roughness
                b.inputs['Metallic'].default_value = m.metallic
                e = float(m.get('fae_emit', 0.0))
                if e > 0:
                    b.inputs['Emission Color'].default_value = m.diffuse_color
                    b.inputs['Emission Strength'].default_value = e
                flat[m.name] = f
            me.materials[i] = flat[m.name]
        n = bpy.data.objects.new('x_' + o.name, me)
        bpy.context.collection.objects.link(n)
        keep.append(n)
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format='GLB', use_selection=False, export_apply=True)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in keep)
    print(f'EXPORT {len(keep)} parts, {tris} triangles -> {a.out}', flush=True)


if __name__ == '__main__':
    main()
