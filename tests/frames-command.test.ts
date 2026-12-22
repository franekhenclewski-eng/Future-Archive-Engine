/**
 * `fae frames` (src/cli/commands/frames.ts; ADR-037): the kept-frame folders of a project per tier and shot, reported
 * without changing anything: verified and damaged frames, recorded inputs that no longer match the project, a release by
 * the retention rule, and a Cycles folder written before Part VI (a version-1 manifest: no recorded inputs).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { outDir } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY, QUALITY_VERSIONS, profileHash } from '../src/engines/render/index.js';
import { payloadHashOf } from '../src/engines/render/host/index.js';
import { describeFolder, frameFolders } from '../src/cli/commands/frames.js';
import { closeFrames, FRAME_MANIFEST, frameName, prepareFrames, recordFrame, releaseFrames, type FrameSetSpec } from '../src/lib/media/frames.js';
import { pngShape } from './frame-helpers.js';

const ID = 'testbed-cinematic-reference';
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', ID, 'project.json'), 'utf8')));
const timeline = buildTimeline(spec);
const totalOf = (shot: string) => timeline.shots.find((s) => s.id === shot)!.renderFrames;
const draft = QUALITY.draft;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-frames-cmd-'));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const frame = (f: number, tag = 'a') => pngShape(draft.width, draft.height, `${tag}${String(f).padStart(4, '0')}`);

beforeAll(() => {
  vi.stubEnv('FAE_OUTPUT_DIR', tmp);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A complete Three.js frame set of `shot` at draft whose recorded inputs are the project's (or `facts` over them). */
function keptThreejs(shot: string, facts: Record<string, string> = {}): string {
  const dir = path.join(outDir(ID).frames, 'draft', shot);
  const s = spec.shots.find((x) => x.id === shot)!;
  const set: FrameSetSpec = {
    key: `key-${shot}`,
    facts: {
      renderFrames: String(totalOf(shot)),
      fps: String(spec.format.fps),
      seed: String(spec.seed),
      qualityProfile: `${QUALITY_VERSIONS.draft} ${profileHash(draft)}`,
      payloadHash: payloadHashOf(spec, s, draft),
      models: 'none',
      chromium: 'test',
      gl: 'test',
      ...facts,
    },
    backend: 'threejs',
    shot,
    quality: 'draft',
    width: draft.width,
    height: draft.height,
    fps: spec.format.fps,
    total: totalOf(shot),
    channels: 'rgba',
    runId: 'run-1',
  };
  prepareFrames(dir, set);
  for (let f = 0; f < set.total; f++) {
    const png = frame(f);
    fs.writeFileSync(path.join(dir, frameName(f)), png);
    recordFrame(dir, f, set.key, { sha256: sha(png), bytes: png.length, runId: 'run-1' });
  }
  closeFrames(dir);
  return dir;
}

const reportOf = (shot: string, backend = 'threejs', o: { hash?: boolean } = {}) => frameFolders(ID, 'draft', o).find((r) => r.shot === shot && r.backend === backend)!;

