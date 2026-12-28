/**
 * Garment engine in the pipeline (Stage III Part II, global stage 4): run modes (default disabled), fingerprints, the
 * result cache and its invalidation, resuming, and isolation from production code. Synthetic case: runs everywhere.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import {
  DEFAULT_FIT_OPTIONS,
  EQUIPMENT_VERSION,
  GARMENT_FIT_VERSION,
  GARMENT_MODE_ENV,
  GARMENT_MODES,
  GARMENT_RESULT_SCHEMA,
  GARMENT_RUN_VERSION,
  PRODUCTION_STAGES_USE_GARMENT_PHYSICS,
  buildDressedSystem,
  dressedParts,
  garmentDir,
  garmentFingerprint,
  manifest,
  resolveGarmentMode,
  runBenchCase,
  runDressed,
  runSummary,
  blendedSequence,
  syntheticDressed,
  systemFingerprint,
  withSurfacePart,
  SYNTHETIC,
  type DressedPoses,
} from '../src/engines/physics/index.js';

const roots: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-garment-test-'));
  roots.push(d);
  return d;
};
afterAll(() => roots.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const d = syntheticDressed();
const files = (root: string) => (fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.json')) : []);
const validation = { requested: 'validation' };

describe('run modes', () => {
  it('is disabled unless a mode is asked for', () => {
    expect(GARMENT_MODES).toEqual(['disabled', 'preview', 'validation', 'production-opt-in']);
    const m = resolveGarmentMode({ env: {} });
    expect(m).toEqual({ mode: 'disabled', source: 'default', solves: false, writes: false, feedsRenderer: false });
    expect(PRODUCTION_STAGES_USE_GARMENT_PHYSICS).toBe(false);
  });

  it('a disabled run reads, solves and writes nothing', () => {
    const root = tmp();
    expect(runDressed(d, { mode: { env: {} }, root })).toBeNull();
    expect(runDressed(d, { mode: { requested: 'disabled' }, root })).toBeNull();
    expect(files(root)).toEqual([]);
  });

  it('takes preview and validation from a request or from the environment; a request wins', () => {
    expect(resolveGarmentMode({ env: { [GARMENT_MODE_ENV]: 'validation' } })).toMatchObject({ mode: 'validation', source: 'environment', solves: true, feedsRenderer: false });
    expect(resolveGarmentMode({ requested: 'preview', env: { [GARMENT_MODE_ENV]: 'validation' } })).toMatchObject({ mode: 'preview', source: 'request', feedsRenderer: false });
    expect(() => resolveGarmentMode({ requested: 'on' })).toThrow(/unknown mode/);
    expect(() => resolveGarmentMode({ env: { [GARMENT_MODE_ENV]: 'yes' } })).toThrow(/unknown mode/);
  });

  it('refuses production use: from the environment, without the project’s opt-in, for protected productions, and while no stage consumes it', () => {
    expect(() => resolveGarmentMode({ env: { [GARMENT_MODE_ENV]: 'production-opt-in' }, projectId: 'x', projectOptIn: true })).toThrow(/environment/);
    expect(() => resolveGarmentMode({ requested: 'production-opt-in' })).toThrow(/opt-in/);
    expect(() => resolveGarmentMode({ requested: 'production-opt-in', projectId: 'x' })).toThrow(/opt-in/);
    expect(() => resolveGarmentMode({ requested: 'production-opt-in', projectId: 'x', projectOptIn: true })).toThrow(/Part VI/);
    expect(PROTECTED_PRODUCTIONS.length).toBeGreaterThanOrEqual(3);
    for (const id of PROTECTED_PRODUCTIONS) {
      expect(() => resolveGarmentMode({ requested: 'production-opt-in', projectId: id, projectOptIn: true }), id).toThrow(/protected production/);
      expect(() => resolveGarmentMode({ requested: 'validation', projectId: id }), id).toThrow(/protected production/);
      expect(resolveGarmentMode({ projectId: id, env: {} }).mode).toBe('disabled');
    }
  });

  it('no production code reaches the garment engine', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(ts|mts|py)$/.test(e.name) && /runDressed|resolveGarmentMode|GarmentFit|withFootAnchors|engines\/physics/.test(fs.readFileSync(f, 'utf8')))
          offenders.push(path.relative(process.cwd(), f));
      }
    };
    for (const dir of ['src/pipeline', 'src/core', 'src/lib', 'src/engines/render', 'src/engines/cycles', 'src/engines/character', 'src/engines/audio', 'src/engines/story'])
      if (fs.existsSync(dir)) walk(dir);
    // the engine registry reads every engine's manifest (src/pipeline/engines.ts); nothing else may name the engine
    expect(offenders.filter((f) => f !== path.join('src', 'pipeline', 'engines.ts'))).toEqual([]);
    expect(fs.readFileSync('src/pipeline/engines.ts', 'utf8')).not.toMatch(/runDressed|resolveGarmentMode|GarmentFit|withFootAnchors/);
    // and the commands that run it are the physics CLI and, for the Part II regression gate of Stage III Part III only
    // (docs/deformation/adr/ADR-021-part2-gating.md), the deformation CLI, which makes one call, in validation mode
    // (every CLI module, command modules in src/cli/commands/ included)
    const cli = (fs.readdirSync('src/cli', { recursive: true }) as string[]).filter((f) => /\.ts$/.test(f) && /runDressed|garmentBench/.test(fs.readFileSync(path.join('src/cli', f), 'utf8'))).sort();
    expect(cli).toEqual(['deformation.ts', 'physics.ts']);
    const calls = fs.readFileSync(path.join('src/cli', 'deformation.ts'), 'utf8').match(/runDressed\([^;]*/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("mode: { requested: 'validation' }");
    expect(fs.readFileSync(path.join('src/cli', 'deformation.ts'), 'utf8')).not.toMatch(/garmentBench|resolveGarmentMode|withFootAnchors/);
  });

  it('the manifest says what Part II added and that it is opt-in', () => {
    expect(manifest.version).toBe('0.3.0');
    expect(manifest.required).toBe(false);
    expect(manifest.config.join(' ')).toContain(GARMENT_MODE_ENV);
  });
});

