/**
 * Scenario G (Part VI WP11 gate; ADR-037, docs/production/adr/ADR-037-frame-persistence.md): a draft run interrupted
 * in the middle of a shot resumes from its kept frames and makes the same film as a run that was never interrupted.
 *
 * On scratch copies of testbed-temporal-reference (S01–S03, 54 frames each: frame 37 of S02 is well inside the shot),
 * every run at draft with an explicit `--frames png` (so the test does not rest on config/render.json `frames.persist`),
 * `--narration flite` and one worker (the shots render in spec order, so S01 is done before S02 starts):
 *
 * - **reference:** an uninterrupted run; its film's framemd5 (every decoded video and audio frame) is the reference;
 * - **case 1, an in-process abort:** the run is aborted (its signal) once frame 37 of S02 is drawn, and ends
 *   `interrupted` with the 37 records of S02 on disk (the 37th written by the flush on the abort alone, see
 *   abortAfterFrame); `fae resume`'s plan (planResume: reconcile, then the latest run with its recorded options) runs
 *   it again: S01 is cached, S02 reuses the 37 frames after the overlap canary (frame 36 drawn again in the new
 *   browser) matched, and the film's framemd5 equals the reference;
 * - **case 2, SIGKILL:** `fae produce` in a child process of its own is killed with SIGKILL while S02 is in progress,
 *   once k ≥ 37 of its frame files are on disk, at a moment when the last of them have no record on disk yet (so the
 *   kill loses records; within 8 more frames it is killed anyway); the record still says `running` until the reconcile
 *   finds its process gone (`interrupted`); `fae resume` in another child process reuses at least k − 8 frames
 *   (FLUSH_EVERY_FRAMES: a SIGKILL loses the records since the last batched flush, and the resume deletes their
 *   unrecorded files and draws those frames again), the canary matches, and the film's framemd5 equals the reference;
 * - **negative:** a visual edit of S02 (its lens) after an interrupted `render --shot S02` discards the kept frames and
 *   logs the KeyDiff (shotKey and payloadHash), and the shot is drawn again from frame 0.
 *
 * Precondition: the draft seek gate (FRAME_RESUME_CAPABLE.threejs.draft, tests/frame-seek-determinism.test.ts); were it
 * off, the resumes would render S02 again from frame 0 and this test would fail on the reuse counts.
 *
 * Real runs: needs Chromium (Playwright) and an ffmpeg with the flite filter, and is SKIPPED without them, with the
 * guard of tests/pipeline-run.test.ts. 10 to 13 minutes on 4 vCPU beside other renders (tests/tiers.json "heavy"),
 * more than CI's integration-render job has room for, so it runs locally only (`CHROMIUM_CI_EXCLUDED` in
 * tests/ci-workflow.test.ts; docs/TESTING.md). Never on an ARCHIVE spec: each case has a copy of the testbed in its
 * own FAE_PROJECTS_DIR and FAE_OUTPUT_DIR under output/_scratch/scenario-g-<random>/ (git-ignored, deleted afterwards).
 *
 * The in-process runs get the test's `signal` (runPipeline drops their browsers when vitest aborts the test, as in
 * tests/pipeline-run.test.ts); a child process is killed when it fires. Each phase is logged with its time.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readLog } from '../src/core/logger.js';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { RuntimeSession } from '../src/engines/render/host/index.js';
import { FLUSH_EVERY_FRAMES, FRAME_RESUME_CAPABLE, flushManifest, frameIndex, frameName, inspectFrames, readManifest } from '../src/lib/media/frames.js';
import { planResume } from '../src/cli/commands/resume.js';
import type { RenderReport } from '../src/pipeline/journal.js';
import { loadRecord, type HistoryEntry } from '../src/pipeline/production.js';
import { runPipeline, type RunOptions } from '../src/pipeline/runner.js';
import { frameRunTag, threeFramesDir } from '../src/pipeline/shot-render.js';
import { loadState } from '../src/pipeline/state.js';
import { HAS_CHROMIUM } from './frame-helpers.js';

const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
const HAS_FLITE = filters.status === 0 && /\bflite\b/.test(filters.stdout);

const REPO = path.join(import.meta.dirname, '..');
const ID = 'testbed-temporal-reference';
/** the shot every case interrupts, and the shots before and after it */
const SHOT = 'S02';
const FIRST = 'S01';
const LAST = 'S03';
const TOTAL = 54;
/** case 1: the run is aborted once this many frames of S02 are drawn (frame 37: f0000…f0036 recorded) */
const ABORT_AFTER = 37;
/** case 2: the child is killed once this many frame files of S02 are on disk */
const KILL_AT = 37;
/** the run options of every film run here, as `fae produce <id> --quality draft --frames png --narration flite --workers 1` passes them */
const FILM_OPTIONS = { quality: 'draft', frames: 'png', narration: 'flite', workers: 1 } as const satisfies RunOptions;

