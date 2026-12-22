/**
 * The host side of the foot-contact measurement (render/host/foot-contact.ts) with a stand-in session: a FeetSource that
 * draws the node-harness rig instead of the browser page. It covers the fresh-frame choice, the legacy windows read
 * from the published contact, the new page before the fresh samples, the sub-frame bisection served through the session
 * (the measurement asks synchronously; the host fetches and runs it again), what is expected to be measured (every cast
 * member and frame of the payload), and what a measurement that fails or is aborted leaves behind.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { outDir } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { buildPayload, measureFeet, renderShot, renderShotFrames, type RuntimeSession } from '../src/engines/render/host/index.js';
import { prepareFrames, type FrameSetSpec } from '../src/lib/media/frames.js';
import { framePng } from './frame-helpers.js';
import { Logger } from '../src/core/logger.js';
import { measureFootContact, type ContactReport, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import { floorSampler } from '../src/engines/character/locomotion-shot.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/index.js';
import { FEET_ATTEMPTS, freshFrames, measureShotFeet, scheduleFromSamples, type FeetSource } from '../src/engines/render/host/foot-contact.js';
import type { RuntimeShot } from '../src/engines/render/runtime/context.js';
import { buildShot, type HarnessOpts } from './helpers/character-harness.js';
import { SCENARIOS } from './helpers/locomotion-scenarios.js';
import { footSamplesOf } from './helpers/runtime-foot-samples.js';

const walk = SCENARIOS.find((s) => s.name === 'straight-1.0')!;
const FPS = 30;
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

/** A session stand-in over the harness: `reload` builds a fresh rig, `feet` evaluates (fractional) frames on it. */
function harnessSession(o: HarnessOpts & { until: number }) {
  const opts: HarnessOpts = { ...o, fps: FPS, horizon: o.until + 0.5 };
  let shot = buildShot(walk.chars, opts);
  const loco = (shot.ctx.payload as { locomotion: RuntimeShot['locomotion'] }).locomotion;
  const fixed = { ...opts, ...(loco.mode === 'plan' ? { plans: loco.plans } : {}) };
  const geometry = Object.fromEntries(Object.entries(loco.plans).map(([cast, p]) => [cast, p.drawers.procedural.foot]));
  const stats = { loads: 0, calls: 0, requested: [] as number[] };
  const src: FeetSource = {
    reload: async () => {
      stats.loads++;
      shot = buildShot(walk.chars, fixed);
    },
    feet: async (frames) => {
      stats.calls++;
      const out: Record<string, FootContactSample[]> = {};
      for (const f of frames) {
        stats.requested.push(f);
        shot.step(f / FPS);
        for (const s of footSamplesOf(shot.rigs, f, f / FPS, geometry)) (out[s.cast] ??= []).push(s);
      }
      return out;
    },
  };
  const characters = walk.chars.map((c) => ({ cast: c.placement.cast }));
  const payload = { ...shot.ctx.payload, shot: { environment: { template: 'lab-interior' }, characters } } as unknown as RuntimeShot;
  /** the reference: the same measurement with a synchronous re-sampling on a fresh rig (no rounds, no cache) */
  const reference = (samples: FootContactSample[], fresh: FootContactSample[]): ContactReport => {
    const probe = buildShot(walk.chars, fixed);
    const floor = floorSampler('lab-interior');
    const schedules =
      loco.mode === 'plan'
        ? Object.fromEntries(Object.entries(loco.plans).map(([cast, p]) => [cast, contactSchedule(p)]))
        : Object.fromEntries([...new Set(samples.map((x) => x.cast))].map((cast) => [cast, scheduleFromSamples(cast, samples, FPS)]));
    return measureFootContact({
      samples,
      fresh,
      schedules,
      floor: (x, z) => floor(x, z).y,
      fps: FPS,
      frames: Math.floor(o.until * FPS) + 1,
      // as the session does: the frame number t·fps goes to the page, which evaluates it at frame / fps
      resample: (t) => {
        const f = t * FPS;
        probe.step(f / FPS);
        return footSamplesOf(probe.rigs, f, f / FPS, geometry);
      },
    });
  };
  return { src, payload, stats, reference };
}

/** Run the host measurement and keep what it sampled, for the reference. */
async function measured(h: ReturnType<typeof harnessSession>, frames: number) {
  const seen: FootContactSample[][] = [];
  const src: FeetSource = {
    reload: (p) => h.src.reload(p),
    feet: async (f) => {
      const r = await h.src.feet(f);
      seen.push(Object.values(r).flat());
      return r;
    },
  };
  const m = await measureShotFeet(src, h.payload, frames);
  return { m, samples: seen[0], fresh: seen[1] };
}

