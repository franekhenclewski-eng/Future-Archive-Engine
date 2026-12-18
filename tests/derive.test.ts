/**
 * The files derived from a registered film (src/pipeline/derive.ts, ADR-040) on a tiny real film (72x128, two seconds,
 * composed by the production compose): the preview is half the film's size with the same frames and soundtrack and
 * passes its validation; the poster is one full-size PNG of the frame asked for; a derived file that cannot be made,
 * or that fails its validation, leaves no file and says why.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POSTER_DEFAULT_AT, REVIEW_VIDEO_ARGS } from '../src/lib/media/encoding.js';
import { probe } from '../src/lib/media/ffmpeg.js';
import { halfSize } from '../src/engines/qc/index.js';
import { derivePoster, derivePreview, posterTime, type FilmFacts } from '../src/pipeline/derive.js';
import { composeFixture, type ComposedFixture } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-derive-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

let fx: ComposedFixture;
let facts: FilmFacts;
beforeAll(async () => {
  fx = await composeFixture(path.join(tmp, 'film'), { encode: 'review' });
  facts = { width: fx.spec.format.width, height: fx.spec.format.height, fps: fx.timeline.fps, duration: fx.timeline.duration, frames: fx.timeline.totalFrames, audio: 'mix' };
}, 60_000);

describe('derivePreview', () => {
  it('makes a half-size preview with every frame and the soundtrack, validated with every stream decoded', async () => {
    const out = path.join(tmp, 'preview.mp4');
    const d = await derivePreview(fx.film, out, facts);
    expect(d).toMatchObject({ preset: 'preview-h264@1.0.0', file: out, ok: true });
    expect(d.reason).toBeUndefined();
    const v = d.validation!;
    expect(v.ok).toBe(true);
    expect(v.failed).toEqual([]);
    expect(v.preset).toBe('preview-h264@1.0.0');
    const half = halfSize(facts.width, facts.height);
    expect(half).toEqual({ width: 36, height: 64 });
    expect(v.facts.video).toMatchObject({ codec_name: 'h264', profile: 'High', width: half.width, height: half.height });
    expect(v.facts.decode).toMatchObject({ mode: 'strict', code: 0, videoFrames: facts.frames });
    expect(v.facts.audio).toHaveLength(1);
    expect(v.facts.sha256).toMatch(/^[0-9a-f]{64}$/);
    // the file on disk is the file that was validated
    const p = await probe(out);
    expect(p.streams.find((s) => s.codec_type === 'video')).toMatchObject({ width: 36, height: 64 });
    expect(Number(p.format.duration)).toBeCloseTo(facts.duration, 1);
  }, 60_000);

  it('makes a silent preview of a film without a soundtrack', async () => {
    const silent = path.join(tmp, 'silent.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=72x128:rate=30:duration=1', ...REVIEW_VIDEO_ARGS, '-r', '30', '-an', silent]);
    const out = path.join(tmp, 'silent-preview.mp4');
    const d = await derivePreview(silent, out, { width: 72, height: 128, fps: 30, duration: 1, frames: 30, audio: 'none' });
    expect(d.ok).toBe(true);
    expect(d.validation!.facts.audio).toEqual([]);
    expect(d.validation!.checks.find((c) => c.id === 'audio')!.status).toBe('pass');
  }, 60_000);

  it('keeps no preview that fails its validation, and says which checks failed', async () => {
    const out = path.join(tmp, 'wrong.mp4');
    // the film has 60 frames: a preview expected to have 90 is not the preview of this film
    const d = await derivePreview(fx.film, out, { ...facts, frames: facts.frames + 30, duration: facts.duration + 1 });
    expect(d.ok).toBe(false);
    expect(d.validation!.ok).toBe(false);
    expect(d.validation!.failed).toEqual(expect.arrayContaining(['frames']));
    expect(d.reason).toMatch(/^it failed its validation \(.*frames.*\)/);
    expect(fs.existsSync(out)).toBe(false);
  }, 60_000);

  it('reports a film it cannot read, names no local directory and leaves no file', async () => {
    const out = path.join(tmp, 'none.mp4');
    fs.writeFileSync(out, 'left by an earlier try');
    const d = await derivePreview(path.join(tmp, 'no-such-film.mp4'), out, facts);
    expect(d.ok).toBe(false);
    expect(d.validation).toBeUndefined();
    expect(d.reason).toMatch(/^the encode failed: /);
    expect(d.reason).toContain('no-such-film.mp4');
    expect(d.reason).not.toContain(tmp);
    expect(fs.existsSync(out)).toBe(false);
  }, 60_000);
});

describe('derivePoster', () => {
  it('makes one full-size RGB PNG, validated', async () => {
    const out = path.join(tmp, 'poster.png');
    const d = await derivePoster(fx.film, out, facts);
    expect(d).toMatchObject({ preset: 'poster@1.0.0', file: out, ok: true });
    expect(d.validation!.ok).toBe(true);
    expect(d.validation!.facts.video).toMatchObject({ codec_name: 'png', width: facts.width, height: facts.height });
    expect(d.validation!.facts.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(out).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }, 60_000);

  it('takes the frame at the time asked for: two times in a moving film give two pictures', async () => {
    const early = await derivePoster(fx.film, path.join(tmp, 'poster-early.png'), facts, 0.1);
    const late = await derivePoster(fx.film, path.join(tmp, 'poster-late.png'), facts, 1.7);
    const again = await derivePoster(fx.film, path.join(tmp, 'poster-again.png'), facts, 0.1);
    expect(early.ok && late.ok && again.ok).toBe(true);
    expect(early.validation!.facts.sha256).not.toBe(late.validation!.facts.sha256);
    expect(again.validation!.facts.sha256).toBe(early.validation!.facts.sha256); // the same frame again: the same bytes
  }, 60_000);

  it('keeps no poster of the wrong size', async () => {
    const out = path.join(tmp, 'poster-wrong.png');
    const d = await derivePoster(fx.film, out, { ...facts, width: 1080, height: 1920 });
    expect(d.ok).toBe(false);
    expect(d.validation!.failed).toContain('resolution');
    expect(fs.existsSync(out)).toBe(false);
  }, 60_000);
});

describe('posterTime', () => {
  const film = { duration: 10, fps: 30 };
  it('defaults to POSTER_DEFAULT_AT of the film', () => {
    expect(POSTER_DEFAULT_AT).toBe(0.4);
    expect(posterTime(film)).toBeCloseTo(4, 6);
  });
  it('keeps a time inside the film: never before its start, never after its last frame', () => {
    expect(posterTime(film, 2.5)).toBe(2.5);
    expect(posterTime(film, -3)).toBe(0);
    expect(posterTime(film, 99)).toBeCloseTo(10 - 1 / 30, 6);
    expect(posterTime(film, Number.NaN)).toBe(0);
    expect(posterTime({ duration: 0, fps: 0 })).toBe(0);
  });
});
