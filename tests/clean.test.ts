/**
 * Cleanup (src/pipeline/clean.ts, `fae clean`; ADR-043) on a scratch projects tree (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR,
 * never projects/). The five invariants: (1) kept frames go only once their shot's intermediate verifies for them, (2)
 * a pinned version is never removed, (3) unpinned drafts, previews and highs keep the newest per tier and finals are
 * never pruned, (4) a stale frame set is always removable, (5) every category reports its bytes and a dry run removes
 * nothing. Also: an orphan version directory and an outbox staging no send records go only with --yes; the run lock is taken (a run in progress refuses);
 * the temporary-file sweep spares the files of a live writer and of the run in progress.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN_FILE, outDir, paths } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY, QUALITY_VERSIONS, profileHash } from '../src/engines/render/index.js';
import { payloadHashOf } from '../src/engines/render/host/index.js';
import { closeFrames, FRAME_MANIFEST, frameName, prepareFrames, readManifest, recordFrame, type FrameSetSpec } from '../src/lib/media/frames.js';
import { parseArgs } from '../src/cli/args.js';
import { cleanCategories, cleanLines } from '../src/cli/commands/clean.js';
import { CLEAN_CATEGORIES, cleanProject, findTemps, planClean, sweepTemps, tempTagEnded, type CleanCategory } from '../src/pipeline/clean.js';
import {
  approveVersion,
  catalogueFile,
  filmOf,
  pinned,
  readCatalogue,
  recordDelivery,
  registerVersion,
  updateCatalogue,
  versionDirName,
  versionOf,
  type RegisterDeps,
  type RegisterInput,
} from '../src/pipeline/catalogue.js';
import { DIR_LOCK_FILE, bootId, processStart } from '../src/pipeline/dir-lock.js';
import { DRAFT_HISTORY_KEEP } from '../src/pipeline/draft-history.js';
import { fileSha256 } from '../src/pipeline/production.js';
import { saveState, shotFile, type PipelineState } from '../src/pipeline/state.js';
import type { QualityName } from '../src/engines/render/index.js';
import { composeFixture, encodeShot, twoShotSpec, FIXTURE_PROJECT, type ComposedFixture } from './film-fixtures.js';
import { pngShape } from './frame-helpers.js';

const ID = FIXTURE_PROJECT;
const spec = twoShotSpec();
const timeline = buildTimeline(spec);
const [S1, S2] = timeline.shots.map((s) => s.id);
const totalOf = (shot: string) => timeline.shots.find((s) => s.id === shot)!.renderFrames;
const draft = QUALITY.draft;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const all = (...c: CleanCategory[]) => new Set<CleanCategory>(c);
const RUN = '2026-12-18T10-00-00-000Z';
const OTHER_RUN = '2026-12-17T09-00-00-000Z';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-clean-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects', ID, 'project.json'), JSON.stringify(spec, null, 2));
  fs.mkdirSync(outDir(ID).base, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A complete Three.js frame set of `shot` at draft whose recorded inputs are the project's (or `facts` over them). */
function keptThreejs(shot: string, o: { key?: string; facts?: Record<string, string> } = {}): { dir: string; key: string; bytes: number } {
  const dir = path.join(outDir(ID).frames, 'draft', shot);
  const s = spec.shots.find((x) => x.id === shot);
  const set: FrameSetSpec = {
    key: o.key ?? `key-${shot}`,
    facts: {
      renderFrames: String(s ? totalOf(shot) : 4),
      fps: String(spec.format.fps),
      seed: String(spec.seed),
      qualityProfile: `${QUALITY_VERSIONS.draft} ${profileHash(draft)}`,
      ...(s ? { payloadHash: payloadHashOf(spec, s, draft) } : {}),
      models: 'none',
      chromium: 'test',
      gl: 'test',
      ...o.facts,
    },
    backend: 'threejs',
    shot,
    quality: 'draft',
    width: draft.width,
    height: draft.height,
    fps: spec.format.fps,
    total: s ? totalOf(shot) : 4,
    channels: 'rgba',
    runId: 'run-1',
  };
  prepareFrames(dir, set);
  let bytes = 0;
  for (let f = 0; f < set.total; f++) {
    const png = pngShape(draft.width, draft.height, `${shot}${String(f).padStart(4, '0')}`);
    fs.writeFileSync(path.join(dir, frameName(f)), png);
    recordFrame(dir, f, set.key, { sha256: sha(png), bytes: png.length, runId: 'run-1' });
    bytes += png.length;
  }
  closeFrames(dir);
  return { dir, key: set.key, bytes };
}

