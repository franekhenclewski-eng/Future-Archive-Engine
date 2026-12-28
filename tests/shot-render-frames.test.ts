/**
 * Kept Three.js frames through a shot render (ADR-037): `renderOneShot` of src/pipeline/shot-render.ts with the
 * Three.js backend, and `renderShotFrames` of src/engines/render/host/render-shot.ts, which that backend calls
 * (src/pipeline/render-backends/threejs.ts). Covered: an aborted shot resumes from its recorded frames and encodes to
 * the same intermediate as an uninterrupted render, a streamed shot (`--frames none`) encodes with the arguments of the
 * encode from kept frames and gives the same intermediate, the overlap canary (both branches), the determinism canary of a
 * selected-frame re-render, failed-frame records, the retention refusal of `--frames a-b`, the resume-capability gate,
 * stale frames, and how the Cycles render reads Blender's progress lines.
 *
 * A stand-in session draws the frames (tests/frame-helpers.ts), so everything but the last case runs without a browser
 * (ffmpeg is needed for the encodes). The last case drives a real RuntimeSession and needs Chromium: skipped without it
 * (static-and-unit has none); CI's integration-render job runs it with Chromium and fails on a skip.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { outDir } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { renderShotFrames, type RuntimeSession } from '../src/engines/render/host/index.js';
import { blenderLine } from '../src/engines/cycles/render-shot.js';
import { deterministicIntermediateArgs } from '../src/lib/media/encode-frames.js';
import { ffmpegPipe } from '../src/lib/media/ffmpeg.js';
import { FRAME_RESUME_CAPABLE, FrameFailedError, frameName, prepareFrames, readManifest, type FrameSetSpec } from '../src/lib/media/frames.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { unfinishedDifference } from '../src/pipeline/render-backends/open-nondeterminism.js';
import { loadState } from '../src/pipeline/state.js';
import { openJournal } from '../src/pipeline/journal.js';
import { renderOneShot, serialSlot, threeFramesDir, type FramePolicy } from '../src/pipeline/shot-render.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import type { ShotBackend } from '../src/pipeline/backends.js';
import { fakeSession, framePng, HAS_CHROMIUM, withHeapPattern, withText } from './frame-helpers.js';
import { withOwnSession } from './runtime-test-session.js';

// renderShot's streamed encode: the arguments it starts ffmpeg with (the real ffmpegPipe runs)
vi.mock('../src/lib/media/ffmpeg.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/lib/media/ffmpeg.js')>();
  return { ...o, ffmpegPipe: vi.fn(o.ffmpegPipe) };
});

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const ID = 'testbed-cinematic-reference';
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', ID, 'project.json'), 'utf8')));
const timeline = buildTimeline(spec);
const SHOT = 'S03';
const shot = spec.shots.find((s) => s.id === SHOT)!;
const timing = timeline.shots.find((s) => s.id === SHOT)!;
const TOTAL = timing.renderFrames;
const draft = QUALITY.draft;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-shot-frames-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const fileSha = (f: string) => sha(fs.readFileSync(f));
// the capability table pinned per case (FRAME_RESUME_CAPABLE changes as tiers pass the seek gate)
const capableDraft: FramePolicy['capable'] = { threejs: { ...FRAME_RESUME_CAPABLE.threejs, draft: true }, cycles: FRAME_RESUME_CAPABLE.cycles };
const noSeekDraft: FramePolicy['capable'] = { threejs: { ...FRAME_RESUME_CAPABLE.threejs, draft: false }, cycles: FRAME_RESUME_CAPABLE.cycles };

let n = 0;
const runId = () => `2026-12-17T10-00-00-${String(++n).padStart(3, '0')}Z`;
const quietLog = () => new Logger('test', { quiet: true });

/** the next `encodes.fail` encodes fail as ffmpeg does on a full disk (the real encode otherwise) */
const encodes = vi.hoisted(() => ({ fail: 0 }));
vi.mock('../src/lib/media/encode-frames.js', async (original) => {
  const real = await original<typeof import('../src/lib/media/encode-frames.js')>();
  return {
    ...real,
    encodeShotFromFrames: async (...a: Parameters<typeof real.encodeShotFromFrames>) => {
      if (encodes.fail > 0) {
        encodes.fail--;
        throw new Error('ffmpeg exited with code 1');
      }
      return real.encodeShotFromFrames(...a);
    },
  };
});

const events = (id: string, run: string) => {
  const f = path.join(outDir(id).runs, run, 'events.jsonl');
  return fs.existsSync(f)
    ? fs
        .readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];
};

