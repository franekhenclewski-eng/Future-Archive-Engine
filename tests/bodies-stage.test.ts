/**
 * The stage `bodies` of a run (src/pipeline/stages/bodies.ts): a generated body that no committed spec names has no
 * measured foot before its first run makes it, so the spec was validated and preflighted on the procedural foot, and the
 * same run then drew it on the measured one: a walk that the next run's validator refuses. The body is now made and
 * measured before anything is drawn, and the spec and the preflight are checked again on the measured foot.
 *
 * Generation and measuring (Blender) are replaced by their result: the file beside the body. The project is a scratch
 * copy of a testbed (FAE_PROJECTS_DIR, FAE_OUTPUT_DIR).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSyncExitHooks } from '../src/core/exit-hooks.js';
import { Logger } from '../src/core/logger.js';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { castCharacter, generatedBodyRef, loadMeasurements, planShot } from '../src/engines/character/index.js';
import { identityAssetName } from '../src/engines/cycles/index.js';
import { validateSpec } from '../src/engines/story/index.js';
import { loadRecord } from '../src/pipeline/production.js';
import { runPipeline } from '../src/pipeline/runner.js';

const { calls, measured } = vi.hoisted(() => ({ calls: [] as string[], measured: { write: undefined as undefined | ((signal?: AbortSignal) => unknown) } }));

vi.mock('../src/lib/media/ffmpeg.js', async (original) => ({ ...(await original<object>()), hasFfmpeg: async () => true }));
vi.mock('../src/pipeline/generated-bodies.js', async (original) => ({
  ...(await original<object>()),
  ensureGeneratedBodies: async (_spec: unknown, _log: unknown, signal?: AbortSignal) => (calls.push('generate and measure'), await measured.write?.(signal), []),
}));
vi.mock('../src/pipeline/stages/preflight.js', async (original) => ({ ...(await original<object>()), preflightStage: async () => void calls.push('preflight'), preflightDetail: () => undefined }));
vi.mock('../src/pipeline/stages/prepare.js', async (original) => {
  const o = await original<typeof import('../src/pipeline/stages/prepare.js')>();
  return {
    ...o,
    validateStage: async (c: Parameters<typeof o.validateStage>[0]) => (calls.push('validate'), o.validateStage(c)),
    runtimeStage: async () => (calls.push('runtime'), 'fake-runtime'),
    framingStage: async () => void calls.push('framing'),
  };
});
vi.mock('../src/pipeline/stages/render.js', async (original) => ({ ...(await original<object>()), renderStage: async () => (calls.push('render'), []) }));

const ID = 'testbed-tablet-grip';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-bodies-stage-'));
const bodyFile = path.join(root, 'operator-of-this-film.json');

/** The testbed with a body of its own for the operator, who walks 1.5 m straight ahead in S04. */
function film(speed: number, body = true): ProductionSpec {
  const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', ID, 'project.json'), 'utf8'));
  const shot = raw.shots.find((s: { id: string }) => s.id === 'S04');
  Object.assign(shot.characters[0], { cast: 'operator', holding: 'none', at: [1.6, 0, -1], rotationY: 0, actions: [{ clip: 'walk', start: 0.3, speed, path: [[1.6, 0, 0.5]] }] });
  delete shot.characters[0].grip;
  shot.duration = Math.max(3, 0.3 + 1.5 / speed + 1.8);
  if (body) raw.cast.find((m: { id: string }) => m.id === 'operator').body = bodyFile;
  fs.mkdirSync(projectDir(ID), { recursive: true });
  fs.writeFileSync(path.join(projectDir(ID), 'project.json'), JSON.stringify(raw));
  return parseProductionSpec(raw);
}
const S04 = (spec: ProductionSpec) => spec.shots.findIndex((s) => s.id === 'S04');
const footOf = (spec: ProductionSpec) => planShot(spec, S04(spec)).plans.operator.drawers.identity.foot.source;
const errors = (spec: ProductionSpec) => validateSpec(spec).filter((i) => i.severity === 'error');

/** What generating and measuring leave beside the body: the committed record of the athletic operator, its thigh and shin `cut` metres shorter. */
function measure(cut = 0): void {
  const def = castCharacter(film(1.4), 'operator')!;
  const [, committed] = Object.entries(loadMeasurements().generated).find(([k]) => k.startsWith(`${def.id}-gen-`))!;
  const record = structuredClone(committed);
  record.metres.restLeg!.thigh -= cut;
  record.metres.restLeg!.shin -= cut;
  const ref = generatedBodyRef(bodyFile);
  fs.mkdirSync(ref.dir, { recursive: true });
  const generated = { [`${def.id}-gen-${ref.requestHash}`]: { ...record, asset: identityAssetName(def) } };
  fs.writeFileSync(path.join(ref.dir, 'measurements.json'), JSON.stringify({ $comment: '', schema: 1, pose: 'P0', characters: {}, generated }));
}