const side = (contact: boolean) => ({ plan: { phase: contact ? 'FF' : 'swing', contact: contact ? ['heel', 'ball'] : [] } });
const sample = (frame: number, L: boolean, R: boolean) => ({ frame, t: frame / FPS, cast: 'c', feet: { L: side(L), R: side(R) } }) as unknown as FootContactSample;

describe('host foot-contact measurement (stand-in session)', () => {
  it('freshFrames: every 12th frame plus the first and the last', () => {
    expect(freshFrames(30)).toEqual([0, 12, 24, 29]);
    expect(freshFrames(25, 12)).toEqual([0, 12, 24]);
    expect(freshFrames(1)).toEqual([0]);
  });

  it('scheduleFromSamples: one window per run of consecutive planted frames, per side', () => {
    const s = [sample(0, true, false), sample(1, true, false), sample(2, false, true), sample(3, false, true), sample(4, true, true), sample(6, true, false)];
    const w = scheduleFromSamples('c', s, FPS);
    expect(w.version).toBe('1.0.0');
    const at = (side: 'L' | 'R') => w.windows.filter((x) => x.side === side).map((x) => [Math.round(x.t0 * FPS), Math.round(x.t1 * FPS)]);
    // frame 5 is missing: a gap ends the window even when both neighbours are planted
    expect(at('L')).toEqual([
      [0, 1],
      [4, 4],
      [6, 6],
    ]);
    expect(at('R')).toEqual([[2, 4]]);
    expect(w.windows.every((x) => x.kind === 'FF-HO' && x.active.join() === 'heel,ball')).toBe(true);
  });

  it('plan 2.0.0: every frame, one new page, the fresh frames in reverse; the owner limits hold', async () => {
    const frames = Math.floor(walk.until * FPS) + 1;
    const h = harnessSession({ until: walk.until });
    const { m, samples, fresh: freshSamples } = await measured(h, frames);
    expect(h.stats.loads).toBe(1);
    const fresh = freshFrames(frames);
    expect(h.stats.requested.slice(0, frames + fresh.length)).toEqual([...Array.from({ length: frames }, (_, f) => f), ...[...fresh].reverse()]);
    // every later request is a time between frames (a bisection step), batched: a few calls, not one per time
    const sub = h.stats.requested.slice(frames + fresh.length);
    expect(sub).toHaveLength(m.subFrames);
    expect(sub.every((f) => !Number.isInteger(f))).toBe(true);
    expect(h.stats.calls - 2).toBeLessThanOrEqual(20);
    expect(m).toMatchObject({ samples: frames, freshFrames: fresh.length });
    const r = m.report;
    expect(r.drift.max * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
    expect(r.penetration.max * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
    expect(r.lift.max * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
    expect(r.ikError.max * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.ikErrorMm);
    expect(r.ikError.n).toBeGreaterThan(0);
    expect(r.discontinuities).toEqual([]);
    expect(r.lockLoss.unexplained).toEqual([]);
    expect(r.freshMismatchMm).toBe(0);
    expect(r.pass).toBe(true);
    expect(r).toEqual(h.reference(samples, freshSamples));
  }, 120_000);

  it('legacy 1.0.0: windows from the published contact, no IK metric, the same discontinuities as a synchronous bisection', async () => {
    const frames = Math.floor(walk.until * FPS) + 1;
    const h = harnessSession({ until: walk.until, locomotion: 'legacy' });
    const { m, samples, fresh } = await measured(h, frames);
    const r = m.report;
    expect(r.ikError.n).toBe(0);
    expect(r.discontinuities.length).toBeGreaterThan(0);
    expect(m.subFrames).toBeGreaterThan(0);
    expect(h.stats.calls - 2).toBeLessThanOrEqual(20);
    expect(r.freshMismatchMm).toBe(0);
    expect(r.pass).toBe(false);
    // the rounds answer exactly what a synchronous re-sampling answers
    expect(r).toEqual(h.reference(samples, fresh));
  }, 120_000);

  it('expects the cast and the frames of the payload: a character or frames the page leaves out are not measured, never a pass (H5)', async () => {
    const frames = 40;
    const h = harnessSession({ until: walk.until });
    const from = (feet: FeetSource['feet']): FeetSource => ({ reload: (p) => h.src.reload(p), feet });
    const cast = walk.chars[0].placement.cast;
    // the page draws ten frames fewer than the shot renders
    const short = await measureShotFeet(
      from((f) => h.src.feet(f.filter((x) => x < frames - 10))),
      h.payload,
      frames,
    );
    expect(short.report.pass).toBe(false);
    expect(short.report.unmeasured.join(' ')).toMatch(/30.*39/);
    // a second character of the shot is not drawn at all
    const plan = (h.payload.locomotion.plans as Record<string, object>)[cast];
    const two = {
      ...h.payload,
      shot: { ...h.payload.shot, characters: [...h.payload.shot.characters, { cast: 'second' }] },
      locomotion: { ...h.payload.locomotion, plans: { ...h.payload.locomotion.plans, second: { ...plan, cast: 'second' } } },
    } as unknown as RuntimeShot;
    const missing = await measureShotFeet(h.src, two, frames);
    expect(missing.report.pass).toBe(false);
    expect(missing.report.unmeasured.some((u) => u.startsWith('second'))).toBe(true);
    // the page answers for nobody
    const nobody = await measureShotFeet(
      from(async () => ({})),
      h.payload,
      frames,
    );
    expect(nobody.report.pass).toBe(false);
    expect(nobody.report.unmeasured.some((u) => u.startsWith(cast))).toBe(true);
    // a character the planner has no plan for
    const planless = await measureShotFeet(h.src, { ...h.payload, locomotion: { ...h.payload.locomotion, plans: {} } } as unknown as RuntimeShot, frames);
    expect(planless.report.pass).toBe(false);
  }, 120_000);

  it('tries a measurement that throws once more on a new page, and rejects with the second error or the abort (H7)', async () => {
    const frames = 40;
    const h = harnessSession({ until: walk.until });
    const order: string[] = [];
    const crashing = (times: number): FeetSource => {
      let left = times;
      return {
        reload: async (p) => {
          order.push('reload');
          await h.src.reload(p);
        },
        feet: async (f) => {
          order.push('feet');
          if (left-- > 0) throw new Error('Target page, context or browser has been closed');
          return h.src.feet(f);
        },
      };
    };
    const retried: string[] = [];
    const ok = await measureShotFeet(crashing(1), h.payload, frames, { onRetry: (e) => retried.push(e.message) });
    expect(ok.report.pass).toBe(true);
    expect(order.slice(0, 3)).toEqual(['feet', 'reload', 'feet']);
    expect(retried).toEqual(['Target page, context or browser has been closed']);
    order.length = 0;
    await expect(measureShotFeet(crashing(9), h.payload, frames)).rejects.toThrow('browser has been closed');
    expect(order.filter((x) => x === 'feet')).toHaveLength(FEET_ATTEMPTS);
    // an abort is not a failed measurement: it is not tried again
    const abort = new AbortController();
    order.length = 0;
    const aborted = measureShotFeet(
      {
        reload: async () => void order.push('reload'),
        feet: async () => {
          order.push('feet');
          abort.abort();
          return {};
        },
      },
      h.payload,
      frames,
      { signal: abort.signal },
    );
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    expect(order).toEqual(['feet']);
  }, 120_000);
});

describe('a character shot records its foot contact (stand-in session)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-foot-contact-'));
  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  beforeAll(() => {
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'output'));
  });

  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', 'testbed-cinematic-reference', 'project.json'), 'utf8')));
  const shot = spec.shots.find((s) => s.id === 'S01')!;
  const timing = buildTimeline(spec).shots.find((s) => s.id === 'S01')!;
  const draft = QUALITY.draft;
  const payload = buildPayload(spec, shot, draft);
  const log = () => new Logger('test', { quiet: true });

  /** The page stand-in: the characters of the payload drawn by the node harness from the payload's own plans. */
  function pageSession(o: { feet?: (frames: number[]) => void } = {}) {
    const chars = shot.characters.map((p) => ({ character: payload.cast[p.cast], placement: p }) as Parameters<typeof buildShot>[0][number]);
    const build = () => buildShot(chars, { envId: shot.environment.template, fps: payload.fps, plans: payload.locomotion.plans });
    let page = build();
    const stats = { loads: 0, reloads: 0, rendered: 0 };
    const loaded = { ok: true, controls: [], unknownTracks: [], drawCalls: 1, triangles: 2, lights: 1, errors: [] };
    const png = async (f: number) => {
      stats.rendered++;
      return framePng(draft.width, draft.height, f);
    };
    const session = {
      load: async () => {
        stats.loads++;
        page = build();
        return loaded;
      },
      reload: async () => {
        stats.reloads++;
        page = build();
        return loaded;
      },
      render: png,
      renderPng: png,
      inspect: async () => [],
      feet: async (frames: number[]) => {
        o.feet?.(frames);
        const out: Record<string, FootContactSample[]> = {};
        for (const f of frames) {
          page.step(f / payload.fps);
          for (const x of footSamplesOf(page.rigs, f, f / payload.fps)) (out[x.cast] ??= []).push(x);
        }
        return out;
      },
    } as unknown as RuntimeSession;
    return { session, stats };
  }

  /** Render the shot with kept frames at `quality`'s tier name. */
  const renderKept = (session: RuntimeSession, tier: 'draft' | 'preview', shotKey: string) => {
    const dir = path.join(tmp, 'frames', tier);
    const set: FrameSetSpec = {
      key: 'k',
      backend: 'threejs',
      shot: 'S01',
      quality: tier,
      width: draft.width,
      height: draft.height,
      fps: payload.fps,
      total: timing.renderFrames,
      channels: 'rgba',
      runId: 'run-a',
    };
    prepareFrames(dir, set);
    const all = Array.from({ length: timing.renderFrames }, (_, f) => f);
    return renderShotFrames({ session, spec, shot, timing, quality: draft, dir, set, todo: all, shotKey, log: log() });
  };
  const kept = (rel: string) => JSON.parse(fs.readFileSync(path.join(outDir(spec.id).base, rel), 'utf8')) as Record<string, unknown>;

  it('measures after the last frame, writes the full report of its tier and returns the summary', async () => {
    expect(payload.locomotion.mode).toBe('plan');
    const p = pageSession();
    const r = await renderKept(p.session, 'draft', 'key-draft');
    expect(p.stats.rendered).toBe(timing.renderFrames);
    // one load to render, one new page for the fresh samples
    expect(p.stats).toMatchObject({ loads: 1, reloads: 1 });
    expect(r.footContact).toMatchObject({
      backend: 'threejs',
      locomotion: '2.0.0',
      pass: true,
      discontinuities: 0,
      unexplainedLockLoss: 0,
      freshMismatchMm: 0,
      report: 'qc/foot-contact/draft/S01.json',
    });
    const record = { shot: 'S01', quality: 'draft', key: 'key-draft', runId: 'run-a', locomotion: '2.0.0', samples: timing.renderFrames * shot.characters.length, report: { pass: true } };
    expect(kept(r.footContact!.report!)).toMatchObject(record);
    // a render of another tier writes its own file: the draft's record still names the draft's report (H8)
    const other = await renderKept(pageSession().session, 'preview', 'key-preview');
    expect(other.footContact!.report).toBe('qc/foot-contact/preview/S01.json');
    expect(kept('qc/foot-contact/preview/S01.json')).toMatchObject({ quality: 'preview', key: 'key-preview' });
    expect(kept(r.footContact!.report!)).toMatchObject(record);
  }, 120_000);

  it.skipIf(!HAS_FFMPEG)(
    'a measurement that fails twice keeps the finished encode and leaves no record; an abort during it rejects (H7)',
    async () => {
      const outFile = path.join(tmp, 'S01.mp4');
      const crash = pageSession({
        feet: () => {
          throw new Error('Target page, context or browser has been closed');
        },
      });
      const l = log();
      const warn = vi.spyOn(l, 'warn');
      const r = await renderShot({ session: crash.session, spec, shot, timing, quality: draft, outFile, log: l });
      expect(r.footContact).toBeUndefined();
      expect(fs.statSync(outFile).size).toBeGreaterThan(0);
      expect(warn.mock.calls.map(([m]) => m)).toEqual([expect.stringMatching(/measurement failed; trying again on a new page/), expect.stringMatching(/^foot contact not measured/)]);
      fs.rmSync(outFile);
      const abort = new AbortController();
      const stopped = pageSession({ feet: () => abort.abort() });
      await expect(renderShot({ session: stopped.session, spec, shot, timing, quality: draft, outFile, log: log(), signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(fs.existsSync(outFile)).toBe(false);
    },
    120_000,
  );

  it('measures a finished shot again without rendering a frame', async () => {
    const p = pageSession();
    const m = await measureFeet({ session: p.session, spec, shot, quality: draft, frames: timing.renderFrames, owner: { quality: 'draft', key: 'key-draft', runId: 'run-b' }, log: log() });
    expect(m).toMatchObject({ pass: true, report: 'qc/foot-contact/draft/S01.json' });
    expect(p.stats).toEqual({ loads: 1, reloads: 1, rendered: 0 });
    expect(kept(m!.report!)).toMatchObject({ runId: 'run-b' });
  }, 120_000);
});