describe('fingerprints', () => {
  const sys = buildDressedSystem(d);
  const pose = (dd: DressedPoses, name: string) => ({ body: dd.body.positions[name], targets: Object.fromEntries(Object.entries(dd.items).map(([id, it]) => [id, it.positions[name]])) });
  const fp = (dd: DressedPoses, name: string, o: Parameters<typeof buildDressedSystem>[1] = {}) => garmentFingerprint({ ...buildDressedSystem(dd, o).input, pose: pose(dd, name) });
  const base = fp(d, 'bulge');

  it('are stable for unchanged inputs', () => {
    expect(fp(d, 'bulge')).toBe(base);
    expect(fp(syntheticDressed(), 'bulge')).toBe(base);
    expect(systemFingerprint(sys.input)).toBe(sys.fingerprint);
    expect(base).toMatch(/^[0-9a-f]{24}$/);
  });

  it('change with every physical input', () => {
    const changed: Record<string, string> = {
      pose: fp(d, 'squeeze'),
      'body shape': fp(syntheticDressed({ bulgeM: 0.009 }), 'bulge'),
      'garment mesh': fp(syntheticDressed({ shirt: { rings: 18, segments: 32 } }), 'bulge'),
      material: fp(d, 'bulge', { materials: { shirt: 'denim' } }),
      'skin offset': fp(d, 'bulge', { collision: { defaults: { skinOffsetM: 0.001 } } }),
      'region override': fp(d, 'bulge', { collision: { regions: { pelvis: { renderSeparationM: 0.001 } } } }),
      'fit option': fp(d, 'bulge', { fit: { gapShare: 0.3 } }),
      'largest distance': fp(d, 'bulge', { maxDistanceM: { shirt: 0.02 } }),
      'layer relation': fp(d, 'bulge', { relations: [{ inner: 'shirt', outer: 'jacket', gapM: 0.002 }] }),
      'one layer less': fp(syntheticDressed({ layers: false }), 'bulge'),
    };
    for (const [what, f] of Object.entries(changed)) expect(f, what).not.toBe(base);
    expect(new Set(Object.values(changed)).size).toBe(Object.keys(changed).length);
  });

  it('do not change with appearance: the character’s name, a material’s description, the run mode', () => {
    const renamed: DressedPoses = { ...d, appearance: 'another-name', appearanceVersion: '9.9.9' };
    expect(fp(renamed, 'bulge')).toBe(base);
    const root = tmp();
    const a = runDressed(d, { mode: validation, root, poses: ['bulge'], cache: false })!;
    const b = runDressed(d, { mode: { requested: 'preview' }, root, poses: ['bulge'], cache: false })!;
    const c = runDressed(renamed, { mode: validation, root, poses: ['bulge'], cache: false })!;
    expect(b.poses[0].result.fingerprint).toBe(a.poses[0].result.fingerprint);
    expect(c.poses[0].result.fingerprint).toBe(a.poses[0].result.fingerprint);
    expect(c.poses[0].result.stateHash).toBe(a.poses[0].result.stateHash);
    // the character keeps its identity: the run writes under output/_physics only and never touches the export
    expect(c.character).toBe('another-name');
    expect(JSON.stringify(syntheticDressed())).toBe(JSON.stringify(d));
  });

  it('change with a worn part, with where it is and with its attachment contract', () => {
    const at: [number, number, number] = [SYNTHETIC.torsoRadiusM, 0, 1.2];
    const withPart = withSurfacePart(d, { id: 'radio', at, sizeM: [0.05, 0.08, 0.02], sinkM: 0.006 });
    const root = tmp();
    const run = (dd: DressedPoses, over = {}) => runDressed(dd, { mode: validation, root, poses: ['still'], cache: false, parts: dressedParts(dd, { radio: over }) })!.poses[0].result.fingerprint;
    const a = run(withPart);
    expect(run(withPart)).toBe(a);
    expect(runDressed(d, { mode: validation, root, poses: ['still'], cache: false })!.poses[0].result.fingerprint).not.toBe(a);
    expect(run(withSurfacePart(d, { id: 'radio', at, sizeM: [0.05, 0.08, 0.02], sinkM: 0.004 }))).not.toBe(a);
    expect(run(withPart, { collisionBehavior: 'part-yields' })).not.toBe(a);
    expect(run(withPart, { coveredBy: ['jacket'] })).not.toBe(a);
  });
});