/** A run context for one shot of the testbed, writing under its own FAE_OUTPUT_DIR. */
function context(opts: Partial<RunOptions>, signal?: AbortSignal) {
  const id = runId();
  const ctx = {
    projectId: ID,
    runId: id,
    spec,
    timeline,
    quality: draft,
    opts: { quality: 'draft', workers: 1, force: false, approveScript: false, narration: 'auto', ...opts } as RunOptions,
    dirs: outDir(ID),
    log: quietLog(),
    entry: { engine: { git: 'test', dirty: false } },
    state: { project: ID, shots: {}, stages: {} },
    journal: openJournal(ID, id),
    runtimeHash: 'test-runtime',
    signal,
  } as unknown as RunContext;
  return ctx;
}
const threejs = { backend: 'threejs' } as unknown as ShotBackend;
const aux = (log: Logger, frames: Partial<FramePolicy> = {}, key = 'shot-key-1') => ({ key, log, blender: serialSlot(), errorsBefore: 0, frames });

describe.skipIf(!HAS_FFMPEG)('shot render with kept frames (stand-in session)', () => {
  beforeAll(() => {
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out'));
  });
  afterAll(() => vi.unstubAllEnvs());
  afterEach(() => fs.rmSync(path.join(tmp, 'out'), { recursive: true, force: true }));

  it('an aborted shot resumes from its recorded frames and encodes the same intermediate as an uninterrupted render', async () => {
    const N = 12;
    // uninterrupted: kept frames, released after verification
    const whole = fakeSession(draft.width, draft.height);
    const ref = await renderOneShot(context({ frames: 'png' }), SHOT, whole.session, threejs, () => undefined, aux(quietLog()));
    expect(ref.frameSet).toMatchObject({ mode: 'png', count: TOTAL, reused: 0, rendered: TOTAL });
    expect(ref.frameSet!.encoder?.version).toMatch(/^ffmpeg version/);
    const refSha = ref.sha256;
    // the deterministic streamed encode of the same frames (renderShot's pipe, deterministicIntermediateArgs) is the same file
    const streamed = path.join(tmp, 'streamed.mp4');
    const enc = ffmpegPipe([
      '-f',
      'image2pipe',
      '-framerate',
      String(spec.format.fps),
      '-c:v',
      'png',
      '-i',
      '-',
      ...(await deterministicIntermediateArgs()),
      '-r',
      String(spec.format.fps),
      '-an',
      streamed,
    ]);
    for (let f = 0; f < TOTAL; f++) await enc.write(framePng(draft.width, draft.height, f)); // rejects with ffmpeg's error once it has exited
    enc.stdin.end();
    await enc.done;
    expect(fileSha(streamed)).toBe(refSha);
    fs.rmSync(path.join(tmp, 'out'), { recursive: true, force: true });

    // aborted after N frames: the N records reach the disk, no failure is recorded
    const abort = new AbortController();
    const first = fakeSession(draft.width, draft.height);
    const ctxA = context({ frames: 'png' }, abort.signal);
    const err = await renderOneShot(ctxA, SHOT, first.session, threejs, (f) => f === N - 1 && abort.abort(), aux(quietLog(), { capable: capableDraft })).catch((e: unknown) => e);
    expect((err as Error).name).toBe('AbortError');
    const dir = threeFramesDir(outDir(ID).frames, 'draft', SHOT);
    const m = readManifest(dir)!;
    expect(Object.keys(m.frames).sort()).toEqual(Array.from({ length: N }, (_, f) => frameName(f)));
    expect(m.failed).toEqual({});
    expect(fs.existsSync(path.join(outDir(ID).shots, 'draft', `${SHOT}.mp4`))).toBe(false);

    // a frame file no record names (a writer killed before its record reached the disk): the resume deletes it
    fs.writeFileSync(path.join(dir, frameName(N)), framePng(draft.width, draft.height, N));

    // resumed by another run on a resume-capable tier: the canary re-renders frame N−1, then N … TOTAL−1
    const second = fakeSession(draft.width, draft.height);
    const ctxB = context({ frames: 'png' });
    const st = await renderOneShot(ctxB, SHOT, second.session, threejs, () => undefined, aux(quietLog(), { capable: capableDraft }));
    expect(second.stats.rendered).toEqual([N - 1, ...Array.from({ length: TOTAL - N }, (_, i) => N + i)]);
    // X19 O3: the frames it deleted are in the state, for the render report
    expect(st.frameSet).toMatchObject({ reused: N, rendered: TOTAL - N, discarded: 1 });
    expect(st.sha256).toBe(refSha);
    expect(events(ID, ctxB.runId)).toEqual([]);
    // released after verification: the manifest keeps the release, the runs that wrote the frames, no frame files
    const released = readManifest(dir)!;
    expect(released.released?.reason).toBe('until-shot-verified');
    expect(released.runs).toEqual([ctxA.runId, ctxB.runId]);
    expect(fs.readdirSync(dir)).toEqual(['frames.json']);
  }, 120_000);

  it('a tier that is not resume-capable renders a partial set again from frame 0, and says so', async () => {
    const abort = new AbortController();
    const first = fakeSession(draft.width, draft.height);
    await renderOneShot(context({ frames: 'png' }, abort.signal), SHOT, first.session, threejs, (f) => f === 5 && abort.abort(), aux(quietLog(), { capable: noSeekDraft })).catch(() => undefined);
    const log = quietLog();
    const info = vi.spyOn(log, 'info');
    const second = fakeSession(draft.width, draft.height);
    const kept = fs.readdirSync(threeFramesDir(outDir(ID).frames, 'draft', SHOT)).filter((f) => /^f\d+\.png$/.test(f)).length;
    expect(kept).toBeGreaterThan(0);
    const st = await renderOneShot(context({ frames: 'png' }), SHOT, second.session, threejs, () => undefined, aux(log, { capable: noSeekDraft }));
    expect(second.stats.rendered).toEqual(Array.from({ length: TOTAL }, (_, f) => f));
    expect(st.frameSet).toMatchObject({ reused: 0, rendered: TOTAL, discarded: kept });
    expect(info.mock.calls.some(([msg]) => /Three\.js draft is not resume-capable yet .*rendering S03 again from frame 0/.test(msg))).toBe(true);
  }, 120_000);

  it('a tier that cannot seek still fails a frame for good after FRAME_ATTEMPTS failures, naming it', async () => {
    // frame 3 fails every time, after frames 0–2 were recorded: each attempt renders again from frame 0
    const failing = () =>
      fakeSession(draft.width, draft.height, (f) => {
        if (f === 3) throw new Error('Target page, context or browser has been closed');
        return framePng(draft.width, draft.height, f);
      });
    const attempt = () => renderOneShot(context({ frames: 'png' }), SHOT, failing().session, threejs, () => undefined, aux(quietLog(), { capable: noSeekDraft })).catch((e: unknown) => e);
    for (const n of [1, 2]) {
      const e = await attempt();
      expect(e).not.toBeInstanceOf(PermanentError);
      expect(readManifest(threeFramesDir(outDir(ID).frames, 'draft', SHOT))!.failed[frameName(3)].attempts).toBe(n);
    }
    const third = await attempt();
    expect(third).toBeInstanceOf(PermanentError);
    expect((third as Error).message).toBe('frame S03/f0003 failed 3 times (last: Target page, context or browser has been closed)');
  }, 120_000);

  it('--frames none streams as before: no frame folder, no frame record', async () => {
    const s = fakeSession(draft.width, draft.height);
    const ctx = context({ frames: 'none' });
    const st = await renderOneShot(ctx, SHOT, s.session, threejs, () => undefined, aux(quietLog()));
    expect(st.frameSet).toBeUndefined();
    expect(fs.existsSync(outDir(ID).frames)).toBe(false);
    expect(st.frames).toBe(TOTAL);
    // the run state stays a version-1 state: no kept-frame record in it
    expect(ctx.state.schema).toBeUndefined();
  }, 120_000);

  // WP11 item 2 (ADR-037, activation, second attempt): config/render.json keeps the frames of every tier, so a render
  // without --frames takes the path of --frames png, and its intermediate is the streamed one byte for byte.
  it('without --frames the tier keeps its frames (config/render.json frames.persist) and gives the intermediate of --frames none', async () => {
    expect(loadRenderConfig().frames.persist.draft).toBe('png');
    const ctx = context({});
    const configured = await renderOneShot(ctx, SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog()));
    expect(configured.frameSet?.mode).toBe('png');
    expect(configured.frameSet?.count).toBe(TOTAL);
    // the frames were released once the shot verified (retain: until-shot-verified); the manifest keeps the release
    const dir = threeFramesDir(outDir(ID).frames, 'draft', SHOT);
    expect(readManifest(dir)?.released?.frames).toBe(TOTAL);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.png'))).toEqual([]);
    const streamed = await renderOneShot(context({ frames: 'none' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog()));
    expect(streamed.frameSet).toBeUndefined();
    expect(configured.sha256).toBe(streamed.sha256);
  }, 120_000);

  // WP11 item 2 (ADR-037, activation of frames.persist): renderShot streamed with INTERMEDIATE_ARGS as they are, while the
  // encode from kept frames passed them through deterministicX264, so on an AVX-512 CPU the same frames gave two
  // intermediates (x264's AVX-512 macroblock tree reads memory it never wrote: the streamed bytes depended on the heap).
  // Both paths now take deterministicIntermediateArgs. The command check fails on the old code on every CPU; the byte
  // check, with the streamed encoder's memory filled with another byte (MALLOC_PERTURB_), on an AVX-512 CPU.
  it('--frames none streams with the arguments of the encode from kept frames: the same frames, the same intermediate', async () => {
    const kept = await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog()));
    expect(kept.frameSet?.mode).toBe('png');
    const pipe = vi.mocked(ffmpegPipe);
    pipe.mockClear();
    const streamed = await withHeapPattern(170, () => renderOneShot(context({ frames: 'none' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog())));
    expect(streamed.frameSet).toBeUndefined();
    const fps = String(spec.format.fps);
    const x264 = await deterministicIntermediateArgs();
    expect(x264).toContain('-x264-params');
    const commands = pipe.mock.calls.map(([args]) => args).filter((args) => args.includes('image2pipe'));
    expect(commands.map((args) => args.slice(0, -1))).toEqual([['-f', 'image2pipe', '-framerate', fps, '-c:v', 'png', '-i', '-', ...x264, '-r', fps, '-an']]);
    expect(streamed.sha256).toBe(kept.sha256);
  }, 120_000);

  it('discards kept frames of another configuration and logs which recorded input changed', async () => {
    const keep = { retain: 'always' as const };
    const first = context({ frames: 'png' });
    await renderOneShot(first, SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep, 'shot-key-1'));
    // a state that carries a kept-frame record says so (PipelineState.schema)
    expect(first.state.schema).toBe(2);
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    const again = fakeSession(draft.width, draft.height);
    const st = await renderOneShot(context({ frames: 'png' }), SHOT, again.session, threejs, () => undefined, aux(log, keep, 'shot-key-2'));
    // a key change the plan cannot check (here the shot key) is counted as discarded frames (X19 O3)
    expect(st.frameSet).toMatchObject({ reused: 0, rendered: TOTAL, discarded: TOTAL });
    const call = warn.mock.calls.find(([msg]) => msg === 'frames discarded: the render configuration changed');
    expect(call?.[1]?.changes).toBe('shotKey shot-key-1 → shot-key-2');
    // the same configuration again: every frame is reused, only the encode runs
    const third = fakeSession(draft.width, draft.height);
    const st3 = await renderOneShot(context({ frames: 'png' }), SHOT, third.session, threejs, () => undefined, aux(quietLog(), keep, 'shot-key-2'));
    expect(third.stats.rendered).toEqual([]);
    expect(st3.frameSet).toMatchObject({ reused: TOTAL, rendered: 0 });
    expect(st3.sha256).toBe(st.sha256);
  }, 120_000);

  it('--frames a-b re-renders those frames, compares them with their records and encodes the shot again', async () => {
    const keep = { retain: 'always' as const, capable: capableDraft };
    const base = await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
    // the same pictures again: only the selected frames render, the others are reused
    const same = fakeSession(draft.width, draft.height);
    const ctx = context({ frameRange: { first: 4, last: 6 }, only: [SHOT] });
    const st = await renderOneShot(ctx, SHOT, same.session, threejs, () => undefined, aux(quietLog(), keep));
    expect(same.stats.rendered).toEqual([4, 5, 6]);
    expect(st.frameSet).toMatchObject({ reused: TOTAL - 3, rendered: 3 });
    expect(events(ID, ctx.runId)).toEqual([]);
    expect(st.sha256).toBe(base.sha256);
  }, 120_000);

  it('M4: a selected frame that draws differently makes the whole shot render again from a fresh load, never a splice', async () => {
    const keep = { retain: 'always' as const, capable: capableDraft };
    const base = await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
    // frame 5 now draws differently (a nondeterministic effect): the re-render says so and renders every frame again
    const changed = fakeSession(draft.width, draft.height, (f) => framePng(draft.width, draft.height, f === 5 ? 1000 : f));
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    const ctx = context({ frameRange: { first: 4, last: 6 }, only: [SHOT] });
    const st = await renderOneShot(ctx, SHOT, changed.session, threejs, () => undefined, aux(log, keep));
    const all = Array.from({ length: TOTAL }, (_, f) => f);
    expect(changed.stats.rendered).toEqual([4, 5, 6, ...all]);
    expect(changed.stats.loads).toBe(2);
    // H9: every kept frame of the shot was deleted on the way, and the state keeps which frames drew differently (QC)
    expect(st.frameSet).toMatchObject({ reused: 0, rendered: TOTAL, discarded: TOTAL, nondeterministic: [5] });
    const warned = warn.mock.calls.map(([msg]) => msg);
    expect(warned).toContain('nondeterministic frame S03/f0005');
    expect(warned).toContain('nondeterministic shot S03: rendering every frame again from a fresh load');
    expect(events(ID, ctx.runId)).toEqual([expect.objectContaining({ type: 'frames.nondeterministic', shot: SHOT, frames: [5], rerendered: true })]);
    expect(st.sha256).not.toBe(base.sha256);
  }, 120_000);

  it('a crash during that whole-shot render: the retry of the same run goes on with the whole shot instead of refusing its range (H6)', async () => {
    const keep = { retain: 'always' as const, capable: capableDraft };
    await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
    const picture = (f: number) => framePng(draft.width, draft.height, f === 5 ? 1000 : f);
    // frame 5 draws differently; the browser goes away at frame 9 of the whole-shot render
    let calls = 0;
    const crashing = fakeSession(draft.width, draft.height, (f) => {
      if (calls++ >= 3 && f === 9) throw new Error('Target page, context or browser has been closed');
      return picture(f);
    });
    const ctx = context({ frameRange: { first: 4, last: 6 }, only: [SHOT] });
    const e = await renderOneShot(ctx, SHOT, crashing.session, threejs, () => undefined, aux(quietLog(), keep)).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/browser has been closed/);
    expect(e).not.toBeInstanceOf(PermanentError);
    const dir = threeFramesDir(outDir(ID).frames, 'draft', SHOT);
    expect(readManifest(dir)!.failed[frameName(9)].attempts).toBe(1);
    // the event is there although the attempt did not finish: the frames it threw away are explained
    const event = expect.objectContaining({ type: 'frames.nondeterministic', shot: SHOT, frames: [5], rerendered: true });
    expect(events(ID, ctx.runId)).toEqual([event]);
    // the retry of the same run, on a new session and with the same options (the render stage gives each attempt a copy
    // of the context)
    const again = fakeSession(draft.width, draft.height, picture);
    const st = await renderOneShot({ ...ctx }, SHOT, again.session, threejs, () => undefined, aux(quietLog(), keep));
    expect(again.stats.rendered).toEqual([8, ...Array.from({ length: TOTAL - 9 }, (_, i) => 9 + i)]);
    expect(st.frameSet).toMatchObject({ reused: 9, rendered: TOTAL - 9, nondeterministic: [5] });
    expect(events(ID, ctx.runId)).toEqual([event]);
    // the shot is whole again: the next selected frames are spliced as before
    const next = fakeSession(draft.width, draft.height, picture);
    const st2 = await renderOneShot({ ...ctx }, SHOT, next.session, threejs, () => undefined, aux(quietLog(), keep));
    expect(next.stats.rendered).toEqual([4, 5, 6]);
    expect(st2.frameSet!.nondeterministic).toBeUndefined();
    expect(st2.sha256).toBe(st.sha256);
  }, 120_000);

  it('the encode fails after that whole-shot render: the retry still records which frame drew differently', async () => {
    const keep = { retain: 'always' as const, capable: capableDraft };
    await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
    const picture = (f: number) => framePng(draft.width, draft.height, f === 5 ? 1000 : f);
    const ctx = context({ frameRange: { first: 4, last: 6 }, only: [SHOT] });
    encodes.fail = 1;
    const e = await renderOneShot(ctx, SHOT, fakeSession(draft.width, draft.height, picture).session, threejs, () => undefined, aux(quietLog(), keep)).catch((x: unknown) => x);
    expect((e as Error).message).toBe('ffmpeg exited with code 1');
    const event = expect.objectContaining({ type: 'frames.nondeterministic', shot: SHOT, frames: [5], rerendered: true });
    expect(events(ID, ctx.runId)).toEqual([event]);
    // the retry of the same run: every frame of the whole-shot render is kept, so it draws none and only encodes
    const again = fakeSession(draft.width, draft.height, picture);
    const st = await renderOneShot({ ...ctx }, SHOT, again.session, threejs, () => undefined, aux(quietLog(), keep));
    expect(again.stats.rendered).toEqual([]);
    expect(st.frameSet).toMatchObject({ reused: TOTAL, rendered: 0, nondeterministic: [5] });
    expect(events(ID, ctx.runId)).toEqual([event]);
    // and only once: the next range render of the run is spliced into the finished shot again
    const next = fakeSession(draft.width, draft.height, picture);
    const st2 = await renderOneShot({ ...ctx }, SHOT, next.session, threejs, () => undefined, aux(quietLog(), keep));
    expect(next.stats.rendered).toEqual([4, 5, 6]);
    expect(st2.frameSet!.nondeterministic).toBeUndefined();
  }, 120_000);

  it.each(['png', 'none'] as const)(
    'the run ends there, unfinished: the next run (--frames %s) reads from the state that the frame drew differently, and finishes the shot with it',
    async (frames) => {
      const keep = { retain: 'always' as const, capable: capableDraft };
      await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
      const picture = (f: number) => framePng(draft.width, draft.height, f === 5 ? 1000 : f);
      encodes.fail = 1;
      const failed = context({ frameRange: { first: 4, last: 6 }, only: [SHOT] });
      await expect(renderOneShot(failed, SHOT, fakeSession(draft.width, draft.height, picture).session, threejs, () => undefined, aux(quietLog(), keep))).rejects.toThrow(/ffmpeg exited/);
      // another process: it has what the state file has
      const state = loadState(ID);
      expect(unfinishedDifference(state, 'draft', SHOT, 'shot-key-1')).toEqual([5]);
      // it says nothing about the shot with another key (the spec changed) or of another quality
      expect(unfinishedDifference(state, 'draft', SHOT, 'shot-key-2')).toBeUndefined();
      expect(unfinishedDifference(state, 'preview', SHOT, 'shot-key-1')).toBeUndefined();
      const next = fakeSession(draft.width, draft.height, picture);
      const st = await renderOneShot({ ...context({ frames }), state }, SHOT, next.session, threejs, () => undefined, aux(quietLog(), keep));
      expect(next.stats.rendered).toEqual([]);
      expect(st.frameSet).toMatchObject({ reused: TOTAL, rendered: 0, nondeterministic: [5] });
      // the shot is finished: its record names the frame, and nothing is open any more
      expect(unfinishedDifference(state, 'draft', SHOT, 'shot-key-1')).toBeUndefined();
    },
    120_000,
  );

  it('a re-rendered frame that differs from its record by metadata only is not nondeterministic', async () => {
    const keep = { retain: 'always' as const, capable: capableDraft };
    await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), keep));
    // the same pictures, saved with a text chunk that differs per call (as Blender stamps the render date into its PNGs)
    const stamped = fakeSession(draft.width, draft.height, (f, call) => withText(framePng(draft.width, draft.height, f), 'Date', `call ${call}`));
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    const ctx = context({ frameRange: { first: 4, last: 5 }, only: [SHOT] });
    const st = await renderOneShot(ctx, SHOT, stamped.session, threejs, () => undefined, aux(log, keep));
    expect(stamped.stats.rendered).toEqual([4, 5]);
    expect(st.frameSet).toMatchObject({ reused: TOTAL - 2, rendered: 2 });
    expect(warn.mock.calls.map(([msg]) => msg).filter((msg) => /nondeterministic/.test(msg))).toEqual([]);
    expect(events(ID, ctx.runId)).toEqual([]);
  }, 120_000);

  it('refuses --frames a-b when retention deleted the frames, on stale frames, and on a tier that cannot seek', async () => {
    // a kept render whose frames were released after verification (retain: until-shot-verified, the default)
    await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), { capable: capableDraft }));
    const range = { frameRange: { first: 4, last: 6 }, only: [SHOT] };
    const released = await renderOneShot(context(range), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), { capable: capableDraft })).catch(
      (e: unknown) => e,
    );
    expect(released).toBeInstanceOf(PermanentError);
    expect((released as Error).message).toBe('frames of S03 were deleted after verification (retain: until-shot-verified); re-render the shot');
    // kept frames of another key
    fs.rmSync(path.join(tmp, 'out'), { recursive: true, force: true });
    await renderOneShot(context({ frames: 'png' }), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), { retain: 'always' }, 'old-key'));
    const stale = await renderOneShot(context(range), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), { capable: capableDraft }, 'new-key')).catch(
      (e: unknown) => e,
    );
    expect((stale as Error).message).toMatch(/^the kept frames of S03 are stale \(shotKey old-key → new-key\); render it whole$/);
    // current frames on a tier whose seek gate has not passed
    const noSeek = await renderOneShot(context(range), SHOT, fakeSession(draft.width, draft.height).session, threejs, () => undefined, aux(quietLog(), { capable: noSeekDraft }, 'old-key')).catch(
      (e: unknown) => e,
    );
    expect(noSeek).toBeInstanceOf(PermanentError);
    expect((noSeek as Error).message).toMatch(/needs a seek-deterministic tier: Three\.js draft is not resume-capable yet/);
    // a range outside the shot
    const outside = await renderOneShot(
      context({ frameRange: { first: TOTAL - 1, last: TOTAL + 3 }, only: [SHOT] }),
      SHOT,
      fakeSession(draft.width, draft.height).session,
      threejs,
      () => undefined,
      aux(quietLog(), { capable: capableDraft }, 'old-key'),
    ).catch((e: unknown) => e);
    expect((outside as Error).message).toMatch(/is outside S03/);
  }, 120_000);
});

