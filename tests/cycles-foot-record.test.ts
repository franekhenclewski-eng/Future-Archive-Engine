/**
 * The foot-contact measurement of a Cycles shot on its way to QC (docs/FOOT_CONTACT.md): the renderer measures what
 * Blender drew over every frame of the shot and names the full report relative to the production's output folder, and
 * the backend hands the summary to the shot's record, where the QC check `foot-contact` reads it. A finished shot is
 * measured again from the report its render kept, and the adapter's warning says what the film check says. Without
 * Blender.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FootContactSummary } from '../src/engines/character/index.js';
import type { ShotRenderRequest } from '../src/pipeline/render-backends/types.js';

const summary: FootContactSummary = {
  version: '2.1.0',
  backend: 'cycles',
  locomotion: '2.0.0',
  pass: false,
  maxMm: { drift: 9, penetration: 9, lift: 9, ikError: 9, drag: 9 },
  discontinuities: 0,
  unexplainedLockLoss: 0,
  freshMismatchMm: 0,
  report: 'cycles/draft/S02/foot-contact.json',
} as unknown as FootContactSummary;
const rendered = vi.hoisted(() => ({ footContact: undefined as unknown }));
vi.mock('../src/engines/cycles/index.js', async (orig) => ({
  ...(await orig<typeof import('../src/engines/cycles/index.js')>()),
  renderShotCycles: async () => ({
    backend: 'cycles',
    profile: 'draft',
    report: { device: 'CPU', blender: '5.0.1', samples: 1, width: 1, height: 1, buildSeconds: 1, frameSeconds: [1], identities: {}, warnings: [] },
    nondeterministic: [],
    frameSet: { key: 'k', count: 1, reused: 0, rendered: 1, discarded: 0 },
    ...(rendered.footContact ? { footContact: rendered.footContact } : {}),
  }),
}));
vi.mock('../src/lib/media/ffmpeg.js', async (orig) => ({ ...(await orig<typeof import('../src/lib/media/ffmpeg.js')>()), encoderInfo: async () => ({}) }));

import { paths } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { CONTACT_METRICS_VERSION, planShot } from '../src/engines/character/index.js';
import { plannedSample, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { footContactWarning, measureCyclesFeet } from '../src/engines/cycles/render-shot.js';
import { footContactCheck } from '../src/engines/qc/index.js';
import { cyclesBackend } from '../src/pipeline/render-backends/cycles.js';
import type { FeetRequest } from '../src/pipeline/render-backends/types.js';

const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-hybrid-control', 'project.json'), 'utf8')));
const i = spec.shots.findIndex((s) => s.id === 'S02');
const shot = spec.shots[i];
const frames = buildTimeline(spec).shots[i].renderFrames;

describe('the record of a Cycles shot', () => {
  const render = () =>
    cyclesBackend.render(
      {
        ctx: { spec, opts: { quality: 'draft' }, dirs: { base: '/x' }, quality: {}, state: {} },
        shotId: shot.id,
        key: 'shot-key',
        shot,
        timing: {},
        blender: (f: () => unknown) => f(),
        event: () => {},
        log: console,
      } as unknown as ShotRenderRequest,
      { backend: 'cycles', blender: { path: 'b', version: '5.0.1' }, device: 'cpu', profile: { name: 'draft', spec: {} }, salt: {} } as never,
    );

  it('keeps the foot-contact summary, a failing one too (else QC: "no foot-contact measurement")', async () => {
    rendered.footContact = summary;
    expect((await render()).record).toMatchObject({ footContact: summary, cycles: { profile: 'draft' } });
  });

  it('has none when the shot was not measured (no characters)', async () => {
    rendered.footContact = undefined;
    expect((await render()).record).not.toHaveProperty('footContact');
  });
});

const plans = planShot(spec, i);
/** The samples a Blender that draws the plan itself would report, at these frames. */
const drawn = (list: number[]): Record<string, FootContactSample[]> =>
  Object.fromEntries(Object.entries(plans.plans).map(([cast, plan]) => [cast, list.map((f) => plannedSample(plan, f / spec.format.fps, f, 'identity', 'cycles'))]));