describe('fae frames: the kept frames of a project, read-only', () => {
  it('reports a complete set whose recorded inputs match the project, and what it cannot re-check', () => {
    keptThreejs('S03');
    const r = reportOf('S03');
    const total = totalOf('S03');
    expect(r.inspection).toMatchObject({ total, reusable: total, missing: [], corrupt: [], failed: [], stale: false });
    expect(r.stale).toEqual([]);
    expect(r.unchecked).toEqual(expect.arrayContaining(['chromium', 'gl']));
    expect(describeFolder(r)[0]).toMatch(new RegExp(`S03 +draft +threejs ${total}/${total} verified, 0 missing, [\\d.]+ MB; runs: run-1`));
  });

  it('a damaged frame is reported, and nothing in the folder changes; --fast checks sizes only', () => {
    const dir = path.join(outDir(ID).frames, 'draft', 'S03');
    fs.writeFileSync(path.join(dir, frameName(2)), frame(2, 'b')); // same size, other bytes
    const manifest = sha(fs.readFileSync(path.join(dir, FRAME_MANIFEST)));
    const listing = fs.readdirSync(dir).sort();
    const r = reportOf('S03');
    expect(r.inspection.corrupt).toEqual([2]);
    expect(describeFolder(r).some((l) => /damaged: f0002/.test(l))).toBe(true);
    expect(sha(fs.readFileSync(path.join(dir, FRAME_MANIFEST)))).toBe(manifest);
    expect(fs.readdirSync(dir).sort()).toEqual(listing);
    expect(sha(fs.readFileSync(path.join(dir, frameName(2))))).toBe(sha(frame(2, 'b')));
    expect(reportOf('S03', 'threejs', { hash: false }).inspection.corrupt).toEqual([]);
  });

  it('names the recorded inputs that no longer match the project', () => {
    keptThreejs('S05', { seed: '999', fps: '24' });
    const r = reportOf('S05');
    expect(r.stale).toEqual(
      expect.arrayContaining([{ fact: 'seed', was: '999', now: String(spec.seed) }, ...(spec.format.fps !== 24 ? [{ fact: 'fps', was: '24', now: String(spec.format.fps) }] : [])]),
    );
    expect(describeFolder(r).some((l) => /stale: .*seed 999 → /.test(l))).toBe(true);
  });

  it('says when retention released the frames', () => {
    const dir = keptThreejs('S07');
    releaseFrames(dir, 'key-S07', 'until-shot-verified');
    const r = reportOf('S07');
    expect(r.inspection.released).toMatchObject({ reason: 'until-shot-verified', frames: totalOf('S07') });
    expect(describeFolder(r)[0]).toMatch(/released after verification \(retain: until-shot-verified, .*\): \d+ frames deleted/);
  });

  it('a manifest with entries of the wrong type is reported, not a crash (they count as absent)', () => {
    const dir = path.join(outDir(ID).frames, 'draft', 'S09');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, FRAME_MANIFEST),
      JSON.stringify({ schema: 'fae.frames/2', key: 'k', width: draft.width, height: draft.height, backend: 'threejs', frames: {}, failed: { [frameName(1)]: null }, facts: { seed: 7 }, runs: [] }),
    );
    const r = reportOf('S09');
    expect(r.inspection.failed).toEqual([]);
    expect(r.stale).toEqual([]);
    expect(() => describeFolder(r)).not.toThrow();
    expect(describeFolder(r)[0]).toMatch(/S09 +draft +threejs +0\/\d+ verified/);
  });

  it('a Cycles folder written before Part VI: its records count, its inputs cannot be compared', () => {
    const dir = path.join(outDir(ID).base, 'cycles', 'draft', 'S03', 'frames');
    fs.mkdirSync(dir, { recursive: true });
    const frames: Record<string, { sha256: string; bytes: number }> = {};
    for (const f of [0, 1]) {
      const png = pngShape(162, 288, `c${f}`, 8, 2);
      fs.writeFileSync(path.join(dir, frameName(f)), png);
      frames[frameName(f)] = { sha256: sha(png), bytes: png.length };
    }
    fs.writeFileSync(path.join(dir, FRAME_MANIFEST), JSON.stringify({ key: 'v1-key', width: 162, height: 288, frames }));
    const r = reportOf('S03', 'cycles');
    expect(r.inspection).toMatchObject({ total: totalOf('S03'), recorded: 2, reusable: 2 });
    expect(r.inspection.missing).toHaveLength(totalOf('S03') - 2);
    expect(r.unchecked[0]).toBe('every input (the frames were recorded before their inputs were)');
    // the shot does not ask for Cycles, so no render uses the folder (RES-6)
    expect(r.stale).toEqual([{ fact: 'backend', was: 'cycles', now: 'threejs' }]);
    expect(describeFolder(r)).toContain('        stale: backend cycles → threejs (no render uses these frames; fae clean frees them)');
    expect(describeFolder(r)[0]).toMatch(/S03 +draft +cycles +2\/\d+ verified/);
  });
});
