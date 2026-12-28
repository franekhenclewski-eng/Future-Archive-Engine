/**
 * One set for a scene: the dressing, the props and the open ground of a set are drawn from the seed of the first shot of
 * the scene (src/core/scenes.ts), so a cut inside it shows the same place; the textures and the exported set are compared
 * in the runtime (tests/continuity-runtime.test.ts).
 * Whoever asks for the ground of a shot has to ask for the ground that is drawn: the validator, the foot metrics of both
 * renderers and the contract of a Cycles shot take the same seed.
 *
 * Regression: every shot drew its set from its own seed. Over the cut S01 to S02 of testbed-production-film the eighteen
 * stools of the control room turned by up to 29.5 degrees, and every dune of the station moved at a cut outdoors.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { shotSeed } from '../src/core/math.js';
import { paths } from '../src/core/paths.js';
import { firstOfScene, setSeedOf } from '../src/core/scenes.js';
import { parseProductionSpec, type ProductionSpec, type PropPlacement } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { planShot } from '../src/engines/character/index.js';
import { bakeContract, bakeShotFeet, measureKeptCyclesFeet, resolveCharacters } from '../src/engines/cycles/index.js';
import { measureShotFeet } from '../src/engines/render/host/foot-contact.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { environments, floorAt, QUALITY } from '../src/engines/render/index.js';
import { furnitureIssues } from '../src/engines/story/furniture.js';
import { groundIssues } from '../src/engines/story/ground.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { loadTestbed } from '../src/pipeline/reference-library.js';
import { builtShot } from './helpers/drawn-sets.js';
import { planSample } from './helpers/gait-fixtures.js';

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

describe('every reader of the ground asks for the ground of the scene', () => {
  const OUT = 'station-exterior';
  type V3 = [number, number, number];
  /** Two shots of one scene outdoors, the operator at `at`, and in the second one looking at a prop that stands there. */
  function outdoors(seed: number, at: V3 | 'ridge', props: PropPlacement[] = []): ProductionSpec {
    const raw = structuredClone(loadTestbed('testbed-material-parity')) as ProductionSpec;
    const shot = { ...raw.shots[1], environment: { template: OUT, params: {} }, lighting: { preset: 'night', exposure: 1 }, props };
    shot.characters = [
      { ...shot.characters[0], at, rotationY: 0, holding: 'none', actions: props.length ? [{ clip: 'look', start: 0.2, target: `@${props[0].id}` }] : [] },
    ] as unknown as typeof shot.characters;
    return parseProductionSpec({ ...raw, seed, shots: ['S01', 'S02'].map((id) => ({ ...structuredClone(shot), id })) });
  }
  /** the ground at (x, z) that the film draws in S02, and the one that the seed of S02 itself would give */
  const heights = (seed: number, x: number, z: number) => [shotSeed(seed, 0), shotSeed(seed, 1)].map((s) => floorAt(OUT, x, z, s).y!);
  /** the first film whose scene has higher ground there, by more than `by`, than the seed of its second shot would give */
  const filmWhere = (x: number, z: number, by: number) =>
    Array.from({ length: 200 }, (_, i) => i + 1).find((seed) => {
      const [scene, own] = heights(seed, x, z);
      return scene > 0.05 && scene - Math.max(0, own) > by && Math.hypot(...floorAt(OUT, x, z, shotSeed(seed, 0)).slope!) < 0.1;
    })!;
  const [X, Z] = [environments[OUT].anchors.ridge[0], environments[OUT].anchors.ridge[2]];

  it('the validator: who stands on the ground of the scene does not float in its second shot', () => {
    const seed = filmWhere(X, Z, 0.1);
    expect(groundIssues(outdoors(seed, [X, heights(seed, X, Z)[0], Z]))).toEqual([]);
  });

  it('the validator: a foot in the flag pole is named in both shots', () => {
    const [x, z] = [-1.6, 10]; // the first of the poles (library/floors.ts)
    const seed = filmWhere(x, z, 0.12);
    const said = furnitureIssues(outdoors(seed, [x + 0.1, 0, z])); // (the feet are 0.1 m beside the middle)
    expect(said.map((i) => i.shot)).toEqual(['S01', 'S02']);
    expect(said.every((i) => /a foot in the flag pole/.test(i.message))).toBe(true);
  });

  it('the contract of a Cycles shot: a target on a prop is where the prop stands in the picture', () => {
    const seed = filmWhere(X, Z, 0.1);
    const spec = outdoors(seed, 'ridge', [{ id: 'unit', asset: 'unit7', at: [X, 0, Z], rotationY: 0, scale: 1, params: {} } as unknown as PropPlacement]);
    const targets = spec.shots.map((shot) => resolveCharacters(spec, shot, 2)[0].actions[0].target);
    expect(targets[0]).toEqual([expect.closeTo(X, 4), expect.closeTo(heights(seed, X, Z)[0] + 1, 4), expect.closeTo(Z, 4)]);
    expect(targets[1]).toEqual(targets[0]);
  });

  describe('the feet of the second shot, drawn as they are planned, stand on the ground', () => {
    const seed = filmWhere(X, Z, 0.1);
    const spec = outdoors(seed, 'ridge');
    const { plans } = planShot(spec, 1);
    const frames = buildTimeline(spec).shots[1].renderFrames;
    const { fps } = spec.format;
    const drawn = (list: number[], drawer: 'procedural' | 'identity') => Object.fromEntries(Object.entries(plans).map(([cast, plan]) => [cast, list.map((f) => planSample(plan, f / fps, f, drawer))]));
    let out: string;
    beforeAll(() => (out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-scene-feet-'))));
    afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

    it('in the runtime', async () => {
      const page = { reload: async () => undefined, feet: async (list: number[]) => drawn(list, 'procedural') };
      const { report } = await measureShotFeet(page, buildPayload(spec, spec.shots[1], QUALITY.draft), frames);
      // `pass` too: on open ground without a seed nothing is measured, and both are 0
      expect([report.pass, report.penetration.max < 1, report.lift.max < 1]).toEqual([true, true, true]);
    });

    it('in Cycles', () => {
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ footContact: drawn(Array.from({ length: frames }, (_, f) => f), 'identity') })); // prettier-ignore
      fs.writeFileSync(path.join(out, 'report.json.key'), 'k');
      const got = measureKeptCyclesFeet({ spec, shot: spec.shots[1], frames, key: 'k', workDir: out, outputDir: out });
      expect(got).toMatchObject({ summary: { pass: true } });
    });

    it('in the bake behind the foot-contact command', async () => {
      // stands in for Blender: its last argument is where the report goes
      const { contract } = bakeContract(spec, 1);
      const baked = path.join(out, 'baked.json');
      fs.writeFileSync(baked, JSON.stringify({ footContact: drawn(Array.from({ length: contract.frames }, (_, f) => f), 'identity'), warnings: [] })); // prettier-ignore
      const blender = path.join(out, 'blender');
      fs.writeFileSync(blender, `#!/bin/sh\nfor last; do :; done\ncp '${baked}' "$last"\n`, { mode: 0o755 });
      const { report } = await bakeShotFeet(spec, 1, blender);
      // `pass` too: on open ground without a seed nothing is measured, and both are 0
      expect([report.pass, report.penetration.max < 1, report.lift.max < 1]).toEqual([true, true, true]);
    });
  });

  it('nobody takes the seed of a shot but the camera, the air and the noise', () => {
    /** The files of src/ with a match, once for each, but those whose line `but` allows. */
    const calls = (what: RegExp, but?: RegExp, dir = path.join(paths.root, 'src')): string[] =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((e) => {
          const file = path.join(dir, e.name);
          if (e.isDirectory()) return calls(what, but, file);
          if (!/\.ts$/.test(e.name)) return [];
          const lines = fs.readFileSync(file, 'utf8').split('\n');
          return lines.filter((l) => what.test(l) && !but?.test(l)).map(() => path.relative(paths.root, file).split(path.sep).join('/'));
        })
        .sort();
    // the seed of the scene is made of it (core/scenes.ts), and each renderer hands it on once, beside that of the scene
    expect(calls(/\bshotSeed\((?!filmSeed)/)).toEqual(['src/core/scenes.ts', 'src/engines/cycles/bake.ts', 'src/engines/cycles/contract.ts', 'src/engines/render/host/render-shot.ts']);
    // who reads it there: the drift of the camera, the particles of a look and what Math.random gives in the page, beside the
    // particles of the sets (`seed: ctx.payload.seed + n` of a particleField); no material, no prop and no foot metric
    const runtime = (f: string) => `src/engines/render/runtime/${f}.ts`;
    expect(calls(/\b(payload|contract)\.seed\b/, /^\s*seed: ctx\.payload\.seed \+ \d+,$/)).toEqual([runtime('camera'), runtime('look'), runtime('main')]);
  });
});