describe('measureCyclesFeet: what Blender drew against the plan', () => {
  let out: string;
  beforeAll(() => (out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-feet-'))));
  afterAll(() => fs.rmSync(out, { recursive: true, force: true }));
  const measure = (raw: Record<string, FootContactSample[]>) =>
    measureCyclesFeet({ raw, plans, envId: shot.environment.template, fps: spec.format.fps, frames, workDir: path.join(out, 'cycles', 'draft', shot.id), outputDir: out });
  const all = Array.from({ length: frames }, (_, f) => f);

  it('passes a shot drawn on the plan and names its report relative to the output folder', () => {
    const { summary: s, report } = measure(drawn(all));
    expect(report.unmeasured).toEqual([]);
    expect(s.pass).toBe(true);
    expect(s).toMatchObject({ backend: 'cycles', locomotion: '2.0.0', report: `cycles/draft/${shot.id}/foot-contact.json` });
    expect(JSON.parse(fs.readFileSync(path.join(out, s.report), 'utf8'))).toMatchObject({ pass: true });
  });

  it('fails when frames at either end of the shot, or every frame, were not sampled', () => {
    const cast = Object.keys(plans.plans)[0];
    for (const [name, list, missing] of [
      ['the start', all.slice(3), /frames 0.2/],
      ['the end', all.slice(0, -2), new RegExp(`frames ${frames - 2}.${' ?'}${frames - 1}`)],
    ] as const) {
      const { summary: s, report } = measure(drawn(list));
      expect(s.pass, name).toBe(false);
      expect(report.unmeasured.join('\n'), name).toMatch(missing);
    }
    const { summary: s, report } = measure({ [cast]: [] });
    expect(s.pass).toBe(false);
    expect(report.unmeasured).toContain('no samples');
  });
});

describe('a finished Cycles shot measured again (another version of the metrics)', () => {
  let out: string;
  beforeEach(() => (out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-again-'))));
  afterEach(() => fs.rmSync(out, { recursive: true, force: true }));
  const KEY = 'frame-key-of-the-render';
  const all = Array.from({ length: frames }, (_, f) => f);
  /** what a render leaves beside its frames: its report with the drawn feet, and the frame key it belongs to */
  const keep = (key: string, report: object | string) => {
    const dir = path.join(out, 'cycles', 'draft', shot.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.json'), typeof report === 'string' ? report : JSON.stringify(report));
    fs.writeFileSync(path.join(dir, 'report.json.key'), key);
    return dir;
  };
  const again = async (frameSet: object | undefined = { key: KEY }) => {
    const warned: Array<[string, Record<string, unknown>]> = [];
    const got = await cyclesBackend.measureFeet!({
      ctx: { spec, opts: { quality: 'draft' }, dirs: { base: out }, state: { shots: { draft: { [shot.id]: { footContact: { ...summary, version: '1.0.0' }, frameSet } } } } },
      shot,
      timing: { renderFrames: frames },
      key: 'shot-key',
      runTag: 'run',
      log: { warn: (m: string, d: Record<string, unknown>) => warned.push([m, d]) },
    } as unknown as FeetRequest);
    return { got, warned };
  };

  it('needs no browser: the samples of its render are in the kept report, judged by the current metrics', async () => {
    expect(cyclesBackend.feetFromKept).toBe(true);
    const dir = keep(KEY, { footContact: drawn(all), warnings: [] });
    const { got, warned } = await again();
    expect(got).toMatchObject({ version: CONTACT_METRICS_VERSION, backend: 'cycles', pass: true, report: `cycles/draft/${shot.id}/foot-contact.json` });
    expect(warned).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'foot-contact.json'), 'utf8'))).toMatchObject({ pass: true });
  });

  it('stays unmeasured, and says why and what to do, when the report is gone, of another render, or not readable', async () => {
    const reason = async (frameSet?: object) => {
      const { got, warned } = await again(frameSet);
      expect(got).toBeUndefined();
      expect(warned).toEqual([['the foot contact of a cached Cycles shot cannot be measured again', { shot: shot.id, reason: expect.any(String), remedy: `render it again (--force=${shot.id})` }]]);
      return warned[0][1].reason;
    };
    expect(await reason()).toBe('the report of its render is gone');
    const dir = keep('frame-key-of-a-later-render', { footContact: drawn(all) });
    expect(await reason()).toBe('the report beside its frames is of another render');
    keep(KEY, '{ "footContact": ');
    expect(await reason()).toMatch(/^the report of its render cannot be read/);
    keep(KEY, { warnings: [] });
    expect(await reason()).toBe('the report of its render has no foot samples');
    keep(KEY, { footContact: drawn(all) });
    expect(await reason({})).toBe('its record does not name the frames it was encoded from');
    expect(fs.existsSync(path.join(dir, 'foot-contact.json'))).toBe(false);
  });
});

describe("the adapter's warning about the feet", () => {
  const measured = (maxMm: Partial<FootContactSummary['maxMm']>): FootContactSummary => ({
    ...summary,
    version: CONTACT_METRICS_VERSION,
    maxMm: { drift: 0, penetration: 0, lift: 0, ikError: 0, drag: 0, ...maxMm },
  });
  const checksOf = (footContact: FootContactSummary, warnings: string[] = []) => {
    const shots = { [shot.id]: { backend: 'cycles' as const, cycles: { identities: {}, warnings }, footContact } };
    const adapter = cyclesBackend.checks(spec, shots).find((c) => c.id === 'cycles-adapter')!;
    return { adapter, film: footContactCheck({ ...spec, shots: [shot] }, shots) };
  };

  it('never prints a value over its limit as the limit, and says it in the words of the film check', () => {
    const over = measured({ drift: 5.04, penetration: 2.0004 });
    expect(footContactWarning(over)).toBe('foot contact outside the P0 limits: stance drift 5.04 mm (limit 5 mm), ground penetration 2.0004 mm (limit 2 mm)');
    const { adapter, film } = checksOf(over);
    expect(adapter.detail).toBe(`${shot.id}: ${footContactWarning(over)}`);
    expect(film.detail).toContain('stance drift 5.04 mm (limit 5 mm), ground penetration 2.0004 mm (limit 2 mm)');
  });

  it('follows the measurement: a shot measured again does not keep the warning of its render, nor lose the others', () => {
    const recorded = ['foot contact outside the P0 limits: drift 5.0 mm', 'c: gloves not built'];
    expect(checksOf({ ...measured({}), pass: true }, recorded).adapter).toMatchObject({ status: 'warn', detail: `${shot.id}: c: gloves not built` });
    expect(checksOf({ ...measured({}), pass: true }, recorded.slice(0, 1)).adapter.status).toBe('pass');
    expect(checksOf(measured({ lift: 3.2 }), recorded).adapter.detail).toBe(`${shot.id}: c: gloves not built | ${shot.id}: foot contact outside the P0 limits: stance lift 3.2 mm (limit 3 mm)`);
  });
});
