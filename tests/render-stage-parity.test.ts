/**
 * The render stage on its job graph (ADR-036) draws the same shots as a plain sequential render: on a 2-shot scratch
 * copy of a testbed at draft, the stage with 1 worker, the stage with 3 workers (2 run, one per shot), and
 * `renderOneShot` shot by shot on one browser session must give byte-identical shot files (sha256), the same render
 * keys and the same ShotState fields.
 *
 * Real renders: needs Chromium (Playwright) and ffmpeg, and is SKIPPED without them (in CI until the Chromium-gated
 * tests have a CI home). Never on an ARCHIVE spec: a copy of a testbed, in its own FAE_PROJECTS_DIR and FAE_OUTPUT_DIR.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, paths } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt } from '../src/engines/render/host/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { renderOneShot } from '../src/pipeline/shot-render.js';
import { loadState, type ShotState } from '../src/pipeline/state.js';
import { renderStage } from '../src/pipeline/stages/render.js';

const HAS_CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

const ID = 'testbed-temporal-reference';
const SHOTS = ['S01', 'S02'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-parity-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** The testbed's first two shots, in a scratch projects tree of their own. */
function scratchProjects(): string {
  const projects = path.join(tmp, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(paths.testbeds, ID, 'project.json'), 'utf8'));
  spec.shots = spec.shots.filter((s: { id: string }) => SHOTS.includes(s.id));
  fs.writeFileSync(path.join(projects, ID, 'project.json'), JSON.stringify(spec, null, 2));
  return projects;
}

/** A render-stage run context on output directory `out` (the runtime stage done: its bundle hash is set). */
function context(projects: string, out: string, runtimeHash: string, opts: Partial<RunOptions>): RunContext {
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', out);
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  const runId = `parity-${path.basename(out)}`;
  const spec = loadSpec(ID);
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} };
  return {
    projectId: ID,
    runId,
    spec,
    timeline: buildTimeline(spec),
    quality: QUALITY.draft,
    opts: { quality: 'draft', ...opts },
    dirs: outDir(ID),
    log: new Logger('parity', { quiet: true }),
    logFile: path.join(out, 'parity.jsonl'),
    entry,
    state: loadState(ID),
    journal: openJournal(ID, runId),
    runtimeHash,
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
}

/** What a ShotState says about the file and its key, without the timings and the time it was made. */
const comparable = (s: ShotState) => ({ key: s.key, sha256: s.sha256, frames: s.frames, width: s.width, height: s.height, backend: s.backend, fields: Object.keys(s).sort() });

describe.skipIf(!HAS_CHROMIUM || !HAS_FFMPEG)('render stage parity (real renders, draft)', () => {
  it('renders byte-identical shots with 1 worker, with 3 workers and shot by shot with renderOneShot', async () => {
    const projects = scratchProjects();
    const runtimeHash = await ensureRuntimeBuilt();
    const results: Record<string, Record<string, ShotState>> = {};

    for (const [name, workers] of [
      ['workers-1', 1],
      ['workers-3', 3],
    ] as const) {
      const ctx = context(projects, path.join(tmp, name), runtimeHash, { workers });
      const files = await renderStage(ctx);
      expect(files.map((f) => path.basename(f))).toEqual(SHOTS.map((id) => `${id}.mp4`));
      expect(ctx.renderStats.rendered.sort()).toEqual(SHOTS);
      // the 3-worker pass renders its two shots side by side (limited by the shots pending), the other one at a time
      expect(ctx.renderStats.workers).toBe(workers === 1 ? 1 : 2);
      results[name] = loadState(ID).shots.draft;
    }

    // the plain sequential render, as before the scheduler: one session, shot after shot, the Blender slot run inline
    const ctx = context(projects, path.join(tmp, 'sequential'), runtimeHash, {});
    const session = await RuntimeSession.open(ctx.quality, ctx.log);
    const sequential: Record<string, ShotState> = {};
    try {
      for (const id of SHOTS) {
        const key = visualShotKey(ctx.spec, id, runtimeHash, 'draft');
        sequential[id] = await renderOneShot(ctx, id, session, { backend: 'threejs' }, () => undefined, { key, log: ctx.log, blender: (run) => run(), errorsBefore: ctx.log.errors });
      }
    } finally {
      await session.close();
    }
    results.sequential = sequential;

    for (const id of SHOTS) {
      const seq = comparable(results.sequential[id]);
      expect(seq.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(comparable(results['workers-1'][id]), `${id}, 1 worker`).toEqual(seq);
      expect(comparable(results['workers-3'][id]), `${id}, 3 workers`).toEqual(seq);
    }
  }, 900_000);
});
