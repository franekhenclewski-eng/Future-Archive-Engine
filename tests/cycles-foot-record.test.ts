/**
 * The foot-contact measurement of a Cycles shot on its way to QC (docs/FOOT_CONTACT.md): the renderer measures what
 * Blender drew over every frame of the shot and names the full report relative to the production's output folder, and
 * the backend hands the summary to the shot's record, where the QC check `foot-contact` reads it. Without Blender.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { planShot } from '../src/engines/character/index.js';
import { plannedSample, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { measureCyclesFeet } from '../src/engines/cycles/render-shot.js';
import { cyclesBackend } from '../src/pipeline/render-backends/cycles.js';

const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-hybrid-control', 'project.json'), 'utf8')));
const i = spec.shots.findIndex((s) => s.id === 'S02');
const shot = spec.shots[i];
const frames = buildTimeline(spec).shots[i].renderFrames;

describe('the record of a Cycles shot', () => {
  const render = () =>
    cyclesBackend.render(
      {
        ctx: { spec, opts: { quality: 'draft' }, dirs: { base: '/x' }, quality: {} },
        shotId: shot.id,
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

describe('measureCyclesFeet: what Blender drew against the plan', () => {
  let out: string;
  beforeAll(() => (out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-feet-'))));
  afterAll(() => fs.rmSync(out, { recursive: true, force: true }));
  const plans = planShot(spec, i);
  const drawn = (list: number[]): Record<string, FootContactSample[]> =>
    Object.fromEntries(Object.entries(plans.plans).map(([cast, plan]) => [cast, list.map((f) => plannedSample(plan, f / spec.format.fps, f, 'identity', 'cycles'))]));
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