describe('renderShotFrames: the overlap canary, failed frames and aborts (stand-in session)', () => {
  const dirOf = (name: string) => path.join(tmp, 'canary', name);
  const setOf = (o: Partial<FrameSetSpec> = {}): FrameSetSpec => ({
    key: 'k',
    backend: 'threejs',
    shot: SHOT,
    quality: 'draft',
    width: draft.width,
    height: draft.height,
    fps: 30,
    total: TOTAL,
    channels: 'rgba',
    runId: 'run-a',
    ...o,
  });
  const render = (session: RuntimeSession, dir: string, set: FrameSetSpec, todo: number[], o: Partial<Parameters<typeof renderShotFrames>[0]> = {}) =>
    renderShotFrames({ session, spec, shot, timing, quality: draft, dir, set, todo, log: quietLog(), ...o });
  const all = Array.from({ length: TOTAL }, (_, f) => f);

  /** Frames 0…9 rendered and recorded, then an abort. */
  async function interrupted(dir: string) {
    const abort = new AbortController();
    prepareFrames(dir, setOf());
    const s = fakeSession(draft.width, draft.height);
    const e = await render(s.session, dir, setOf(), all, { signal: abort.signal, onFrame: (f) => f === 9 && abort.abort() }).catch((x: unknown) => x);
    expect((e as Error).name).toBe('AbortError');
    expect(readManifest(dir)!.failed).toEqual({});
    return prepareFrames(dir, setOf({ runId: 'run-b' }));
  }

  it('match: the last recorded frame renders the same in the fresh session, so the shot continues from frame 10', async () => {
    const dir = dirOf('match');
    const prep = await interrupted(dir);
    expect(prep.reused).toHaveLength(10);
    const s = fakeSession(draft.width, draft.height);
    const r = await render(s.session, dir, setOf({ runId: 'run-b' }), prep.missing, { resume: true });
    expect(r.canary).toMatchObject({ frame: 9, match: true });
    expect(s.stats.rendered).toEqual([9, ...prep.missing]);
    expect(s.stats.loads).toBe(1);
    expect(r.reused).toBe(10);
    expect(r.rendered).toEqual(prep.missing);
  });

  it('mismatch (an injected render function): every kept frame is discarded and the shot renders again from frame 0', async () => {
    const dir = dirOf('mismatch');
    const prep = await interrupted(dir);
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    const s = fakeSession(draft.width, draft.height);
    let calls = 0;
    // the first render of this session (the canary, frame 9) differs from the frame recorded by the earlier session
    const renderFrame = async (f: number) => (calls++ === 0 ? framePng(draft.width, draft.height, f + 500) : framePng(draft.width, draft.height, f));
    const r = await render(s.session, dir, setOf({ runId: 'run-b' }), prep.missing, { resume: true, renderFrame, log });
    expect(r.canary).toMatchObject({ frame: 9, match: false });
    expect(warn.mock.calls.map(([msg]) => msg)).toContain('seek-nondeterministic S03 f0009');
    expect(r.rendered).toEqual(all);
    expect(r.reused).toBe(0);
    // a fresh load before frame 0, as an uninterrupted render
    expect(s.stats.loads).toBe(2);
    expect(readManifest(dir)!.runs).toEqual(['run-b']);
  });

  it('a frame that fails is recorded; its third failure fails the job naming the frame', async () => {
    const dir = dirOf('failed');
    prepareFrames(dir, setOf());
    const s = fakeSession(draft.width, draft.height);
    const renderFrame = async (f: number) => {
      if (f === 2) throw new Error('Target page, context or browser has been closed');
      return framePng(draft.width, draft.height, f);
    };
    for (const attempt of [1, 2]) {
      const e = await render(s.session, dir, setOf(), all, { renderFrame }).catch((x: unknown) => x);
      expect((e as Error).message).toMatch(/browser has been closed/);
      expect(readManifest(dir)!.failed[frameName(2)].attempts).toBe(attempt);
      // the frames before it are kept
      expect(Object.keys(readManifest(dir)!.frames)).toEqual([frameName(0), frameName(1)]);
    }
    const third = await render(s.session, dir, setOf(), [2, 3], { renderFrame }).catch((x: unknown) => x);
    expect(third).toBeInstanceOf(FrameFailedError);
    expect((third as Error).message).toBe('frame S03/f0002 failed 3 times (last: Target page, context or browser has been closed)');
  });

  it('refuses a set whose frame count is not the shot’s', async () => {
    const dir = dirOf('count');
    prepareFrames(dir, setOf({ total: TOTAL + 1 }));
    await expect(render(fakeSession(draft.width, draft.height).session, dir, setOf({ total: TOTAL + 1 }), [0])).rejects.toThrow(/has \d+ frames, the shot \d+/);
  });
});

