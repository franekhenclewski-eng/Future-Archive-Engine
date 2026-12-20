/**
 * The scene diagnostics of a Cycles shot are the runtime's (src/engines/cycles/contract.ts buildSceneContract keeps what
 * RuntimeSession.load reports; src/engines/cycles/render-shot.ts returns it). Before, the Cycles backend returned
 * placeholders (`drawCalls: 0, unknownTracks: [], errors: []`): the shot state recorded `scene.meshes = 0`, so QC check
 * 14 (`scene`) failed every film with a Cycles shot as an "empty scene", and the real unknown tracks and runtime errors of
 * a Cycles shot were never seen.
 *
 * The scene contract is built by the real buildSceneContract from the hybrid testbed's spec (S02, a Cycles shot) over a
 * stand-in for the runtime session (load, sample, exportSet, inspect) and rendered by a stand-in Blender
 * (tests/cycles-stand-in.ts); the shot state comes from the real renderOneShot, and the QC verdict from the real
 * runChecks over a small composed film (tests/film-fixtures.ts). Needs ffmpeg (encode, compose, QC); skipped without it.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { outDir, paths } from '../src/core/paths.js';
import { buildTimeline, type TimelineShot } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import { profileFor } from '../src/engines/cycles/profiles.js';
import { renderShotCycles } from '../src/engines/cycles/render-shot.js';
import type { SceneDiagnostics } from '../src/engines/cycles/contract.js';
import { runChecks, type CheckResult } from '../src/engines/qc/index.js';
import type { ShotBackend } from '../src/pipeline/backends.js';
import { openJournal } from '../src/pipeline/journal.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { renderOneShot } from '../src/pipeline/shot-render.js';
import { loadState, type ShotState } from '../src/pipeline/state.js';
import { composeFixture } from './film-fixtures.js';
import { glb } from './helpers.js';
import { standInBlender } from './cycles-stand-in.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const ID = 'testbed-hybrid-control';
const SHOT = 'S02'; // a Cycles shot: one walking character with a tablet
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-diagnostics-'));
const blender = standInBlender(path.join(tmp, 'bin'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** What the runtime reports when it loads the shot: a scene with meshes, every track on a known control, no error. */
const CLEAN: SceneDiagnostics = { ok: true, controls: ['door.open', 'post.exposure'], unknownTracks: [], drawCalls: 37, triangles: 51_234, lights: 6, errors: [] };

/** A frame sample as the runtime gives one (camera, lights, exposure, fog), the same for every frame. */
const SAMPLE = {
  camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 },
  lights: [{ id: 'L0:key', type: 'spot', color: [1, 1, 1], intensity: 40, position: [2, 4, 7], direction: [0, -1, -0.5], angle: 0.8, penumbra: 0.4, distance: 0, castShadow: true }],
  exposure: 1.0,
  background: [0.05, 0.05, 0.05],
  fogDensity: 0,
};

/** The runtime session as buildSceneContract and renderShotCycles use it; `load` reports `diagnostics`. */
function runtimeSession(diagnostics: SceneDiagnostics) {
  const loads: unknown[] = [];
  const session = {
    load: async (payload: unknown) => (loads.push(payload), diagnostics),
    sample: async (frame: number) => ({ frame, ...SAMPLE }),
    exportSet: async () => ({ glb: glb([Buffer.from('set')], [0]), meshes: 1, substituted: [], skipped: [] }),
    inspect: async () => [],
  };
  return { session: session as unknown as RuntimeSession, loads };
}

let runs = 0;