/** The shot's intermediate at draft (a real 72x128 encode) and its state record, encoded from `frameKey` (or streamed). */
function intermediate(shot: string, o: { frameKey?: string; damage?: boolean } = {}): string {
  const file = shotFile(outDir(ID).shots, 'draft', shot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  encodeShot(file, { width: spec.format.width, height: spec.format.height, fps: timeline.fps, frames: totalOf(shot) });
  const st = loadedState();
  st.shots.draft ??= {};
  st.shots.draft[shot] = {
    key: `render-${shot}`,
    file,
    frames: totalOf(shot),
    seconds: 1,
    msPerFrame: 10,
    errors: 0,
    renderedAt: '2026-12-18T00:00:00.000Z',
    sha256: fileSha256(file),
    width: spec.format.width,
    height: spec.format.height,
    ...(o.frameKey ? { frameSet: { mode: 'png' as const, key: o.frameKey, count: totalOf(shot), reused: 0, rendered: totalOf(shot) } } : {}),
  };
  saveState(st);
  if (o.damage) fs.appendFileSync(file, Buffer.from('x'));
  return file;
}
function loadedState(): PipelineState {
  const f = outDir(ID).state;
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { project: ID, shots: {}, stages: {} };
}
const pngs = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.png')) : []);

describe('invariant 1: kept frames go only once their intermediate verifies for them', () => {
  it('keeps the frames of a shot with no intermediate, one encoded from other frames, or one that does not verify; releases them once it does', async () => {
    const a = keptThreejs(S1); // no intermediate at all
    const b = keptThreejs(S2);
    intermediate(S2, { frameKey: 'another-key' }); // encoded from other frames
    let plan = await planClean(ID, { categories: all('frames') });
    expect(plan.remove).toEqual([]);
    expect(plan.keep.map((i) => [i.rel, i.reason])).toEqual([
      [`frames/draft/${S1}`, expect.stringContaining(`${S1} has no recorded intermediate at draft: they are its recovery point`)],
      [`frames/draft/${S2}`, expect.stringContaining(`the recorded intermediate of ${S2} was not encoded from these frames`)],
    ]);
    // the right frame key, but the file no longer verifies (its checksum changed)
    intermediate(S2, { frameKey: b.key, damage: true });
    plan = await planClean(ID, { categories: all('frames') });
    expect(plan.keep.find((i) => i.rel === `frames/draft/${S2}`)?.reason).toMatch(/does not verify \(checksum mismatch\): they are its recovery point/);
    // verified: released (the frames go, the manifest stays as the record of a release)
    intermediate(S2, { frameKey: b.key });
    const r = await cleanProject(ID, { categories: all('frames') });
    expect(r.removed.map((i) => [i.rel, i.action])).toEqual([[`frames/draft/${S2}`, 'release']]);
    expect(pngs(b.dir)).toEqual([]);
    expect(readManifest(b.dir)?.released).toMatchObject({ reason: 'fae clean frames (intermediate verified)', frames: totalOf(S2) });
    expect(r.freed.frames).toBe(b.bytes); // the frames, not the manifest that stays
    expect(pngs(a.dir)).toHaveLength(totalOf(S1)); // the other shot's recovery point is untouched
    // a released set is not released again
    expect((await planClean(ID, { categories: all('frames') })).keep.find((i) => i.rel === `frames/draft/${S2}`)?.reason).toMatch(/released already/);
  }, 60_000);
});

describe('invariant 4: a stale frame set is always removable', () => {
  it('removes a set whose recorded input changed, a set of a shot the spec no longer has, and frame files no manifest records', async () => {
    const stale = keptThreejs(S1, { facts: { seed: '999' } });
    const gone = keptThreejs('S77');
    const loose = path.join(outDir(ID).frames, 'draft', S2);
    fs.mkdirSync(loose, { recursive: true });
    fs.writeFileSync(path.join(loose, frameName(0)), pngShape(draft.width, draft.height, 'loose'));
    const plan = await planClean(ID, { categories: all('frames') });
    expect(Object.fromEntries(plan.remove.map((i) => [i.rel, i.reason]))).toEqual({
      [`frames/draft/${S1}`]: expect.stringContaining(`stale (seed 999 → ${spec.seed})`),
      [`frames/draft/${S2}`]: expect.stringContaining('frame files no manifest records'),
      'frames/draft/S77': expect.stringContaining('stale (shot S77 → (not in the spec)): no render uses them'),
    });
    // with no intermediate anywhere: stale sets are no recovery point
    const r = await cleanProject(ID, { categories: all('frames') });
    expect(r.errors).toEqual([]);
    for (const d of [stale.dir, gone.dir, loose]) expect(fs.existsSync(d)).toBe(false);
    expect(r.freed.frames).toBe(r.removed.reduce((n, i) => n + i.bytes, 0));
  });
});

describe('invariant 4: a Cycles set of a shot that no longer asks for Cycles', () => {
  /** the project's spec with S1 asking for `backend` (undefined: it names none, so backends.default) */
  const asking = (backend?: 'cycles' | 'threejs') => {
    const s = structuredClone(spec);
    if (backend) s.shots.find((x) => x.id === S1)!.render = { backend };
    fs.writeFileSync(path.join(root, 'projects', ID, 'project.json'), JSON.stringify(s, null, 2));
    return s;
  };
  /** a kept Cycles set of S1 (its recorded inputs do not matter here: none is recorded, so none can differ) */
  function keptCycles(): string {
    const dir = path.join(outDir(ID).base, 'cycles', 'draft', S1, 'frames');
    const set: FrameSetSpec = {
      key: 'cycles-key',
      facts: {},
      backend: 'cycles',
      shot: S1,
      quality: 'draft',
      width: 324,
      height: 576,
      fps: spec.format.fps,
      total: 1,
      channels: 'rgba',
      runId: 'run-1',
    };
    prepareFrames(dir, set);
    const png = pngShape(324, 576, 'cycles');
    fs.writeFileSync(path.join(dir, frameName(0)), png);
    recordFrame(dir, 0, set.key, { sha256: sha(png), bytes: png.length, runId: 'run-1' });
    closeFrames(dir);
    return dir;
  }

  // Regression (RES-6): the kept-frame facts left out the backend, so such a set was a recovery point for good: no
  // render used it and `fae clean <id> frames` kept it.
  it('is stale and removed, whether the shot names Three.js or no backend', async () => {
    for (const backend of ['threejs', undefined] as const) {
      asking(backend);
      const dir = keptCycles();
      const r = await cleanProject(ID, { categories: all('frames') });
      expect(r.removed.map((i) => [i.rel, i.action, i.reason])).toEqual([[`cycles/draft/${S1}/frames`, 'remove', `${S1} draft cycles: stale (backend cycles → threejs): no render uses them`]]);
      expect(fs.existsSync(dir)).toBe(false);
    }
  });

  it('stays while the shot asks for Cycles, also in a session without Cycles; and so does the Three.js set of its fallback', async () => {
    const s = asking('cycles');
    vi.stubEnv('FAE_CYCLES', '0');
    keptCycles();
    keptThreejs(S1, {
      facts: {
        payloadHash: payloadHashOf(
          s,
          s.shots.find((x) => x.id === S1)!,
          draft,
        ),
      },
    }); // drawn from this spec
    const r = await cleanProject(ID, { categories: all('frames') });
    expect(r.removed).toEqual([]);
    expect(r.keep.map((i) => [i.rel, i.reason])).toEqual([
      [`frames/draft/${S1}`, expect.stringContaining('they are its recovery point')],
      [`cycles/draft/${S1}/frames`, expect.stringContaining('they are its recovery point')],
    ]);
  });
});

describe('invariant 5: bytes per category, and a dry run removes nothing', () => {
  it('reports what each category would free and changes nothing; without a category the command only looks', async () => {
    keptThreejs(S1, { facts: { seed: '999' } });
    intermediate(S2);
    fs.writeFileSync(path.join(outDir(ID).shots, 'draft', 'S99.mp4'), Buffer.alloc(2048)); // a shot the spec no longer has
    const before = snapshot(outDir(ID).base);
    const r = await cleanProject(ID, { categories: new Set(CLEAN_CATEGORIES), dryRun: true });
    expect(snapshot(outDir(ID).base)).toEqual(before);
    expect(r.dryRun).toBe(true);
    expect(r.removed).toEqual([]);
    expect(r.freed.frames).toBeGreaterThan(0);
    expect(r.freed.shots).toBe(2048);
    expect(Object.keys(r.freed).sort()).toEqual([...CLEAN_CATEGORIES].sort());
    // the verified intermediate of a shot in the spec is the render cache: kept
    expect(r.keep.find((i) => i.rel === `shots/draft/${S2}.mp4`)?.reason).toMatch(/verified render cache/);
    const lines = cleanLines(r, new Set(CLEAN_CATEGORIES));
    expect(lines[0]).toBe(`${ID}: what fae clean would free (dry run: nothing is removed)`);
    expect(lines).toContain('  shots: would free 2.0 KB');
    expect(lines.at(-1)).toMatch(/^ {2}total: would free /);
  }, 60_000);

  it('parses the categories as words after the id (a bare --frames is an option with a value for the parser)', () => {
    const a = (...argv: string[]) => parseArgs(['clean', ...argv]);
    expect([...cleanCategories(['frames', 'versions'], a(ID, 'frames', 'versions'))].sort()).toEqual(['frames', 'versions']);
    expect([...cleanCategories([], a(ID, '--shots', '--outbox', '--frames=all'))].sort()).toEqual(['frames', 'outbox', 'shots']);
    expect(() => cleanCategories(['everything'], a(ID, 'everything'))).toThrow(/unknown category "everything"/);
    expect(() => cleanCategories([], a(ID, '--frames=png'))).toThrow(/write frames .* or --frames=all/);
    expect(() => a(ID, '--frames')).toThrow(/option --frames needs a value/);
  });
});

function snapshot(dir: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const p = path.join(dir, f);
    const st = fs.lstatSync(p);
    if (st.isFile()) out[f] = st.size;
  }
  return out;
}