describe('result cache', () => {
  it('stores a result per fingerprint and reuses it only when everything that names it matches', () => {
    const root = tmp();
    const first = runDressed(d, { mode: validation, root, poses: ['bulge', 'squeeze'], repeat: true })!;
    expect(first.poses.map((p) => p.reused)).toEqual([false, false]);
    expect(files(root)).toHaveLength(2);
    for (const p of first.poses) {
      expect(p.file).toBe(path.join(garmentDir(d.appearance, root), `${p.result.pose}.${p.result.fingerprint}.json`));
      expect(p.result.schema).toBe(GARMENT_RESULT_SCHEMA);
      expect(p.result.versions).toEqual({ run: GARMENT_RUN_VERSION, fit: GARMENT_FIT_VERSION, equipment: EQUIPMENT_VERSION });
      expect(p.result.space).toEqual({ units: 'm', up: '+Z', forward: '-Y' });
      expect(p.result.qc.find((q) => q.id === 'G13')!.status).toBe('pass');
    }
    const second = runDressed(d, { mode: validation, root, poses: ['bulge', 'squeeze'] })!;
    expect(second.poses.map((p) => p.reused)).toEqual([true, true]);
    expect(second.poses.map((p) => p.result.stateHash)).toEqual(first.poses.map((p) => p.result.stateHash));
    expect(second.poses[0].result.garments.shirt.positions).toEqual(first.poses[0].result.garments.shirt.positions);
    // resuming: a run that adds a pose solves only that pose
    const third = runDressed(d, { mode: validation, root, poses: ['bulge', 'still', 'squeeze'] })!;
    expect(third.poses.map((p) => p.reused)).toEqual([true, false, true]);
    expect(runSummary(third).map((r) => r.pose)).toEqual(['bulge', 'still', 'squeeze']);
  });

  it('a changed physical input is solved again; the old result stays and is not used', () => {
    const root = tmp();
    const a = runDressed(d, { mode: validation, root, poses: ['bulge'] })!;
    const b = runDressed(d, { mode: validation, root, poses: ['bulge'], materials: { shirt: 'leather' } })!;
    expect(b.poses[0].reused).toBe(false);
    expect(b.poses[0].result.fingerprint).not.toBe(a.poses[0].result.fingerprint);
    expect(b.poses[0].result.stateHash).not.toBe(a.poses[0].result.stateHash);
    expect(files(root)).toHaveLength(2);
    expect(runDressed(d, { mode: validation, root, poses: ['bulge'] })!.poses[0].reused).toBe(true);
  });

  it('never trusts a stale or damaged file: another version, another fingerprint inside, broken JSON', () => {
    const root = tmp();
    const a = runDressed(d, { mode: validation, root, poses: ['bulge'] })!;
    const file = a.poses[0].file!;
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const damage of [
      { ...stored, versions: { ...stored.versions, fit: '0.0.1' } },
      { ...stored, fingerprint: 'f'.repeat(24) },
      { ...stored, schema: 'fae.physics.garment-result/0' },
    ]) {
      fs.writeFileSync(file, JSON.stringify(damage));
      const again = runDressed(d, { mode: validation, root, poses: ['bulge'] })!;
      expect(again.poses[0].reused).toBe(false);
      expect(again.poses[0].result.stateHash).toBe(a.poses[0].result.stateHash);
    }
    fs.writeFileSync(file, '{ not json');
    expect(runDressed(d, { mode: validation, root, poses: ['bulge'] })!.poses[0].reused).toBe(false);
    // cache off: solved every time, still written
    expect(runDressed(d, { mode: validation, root, poses: ['bulge'], cache: false })!.poses[0].reused).toBe(false);
  });
});