// the scratch trees go under the checkout's output/_scratch (git-ignored), as the WP11 design sets for scenario G
fs.mkdirSync(path.join(paths.root, 'output', '_scratch'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(paths.root, 'output', '_scratch', 'scenario-g-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/**
 * A scratch tree of the case's own: the testbed's spec under <tmp>/<name>/projects (edited by `edit`), its output in
 * <tmp>/<name>/out, both set in the environment (also for the child processes, which inherit it).
 */
function scratch(name: string, edit?: (spec: { shots: Array<Record<string, unknown> & { id: string }> }) => void): string {
  const root = path.join(tmp, name);
  const projects = path.join(root, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(paths.testbeds, ID, 'project.json'), 'utf8'));
  edit?.(spec);
  fs.writeFileSync(path.join(projects, ID, 'project.json'), JSON.stringify(spec, null, 2));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  vi.stubEnv('FAE_OFFLINE', '1');
  expect(projectDir(ID).startsWith(root)).toBe(true);
  return root;
}

/** Edit S02 of a scratch spec in place: a visual field the shot key covers (its lens). */
function editLens(root: string, lens: number): void {
  const file = path.join(root, 'projects', ID, 'project.json');
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const shot = spec.shots.find((s: { id: string }) => s.id === SHOT);
  expect(shot.camera.lens).not.toBe(lens);
  shot.camera.lens = lens;
  fs.writeFileSync(file, JSON.stringify(spec, null, 2));
}

/** ffmpeg's framemd5 of every stream of a film: one line per decoded frame (video and audio), headers included. */
function framemd5(file: string): string {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0', '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`framemd5 of ${file} failed: ${r.stderr}`);
  return r.stdout;
}
/** the video frames a framemd5 lists (stream 0 is the film's video) */
const videoFrames = (md5: string) => md5.split('\n').filter((l) => /^0,/.test(l)).length;

const filmOf = () => path.join(outDir(ID).final, `${ID}.draft.mp4`);
const entryOf = (runId: string): HistoryEntry => loadRecord(ID).history.find((h) => h.runId === runId)!;
const reportOf = (runId: string): RenderReport => JSON.parse(fs.readFileSync(path.join(outDir(ID).runs, runId, 'render-report.json'), 'utf8')) as RenderReport;
const reportShot = (runId: string, shot: string) => reportOf(runId).shots.find((s) => s.shot === shot)!;
const logOf = (runId: string) => readLog(path.join(outDir(ID).logs, `${runId}.jsonl`));
const shotState = (shot: string) => loadState(ID).shots.draft?.[shot];
const framesDir = () => threeFramesDir(outDir(ID).frames, 'draft', SHOT);
/** the frame files of S02 on disk (recorded or not) */
const frameFiles = () => (fs.existsSync(framesDir()) ? fs.readdirSync(framesDir()).filter((n) => frameIndex(n) !== null).length : 0);
const transitions = (h: HistoryEntry) => (h.transitions ?? []).map((t) => [t.from, t.to]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Abort `controller` once the runtime has drawn frame `frame` of shot `shot` (in this process). The frame is still
 * written and recorded: the render loop checks the signal before it draws the next one. The records so far are flushed
 * just before the abort, so the drawn frame's record is the only one pending (no batched flush is due when it is
 * recorded): only the render's flush when its loop ends by the abort (renderShot's closeFrames) can write it, and the
 * count of records on disk after the run shows that flush. Without it the batched flush (FLUSH_EVERY_MS) may have
 * written that record already, and the count would not tell.
 */