describe('the run lock', () => {
  it('cleans under the project run lock and refuses at once while a run holds it, naming the run', async () => {
    keptThreejs(S1, { facts: { seed: '999' } });
    const holder = {
      pid: process.ppid,
      host: os.hostname(),
      token: '11111111-2222-3333-4444-555555555555',
      since: 'the test',
      started: processStart(process.ppid),
      pidNs: fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined,
    };
    fs.writeFileSync(path.join(outDir(ID).base, DIR_LOCK_FILE), JSON.stringify(holder));
    const t0 = Date.now();
    await expect(cleanProject(ID, { categories: all('frames') })).rejects.toThrow(
      new RegExp(`${ID}: a run is in progress \\(pid ${process.ppid} on .*, since the test\\): fae clean waits for it to end`),
    );
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect(fs.existsSync(path.join(outDir(ID).frames, 'draft', S1))).toBe(true);
    fs.rmSync(path.join(outDir(ID).base, DIR_LOCK_FILE));
    await cleanProject(ID, { categories: all('frames') });
    expect(fs.existsSync(path.join(outDir(ID).frames, 'draft', S1))).toBe(false);
    expect(fs.existsSync(path.join(outDir(ID).base, DIR_LOCK_FILE))).toBe(false); // released
  });
});

describe('temporary files', () => {
  const gonePid = 4_000_000; // above pid_max: never alive
  function put(rel: string, bytes = 10): string {
    const p = path.join(outDir(ID).base, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.alloc(bytes));
    return p;
  }

  it('removes the temporary files of ended writers and spares a live writer, the run in progress, a published package and unknown owners', () => {
    const live = put(`state/.state.json.${process.pid}-0a0b0c0d.fae-tmp`);
    const dead = put(`state/.state.json.${gonePid}-0a0b0c0d.fae-tmp`);
    const mineFrame = put(`frames/draft/S01/.f00001.png.${RUN}.fae-tmp`);
    const oldFrame = put(`frames/draft/S01/.f00002.png.${OTHER_RUN}.fae-tmp`);
    const myEncode = put(`shots/draft/S01.${RUN}.partial.mp4`);
    const oldEncode = put(`shots/draft/S01.${OTHER_RUN}.partial.mp4`);
    const streamed = put('shots/draft/S03.mp4.partial.mp4');
    const film = put(`final/${ID}.draft.partial.mp4`);
    const lookdev = put('lookdev/S01.mp4.partial.mp4'); // not a run's directory
    const staged = put('delivery/v0001-local/.film.mp4.staged'); // a published package is never looked into
    const deliveryTemp = put(`delivery/v0001-local/.x.json.${gonePid}-0a0b0c0d.fae-tmp`);
    const unknown = put('state/.state.json.some-tag.fae-tmp');
    const myVersion = put(`outputs/v0003-draft.tmp-${RUN}/film.mp4`);
    const oldVersion = put(`outputs/v0002-draft.tmp-${OTHER_RUN}/film.mp4`);
    const published = put('outputs/v0001-draft/.manifest.json.4000000-0a0b0c0d.fae-tmp');
    const found = findTemps(ID, { currentRun: RUN });
    expect(found.removable.map((t) => t.rel).sort()).toEqual([dead, oldFrame, oldEncode, streamed, film, path.dirname(oldVersion)].map((p) => path.relative(outDir(ID).base, p)).sort());
    expect(found.kept.map((t) => t.rel).sort()).toEqual([live, mineFrame, myEncode, unknown, path.dirname(myVersion)].map((p) => path.relative(outDir(ID).base, p)).sort());
    const r = sweepTemps(ID, { currentRun: RUN });
    expect(r.errors).toEqual([]);
    expect(r.bytes).toBe(60);
    for (const p of [dead, oldFrame, oldEncode, streamed, film, oldVersion]) expect(fs.existsSync(p), p).toBe(false);
    for (const p of [live, mineFrame, myEncode, lookdev, staged, deliveryTemp, unknown, myVersion, published]) expect(fs.existsSync(p), p).toBe(true);
  });

  it('judges a record writer by its pid and boot: gone on this boot, or of another boot and older than ten minutes', () => {
    const boot = 'b0123456789abcdef';
    const file = put(`state/.x.json.${gonePid}-${boot}-0a0b0c0d.fae-tmp`);
    const now = Date.now();
    expect(tempTagEnded(`${gonePid}-${boot}-0a0b0c0d`, file, undefined, { bootId: () => boot })).toEqual({ owner: `pid ${gonePid}`, ended: true });
    expect(tempTagEnded(`${process.pid}-${boot}-0a0b0c0d`, file, undefined, { bootId: () => boot }).ended).toBe(false);
    const other = 'b0fedcba987654321';
    expect(tempTagEnded(`${process.pid}-${boot}-0a0b0c0d`, file, undefined, { bootId: () => other, now: () => now }).ended).toBe(false);
    expect(tempTagEnded(`${process.pid}-${boot}-0a0b0c0d`, file, undefined, { bootId: () => other, now: () => now + 11 * 60_000 })).toEqual({
      owner: `pid ${process.pid} (another boot)`,
      ended: true,
    });
    // without a run in progress (fae clean), every run's temporary files belong to ended runs
    expect(tempTagEnded(RUN, file, undefined).ended).toBe(true);
    expect(tempTagEnded(RUN, file, RUN).ended).toBe(false);
  });

  // Regression (DEL-7): what a delivery stopped in the middle left (the package or the outbox it was staging, each with
  // the film) was never found: delivery/ was not looked into, and the outbox category kept its directory for good.
  it('removes the staging directories of ended deliveries, and spares a live one', async () => {
    const boot = bootId();
    const old = (p: string) => (fs.utimesSync(path.dirname(p), new Date(0), new Date(0)), p);
    const package_ = '.v0001-20261218T190405Z-a1b2c3';
    const ended = [
      put(`delivery/${package_}.tmp-${gonePid}-${boot}-0a0b0c0d/film.mp4`),
      put(`delivery/${package_}.tmp-${gonePid}/film.mp4`), // the pid alone, as before 2026-12-22
      put(`outbox/v0001-claude-file-a1b2c3.tmp-${gonePid}-${boot}-0a0b0c0d/film.mp4`),
      old(put(`outbox/v0001-claude-file-d4e5f6.tmp-${process.pid}-b0123456789abcdef-0a0b0c0d/film.mp4`)), // another boot's pid
    ].map((p) => path.dirname(p));
    const stay = [
      put(`delivery/${package_}.tmp-${process.pid}-${boot}-0a0b0c0d/film.mp4`),
      put(`outbox/v0002-claude-file-a1b2c3.tmp-${process.ppid}/film.mp4`),
      put('delivery/v0001-20261218T190405Z-a1b2c3/film.mp4'), // published
      put(`delivery/draft-run-1.tmp-${gonePid}/film.mp4`), // no staging name of FAE's
    ].map((p) => path.dirname(p));
    const rel = (ps: string[]) => ps.map((p) => path.relative(outDir(ID).base, p)).sort();
    const r = await cleanProject(ID, { categories: all('outbox') });
    expect(rel(r.removed.map((i) => i.path))).toEqual(rel(ended));
    expect(new Set(r.removed.map((i) => i.category))).toEqual(new Set(['temp']));
    expect(r.freed).toMatchObject({ temp: 40, outbox: 0 });
    for (const p of ended) expect(fs.existsSync(p), p).toBe(false);
    for (const p of stay) expect(fs.existsSync(p), p).toBe(true);
    expect(rel(r.keep.map((i) => i.path))).toEqual(rel(stay.slice(0, 2)));
    expect(r.keep.map((i) => i.reason)).toEqual(Array.from({ length: 2 }, () => expect.stringMatching(/^a delivery staged by pid \d+, which may still be at work$/)));
  });

  it('fae clean always sweeps them, whatever categories it is given', async () => {
    const dead = put(`state/.state.json.${gonePid}-0a0b0c0d.fae-tmp`);
    const r = await cleanProject(ID, { categories: all() });
    expect(r.removed.map((i) => i.category)).toEqual(['temp']);
    expect(fs.existsSync(dead)).toBe(false);
  });
});