describe('the frames of a motion', () => {
  // the skin under a shirt that does not move swells from one frame to the next: the fit of each frame alone jumps
  const tubes = syntheticDressed({ layers: false, arm: false });
  const film = (tubes: DressedPoses, ...through: string[]): DressedPoses => {
    const of = (p: Record<string, number[]>) => ({ bind: p.bind, ...Object.fromEntries(through.map((name, i) => [`f${i}`, p[name]])) });
    return {
      ...tubes,
      poses: through.map((_, i) => `f${i}`),
      body: { ...tubes.body, positions: of(tubes.body.positions) },
      items: { shirt: { ...tubes.items.shirt, positions: of(tubes.items.shirt.positions) } },
    };
  };
  /** the same frames on a figure that is drawn out by 3 % along its height in every second one: skin that moves lets the cloth on it move */
  const drawn = (m: DressedPoses): DressedPoses => {
    const on = (p: Record<string, number[]>) => ({ bind: p.bind, ...Object.fromEntries(m.poses.map((f, i) => [f, p[f].map((v, k) => (k % 3 === 2 && i % 2 ? 1.2 + (v - 1.2) * 1.03 : v))])) });
    return { ...m, body: { ...m.body, positions: on(m.body.positions) }, items: { shirt: { ...m.items.shirt, positions: on(m.items.shirt.positions) } } };
  };
  const pop = (m: DressedPoses, sequence: boolean) => runBenchCase({ id: 'm', title: 'm', inputs: [{ d: m, options: { sequence } }], sequence: true }, tmp()).report.popM!;
  const run = (m: DressedPoses, o: Partial<Parameters<typeof runDressed>[1]> = {}) => runDressed(m, { mode: validation, root: tmp(), sequence: true, ...o })!.poses;

  /** `n` frames of one pose */
  const hold = (n: number, pose = 'still') => Array.from({ length: n }, () => pose);
  const fits = (p: ReturnType<typeof run>[number]) => p.result.stats.garments.shirt;

  it('are blended: a jump of the fit is spread over the frames before it, and the cloth never waits in the skin', () => {
    const jump = drawn(film(tubes, ...hold(6), ...hold(6, 'bulge')));
    const frames = run(jump);
    const own = fits(frames[11]).maxDisplacementM;
    expect(own).toBeGreaterThan(0.005);
    // Regression (review of the blend): at the jump the blend has a third of the correction less than the swollen skin
    // needs. That stayed in the result, up to a sixth of it with the first kernel; now the frame ends clear of the skin
    for (const f of frames) {
      expect(fits(f).maxDepthAfterM, f.result.pose).toBeLessThan(1e-7);
      expect(f.result.qc.filter((q) => q.status === 'fail')).toEqual([]);
    }
    // the skin does not swell up to frame 5: there the frames are the blend itself, a spline with a knot every second frame
    [0, 0, 0, 1 / 96, 9 / 96, 32 / 96].forEach((share, i) => expect(fits(frames[i]).maxDisplacementM, `f${i}`).toBeCloseTo(own * share, 6));
    expect(frames[5].result.blend!.map((k) => k.pose)).toEqual(['f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8']);
    [1, 8, 23, 32, 23, 8, 1].forEach((of96, i) => expect(frames[5].result.blend![i].weight).toBeCloseTo(of96 / 96, 12));
    // what is left of the jump is the step of the skin that the cloth has to follow
    expect(pop(jump, true)).toBeLessThan(0.7 * pop(jump, false));
    const once = drawn(film(tubes, ...hold(5), 'bulge', ...hold(5)));
    expect(pop(once, true)).toBeLessThan(0.8 * pop(once, false));
  });

  it('keep the solution of the frame alone, to the bit, until the skin moves, and rest again as soon as it does', () => {
    const film12 = film(tubes, ...hold(6), ...hold(6, 'bulge'));
    const frames = run(film12);
    const [still, bulge] = runDressed(tubes, { mode: validation, root: tmp(), poses: ['still', 'bulge'] })!.poses;
    const shirt = (p: (typeof frames)[number]) => p.result.garments.shirt.positions;
    // the blend reads the swelling from frame 3 on and up to frame 8, but cloth does not move over skin at rest
    for (const i of [0, 1, 2, 3, 4, 5]) expect(shirt(frames[i]), `f${i}`).toEqual(shirt(still));
    for (const i of [7, 8, 9, 10, 11]) expect(shirt(frames[i]), `f${i}`).toEqual(shirt(frames[6]));
    expect(shirt(frames[6])).not.toEqual(shirt(still));
    // where the skin goes on moving, the cloth arrives where the pose alone has it but for what the last step moved it by on the way
    const last = shirt(run(drawn(film(tubes, ...hold(6), ...hold(7, 'bulge'))))[12]);
    expect(Math.max(...shirt(bulge).map((x, k) => Math.abs(x - last[k])))).toBeLessThan(1e-5);
    expect(still.result).not.toHaveProperty('blend');
  });

  // the last step would hide what is measured in these two, so it is off
  const noLastStep = { fit: { projection: { ...DEFAULT_FIT_OPTIONS.projection, rounds: 0 } } };

  it('raise what the blend leaves lower over its skin than its offset, as far as a frame may move it, before the last step', () => {
    // the skin swells from frame 5 to frame 6, where the blend has a third of the correction less than it needs. Regression
    // (fourth review): the cloth was raised only to where the last step may leave it, 1.5 mm under its offset
    const depth = (bulgeM: number) => run(drawn(film(syntheticDressed({ layers: false, arm: false, bulgeM }), ...hold(6), ...hold(6, 'bulge'))), noLastStep).map((f) => fits(f).maxDepthAfterM);
    expect(Math.max(...depth(0.009))).toBeLessThan(1e-9);
    // 12 mm: 5.4 mm to go in that frame, 4 of which it may
    const most = depth(0.012);
    expect(most[6]).toBeGreaterThan(0.001);
    expect(Math.max(...most)).toBeLessThan(DEFAULT_FIT_OPTIONS.projection.underOffsetM);
  });

  // Regression (second review of the blend, G8): that raise had no limit, and cloth went by up to 29 mm in a frame in which no
  // check failed. Here 4.4 mm
  it.each([
    ['with the last step', {}],
    ['by the raise and the blend alone', noLastStep.fit],
  ])('take no particle further than a frame may move it where the checks pass without that: %s', (_, fit) => {
    const swollen = syntheticDressed({ layers: false, arm: false, bulgeM: 0.0128 });
    const capM = 0.004;
    const motion = drawn(film(swollen, ...hold(6), ...hold(6, 'bulge'), ...hold(5)));
    const input = { d: motion, options: { sequence: true, fit: { ...fit, motionStep: { ...DEFAULT_FIT_OPTIONS.motionStep, capM } } } };
    const { report } = runBenchCase({ id: 'm', title: 'm', inputs: [input], sequence: true }, tmp());
    expect(report.qc.failed).toEqual([]);
    expect(report.stepM!).toBeGreaterThan(capM - 1e-9);
    // the last micrometre is the turn of the skin that takes the cloth along
    expect(report.stepM!).toBeLessThan(capM + 1e-5);
    expect(DEFAULT_FIT_OPTIONS.motionStep.capM).toBeLessThanOrEqual(capM);
  });

  it('move the cloth further than that where it would be too deep in the skin (G03), and no further than the skin comes', () => {
    // 5.4 mm of swelling in the frame, 14 in all: no covered vertex is through the shirt and no edge crosses the skin
    const motion = drawn(film(syntheticDressed({ layers: false, arm: false, bulgeM: 0.014 }), ...hold(6), ...hold(6, 'bulge')));
    const { report } = runBenchCase({ id: 'm', title: 'm', inputs: [{ d: motion, options: { sequence: true } }], sequence: true }, tmp());
    expect(report.qc.failed).toEqual([]);
    expect(report.stepM!).toBeGreaterThan(DEFAULT_FIT_OPTIONS.motionStep.capM);
    expect(report.stepM!).toBeLessThan(0.0054);
  });

  // Regression (the fit on a walk of the motion engine, e2e-02): one particle that a thigh took in too deep let every particle
  // of the garment go as far as that one had to, and up to 45 of them moved by more than 12 mm in the frame
  it.each([
    ['its back goes down by 12 mm, over which the shirt settles slowly', 0.012, 0],
    // Regression (third review): there nothing else had to rise. Here the raise alone would take the back by 4.24 mm
    ['its back swells by 9 mm, for which the shirt there has to rise too', 0, 0.009],
  ])('bring out what lies too deep in the skin, and move nothing else further for it than a frame may: %s', (_, before, after) => {
    // in one frame the front of the body swells by 18 mm
    const { positions } = syntheticDressed({ layers: false, arm: false, bulgeM: 0.018 }).body;
    const n = positions.still.length / 3;
    const swelling = (v: number) => [0, 1, 2].map((a) => positions.bulge[v * 3 + a] - positions.still[v * 3 + a]);
    const behind = (v: number) => {
      const [x, y, z] = [0, 1, 2].map((a) => positions.still[v * 3 + a]);
      let [best, near] = [0, Infinity];
      for (let u = 0; u < n; u++) {
        const d = Math.hypot(positions.still[u * 3] + x, positions.still[u * 3 + 1] + y, positions.still[u * 3 + 2] - z);
        if (d < near) [best, near] = [u, d];
      }
      return best;
    };
    const still = syntheticDressed({ layers: false, arm: false });
    const withBack = (of: number[], byM: number) =>
      Array.from({ length: n }, (_, v) => {
        const [x, y, z] = swelling(behind(v)).map((c) => (c * byM) / 0.018);
        return [of[v * 3] - x, of[v * 3 + 1] - y, of[v * 3 + 2] + z];
      }).flat();
    still.body.positions.back = withBack(positions.still, before);
    still.body.positions.front = withBack(positions.bulge, after);
    still.items.shirt.positions = { ...still.items.shirt.positions, back: still.items.shirt.positions.still, front: still.items.shirt.positions.still };
    const frames = run(film(still, ...hold(4, 'back'), ...hold(4, 'front')));
    for (const f of frames)
      expect(
        f.result.qc.filter((q) => q.status === 'fail').map((q) => q.id),
        f.result.pose,
      ).toEqual([]);
    const at = frames.map((f) => f.result.garments.shirt.positions);
    const side = (front: boolean) => Array.from({ length: at[0].length / 3 }, (_, i) => i * 3).filter((i) => still.items.shirt.positions.still[i + 1] < 0 === front);
    const step = (of: number[]) => Math.max(...of.map((i) => Math.hypot(...[0, 1, 2].map((a) => at[4][i + a] - at[3][i + a]))));
    expect(step(side(true))).toBeGreaterThan(0.012);
    // the last micrometre is the turn of the skin that takes the cloth along
    expect(step(side(false))).toBeLessThan(DEFAULT_FIT_OPTIONS.motionStep.capM + 1e-5);
    expect(step(side(false))).toBeGreaterThan(DEFAULT_FIT_OPTIONS.motionStep.capM - 1e-5);
  });

  it('let only the particle that lies too deep go further than a frame may move one, not those beside it', () => {
    // in one frame a cone of skin 22 mm high rises under one particle of the shirt. The particles beside it would have to go
    // further than a frame may move them too, but no check asks for that: they wait
    const still = syntheticDressed({ layers: false, arm: false });
    const { still: skin } = still.body.positions;
    const top = [0, -SYNTHETIC.torsoRadiusM, SYNTHETIC.bulgeZ];
    still.body.positions.cone = skin.map((v, k) => {
      const at = k - (k % 3);
      const way = 0.022 * Math.exp(-0.5 * (Math.hypot(...top.map((c, a) => skin[at + a] - c)) / 0.0225) ** 2);
      return k % 3 === 2 ? v : v * (1 + way / SYNTHETIC.torsoRadiusM);
    });
    const { still: cloth } = still.items.shirt.positions;
    still.items.shirt.positions = { ...still.items.shirt.positions, cone: cloth };
    const frames = run(film(still, ...hold(4), ...hold(6, 'cone')));
    expect(frames.flatMap((f) => f.result.qc.filter((q) => q.status === 'fail'))).toEqual([]);
    const at = frames.map((f) => f.result.garments.shirt.positions);
    const steps = Array.from({ length: cloth.length / 3 }, (_, i) => Math.hypot(...[0, 1, 2].map((a) => at[4][i * 3 + a] - at[3][i * 3 + a])));
    const over = steps.findIndex((_, i) => Math.hypot(cloth[i * 3], cloth[i * 3 + 1] + SYNTHETIC.torsoRadiusM + SYNTHETIC.shirtOffsetM, cloth[i * 3 + 2] - SYNTHETIC.bulgeZ) < 1e-4);
    expect(steps[over]).toBeGreaterThan(2 * DEFAULT_FIT_OPTIONS.motionStep.capM);
    const beside = steps.filter((_, i) => i !== over);
    // the last micrometre is the turn of the skin that takes the cloth along
    expect(Math.max(...beside)).toBeLessThan(DEFAULT_FIT_OPTIONS.motionStep.capM + 1e-5);
    expect(Math.max(...beside)).toBeGreaterThan(DEFAULT_FIT_OPTIONS.motionStep.capM - 1e-5);
  });

  it('do not depend on which frames are asked for, and are stored under the frames that decide them', () => {
    const through = [...hold(4), 'bulge', 'bulge', ...hold(4)];
    // the skin moves: over skin at rest the cloth would rest, whatever the frames after it are
    const walk = (...names: string[]) => drawn(film(tubes, ...names));
    const whole = run(walk(...through));
    // Regression (review of the blend): the diagnostics counted the consecutive solves of the shared system, so the record
    // of a frame differed with the frames asked for before it although its cloth did not
    const record = ({ result }: (typeof whole)[number]) => ({ ...result, qc: result.qc.filter((q) => q.id !== 'G13'), stats: { ...result.stats, ms: 0 } });
    expect(whole.some((p) => p.result.diagnostics.length > 0)).toBe(true);
    const back = run(walk(...through), { poses: ['f9', 'f5', 'f4', 'f3'], repeat: true });
    for (const p of back) {
      expect(record(p)).toEqual(record(whole.find((q) => q.result.pose === p.result.pose)!));
      expect(p.result.qc.find((q) => q.id === 'G13')!.status, p.result.pose).toBe('pass');
    }
    // frame 0 of another motion: the same result while every frame that decides it is the same, frame 1 has one that is not
    const other = run(walk(...hold(10)));
    expect(other[1].result.fingerprint).not.toBe(whole[1].result.fingerprint);
    expect(other[1].result.stateHash).not.toBe(whole[1].result.stateHash);
    expect(other[0].result.fingerprint).toBe(whole[0].result.fingerprint);
    // and a frame of a motion is never taken for the pose alone
    expect(runDressed(walk(...through), { mode: validation, root: tmp(), poses: ['f4'] })!.poses[0].result.fingerprint).not.toBe(whole[4].result.fingerprint);
    const root = tmp();
    run(walk(...through), { root });
    expect(run(walk(...through), { root }).map((p) => p.reused)).toEqual(through.map(() => true));
    // another pose at frame 6 decides the frames from three before it, whose blend reads it, to the end: each starts from the one before
    expect(run(walk(...hold(4), ...hold(3, 'bulge'), ...hold(3)), { root }).map((p) => p.reused)).toEqual([true, true, true, ...Array.from({ length: 7 }, () => false)]);
    // the first frame decides a frame whose blend does not read it any more
    const last = (first: string) => run(walk(first, ...hold(9)), { poses: ['f9'] })[0].result;
    expect(last('bulge').blend).toEqual(last('still').blend);
    expect(last('bulge').fingerprint).not.toBe(last('still').fingerprint);
  });
});