// The Cycles render reads Blender's output line by line: a frame is recorded when Blender reports it, and a failure is
// charged to the frame in flight only once the scene build has ended (render_contract.py prints `FAE_BUILD <s>s …`).
describe('Cycles: the lines of render_contract.py', () => {
  it('a finished frame, with its render time', () => {
    expect(blenderLine('FAE_FRAME 12 3.41s')).toEqual({ kind: 'frame', frame: 12, ms: 3410 });
    expect(blenderLine('FAE_FRAME 0')).toEqual({ kind: 'frame', frame: 0 });
  });

  it('the end of the scene build, but not the build cache lines printed during it', () => {
    expect(blenderLine('FAE_BUILD 8.2s device=CPU 540x960')).toEqual({ kind: 'built' });
    expect(blenderLine('FAE_BUILD_CACHE hit 0123abcd.blend')).toBeNull();
    expect(blenderLine('FAE_BUILD_CACHE unreadable 0123abcd.blend: truncated')).toBeNull();
  });

  it('warnings and errors, and nothing else', () => {
    expect(blenderLine('FAE_WARN set export left out: cable')).toEqual({ kind: 'warn' });
    expect(blenderLine('Traceback (most recent call last):')).toEqual({ kind: 'warn' });
    expect(blenderLine('Fra:1 Mem:120M | Rendering 4 / 16 samples')).toBeNull();
  });
});