function abortAfterFrame(shot: string, frame: number, controller: AbortController): void {
  const shotOf = new WeakMap<RuntimeSession, string>();
  const load = RuntimeSession.prototype.load;
  const renderPng = RuntimeSession.prototype.renderPng;
  vi.spyOn(RuntimeSession.prototype, 'load').mockImplementation(async function (this: RuntimeSession, payload) {
    shotOf.set(this, payload.shot.id);
    return load.call(this, payload);
  });
  vi.spyOn(RuntimeSession.prototype, 'renderPng').mockImplementation(async function (this: RuntimeSession, f: number) {
    const png = await renderPng.call(this, f);
    if (shotOf.get(this) === shot && f === frame) {
      flushManifest(threeFramesDir(outDir(ID).frames, 'draft', shot));
      controller.abort(new Error(`scenario G: aborted after frame ${frame} of ${shot}`));
    }
    return png;
  });
}

/** `fae <args>` in a child process of its own (one process: node with tsx's loader, so a SIGKILL reaches the run itself). */
function fae(args: string[], signal: AbortSignal): { child: ChildProcess; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> } {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(REPO, 'src', 'cli', 'main.ts'), ...args], {
    cwd: REPO,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const kill = () => void child.kill('SIGKILL');
  signal.addEventListener('abort', kill, { once: true });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on('exit', (code, sig) => {
      signal.removeEventListener('abort', kill);
      resolve({ code, signal: sig });
    }),
  );
  return { child, exited };
}