describe('versions and outbox', () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-clean-film-'));
  afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));
  let fx: ComposedFixture;
  beforeAll(async () => {
    fx = await composeFixture(path.join(shared, 'film'), { encode: 'review' });
  }, 60_000);

  const AT = '2026-01-02T03:04:05.000Z';
  const notDerived = (preset: 'preview-h264@1.0.0' | 'poster@1.0.0') => async (_film: string, out: string) => ({ preset, file: out, ok: false, reason: 'not derived in this test' });
  const FAST: RegisterDeps = { derivePreview: notDerived('preview-h264@1.0.0'), derivePoster: notDerived('poster@1.0.0') };
  let runs = 0;
  async function register(quality: QualityName = 'draft') {
    const file = path.join(outDir(ID).final, quality === 'final' ? `${ID}.mp4` : `${ID}.${quality}.mp4`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${runs}`;
    fs.copyFileSync(fx.film, tmp);
    fs.renameSync(tmp, file);
    const input: RegisterInput = {
      project: ID,
      title: 'The Clean Test',
      archiveNumber: 900,
      runId: `run-${String(++runs).padStart(3, '0')}`,
      createdAt: AT,
      completedAt: AT,
      quality,
      profile: { version: '1.0.0', hash: 'profilehash' },
      shots: [{ id: 'S01', environment: 'lab', backend: 'threejs', frames: 30, key: 'key-s01', intermediateSha256: 'a'.repeat(64) }],
      specHash: 'spec-hash-1',
      scriptApproved: false,
      narration: null,
      audio: { present: true, integratedLufs: -14.2 },
      engine: { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: { qc: '1.0.0' } },
      encoder: {
        ffmpeg: 'ffmpeg test',
        buildconfHash: '0123456789abcdef',
        license: 'GPL-2.0-or-later',
        path: 'ffmpeg',
        video: 'review-h264@1.0.0',
        args: [],
        audio: 'audio-aac@1.0.0',
        color: 'legacy',
        metadataTags: false,
      },
      qc: { status: 'pass', production: { state: 'ready-for-review', blockers: [] }, qcEngine: 'qc@1.0.0' },
      film: {
        file,
        sha256: fileSha256(file),
        validation: { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] },
        facts: { width: fx.spec.format.width, height: fx.spec.format.height, fps: fx.timeline.fps, duration: fx.timeline.duration, frames: fx.timeline.totalFrames, audio: 'mix' },
      },
    };
    return registerVersion(input, FAST);
  }
  const dirOf = (v: number, q: QualityName = 'draft') => path.join(outDir(ID).outputs, versionDirName(v, q));

  it('invariants 2 and 3: never a pinned version, never a final; unpinned drafts keep the newest per tier (read from the catalogue)', async () => {
    expect(DRAFT_HISTORY_KEEP).toBe(5);
    await register(); // v1: delivered, so pinned
    await recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    await register(); // v2: approved, so pinned
    await updateCatalogue(ID, (c) => void approveVersion(c, 2, { by: 'desk', at: AT, hash: filmOf(versionOf(c, 2)!)!.sha256 }));
    await register(); // v3
    await register(); // v4
    await register('final'); // v5
    const cat = readCatalogue(ID)!;
    expect([1, 2, 3, 4, 5].map((v) => pinned(versionOf(cat, v)!))).toEqual([true, true, false, false, false]);
    // within the default budget (5 per tier) nothing goes
    expect((await planClean(ID, { categories: all('versions') })).remove).toEqual([]);
    // with a budget of one draft: v3 goes; v4 is the newest; v1 and v2 are pinned; the final is archived
    const plan = await planClean(ID, { categories: all('versions'), keep: 1 });
    expect(plan.remove.map((i) => [i.version, i.action])).toEqual([[3, 'prune']]);
    expect(Object.fromEntries(plan.keep.map((i) => [i.version, i.reason]))).toEqual({
      1: expect.stringContaining('pinned (delivered)'),
      2: expect.stringContaining('pinned (approved)'),
      4: expect.stringContaining('one of the newest 1 draft versions'),
      5: expect.stringContaining('finals are archived, never pruned'),
    });
    const dry = await cleanProject(ID, { categories: all('versions'), keep: 1, dryRun: true });
    expect(fs.existsSync(dirOf(3))).toBe(true);
    expect(dry.freed.versions).toBeGreaterThan(0);
    const r = await cleanProject(ID, { categories: all('versions'), keep: 1 });
    expect(r.removed.map((i) => i.version)).toEqual([3]);
    expect(r.freed.versions).toBe(dry.freed.versions);
    expect(fs.existsSync(dirOf(3))).toBe(false);
    for (const v of [1, 2, 4]) expect(fs.existsSync(dirOf(v)), `v${v}`).toBe(true);
    expect(fs.existsSync(dirOf(5, 'final'))).toBe(true);
    // the pruned entry stays in the catalogue, marked not present
    expect(versionOf(readCatalogue(ID), 3)!.outputs.every((o) => !o.present)).toBe(true);
    // even a budget of none keeps the pinned and the final
    await cleanProject(ID, { categories: all('versions'), keep: 0 });
    expect(fs.readdirSync(outDir(ID).outputs).sort()).toEqual([dirOf(1), dirOf(2), dirOf(5, 'final')].map((d) => path.basename(d)).sort());
  }, 120_000);

  // Regression (Graphify review of 3c4d82f, pull request 19, the same cause here): a plan listed the drafts registered in
  // another output directory at paths of this one, and applying it marked them not present
  it('plans the versions of this output directory alone, not those registered in another one of the checkout', async () => {
    const checkout = paths.root;
    paths.root = root;
    try {
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out-repeat'));
      await register(); // v1
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
      await register(); // v2
      await register(); // v3
      const plan = await planClean(ID, { categories: all('versions'), keep: 1 });
      expect([plan.remove.map((i) => i.version), plan.keep.map((i) => i.version)]).toEqual([[2], [3]]);
      const r = await cleanProject(ID, { categories: all('versions'), keep: 1 });
      expect([r.removed.map((i) => i.version), r.errors]).toEqual([[2], []]);
      expect(versionOf(readCatalogue(ID), 1)!.outputs.every((o) => o.present)).toBe(true);
    } finally {
      paths.root = checkout;
    }
  }, 60_000);

  it('removes an orphan version directory only when confirmed (--yes), never adopting it', async () => {
    await register();
    const orphan = path.join(outDir(ID).outputs, 'v0042-draft');
    fs.mkdirSync(orphan);
    fs.writeFileSync(path.join(orphan, 'film.mp4'), Buffer.alloc(1000));
    const r = await cleanProject(ID, { categories: all('versions') });
    expect(r.unconfirmed.map((i) => i.rel)).toEqual(['outputs/v0042-draft']);
    expect(r.unconfirmed[0].reason).toMatch(/a version directory without a catalogue entry.*removed only with confirmation/);
    expect(fs.existsSync(orphan)).toBe(true);
    expect(r.freed.versions).toBe(0);
    expect(cleanLines(r, all('versions'))).toContain('  1 unrecorded directory (1000 B): removed only with --yes');
    const yes = await cleanProject(ID, { categories: all('versions'), yes: true });
    expect(yes.removed.map((i) => i.rel)).toEqual(['outputs/v0042-draft']);
    expect(fs.existsSync(orphan)).toBe(false);
    expect(readCatalogue(ID)!.entries.map((e) => e.version)).toEqual([1]); // not adopted
    expect(fs.existsSync(dirOf(1))).toBe(true);
  }, 60_000);

  it('outbox: removes the staging of a version the catalogue lacks, or whose latest send to that target is confirmed; one no send records only when confirmed (--yes); keeps the rest', async () => {
    await register(); // v1
    const send = (target: 'claude-file' | 'claude-artifact', createdAt: string) =>
      recordDelivery(ID, 1, { transport: 'outbox', target, createdAt, manifestSha256: 'm'.repeat(64), files: [], location: {} });
    const confirm = (deliveryId: string) =>
      updateCatalogue(ID, (c) => {
        const d = versionOf(c, 1)!.deliveries.find((x) => x.id === deliveryId)!;
        d.retrieval = { ...d.retrieval, state: 'user-confirmed' };
      });
    const first = await send('claude-file', '2026-01-02T00:00:00.000Z');
    await confirm(first.id);
    // the same version staged again for the same target, not retrieved yet: the staging directory is the new send's
    const second = await send('claude-file', '2026-01-03T00:00:00.000Z');
    await recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {}, retrieval: { state: 'user-confirmed' } });
    const box = outDir(ID).outbox;
    for (const n of ['v0001-claude-file', 'v0001-claude-artifact', 'v0001-local', 'v0009-claude-file', 'notes']) {
      fs.mkdirSync(path.join(box, n), { recursive: true });
      fs.writeFileSync(path.join(box, n, 'f'), Buffer.alloc(100));
    }
    const removable = (p: Awaited<ReturnType<typeof planClean>>, confirm = false) =>
      p.remove
        .filter((i) => !!i.confirm === confirm)
        .map((i) => i.rel)
        .sort();
    let plan = await planClean(ID, { categories: all('outbox') });
    expect(removable(plan)).toEqual(['outbox/v0009-claude-file']);
    expect(Object.fromEntries(plan.keep.map((i) => [i.rel, i.reason]))).toEqual({
      'outbox/notes': expect.stringContaining('not an outbox staging directory'),
      // an earlier send to this target was confirmed; the latest one is not
      'outbox/v0001-claude-file': expect.stringContaining('the latest send of v0001 to claude-file is not-tested, not confirmed yet'),
    });
    expect(Object.fromEntries(plan.remove.filter((i) => i.confirm).map((i) => [i.rel, i.reason]))).toEqual({
      // a confirmed send to another target (or by another transport) is not this staging's
      'outbox/v0001-claude-artifact': expect.stringContaining('no outbox send of v0001 to claude-artifact is recorded'),
      'outbox/v0001-local': expect.stringContaining('no outbox send of v0001 to local is recorded'),
    });
    // once the latest send to claude-file is confirmed as retrieved
    await confirm(second.id);
    plan = await planClean(ID, { categories: all('outbox') });
    expect(removable(plan)).toEqual(['outbox/v0001-claude-file', 'outbox/v0009-claude-file']);
    const r = await cleanProject(ID, { categories: all('outbox') });
    expect(r.removed.map((i) => i.rel).sort()).toEqual(['outbox/v0001-claude-file', 'outbox/v0009-claude-file']);
    expect(fs.readdirSync(box).sort()).toEqual(['notes', 'v0001-claude-artifact', 'v0001-local']);
    expect(r.unconfirmed.map((i) => i.rel).sort()).toEqual(['outbox/v0001-claude-artifact', 'outbox/v0001-local']);
  }, 60_000);

  it('outbox: a staging named v<NNNN>-<target>-<6 hex> (fae deliver --transport=outbox, ADR-041) goes once its own send, or a later send to that target, is confirmed', async () => {
    await register(); // v1
    const box = outDir(ID).outbox;
    const rel = (n: string) => `${ID}/outbox/${n}`; // the stored path deliverVersion records as location.path
    const send = (n: string, createdAt: string, state: 'staged' | 'failed' = 'staged') =>
      recordDelivery(ID, 1, { transport: 'outbox', target: 'claude-file', createdAt, manifestSha256: 'm'.repeat(64), files: [], location: { path: rel(n) }, retrieval: { state } });
    const confirm = (deliveryId: string) =>
      updateCatalogue(ID, (c) => {
        const d = versionOf(c, 1)!.deliveries.find((x) => x.id === deliveryId)!;
        d.retrieval = { ...d.retrieval, state: 'user-confirmed' };
      });
    const failed = await send('v0001-claude-file-0a0a0a', '2026-01-01T00:00:00.000Z', 'failed');
    const first = await send('v0001-claude-file-1b1b1b', '2026-01-02T00:00:00.000Z');
    await confirm(first.id);
    const second = await send('v0001-claude-file-2c2c2c', '2026-01-03T00:00:00.000Z');
    // a staging whose record was never written (a crash between staging and the record): it is no send's
    const names = ['v0001-claude-file-0a0a0a', 'v0001-claude-file-1b1b1b', 'v0001-claude-file-2c2c2c', 'v0001-claude-file-3d3d3d'];
    for (const n of names) {
      fs.mkdirSync(path.join(box, n), { recursive: true });
      fs.writeFileSync(path.join(box, n, 'f'), Buffer.alloc(100));
    }
    let plan = await planClean(ID, { categories: all('outbox') });
    // the confirmed send's own staging goes although a later send to the same target is not confirmed yet
    expect(plan.remove.map((i) => [i.rel, !!i.confirm])).toEqual([
      ['outbox/v0001-claude-file-1b1b1b', false],
      ['outbox/v0001-claude-file-3d3d3d', true], // no send's: only when confirmed (its files may have been sent)
    ]);
    expect(plan.remove[1].reason).toContain('no outbox send of v0001 is recorded with this directory');
    expect(Object.fromEntries(plan.keep.map((i) => [i.rel, i.reason]))).toEqual({
      'outbox/v0001-claude-file-0a0a0a': expect.stringContaining(`its send ${failed.id} of v0001 to claude-file is failed, and the latest send to claude-file is staged`),
      'outbox/v0001-claude-file-2c2c2c': expect.stringContaining(`its send ${second.id} of v0001 to claude-file is staged`),
    });
    // once the latest send is confirmed, the failed send's staging is superseded as well; the unrecorded one stays,
    // until it is confirmed (DEL-7: it stayed for good before, whatever was asked)
    await confirm(second.id);
    const r = await cleanProject(ID, { categories: all('outbox') });
    expect(r.removed.map((i) => i.rel).sort()).toEqual(['outbox/v0001-claude-file-0a0a0a', 'outbox/v0001-claude-file-1b1b1b', 'outbox/v0001-claude-file-2c2c2c']);
    expect(fs.readdirSync(box)).toEqual(['v0001-claude-file-3d3d3d']);
    expect(cleanLines(r, all('outbox'))).toContain('  1 unrecorded directory (100 B): removed only with --yes');
    plan = await planClean(ID, { categories: all('outbox') });
    expect(plan.keep).toEqual([]);
    const yes = await cleanProject(ID, { categories: all('outbox'), yes: true });
    expect(yes.removed.map((i) => i.rel)).toEqual(['outbox/v0001-claude-file-3d3d3d']);
    expect(fs.readdirSync(box)).toEqual([]);
  }, 60_000);

  it('without a catalogue no version directory is an orphan: nothing goes, even with --yes (a pinned one cannot be told apart)', async () => {
    await register(); // v1: approved, so pinned
    await updateCatalogue(ID, (c) => void approveVersion(c, 1, { by: 'desk', at: AT, hash: filmOf(versionOf(c, 1)!)!.sha256 }));
    await register(); // v2
    const box = path.join(outDir(ID).outbox, 'v0001-claude-file');
    fs.mkdirSync(box, { recursive: true });
    // the catalogue is not there (a checkout without it, or deleted): every version directory has no entry
    fs.rmSync(catalogueFile(ID));
    const r = await cleanProject(ID, { categories: all('versions', 'outbox'), yes: true });
    expect(r.removed).toEqual([]);
    expect(r.errors).toEqual([]);
    for (const v of [1, 2]) expect(fs.existsSync(dirOf(v)), `v${v}`).toBe(true);
    expect(fs.existsSync(box)).toBe(true);
    expect(r.keep.find((i) => i.rel === 'outputs/v0001-draft')?.reason).toMatch(/has no catalogue \(no catalogue\.json\), so a pinned version cannot be told from an orphan/);
    expect(r.keep.find((i) => i.rel === 'outbox/v0001-claude-file')?.reason).toMatch(/has no catalogue/);
  }, 60_000);
});

describe('the projects tree', () => {
  it('refuses an output directory that belongs to another projects tree, as a run does (nothing is judged or removed)', async () => {
    // frames kept by a run of another tree, whose spec has another seed: judged against this tree's spec they read as stale
    const k = keptThreejs(S1, { facts: { seed: '999' } });
    const other = path.join(root, 'other-projects');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(outDir(ID).base, ORIGIN_FILE), fs.realpathSync(other) + '\n');
    await expect(cleanProject(ID, { categories: all('frames') })).rejects.toThrow(/belongs to the projects tree/);
    await expect(cleanProject(ID, { categories: all('frames'), dryRun: true })).rejects.toThrow(/belongs to the projects tree/);
    expect(pngs(k.dir)).toHaveLength(totalOf(S1));
    // an output directory with no origin yet is bound to this tree, as the first run binds it (not by a dry run, which
    // writes nothing)
    fs.rmSync(path.join(outDir(ID).base, ORIGIN_FILE));
    await cleanProject(ID, { categories: all(), dryRun: true });
    expect(fs.existsSync(path.join(outDir(ID).base, ORIGIN_FILE))).toBe(false);
    await cleanProject(ID, { categories: all() });
    expect(fs.readFileSync(path.join(outDir(ID).base, ORIGIN_FILE), 'utf8').trim()).toBe(fs.realpathSync(path.join(root, 'projects')));
  });
});

describe('the project id', () => {
  it('an id that is a path is refused before any directory is touched (no lock is taken outside the output directory)', async () => {
    // a directory beside output/, with a live run lock in it: the id `../elsewhere` names it through outDir
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    const holder = { pid: process.ppid, host: os.hostname(), token: '11111111-2222-3333-4444-555555555555', since: 'the test', started: processStart(process.ppid) };
    fs.writeFileSync(path.join(elsewhere, DIR_LOCK_FILE), JSON.stringify(holder));
    const before = fs.readdirSync(elsewhere);
    await expect(cleanProject('../elsewhere', { categories: all('frames'), lockWaitMs: 100 })).rejects.toThrow(/Invalid project id/);
    expect(fs.readdirSync(elsewhere)).toEqual(before);
  });
});

describe('file layout', () => {
  it('a release keeps the manifest: the record of what was deleted', async () => {
    const k = keptThreejs(S1);
    intermediate(S1, { frameKey: k.key });
    await cleanProject(ID, { categories: all('frames') });
    expect(fs.readdirSync(k.dir)).toEqual([FRAME_MANIFEST]);
  }, 60_000);
});