/** The run context of a scratch copy of the hybrid testbed (as the render stage hands one to renderOneShot). */
function scratchRun(): RunContext {
  const dir = path.join(tmp, `run${++runs}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  fs.copyFileSync(path.join(paths.testbeds, ID, 'project.json'), path.join(projects, ID, 'project.json'));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'out'));
  const runId = `run-${runs}`;
  const spec = loadSpec(ID);
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} };
  return {
    projectId: ID,
    runId,
    spec,
    timeline: buildTimeline(spec),
    quality: QUALITY.draft,
    opts: { quality: 'draft' },
    dirs: outDir(ID),
    log: new Logger('test', { quiet: true }),
    logFile: path.join(outDir(ID).logs, `${runId}.jsonl`),
    entry,
    state: loadState(ID),
    journal: openJournal(ID, runId),
    runtimeHash: 'runtime-under-test',
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
}

const CYCLES = (): ShotBackend => ({
  backend: 'cycles',
  blender: { path: blender.bin, version: '5.0.1' },
  device: 'CPU',
  profile: profileFor(loadRenderConfig(), 'draft'),
  salt: { cycles: 'under-test' },
});

/** The Cycles shot rendered by the real renderOneShot: its ShotState. */
async function cyclesShotState(diagnostics: SceneDiagnostics): Promise<ShotState> {
  const ctx = scratchRun();
  const { session, loads } = runtimeSession(diagnostics);
  blender.set();
  const st = await renderOneShot(ctx, SHOT, session, CYCLES(), () => undefined, { key: 'key-under-test', log: ctx.log, blender: (run) => run(), errorsBefore: 0 });
  expect(loads).toHaveLength(1); // the shot was loaded once, by the scene build
  expect(blender.calls()).toHaveLength(1);
  return st;
}

/**
 * QC check 14 (`scene`) of a small composed film (the fixture's two shots, S01 and S03) whose shots carry the scene
 * diagnostics of `states` (a shot without one has none). The check reads only `scene` of each shot state.
 */
async function sceneCheck(states: { S01?: ShotState; S03?: ShotState }): Promise<CheckResult> {
  vi.stubEnv('FAE_OFFLINE', '1');
  const models = path.join(tmp, 'no-models');
  fs.mkdirSync(models, { recursive: true });
  vi.stubEnv('FAE_MODEL_CACHE', models);
  const fx = await composeFixture(path.join(tmp, `film-${++runs}`), { encode: 'review' });
  expect(fx.timeline.shots.map((s) => s.id)).toEqual(['S01', 'S03']);
  const shotStates = Object.fromEntries(fx.timeline.shots.map((s) => [s.id, { scene: states[s.id as 'S01' | 'S03']?.scene }]));
  const checks = await runChecks({
    spec: fx.spec,
    timeline: fx.timeline,
    finalFile: fx.film,
    shotFiles: fx.shotFiles,
    layout: fx.layout,
    cueSheet: { duration: fx.timeline.duration, lines: [], cues: [] },
    logFiles: [],
    shotStates,
  });
  return checks.find((c) => c.id === 'scene')!;
}

describe.skipIf(!HAS_FFMPEG)('scene diagnostics of a Cycles shot', () => {
  beforeEach(() => vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0'));

  it("renderShotCycles returns the runtime's drawCalls, triangles, lights, unknown tracks and errors, and logs the unknown tracks", async () => {
    const ctx = scratchRun();
    const shot = ctx.spec.shots.find((s) => s.id === SHOT)!;
    const timing = { ...ctx.timeline.shots.find((s) => s.id === SHOT)!, renderFrames: 8, frames: 8 } as TimelineShot;
    const reported: SceneDiagnostics = { ...CLEAN, unknownTracks: ['lamp.flicker'], errors: ['prop "crate-x" not in the library'] };
    const { session } = runtimeSession(reported);
    const log = new Logger('test', { quiet: true });
    const warn = vi.spyOn(log, 'warn');
    blender.set();
    const r = await renderShotCycles({
      session,
      spec: ctx.spec,
      shot,
      timing,
      quality: QUALITY.draft,
      runQuality: 'draft',
      blender: { path: blender.bin, version: '5.0.1' },
      device: 'CPU',
      outFile: path.join(tmp, 'direct', 'S02.mp4'),
      workDir: path.join(tmp, 'direct', 'cycles'),
      log,
      runId: 'run-direct',
    });
    expect(r.diagnostics).toEqual(reported);
    expect(warn.mock.calls.find(([msg]) => msg === 'tracks reference unknown controls')?.[1]).toEqual({ shot: SHOT, unknown: ['lamp.flicker'] });
  }, 120_000);

  it('the shot state records them, and QC check `scene` passes for it; a scene with no meshes still fails', async () => {
    const st = await cyclesShotState(CLEAN);
    expect(st.backend).toBe('cycles');
    expect(st.scene).toEqual({ meshes: 37, triangles: 51_234, lights: 6, unknownTracks: [], runtimeErrors: [] });

    const passed = await sceneCheck({ S01: st, S03: st });
    expect(passed.status, passed.detail).toBe('pass');

    // the negative control: the same check still fails an empty scene (and named the Cycles shot before the fix)
    const empty = { ...st, scene: { ...st.scene!, meshes: 0, triangles: 0 } };
    const failed = await sceneCheck({ S01: st, S03: empty });
    expect(failed.status).toBe('fail');
    expect(failed.detail).toMatch(/^S03: empty scene$/);
  }, 180_000);

  it("a Cycles shot's real unknown tracks and runtime errors reach QC (they were hidden behind empty lists)", async () => {
    const st = await cyclesShotState({ ...CLEAN, unknownTracks: ['lamp.flicker'], errors: ['prop "crate-x" not in the library'] });
    expect(st.scene).toMatchObject({ meshes: 37, unknownTracks: ['lamp.flicker'], runtimeErrors: ['prop "crate-x" not in the library'] });
    const check = await sceneCheck({ S01: st });
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('S01: tracks drive unknown controls lamp.flicker');
    expect(check.detail).toContain('S01: runtime errors prop "crate-x" not in the library');
  }, 180_000);
});