describe('benchmark harness', () => {
  it('measures time, contacts, sweeps, memory, the cache and repeatability of a case', () => {
    const { report } = runBenchCase({ id: 't', title: 'synthetic', inputs: [{ d, poses: ['bulge', 'squeeze'] }] }, tmp());
    expect(report.poses).toBe(2);
    expect(report.ms.mean).toBeGreaterThan(0);
    expect(report.ms.p95).toBeGreaterThanOrEqual(report.ms.median);
    expect(report.contacts.max).toBeGreaterThan(0);
    expect(report.memory.peakRssMB).toBeGreaterThan(0);
    expect(report.cache).toMatchObject({ firstRunHits: 0, secondRunHits: 2, hitRate: 1 });
    expect(report.stability).toEqual({ converged: 2, settled: 2, repeatable: 2, nonFinite: 0, of: 2 });
    expect(report.qc.fail).toBe(0);
  });

  it('a pose sequence reports how far the result jumps beyond its input between frames', () => {
    const seq = blendedSequence(syntheticDressed({ layers: false, arm: false }), ['still', 'bulge'], 4);
    expect(seq.poses).toEqual(['f00', 'f01', 'f02', 'f03', 'f04']);
    const { report, runs } = runBenchCase({ id: 's', title: 'sequence', inputs: [{ d: seq }], sequence: true }, tmp());
    expect(report.stability.converged).toBe(5);
    expect(report.popM).toBeGreaterThanOrEqual(0);
    // the swelling grows by 2 mm a frame; the cloth follows it without jumping further than that
    expect(report.popM!).toBeLessThan(0.003);
    // the shirt is at rest here, so that its step from its input is its own motion
    const at = runs[0].poses.map((p) => p.result.garments.shirt.positions);
    const long = at.slice(1).flatMap((x, f) => Array.from({ length: x.length / 3 }, (_, i) => Math.hypot(...[0, 1, 2].map((k) => x[i * 3 + k] - at[f][i * 3 + k]))));
    expect(report.stepM).toBeCloseTo(Math.max(...long), 12);
    expect(report.back!.count).toBe(0);
  });

  // Regression (fourth review of this step): the largest step says nothing about its direction, so cloth that flickers by a few
  // millimetres had the numbers of cloth that slides
  it('tells cloth that goes there and back from cloth that slides', () => {
    const there = blendedSequence(syntheticDressed({ layers: false, arm: false }), ['still', 'bulge', 'still', 'still'], 1);
    const { report, runs } = runBenchCase({ id: 's', title: 'sequence', inputs: [{ d: there, options: { sequence: false } }], sequence: true }, tmp());
    const [rest, up] = runs[0].poses.map((p) => p.result.garments.shirt.positions);
    const over = Array.from({ length: rest.length / 3 }, (_, i) => Math.hypot(...[0, 1, 2].map((k) => up[i * 3 + k] - rest[i * 3 + k])));
    expect(report.back!.count).toBe(over.filter((x) => x > 0.002).length);
    expect(report.back!.count).toBeGreaterThan(0);
    expect(report.back!.maxM).toBeCloseTo(report.stepM!, 12);
  });

  // Regression (second review of the blend): the difference of two lengths was the only number of a motion, and cloth that
  // stays behind a figure, or jumps across its way, has none of its step in it
  it('a step of the cloth against or across the motion of its input is in the step it reports, not in the pop', () => {
    const still = syntheticDressed({ layers: false, arm: false });
    // the figure moves by 30 mm along x; the swelling at its front goes down again, so the shirt steps back across that way
    const seq: DressedPoses = { ...still, poses: ['f0', 'f1'] };
    const on = (p: Record<string, number[]>, by: string[]) => ({ bind: p.bind, ...Object.fromEntries(by.map((name, i) => [`f${i}`, p[name].map((v, k) => (k % 3 === 0 ? v + i * 0.03 : v))])) });
    seq.body = { ...still.body, positions: on(still.body.positions, ['bulge', 'still']) };
    seq.items = { shirt: { ...still.items.shirt, positions: on(still.items.shirt.positions, ['still', 'still']) } };
    const { report } = runBenchCase({ id: 's', title: 'sequence', inputs: [{ d: seq, options: { sequence: false } }], sequence: true }, tmp());
    expect(report.stepM!).toBeGreaterThan(0.005);
    expect(report.popM!).toBeLessThan(report.stepM! / 3);
  });
});

describe('command line', () => {
  const cli = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync('npx', ['tsx', 'src/cli/physics.ts', ...args], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1', FAE_GARMENT_PHYSICS: '', ...env } });

  it('does nothing by default and says so; refuses an unknown mode', () => {
    const off = cli(['garment', 'missing.json']);
    expect(off.status).toBe(0);
    expect(off.stdout).toMatch(/garment physics is disabled \(default\): nothing was run/);
    const bad = cli(['garment', 'missing.json', '--mode', 'always']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/unknown mode/);
    const usage = cli(['nonsense']);
    expect(usage.status).toBe(2);
    expect(usage.stderr).toMatch(/garment-bench/);
  }, 60_000);
});
