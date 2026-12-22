// identity_asset.reference_pose (Blender) turns the forearms until the palms face the thighs, in at most six passes.
// A rig that does not get there must stop the export: measurements and joint mappings taken in a P0 with turned palms
// are wrong (it happened once: a wrong sign left them 34 degrees off, silently). Run with the system Python on a
// stand-in rig whose forearm answers a requested turn by `gain` times that turn; skipped without python3. On the real
// rig the loop needs one pass per side (poc/character-visual/blender/tests.py covers the real pose).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.join(import.meta.dirname, '../src/engines/cycles/blender');
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : undefined;

const SCRIPT = `
import json, math, sys, types
gain = float(sys.argv[2])
angle = {'L': math.radians(20), 'R': math.radians(-20)}  # the knuckle line's angle from the front, per side
class V:
    def __init__(self, x, y): self.x, self.y = x, y
    def __sub__(self, o): return V(self.x - o.x, self.y - o.y)
class Bones:
    def __getitem__(self, name):
        a = angle[name[-1]]
        return types.SimpleNamespace(head=V(math.sin(a), -math.cos(a)) if name.startswith('finger2-1') else V(0.0, 0.0))
def rot(rig, name, axis, deg):
    angle[name[-1]] += gain * math.radians(deg)
def module(name, **attrs):
    m = types.ModuleType(name)
    m.__dict__.update(attrs)
    sys.modules[name] = m
module('bpy', context=types.SimpleNamespace(view_layer=types.SimpleNamespace(update=lambda: None)))
module('mathutils', Vector=object)
for name in ('acting', 'builder', 'legs', 'materials', 'mh'):
    module(name)
module('pose', reset=lambda rig: None, aim=lambda rig, name, d: None, rot=rot)
sys.path.insert(0, sys.argv[1])
import identity_asset
try:
    identity_asset.reference_pose(types.SimpleNamespace(pose=types.SimpleNamespace(bones=Bones())))
    out = {'left': [abs(math.degrees(angle[s])) for s in 'LR']}
except RuntimeError as e:
    out = {'raised': str(e)}
print(json.dumps(out))
`;

function referencePose(gain: number): { left?: number[]; raised?: string } {
  // -B: -I ignores PYTHONDONTWRITEBYTECODE, and the import would leave identity_asset's bytecode in the source tree
  const r = spawnSync(python!, ['-I', '-B', '-c', SCRIPT, DIR, String(gain)], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').at(-1)!);
}

describe.skipIf(!python)('identity_asset.reference_pose: the palm twist', () => {
  it('ends with the palms towards the thighs when the forearm answers the turn', () => {
    for (const gain of [1, 0.8]) for (const deg of referencePose(gain).left!) expect(deg).toBeLessThan(0.06);
  });

  it('raises when six passes leave the palms turned (a weak answer, an answer that overshoots)', () => {
    expect(referencePose(0.3).raised).toMatch(/^reference pose: the L palm twist did not converge \(2\.35 degrees left after 6 passes\)$/);
    expect(referencePose(2.2).raised).toMatch(/^reference pose: the L palm twist did not converge \(.* degrees left after 6 passes\)$/);
  });
});
