/**
 * Which lamps of a set carry the shadow maps: those that light the ground under the characters. Without a shadow a boot on the
 * floor and a boot in the air look the same. Regression: the first lamp of the corridor and one floodlight of the platform
 * cast shadows whatever happened in the shot, and a runner at the other end had none.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { CharacterPlacement, PropPlacement } from '../src/core/schema.js';
import { builtSet } from './helpers/drawn-sets.js';

type V = [number, number, number];
const walker = (at: V, path?: Array<V | string>) => ({ cast: 'a', at, rotationY: 0, actions: path ? [{ clip: 'walk', start: 0, path }] : [] }) as unknown as CharacterPlacement;

const spots = (scene: THREE.Scene) => {
  const out: THREE.SpotLight[] = [];
  scene.traverse((o) => void ((o as THREE.SpotLight).isSpotLight && out.push(o as THREE.SpotLight)));
  return out;
};
const casters = (scene: THREE.Scene) => spots(scene).filter((l) => l.castShadow);
/** where (x, z) the lamps of the laboratory hang that cast shadows; the lamp of the approach behind its door always does */
const inRoom = (scene: THREE.Scene) => casters(scene).flatMap(({ position: { x, z } }) => (z > -10 ? [[x, z]] : []));

describe('shadow maps of a set go to the lamps over the action', () => {
  it('the corridor lamp over a runner, not the one at the entrance', async () => {
    const run = await builtSet('service-corridor', 7001, { characters: [walker([0, 0, 3], [[0, 0, -11.8]])] });
    const middle = new THREE.Vector3(0, 0, (3 - 11.8) / 2);
    const [strip] = casters(run);
    const floor = (l: THREE.SpotLight) => Math.hypot(l.position.x - middle.x, l.position.z - middle.z);
    expect(floor(strip)).toBeLessThanOrEqual(1.7); // the lamps are 3.2 m apart
    // someone at the far end has the lamp there
    const [far] = casters(await builtSet('service-corridor', 7001, { characters: [walker([0, 0, -11])] }));
    expect(Math.abs(far.position.z + 11)).toBeLessThanOrEqual(1.7);
  });

  it.each<[string, V, V[] | undefined]>([
    ['a run across the middle of the deck', [-8, 0, 0.8], [[5, 0, 0.8]]],
    ['someone at the east edge', [8, 0, -3], undefined],
    ['someone at the west end', [-7, 0, 6.5], undefined],
  ])('the platform floodlight that lights %s most', async (_what, at, path) => {
    const scene = await builtSet('research-platform', 7001, { characters: [walker(at, path)] });
    const points = [new THREE.Vector3(...at), ...(path ?? []).flatMap((p) => [0.25, 0.5, 0.75, 1].map((k) => new THREE.Vector3(...at).lerp(new THREE.Vector3(...p), k)))];
    /** the light of a floodlight on level ground at the points: its cone, its distance, its angle to the ground */
    const lit = (l: THREE.SpotLight) =>
      points.reduce((sum, p) => {
        const ray = p.clone().sub(l.position);
        const off = ray.angleTo(l.target.position.clone().sub(l.position));
        return off > l.angle ? sum : sum + (-ray.y / ray.length() / ray.length() ** l.decay) * THREE.MathUtils.smoothstep(Math.cos(off), Math.cos(l.angle), Math.cos(l.angle * (1 - l.penumbra)));
      }, 0);
    const [caster, ...more] = casters(scene);
    expect(more).toEqual([]);
    const best = Math.max(...spots(scene).map(lit));
    expect(best).toBeGreaterThan(0);
    expect(lit(caster)).toBeGreaterThan(0.95 * best);
  });

  // regression: the laboratory hangs its own four lamps, and the two at the back had the shadow maps: a walker in the middle or at
  // the front had almost none (22 % of the light of the lamps on the floor, 45 to 53 % in the other sets)
  it.each<[string, V, V[] | undefined, number[]]>([
    ['at the front', [0, 0, 2.2], undefined, [1.6, 2.4]],
    ['on the way from the middle to the front', [0, 0, 0.2], [[0, 0, 2.6]], [1.6, 2.4]],
    ['on the platform at the back', [0, 0.12, -3], undefined, [-4, -2.4]],
  ])('the two laboratory lamps that light the floor most under someone %s', async (_what, at, path, z) => {
    const strips = inRoom(await builtSet('lab-interior', 7001, { characters: [walker(at, path)] }));
    expect(strips.map(([, l]) => l).sort((a, b) => a - b)).toEqual(z);
  });

  it('a walk to a prop of the shot counts to where the prop stands, one to another character does not', async () => {
    const unit = { id: 'unit7', asset: 'unit7', at: [0, 0, -11], rotationY: 0, scale: 1, visible: true, params: {} } as unknown as PropPlacement;
    const [strip] = casters(await builtSet('service-corridor', 7001, { props: [unit], characters: [walker([0, 0, -10], ['@unit7.core'])] }));
    expect(Math.abs(strip.position.z + 11)).toBeLessThanOrEqual(1.7);
    const other = { ...walker([0, 0, -11]), cast: 'b' };
    const [there] = casters(await builtSet('service-corridor', 7001, { characters: [walker([0, 0, -11.5], ['@b']), other] }));
    expect(Math.abs(there.position.z + 11)).toBeLessThanOrEqual(1.7);
  });

  it('a shot without characters keeps the lamps it had', async () => {
    const at = (scene: THREE.Scene) => casters(scene).map((l) => l.position.toArray());
    expect(at(await builtSet('research-platform'))).toEqual([[-11.5, 6, 9.5]]);
    expect(at(await builtSet('service-corridor'))[0][2]).toBe(2.5);
    expect(inRoom(await builtSet('lab-interior'))).toEqual([
      [-1.6, -2.4],
      [1.8, -4],
    ]);
  });
});
