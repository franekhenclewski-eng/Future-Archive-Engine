/**
 * The host side of the foot-contact measurement (render/host/foot-contact.ts) with a stand-in session: a FeetSource that
 * draws the node-harness rig instead of the browser page. It covers the fresh-frame choice, the legacy windows read
 * from the published contact, the reload before the fresh samples, and the sub-frame bisection served through the
 * session (the measurement asks synchronously; the host fetches and runs it again).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { outDir } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { buildPayload, renderShotFrames, type RuntimeSession } from '../src/engines/render/host/index.js';
import { prepareFrames, type FrameSetSpec } from '../src/lib/media/frames.js';
import { framePng } from './frame-helpers.js';
import { Logger } from '../src/core/logger.js';
import { measureFootContact, type ContactReport, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import { floorSampler } from '../src/engines/character/locomotion-shot.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/index.js';
import { freshFrames, measureShotFeet, scheduleFromSamples, type FeetSource } from '../src/engines/render/host/foot-contact.js';
import type { RuntimeShot } from '../src/engines/render/runtime/context.js';
import { buildShot, type HarnessOpts } from './helpers/character-harness.js';
import { SCENARIOS } from './helpers/locomotion-scenarios.js';
import { footSamplesOf } from './helpers/runtime-foot-samples.js';

const walk = SCENARIOS.find((s) => s.name === 'straight-1.0')!;
const FPS = 30;

/** A session stand-in over the harness: `load` builds a fresh rig, `feet` evaluates (fractional) frames on it. */
function harnessSession(o: HarnessOpts & { until: number }) {
  const opts: HarnessOpts = { ...o, fps: FPS, horizon: o.until + 0.5 };
  let shot = buildShot(walk.chars, opts);
  const loco = (shot.ctx.payload as { locomotion: RuntimeShot['locomotion'] }).locomotion;
  const fixed = { ...opts, ...(loco.mode === 'plan' ? { plans: loco.plans } : {}) };
  const geometry = Object.fromEntries(Object.entries(loco.plans).map(([cast, p]) => [cast, p.drawers.procedural.foot]));
  const stats = { loads: 0, calls: 0, requested: [] as number[] };
  const src: FeetSource = {
    load: async () => {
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
  const payload = { ...shot.ctx.payload, shot: { environment: { template: 'lab-interior' } } } as unknown as RuntimeShot;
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
      floor: (x, z) => floor(x, z).y ?? 0,
      fps: FPS,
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
    load: (p) => h.src.load(p),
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

  it('plan 2.0.0: every frame, a reload, the fresh frames in reverse; the owner limits hold', async () => {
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
});

describe('renderShotFrames records the foot contact of a character shot (stand-in session)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-foot-contact-'));
  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('measures after the last frame, writes the full report and returns its summary', async () => {
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'output'));
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', 'testbed-cinematic-reference', 'project.json'), 'utf8')));
    const shot = spec.shots.find((s) => s.id === 'S01')!;
    const timing = buildTimeline(spec).shots.find((s) => s.id === 'S01')!;
    const draft = QUALITY.draft;
    const payload = buildPayload(spec, shot, draft);
    expect(payload.locomotion.mode).toBe('plan');
    // the page stand-in: the characters of the payload drawn by the node harness from the payload's own plans
    const chars = shot.characters.map((p) => ({ character: payload.cast[p.cast], placement: p }) as Parameters<typeof buildShot>[0][number]);
    const build = () => buildShot(chars, { envId: shot.environment.template, fps: payload.fps, plans: payload.locomotion.plans });
    let page = build();
    const stats = { loads: 0, rendered: 0 };
    const session = {
      load: async () => {
        stats.loads++;
        page = build();
        return { ok: true, controls: [], unknownTracks: [], drawCalls: 1, triangles: 2, lights: 1, errors: [] };
      },
      renderPng: async (f: number) => {
        stats.rendered++;
        return framePng(draft.width, draft.height, f);
      },
      inspect: async () => [],
      feet: async (frames: number[]) => {
        const out: Record<string, FootContactSample[]> = {};
        for (const f of frames) {
          page.step(f / payload.fps);
          for (const x of footSamplesOf(page.rigs, f, f / payload.fps)) (out[x.cast] ??= []).push(x);
        }
        return out;
      },
    } as unknown as RuntimeSession;
    const dir = path.join(tmp, 'frames');
    const set: FrameSetSpec = {
      key: 'k',
      backend: 'threejs',
      shot: 'S01',
      quality: 'draft',
      width: draft.width,
      height: draft.height,
      fps: payload.fps,
      total: timing.renderFrames,
      channels: 'rgba',
      runId: 'run-a',
    };
    prepareFrames(dir, set);
    const all = Array.from({ length: timing.renderFrames }, (_, f) => f);
    const r = await renderShotFrames({ session, spec, shot, timing, quality: draft, dir, set, todo: all, log: new Logger('test', { quiet: true }) });
    expect(stats.rendered).toBe(timing.renderFrames);
    // one load to render, one fresh reload for the measurement
    expect(stats.loads).toBe(2);
    expect(r.footContact).toMatchObject({ backend: 'threejs', locomotion: '2.0.0', pass: true, discontinuities: 0, unexplainedLockLoss: 0, freshMismatchMm: 0, report: 'qc/foot-contact/S01.json' });
    const file = path.join(outDir(spec.id).qc, 'foot-contact', 'S01.json');
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { shot: string; locomotion: string; samples: number; report: { pass: boolean } };
    expect(kept).toMatchObject({ shot: 'S01', locomotion: '2.0.0', samples: timing.renderFrames * shot.characters.length, report: { pass: true } });
  }, 120_000);
});
