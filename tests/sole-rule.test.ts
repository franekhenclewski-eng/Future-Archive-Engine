/**
 * The sole vertices the foot-contact metrics follow are chosen by one rule in two languages: `chooseVertices`
 * (src/engines/character/gait/sole.ts, for the Three.js runtime and the asset record) and `sole_vertices` (src/engines/cycles/blender/contact_probe.py,
 * Blender). On synthetic feet (tilted, pitched, sparse, with blended weights) both must name the same vertices.
 * Needs python3 with numpy; skipped without them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { chooseVertices } from '../src/engines/character/gait/sole.js';

const numpy = spawnSync('python3', ['-c', 'import numpy']).status === 0;

/** Run a snippet with contact_probe.py imported and Blender's modules replaced by stand-ins; `input` is its `given`. */
function python(input: unknown, body: string): unknown {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-sole-'));
  try {
    fs.writeFileSync(path.join(dir, 'bpy.py'), '');
    fs.writeFileSync(path.join(dir, 'mathutils.py'), 'from unittest.mock import MagicMock\nMatrix = Quaternion = Vector = MagicMock()\n');
    fs.writeFileSync(path.join(dir, 'given.json'), JSON.stringify(input));
    const code = `
import json, os, sys
sys.path[:0] = sys.argv[1:3]
import numpy as np
import contact_probe
given = json.load(open(os.path.join(sys.argv[1], 'given.json')))
${body}`;
    const r = spawnSync('python3', ['-B', '-c', code, dir, path.join(paths.root, 'src', 'engines', 'cycles', 'blender')], { encoding: 'utf8', maxBuffer: 1 << 26 });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe.runIf(numpy)('the sole vertices of both renderers', () => {
  it('are the same ones for the same foot', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const feet = Array.from({ length: 60 }, () => {
      const heelPivot: [number, number] = [-0.05 - 0.02 * rnd(), 0.01 * rnd()];
      const mtp: [number, number] = [0.12 + 0.03 * rnd(), 0.05];
      const [tilt, pitch] = [(rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.05];
      const P: Array<[number, number, number]> = [];
      const WF: number[] = [];
      const WT: number[] = [];
      for (let i = 0, n = 60 + Math.floor(rnd() * 700); i < n; i++) {
        const z = -0.075 + rnd() * 0.29;
        const x = (rnd() - 0.5) * 0.1;
        P.push([x, (rnd() < 0.5 ? rnd() * 0.002 : rnd() * 0.09) + tilt * x + pitch * z, z]);
        const total = rnd() < 0.8 ? 1 : 0.4 + 0.6 * rnd();
        const toe = z > mtp[0] + 0.01 ? 1 : z < mtp[0] - 0.01 ? 0 : rnd();
        WT.push(total * toe);
        WF.push(total * (1 - toe));
      }
      return { side: rnd() < 0.5 ? ('L' as const) : ('R' as const), heelPivot, mtp, P, WF, WT };
    });
    const three = feet.map((f) => {
      const rest = f.P.map((p, i) => ({
        i,
        p,
        segment: f.WT[i] > f.WF[i] ? ('toe' as const) : ('foot' as const),
        rigid: Math.max(f.WF[i], f.WT[i]) >= 0.98,
        w: f.WF[i] + f.WT[i],
      })).filter((v) => v.w >= 0.5);
      const { sole } = chooseVertices(rest, f, f.side);
      // a group that is not there as a whole gives no sample in either renderer
      const whole = (l: Array<{ i: number }>, n: number) => (l.length === n ? l.map((v) => v.i) : []);
      return { heel: whole(sole.heel, 2), foot: whole(sole.foot, 4), toe: whole(sole.toe, 4) };
    });
    const blender = python(feet, "print(json.dumps([contact_probe.sole_vertices(np.array(f['P']), np.array(f['WF']), np.array(f['WT']), f['side'], f['heelPivot'], f['mtp']) for f in given]))");
    expect(blender).toEqual(three);
    expect(three.filter((f) => f.heel.length && f.foot.length && f.toe.length).length).toBeGreaterThan(50);
  });
});

/**
 * Regression: Blender's probe read the vertices of every boot that was rendered when the shot began, so one that is not in
 * the picture (seen by no camera, transparent, scaled to nothing, in a hidden collection) passed. Three.js: feet.ts
 * `inPicture`, tests/foot-contact-drawn.test.ts; in Blender itself: tests/blender/legs_selftest.py.
 */
describe.runIf(numpy)('a boot that is not in the picture has no vertices in Blender', () => {
  it('hidden, unseen by the camera, scaled to nothing, in a hidden collection, without a face whose material paints', () => {
    const cases = {
      drawn: {},
      'hidden in the render': { hide_render: true },
      'not seen by the camera': { visible_camera: false },
      'a holdout': { is_holdout: true },
      'a shadow catcher': { is_shadow_catcher: true },
      'scaled to nothing': { scale: 0 },
      'in no collection of the view layer': { name: 'spare' },
      'in a collection that is not rendered': { collection: { hide_render: true } },
      'in an excluded collection': { layer: { exclude: true } },
      'in a collection that only casts light': { layer: { indirect_only: true } },
      'in a holdout collection': { layer: { holdout: true } },
      'inside a collection that is not rendered': { parent: { hide_render: true } },
      'alpha 0': { materials: ['clear', 'clear'] },
      'a transparent shader': { materials: ['glass', 'glass'] },
      'mixed to its transparent side': { materials: ['mixed0', 'mixed0'] },
      'mixed to its painted side': { materials: ['mixed1', 'mixed1'] },
      'half mixed': { materials: ['mixed.5', 'mixed.5'] },
      'an alpha from a texture': { materials: ['texture', 'texture'] },
      'one transparent part': { materials: ['paint', 'clear'] },
      'no material': { materials: [] },
      'no faces': { faces: [] },
    };
    const seen = python(
      cases,
      `
from types import SimpleNamespace as NS

def value(v):
    return NS(is_linked=False, links=[], default_value=v)

def link(node):
    return NS(is_linked=True, links=[NS(from_node=node)])

class Inputs(list):
    def __init__(self, named=(), listed=()):
        super().__init__(listed)
        self.named = dict(named)
    def get(self, name):
        return self.named.get(name)

def surface(alpha=1.0):
    return NS(type='BSDF_PRINCIPLED', inputs=Inputs({'Alpha': alpha if isinstance(alpha, NS) else value(alpha)}))

def material(kind):
    clear = NS(type='BSDF_TRANSPARENT', inputs=Inputs())
    shader = {'paint': surface(), 'clear': surface(0.0), 'glass': clear, 'texture': surface(link(NS(type='TEX_IMAGE', inputs=Inputs())))}.get(kind)
    if kind.startswith('mixed'):
        shader = NS(type='MIX_SHADER', inputs=Inputs(listed=[value(float(kind[5:])), link(clear), link(surface())]))
    out = NS(type='OUTPUT_MATERIAL', is_active_output=True, inputs=Inputs({'Surface': link(shader)}))
    return NS(use_nodes=True, node_tree=NS(nodes=[NS(type='FRAME'), out]))

class Items(list):
    def foreach_get(self, name, out):
        out[:] = [getattr(i, name) for i in self]

out = {}
for what, c in given.items():
    # two squares: the first with the first material, the second with the second one, and a vertex that no face has
    faces = c.get('faces', [[0, 1, 2, 3], [2, 3, 4, 5]])
    me = NS(vertices=[None] * 7, loops=Items(NS(vertex_index=v) for f in faces for v in f), polygons=Items(NS(loop_total=len(f), material_index=i) for i, f in enumerate(faces)))
    ev = NS(data=me, material_slots=[NS(material=material(m)) for m in c.get('materials', ['paint', 'paint'])])
    o = NS(name=c.get('name', 'boot'), hide_render=c.get('hide_render', False), visible_camera=c.get('visible_camera', True), is_holdout=c.get('is_holdout', False), is_shadow_catcher=c.get('is_shadow_catcher', False),
           matrix_world=NS(determinant=lambda k=c.get('scale', 1): k ** 3), evaluated_get=lambda dg, ev=ev: ev)
    def layer(children=(), objects=(), hide_render=False, exclude=False, holdout=False, indirect_only=False):
        return NS(exclude=exclude, holdout=holdout, indirect_only=indirect_only, children=list(children), collection=NS(hide_render=hide_render, objects=[NS(name=n) for n in objects]))
    inner = layer(objects=['boot'], **c.get('collection', {}), **c.get('layer', {}))
    root = layer(children=[layer(children=[inner], **c.get('parent', {}))])
    mask = contact_probe.in_picture(o, None, contact_probe._camera_objects(NS(layer_collection=root)))
    out[what] = None if mask is None else ''.join(str(int(v)) for v in mask)
print(json.dumps(out))`,
    );
    const whole = '1111110';
    expect(seen).toEqual({
      ...Object.fromEntries(Object.keys(cases).map((k) => [k, null])),
      drawn: whole,
      'mixed to its painted side': whole,
      'half mixed': whole,
      'an alpha from a texture': whole,
      'one transparent part': '1111000',
      'no material': whole,
    });
  });
});