// The real runtime: an abort and a resume in a new browser session give the frames and the intermediate of an
// uninterrupted render (S03 of the cinematic reference at draft; the overlap canary must match). The test renders the
// shot about twice over in three browser sessions: 204 s in the integration-render job of run 50636249832 (pull request
// 18 at 1e26298), and more than 300 s in run 50664056366 (at d273efd), where every Chromium file that ran took 1.5 to
// 2.6 times as long as in run 50636249832. Its limit is that of the seek test (tests/frame-seek-determinism.test.ts);
// each phase is logged with its time, and each session is the phase's own and closes when vitest aborts the test
// (tests/runtime-test-session.ts), so a timeout shows where the time went and leaves no render running.
const RESUME_TIMEOUT = 900_000;

describe.skipIf(!HAS_FFMPEG || !HAS_CHROMIUM)('shot render with kept frames (Chromium)', () => {
  beforeAll(() => {
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'chromium'));
  });
  afterAll(() => vi.unstubAllEnvs());

  it(
    'abort at frame N, resume in a new session: same frames, same intermediate as an uninterrupted render',
    async ({ signal }) => {
      const { RuntimeSession, ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
      const t0 = performance.now();
      const phase = (what: string) => console.log(`shot-render-frames chromium: ${what} at ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      await ensureRuntimeBuilt();
      const N = 14;
      const open = () => RuntimeSession.open(draft);
      const keep = { retain: 'always' as const, capable: capableDraft };
      const dir = threeFramesDir(outDir(ID).frames, 'draft', SHOT);
      const frameShas = () => Object.fromEntries(Object.entries(readManifest(dir)!.frames).map(([k, r]) => [k, r.sha256]));

      const whole = await withOwnSession(signal, open, (s0) => renderOneShot(context({ frames: 'png' }), SHOT, s0, threejs, () => undefined, aux(quietLog(), keep)));
      phase(`uninterrupted render of ${SHOT} (${TOTAL} frames) done`);
      const wholeFrames = frameShas();
      fs.rmSync(path.join(tmp, 'chromium'), { recursive: true, force: true });

      const abort = new AbortController();
      const e = await withOwnSession(signal, open, (s1) =>
        renderOneShot(context({ frames: 'png' }, abort.signal), SHOT, s1, threejs, (f) => f === N - 1 && abort.abort(), aux(quietLog(), keep)).catch((x: unknown) => x),
      );
      expect((e as Error).name).toBe('AbortError');
      phase(`render aborted after frame ${N - 1}`);
      expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(N);
      const ctx = context({ frames: 'png' });
      const resumed = await withOwnSession(signal, open, (s2) => renderOneShot(ctx, SHOT, s2, threejs, () => undefined, aux(quietLog(), keep)));
      phase(`resumed render done (${resumed.frameSet?.rendered} rendered, ${resumed.frameSet?.reused} reused)`);
      expect(resumed.frameSet).toMatchObject({ reused: N, rendered: TOTAL - N });
      expect(events(ID, ctx.runId).filter((e) => e.type === 'frames.seek-nondeterministic')).toEqual([]);
      expect(frameShas()).toEqual(wholeFrames);
      expect(resumed.sha256).toBe(whole.sha256);
      console.log(`shot-render-frames chromium: ${SHOT} draft, abort at ${N}, resumed: intermediate ${resumed.sha256?.slice(0, 16)} = uninterrupted ${whole.sha256?.slice(0, 16)}`);
    },
    RESUME_TIMEOUT,
  );
});