/** Every process below `pid` (the browsers a run started), from `ps`. */
function descendants(pid: number): number[] {
  const r = spawnSync('ps', ['-e', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  const children = new Map<number, number[]>();
  for (const line of r.stdout.trim().split('\n')) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    children.set(pp, [...(children.get(pp) ?? []), p]);
  }
  const out: number[] = [];
  for (const stack = [pid]; stack.length;)
    for (const c of children.get(stack.pop()!) ?? []) {
      out.push(c);
      stack.push(c);
    }
  return out;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The film every case must make: the framemd5 of an uninterrupted run's film (set by the first test). */
let reference: { md5: string; runId: string } | undefined;

// Limits: generous for a local-only file; each phase logs its time, so a timeout shows where the time went
const FILM_TIMEOUT = 1_200_000;
const CASE_TIMEOUT = 1_800_000;

describe.skipIf(!HAS_CHROMIUM || !HAS_FLITE)('scenario G: a draft run interrupted in a shot resumes from its kept frames (real Chromium and ffmpeg)', () => {
  it(
    'the reference: an uninterrupted draft run with kept frames registers its film',
    async ({ signal }) => {
      expect(FRAME_RESUME_CAPABLE.threejs.draft, 'the draft seek gate (tests/frame-seek-determinism.test.ts)').toBe(true);
      scratch('reference');
      const t0 = performance.now();
      const res = await runPipeline(ID, { ...FILM_OPTIONS, signal });
      console.log(`scenario-g: reference run ${res.status} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      expect(res.status).toBe('succeeded');
      for (const shot of [FIRST, SHOT, LAST]) expect(shotState(shot)?.frameSet, shot).toMatchObject({ mode: 'png', count: TOTAL, reused: 0, rendered: TOTAL });
      const md5 = framemd5(filmOf());
      expect(videoFrames(md5)).toBe(3 * TOTAL);
      reference = { md5, runId: res.runId };
    },
    FILM_TIMEOUT,
  );

  it(
    `case 1: an in-process abort at frame ${ABORT_AFTER} of ${SHOT}; the run is interrupted, and its resume reuses the frames and makes the reference film`,
    async ({ signal }) => {
      expect(reference, 'the reference film (the first test)').toBeDefined();
      scratch('abort');
      const t0 = performance.now();
      const phase = (what: string) => console.log(`scenario-g case 1: ${what} at ${((performance.now() - t0) / 1000).toFixed(1)} s`);

      // the run, aborted once frame 37 of S02 is drawn
      const abort = new AbortController();
      abortAfterFrame(SHOT, ABORT_AFTER - 1, abort);
      const first = await runPipeline(ID, { ...FILM_OPTIONS, signal: AbortSignal.any([signal, abort.signal]) });
      vi.restoreAllMocks();
      phase(`first run ${first.status}`);
      expect(abort.signal.aborted).toBe(true);
      expect(first.status).toBe('interrupted');
      const aborted = entryOf(first.runId);
      expect(transitions(aborted)).toEqual([
        [null, 'running'],
        ['running', 'interrupted'],
      ]);
      expect(aborted.error).toMatch(/aborted after frame 36 of S02/);
      // S01 was rendered and recorded; S02 has its 37 records on disk (flushed on the abort), no intermediate, no failure
      expect(shotState(FIRST)?.frameSet).toMatchObject({ mode: 'png', reused: 0, rendered: TOTAL });
      expect(shotState(SHOT)).toBeUndefined();
      const kept = readManifest(framesDir())!;
      expect(Object.keys(kept.frames).sort()).toEqual(Array.from({ length: ABORT_AFTER }, (_, f) => frameName(f)));
      expect(kept.failed).toEqual({});
      expect(frameFiles()).toBe(ABORT_AFTER);

      // reconcile and resume: the plan `fae resume` runs (the run it resumes, its recorded options), with the test's signal
      const plan = planResume(ID);
      expect(plan).toMatchObject({ runId: first.runId, status: 'interrupted', recorded: true, options: FILM_OPTIONS });
      const res = await runPipeline(ID, { ...plan.options, resumeOf: plan.runId, signal });
      phase(`resumed run ${res.status}`);
      expect(res.status).toBe('succeeded');
      expect(entryOf(first.runId).resumedBy).toBe(res.runId);
      expect(entryOf(res.runId)).toMatchObject({ status: 'succeeded', resumeOf: first.runId });

      // S01 cached; S02 resumed from its 37 frames; S03 rendered whole
      const report = reportOf(res.runId);
      expect(reportShot(res.runId, FIRST)).toMatchObject({ cached: true, framesRendered: 0 });
      expect(reportShot(res.runId, SHOT)).toMatchObject({ cached: false, frameMode: 'png', framesReused: ABORT_AFTER, framesRendered: TOTAL - ABORT_AFTER, framesDiscarded: 0 });
      expect(reportShot(res.runId, LAST)).toMatchObject({ cached: false, framesReused: 0, framesRendered: TOTAL });
      expect(shotState(SHOT)?.frameSet).toMatchObject({ mode: 'png', count: TOTAL, reused: ABORT_AFTER, rendered: TOTAL - ABORT_AFTER });
      // the overlap canary drew frame 36 again in the new browser and found it equal to its record
      expect(report.determinism).toEqual({ seekNondeterministic: [], nondeterministic: [] });
      const canary = logOf(res.runId).filter((r) => r.msg.startsWith('frames: overlap canary'));
      expect(canary).toEqual([expect.objectContaining({ msg: 'frames: overlap canary matches; resuming', data: { shot: SHOT, frame: frameName(ABORT_AFTER - 1).slice(0, -4), from: ABORT_AFTER } })]);

      // the film of the resumed run: the reference film, frame for frame
      const md5 = framemd5(res.finalFile!);
      expect(md5).toBe(reference!.md5);
      phase(`film framemd5 equals the reference (${videoFrames(md5)} video frames)`);
    },
    CASE_TIMEOUT,
  );

  it(
    `case 2: a child process SIGKILLed while ${SHOT} is in progress; reconciled as interrupted, its resume reuses at least k − ${FLUSH_EVERY_FRAMES} frames and makes the reference film`,
    async ({ signal }) => {
      expect(reference, 'the reference film (the first test)').toBeDefined();
      scratch('sigkill');
      const t0 = performance.now();
      const phase = (what: string) => console.log(`scenario-g case 2: ${what} at ${((performance.now() - t0) / 1000).toFixed(1)} s`);

      // `fae produce` in a child process, killed once S02 has KILL_AT frame files on disk, at a moment when some of them
      // are not in the manifest on disk yet (records since the last batched flush, which the SIGKILL loses); if no such
      // moment comes within FLUSH_EVERY_FRAMES more frames, it is killed anyway
      const run = fae(['produce', ID, '--quality', 'draft', '--frames', 'png', '--narration', 'flite', '--workers', '1'], signal);
      let ended: { code: number | null; signal: NodeJS.Signals | null } | undefined;
      void run.exited.then((e) => (ended = e));
      const onDisk = () => Object.keys(readManifest(framesDir())?.frames ?? {}).length;
      let browsers: number[] = [];
      for (let files = frameFiles(); !ended; files = frameFiles()) {
        // the run's browsers, listed before the kill (after it they belong to init); S02's is open by now
        if (files >= KILL_AT - FLUSH_EVERY_FRAMES && !browsers.length) browsers = descendants(run.child.pid!);
        if (files >= KILL_AT && (onDisk() < files || files >= KILL_AT + FLUSH_EVERY_FRAMES)) break;
        await sleep(20);
      }
      expect(ended, 'the run ended before it was killed').toBeUndefined();
      run.child.kill('SIGKILL');
      expect(await run.exited).toEqual({ code: null, signal: 'SIGKILL' });
      phase(`child killed with ${frameFiles()} frame files of ${SHOT} on disk`);
      // its browsers end with it (their pipe to the run is gone); any left after 10 s are stopped here
      for (let i = 0; i < 200 && browsers.some(alive); i++) await sleep(50);
      const left = browsers.filter(alive);
      for (const pid of left) process.kill(pid, 'SIGKILL');
      if (left.length) console.log(`scenario-g case 2: ${left.length} browser processes outlived the killed run and were stopped`);

      // what the kill left: k frame files, at least k − 8 of them recorded (the batched flush), the run still `running`
      const k = frameFiles();
      expect(k).toBeGreaterThanOrEqual(KILL_AT);
      const recorded = Object.keys(readManifest(framesDir())!.frames).sort();
      expect(recorded.length).toBeGreaterThanOrEqual(k - FLUSH_EVERY_FRAMES);
      expect(recorded.length).toBeLessThanOrEqual(k);
      expect(recorded).toEqual(Array.from({ length: recorded.length }, (_, f) => frameName(f)));
      // the files after the last flush are on disk without a record: the resume deletes them and draws those frames again
      const unrecorded = inspectFrames(framesDir()).unrecorded.filter((n) => frameIndex(n) !== null);
      expect(unrecorded.sort()).toEqual(Array.from({ length: k - recorded.length }, (_, i) => frameName(recorded.length + i)));
      expect(shotState(FIRST)?.frameSet).toMatchObject({ mode: 'png', reused: 0, rendered: TOTAL });
      const killed = loadRecord(ID).history.at(-1)!;
      expect(killed).toMatchObject({ status: 'running', runner: { pid: run.child.pid } });

      // reconcile: its process is gone, so the run is interrupted (what `fae resume` and `fae status` find)
      const plan = planResume(ID);
      expect(plan).toMatchObject({ runId: killed.runId, status: 'interrupted', recorded: true, options: FILM_OPTIONS });

      // `fae resume` in a child process of its own
      const resumed = fae(['resume', ID], signal);
      expect(await resumed.exited).toEqual({ code: 0, signal: null });
      phase('fae resume ended');
      const after = loadRecord(ID);
      const res = after.history.find((h) => h.resumeOf === killed.runId)!;
      expect(res).toMatchObject({ status: 'succeeded', options: FILM_OPTIONS });
      const old = entryOf(killed.runId);
      expect(old).toMatchObject({ status: 'interrupted', resumedBy: res.runId });
      expect(transitions(old)).toEqual([
        [null, 'running'],
        ['running', 'interrupted'],
      ]);

      // S01 cached; S02 resumed from the recorded frames only; S03 rendered whole. The resume deleted the unrecorded
      // frame files, and the report counts them as discarded (the backend's count, ShotFrameSet.discarded)
      expect(reportShot(res.runId, FIRST)).toMatchObject({ cached: true, framesRendered: 0 });
      expect(reportShot(res.runId, SHOT)).toMatchObject({
        frameMode: 'png',
        framesReused: recorded.length,
        framesRendered: TOTAL - recorded.length,
        framesDiscarded: unrecorded.length,
      });
      expect(reportShot(res.runId, LAST)).toMatchObject({ framesReused: 0, framesRendered: TOTAL });
      expect(shotState(SHOT)?.frameSet).toMatchObject({ reused: recorded.length, rendered: TOTAL - recorded.length });
      expect(reportOf(res.runId).determinism).toEqual({ seekNondeterministic: [], nondeterministic: [] });
      const canary = logOf(res.runId).filter((r) => r.msg.startsWith('frames: overlap canary'));
      expect(canary).toEqual([
        expect.objectContaining({ msg: 'frames: overlap canary matches; resuming', data: { shot: SHOT, frame: frameName(recorded.length - 1).slice(0, -4), from: recorded.length } }),
      ]);

      const md5 = framemd5(filmOf());
      expect(md5).toBe(reference!.md5);
      phase(`k = ${k}, ${recorded.length} recorded and reused, ${unrecorded.length} unrecorded and drawn again; film framemd5 equals the reference`);
    },
    CASE_TIMEOUT,
  );

  it(
    `negative: a visual edit of ${SHOT} discards its kept frames with a KeyDiff and renders it again from frame 0`,
    async ({ signal }) => {
      const root = scratch('edit');
      const t0 = performance.now();
      const phase = (what: string) => console.log(`scenario-g negative: ${what} at ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      // `fae render <id> --shot S02 --frames png`, aborted once 8 frames are drawn
      const shotRun: RunOptions = { quality: 'draft', frames: 'png', workers: 1, only: [SHOT], force: [SHOT], stopAfter: 'render' };
      const abort = new AbortController();
      abortAfterFrame(SHOT, 7, abort);
      const first = await runPipeline(ID, { ...shotRun, signal: AbortSignal.any([signal, abort.signal]) });
      vi.restoreAllMocks();
      expect(first.status).toBe('interrupted');
      const before = readManifest(framesDir())!;
      expect(Object.keys(before.frames)).toHaveLength(8);
      phase('first render of S02 interrupted with 8 frames kept');

      // the lens of S02 changes: its shot key, and so the key of its frames
      editLens(root, 35);
      const res = await runPipeline(ID, { ...shotRun, signal });
      expect(res.status).toBe('stopped');
      phase('S02 rendered again after the edit');
      const log = logOf(res.runId);
      const discarded = log.find((r) => r.msg === 'frames discarded: the render configuration changed');
      expect(discarded?.level).toBe('warn');
      expect(discarded?.data).toMatchObject({ shot: SHOT, discarded: 8 });
      const changes = String(discarded?.data?.changes);
      expect(changes).toMatch(new RegExp(`shotKey ${before.facts.shotKey} → [0-9a-f]+`));
      expect(changes).toMatch(new RegExp(`payloadHash ${before.facts.payloadHash} → [0-9a-f]+`));
      // the plan saw the stale set too, and the render report counts its frames as discarded
      expect(log.find((r) => r.msg === 'kept frames the render discards')?.data).toMatchObject({ shot: SHOT, kept: 8, reusable: 0, discard: 8, reason: expect.stringMatching(/^stale: .*shotKey/) });
      expect(reportShot(res.runId, SHOT)).toMatchObject({ framesReused: 0, framesRendered: TOTAL, framesDiscarded: 8 });
      expect(shotState(SHOT)?.frameSet).toMatchObject({ reused: 0, rendered: TOTAL });
      expect(shotState(SHOT)?.frameSet?.key).not.toBe(before.key);
      // no frame of the old key was used: every kept frame of the shot was written by the run after the edit
      expect(readManifest(framesDir())!.runs).toEqual([frameRunTag(res.runId)]);
    },
    CASE_TIMEOUT,
  );
});