beforeEach(() => {
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  for (const d of [projectDir(ID), outDir(ID).base, path.join(root, 'output', '_characters')]) fs.rmSync(d, { recursive: true, force: true });
  // a body that no committed spec names; its measurements are those of the athletic operator, which are committed
  const athletic = JSON.parse(fs.readFileSync(path.join(paths.root, 'config', 'characters', 'testbed', 'testbed-operator-athletic.json'), 'utf8'));
  athletic.identity = { ...athletic.identity, id: 'operator-of-this-film', name: 'operator-of-this-film' };
  athletic.body.muscularity = 0.68;
  fs.writeFileSync(bodyFile, JSON.stringify(athletic));
  calls.length = 0;
  measured.write = () => measure();
});
afterEach(() => {
  vi.unstubAllEnvs();
  runSyncExitHooks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (opts: { stopAfter?: 'validate' | 'preflight' | 'render'; signal?: AbortSignal } = {}) =>
  runPipeline(ID, { quality: 'draft', stopAfter: 'render', log: new Logger('bodies', { quiet: true }), ...opts });
const stages = () => loadRecord(ID).history.at(-1)!.stages;

describe('the first run of a generated body that no committed spec names', () => {
  it('stops before anything is drawn when the measured legs cannot make a walk that the estimate allowed', async () => {
    // the operator's own measured legs reach further than the estimate, so this body turns out shorter in the leg
    const spec = film(1.4);
    // before the body exists: planned on the procedural foot, no error, and the validator says that this is an estimate
    expect(footOf(spec)).toBe('procedural-fallback');
    expect(errors(spec)).toEqual([]);
    expect(validateSpec(spec).map((i) => i.message)).toContainEqual(
      expect.stringMatching(/^cast "operator": the foot of its generated body .* is only estimated here \(never measured\): a run makes and measures the body/),
    );
    measured.write = () => (measure(0.1), film(1.4));
    const r = await run();
    expect(r.status).toBe('failed');
    expect(calls).toEqual(['validate', 'preflight', 'generate and measure', 'validate']);
    expect(stages().bodies).toMatchObject({ status: 'done', detail: 'operator ready; measured now: operator (validate and preflight ran again)' });
    expect(stages().validate).toMatchObject({ status: 'failed', detail: '1 story validation error(s)' });
    // what the next run of the same spec says from the start
    expect(footOf(spec)).toBe('measured');
    expect(errors(spec)).toEqual([expect.objectContaining({ shot: 'S04', message: expect.stringMatching(/^operator walks at 1\.40 m\/s .*outside the walking band/) })]);
    calls.length = 0;
    expect((await run()).status).toBe('failed');
    expect(calls).toEqual(['validate']);
  });

  it('draws a walk that both allow, after the spec and the preflight were checked again; the next run has nothing to repeat', async () => {
    const write = measured.write!;
    const spec = film(1.2);
    measured.write = () => (write(), film(1.2));
    expect((await run()).status).toBe('stopped');
    expect(calls).toEqual(['validate', 'preflight', 'generate and measure', 'validate', 'preflight', 'runtime', 'framing', 'render']);
    expect(footOf(spec)).toBe('measured');
    expect(validateSpec(spec).filter((i) => i.message.includes('only estimated'))).toEqual([]);
    calls.length = 0;
    expect((await run()).status).toBe('stopped');
    expect(calls).toEqual(['validate', 'preflight', 'generate and measure', 'runtime', 'framing', 'render']);
    expect(stages().bodies).toMatchObject({ status: 'done', detail: 'operator ready' });
  });

  it('makes no body for a run that stops before it, and has no such stage without one', async () => {
    film(1.2);
    for (const stopAfter of ['validate', 'preflight'] as const) expect((await run({ stopAfter })).status).toBe('stopped');
    expect(calls).not.toContain('generate and measure');
    film(1.2, false);
    expect((await run()).status).toBe('stopped');
    expect(calls).not.toContain('generate and measure');
    expect(Object.keys(stages())).toEqual(['validate', 'script-approval', 'preflight', 'runtime', 'framing', 'render']);
  });

  it('a run stopped while the body is made stops the generation too, and draws nothing', async () => {
    film(1.2);
    const stop = new AbortController();
    let heard = false;
    measured.write = (signal) => {
      stop.abort(new Error('stopped by the test'));
      heard = signal?.aborted ?? false;
      signal?.throwIfAborted();
    };
    expect((await run({ signal: stop.signal })).status).toBe('interrupted');
    expect(heard, 'the generation did not hear of it').toBe(true);
    expect(calls).toEqual(['validate', 'preflight', 'generate and measure']);
  });

  it('a body that cannot be measured (no Blender) keeps the estimate: nothing is repeated, and the figure is the procedural one', async () => {
    film(1.4);
    measured.write = undefined;
    expect((await run()).status).toBe('stopped');
    expect(calls).toEqual(['validate', 'preflight', 'generate and measure', 'runtime', 'framing', 'render']);
  });
});
