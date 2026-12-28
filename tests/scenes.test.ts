/**
 * One set for a scene: the dressing, the props and the open ground of a set are drawn from the seed of the first shot of
 * the scene (src/core/scenes.ts), so a cut inside it shows the same place; the textures and the exported set are compared
 * in the runtime (tests/continuity-runtime.test.ts).
 *
 * Regression: every shot drew its set from its own seed. Over the cut S01 to S02 of testbed-production-film the eighteen
 * stools of the control room turned by up to 29.5 degrees, and every dune of the station moved at a cut outdoors.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { firstOfScene, setSeedOf } from '../src/core/scenes.js';
import type { ProductionSpec, PropPlacement } from '../src/core/schema.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { environments, QUALITY } from '../src/engines/render/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { loadTestbed } from '../src/pipeline/reference-library.js';
import { builtShot } from './helpers/drawn-sets.js';

const film = (): ProductionSpec => loadTestbed('testbed-production-film');

describe('the seed of a scene', () => {
  it('is the seed of its first shot, also for a shot that comes back to it', () => {
    const spec = film();
    expect(spec.shots.map((_, i) => firstOfScene(spec, i))).toEqual([0, 0, 0, 0, 4]);
    expect(spec.shots.map((_, i) => setSeedOf(spec, i))).toEqual([1, 1, 1, 1, 5].map((n) => spec.seed * 1000 + n));
    // S05 in between: the last shot is in the first room again; other params are another place
    const back = { ...spec, shots: [spec.shots[0], spec.shots[4], spec.shots[1], { ...spec.shots[2], environment: { template: 'control-center', params: { room: 2 } } }] };
    expect(back.shots.map((_, i) => firstOfScene(back, i))).toEqual([0, 1, 0, 3]);
  });

  it('reaches the runtime beside the seed of the shot', () => {
    const spec = film();
    const seeds = spec.shots.map((s) => buildPayload(spec, s, QUALITY.draft)).map((p) => [p.seed, p.setSeed].map((n) => n - spec.seed * 1000));
    expect(seeds).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
      [5, 5],
    ]);
  });

  it('is in the key of a shot that takes it from another one', () => {
    const spec = film();
    const keys = (s: ProductionSpec) => s.shots.map((x) => visualShotKey(s, x.id, 'x', 'draft'));
    // S01 leaves the room: S02 is now the first shot there, and S03 and S04 stand in the set of S02
    const moved = { ...spec, shots: spec.shots.map((s, i) => (i ? s : { ...s, environment: { template: 'control-center', params: { room: 2 } } })) };
    const [a, b] = [keys(spec), keys(moved)];
    expect(a.map((k, i) => k === b[i])).toEqual([false, false, false, false, true]);
  });
});

/** Everything that stands: each mesh, line and lamp fitting, with its place and its vertices; not the particles in the air. */
function standing(scene: THREE.Scene): string {
  const h = createHash('sha256');
  scene.traverse((o) => {
    if ((o as THREE.Points).isPoints) return;
    h.update(o.type).update(JSON.stringify(o.matrixWorld.elements.map((v) => Math.round(v * 1e6))));
    const geometry = (o as THREE.Mesh).geometry;
    if (geometry) h.update(new Uint8Array(new Float32Array(geometry.attributes.position.array).buffer));
    const each = (o as THREE.InstancedMesh).instanceMatrix;
    if (each) h.update(new Uint8Array(new Float32Array(each.array).buffer));
  });
  return h.digest('hex');
}

/** The props whose clutter is drawn from the seed. */
const props = ['lab-bench', 'workbench', 'tool-cart'].map((asset, i) => ({ id: `p${i}`, asset, at: [i * 2 - 2, 0, 1], rotationY: 0, scale: 1, params: {} }) as unknown as PropPlacement);

describe('a set across a cut', () => {
  it.each(Object.keys(environments))(
    '%s: two shots of one scene show one set, two scenes do not',
    async (envId) => {
      const drawn = async (setSeed: number, seed: number) => standing((await builtShot(envId, setSeed, { props, seed })).scene);
      const first = await drawn(7001, 7001);
      expect(await drawn(7001, 7002)).toBe(first);
      expect(await drawn(7002, 7002)).not.toBe(first);
    },
    120_000,
  );
});
