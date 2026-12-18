/**
 * Encoding validation (src/engines/qc/video.ts, ADR-039) on tiny real encodes (72x128, one second): a good file passes
 * every check; a cut-off copy fails its container, frame count and decode; a file without faststart, at the wrong frame
 * rate, with the wrong soundtrack or without colour tags is caught by the check that names it; the HEVC and ProRes
 * expectations hold for files made with their presets (records only: neither is a default). The opt-in `fae_*` tags
 * (fae-tags@1.0.0, ADR-042) round-trip with use_metadata_tags and keep faststart; a ProRes file of another profile is
 * not the master. mp4Atoms on hand-made atoms.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DELIVERY_AUDIO_ARGS,
  HEVC_VIDEO_ARGS,
  INTERMEDIATE_ARGS,
  MASTER_PRORES_AUDIO_ARGS,
  MASTER_PRORES_VIDEO_ARGS,
  PREVIEW_AUDIO_ARGS,
  PREVIEW_SCALE,
  PREVIEW_VIDEO_ARGS,
  REVIEW_VIDEO_ARGS,
} from '../src/lib/media/encoding.js';
import { VIDEO_EXPECTATIONS, halfSize, mp4Atoms, validateVideo, type VideoCheckId, type VideoExpect, type VideoValidation } from '../src/engines/qc/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-video-validation-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const COMMENT = ['-metadata', 'comment=Produced with Future Archive Engine'];

/** A one-second test film: `fps` frames a second of a moving pattern at `size`, with a tone unless `audio` is false. */
function encode(name: string, args: string[], o: { fps?: number; size?: string; audio?: boolean | string[]; seconds?: number } = {}): string {
  const file = path.join(tmp, name);
  const seconds = o.seconds ?? 1;
  const input = ['-f', 'lavfi', '-i', `testsrc2=size=${o.size ?? '72x128'}:rate=${o.fps ?? 30}:duration=${seconds}`];
  const audioIn = o.audio === false ? [] : ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`];
  const audioArgs = o.audio === false ? ['-an'] : Array.isArray(o.audio) ? o.audio : DELIVERY_AUDIO_ARGS;
  execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', ...input, ...audioIn, ...args, ...audioArgs, ...(o.audio === false ? [] : ['-shortest']), file]);
  return file;
}

const FILM: Omit<VideoExpect, 'preset'> = { width: 72, height: 128, fps: 30, duration: 1, durationRange: { min: 1, max: 45 }, frames: 30, audio: 'mix', color: 'legacy' };
const status = (v: VideoValidation) => Object.fromEntries(v.checks.map((c) => [c.id, c.status])) as Record<VideoCheckId, string>;
const detail = (v: VideoValidation, id: VideoCheckId) => v.checks.find((c) => c.id === id)!.detail;

describe('validateVideo', () => {
  const good = encode('good.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30', ...COMMENT]);

  it('passes a film made with the review preset on every one of its fourteen checks', async () => {
    const v = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM }, { hash: true });
    expect(v.ok).toBe(true);
    expect(v.failed).toEqual([]);
    expect(v.version).toBe('video-validation@1.0.0');
    expect(v.checks.map((c) => c.id)).toEqual(['container', 'faststart', 'codec', 'resolution', 'fps', 'duration', 'frames', 'decode', 'audio', 'sync', 'colour', 'metadata', 'playback', 'integrity']);
    expect(v.facts.decode).toMatchObject({ mode: 'strict', code: 0, stderr: '', videoFrames: 30 });
    expect(v.facts.decode!.audioFrames).toHaveLength(1);
    expect(v.facts.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(v.facts.format).not.toHaveProperty('filename'); // the facts name no local path
    expect(detail(v, 'colour')).toContain('legacy pipeline; matrix not verifiable from tags');
    expect(detail(v, 'playback')).toContain('confirmed by a person');
    // Review fix: a hash with nothing to compare it with is not an integrity pass (it was reported as one)
    expect(v.checks.filter((c) => c.status !== 'pass').map((c) => [c.id, c.status])).toEqual([['integrity', 'skipped']]);
    expect(detail(v, 'integrity')).toBe(`sha256 ${v.facts.sha256} computed; no recorded value to compare it with`);
    // with the recorded hash every check passes; another hash fails integrity
    const recorded = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM, sha256: v.facts.sha256 });
    expect(recorded.checks.every((c) => c.status === 'pass')).toBe(true);
    expect(detail(recorded, 'integrity')).toBe(`sha256 ${v.facts.sha256} as recorded`);
    const wrong = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM, sha256: '0'.repeat(64) }, { decode: 'none' });
    expect(wrong.failed).toEqual(['integrity']);
  });

  it('fails a cut-off copy on its container (atoms past the end), frame count and decode', async () => {
    const bytes = fs.readFileSync(good);
    const cut = path.join(tmp, 'cut.mp4');
    fs.writeFileSync(cut, bytes.subarray(0, Math.floor(bytes.length * 0.6)));
    const v = await validateVideo(cut, { preset: 'review-h264@1.0.0', ...FILM });
    expect(v.ok).toBe(false);
    expect(v.failed).toEqual(expect.arrayContaining(['container', 'frames', 'decode', 'playback']));
    expect(detail(v, 'container')).toMatch(/atom "mdat" at \d+ declares \d+ bytes but \d+ remain: the file is truncated/);
    expect(v.facts.atoms!.complete).toBe(false);
  });

  it('flags a film whose moov comes after mdat, and does not require faststart of an intermediate', async () => {
    const noFaststart = REVIEW_VIDEO_ARGS.filter((a, i, all) => a !== '-movflags' && all[i - 1] !== '-movflags');
    const late = encode('late-moov.mp4', [...noFaststart, '-r', '30', ...COMMENT]);
    const v = await validateVideo(late, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' });
    expect(v.failed).toEqual(['faststart', 'playback']);
    expect(detail(v, 'faststart')).toMatch(/mdat comes before moov/);
    expect(detail(v, 'playback')).toBe('fails faststart');
    const shot = encode('shot.mp4', INTERMEDIATE_ARGS, { audio: false });
    const s = await validateVideo(shot, { preset: 'intermediate@1.0.0', frames: 30 }, { decode: 'none' });
    expect(s.ok).toBe(true);
    expect(status(s).faststart).toBe('skipped');
    expect(detail(s, 'faststart')).toMatch(/not required .*mdat, moov/);
    expect(detail(s, 'frames')).toBe('30 frames in the container header (not decoded)');
  });

  it('fails a film at another frame rate', async () => {
    const f25 = encode('fps25.mp4', [...REVIEW_VIDEO_ARGS, '-r', '25', ...COMMENT], { fps: 25 });
    const v = await validateVideo(f25, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' });
    expect(v.failed).toEqual(['fps', 'frames']);
    expect(detail(v, 'fps')).toBe('frame rate 25/1/25/1, expected 30');
  });

  it('expects one AAC 48 kHz stereo stream with the mix and no audio stream with --audio none', async () => {
    const silent = encode('silent.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30', ...COMMENT], { audio: false });
    const none = await validateVideo(silent, { preset: 'review-h264@1.0.0', ...FILM, audio: 'none' });
    expect(none.ok).toBe(true);
    expect(detail(none, 'audio')).toBe('no audio stream, as expected');
    expect(detail(none, 'sync')).toMatch(/^video starts at 0\.000 s; no audio$/);
    expect(none.facts.decode!.audioFrames).toEqual([]);
    const missing = await validateVideo(silent, { preset: 'review-h264@1.0.0', ...FILM, audio: 'mix' }, { decode: 'none' });
    expect(missing.failed).toEqual(['audio']);
    expect(detail(missing, 'audio')).toBe('0 audio streams, expected 1');
    const unwanted = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM, audio: 'none' }, { decode: 'none' });
    expect(unwanted.failed).toEqual(['audio']);
    const mono = encode('mono.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30', ...COMMENT], { audio: ['-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '1'] });
    const m = await validateVideo(mono, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' });
    expect(m.failed).toEqual(['audio']);
    expect(detail(m, 'audio')).toBe('audio rate 44100, expected 48000; channels 1, expected 2');
  });

  it('checks the colour tags, and says the matrix itself is not in them', async () => {
    const untaggedArgs = REVIEW_VIDEO_ARGS.slice(0, REVIEW_VIDEO_ARGS.indexOf('-colorspace'));
    const untagged = encode('untagged.mp4', [...untaggedArgs, '-r', '30', ...COMMENT]);
    const v = await validateVideo(untagged, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' });
    expect(v.failed).toEqual(['colour']);
    expect(detail(v, 'colour')).toBe(
      'matrix tag none, expected bt709; primaries none, expected bt709; transfer none, expected bt709; range none, expected tv; legacy pipeline; matrix not verifiable from tags',
    );
    const declared = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM, color: 'bt709@1.0.0' }, { decode: 'none' });
    expect(status(declared).colour).toBe('pass');
    expect(detail(declared, 'colour')).toBe('tags bt709/bt709/bt709, range tv; bt709@1.0.0 pipeline; pixel matrix not verifiable from the file');
  });

  it('requires the comment tag of a film, and opted-in tags with their recorded values', async () => {
    const bare = encode('bare.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30']);
    expect((await validateVideo(bare, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' })).failed).toEqual(['metadata']);
    const tagged = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM, tags: { comment: 'something else' } }, { decode: 'none' });
    expect(detail(tagged, 'metadata')).toBe('tag comment is "Produced with Future Archive Engine", expected "something else"');
    expect(detail(await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'none' }), 'metadata')).toMatch(/no opted-in tags \(sidecar only\)$/);
  });

  it('round-trips the fae_* tags with use_metadata_tags and keeps faststart; without the flag the muxer drops them', async () => {
    const tags = { fae_project: 'testbed-x', fae_run: '2026-12-18T10-00-00-000Z', fae_downgrades: 'quality-tier:final>draft;backend-fallback:S02 cycles>threejs' };
    const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
    // as composeArgs writes them: the comment, then -movflags naming faststart again (the last -movflags wins), then the tags
    const tagged = encode('tagged.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30', ...COMMENT, '-movflags', '+faststart+use_metadata_tags', ...meta]);
    const v = await validateVideo(tagged, { preset: 'review-h264@1.0.0', ...FILM, tags }, { decode: 'none' });
    expect(v.failed).toEqual([]);
    expect(status(v).faststart).toBe('pass');
    expect(detail(v, 'metadata')).toMatch(/3 opted-in tag\(s\) as recorded$/);
    expect(v.facts.format?.tags).toMatchObject({ ...tags, comment: 'Produced with Future Archive Engine' });
    expect(mp4Atoms(tagged).atoms.map((a) => a.type)).toEqual(['ftyp', 'moov', 'free', 'mdat']);
    // a value other than the recorded one fails the check
    const wrong = await validateVideo(tagged, { preset: 'review-h264@1.0.0', ...FILM, tags: { ...tags, fae_run: 'another-run' } }, { decode: 'none' });
    expect(wrong.failed).toEqual(['metadata']);
    expect(detail(wrong, 'metadata')).toBe('tag fae_run is "2026-12-18T10-00-00-000Z", expected "another-run"');
    // without use_metadata_tags the mp4 muxer keeps only the keys it knows: the fae_* tags are not in the file
    const dropped = encode('tags-dropped.mp4', [...REVIEW_VIDEO_ARGS, '-r', '30', ...COMMENT, ...meta]);
    const d = await validateVideo(dropped, { preset: 'review-h264@1.0.0', ...FILM, tags }, { decode: 'none' });
    expect(d.failed).toEqual(['metadata']);
    expect(detail(d, 'metadata')).toMatch(/^tag fae_project is missing/);
  });

  it('checks a preview at half the film size within H.264 level 3.1, and a stream beyond the level it declares', async () => {
    const preview = encode('preview.mp4', ['-vf', PREVIEW_SCALE, ...PREVIEW_VIDEO_ARGS, '-r', '30'], { audio: PREVIEW_AUDIO_ARGS });
    expect(halfSize(1080, 1920)).toEqual({ width: 540, height: 960 });
    const v = await validateVideo(preview, { preset: 'preview-h264@1.0.0', ...FILM });
    expect(v.ok).toBe(true);
    expect(detail(v, 'resolution')).toMatch(/^36x64 /);
    expect(detail(v, 'codec')).toBe('h264 High level 31 yuv420p (avc1)');
    // 1920x1080 is 8,160 macroblocks a frame; level 3.1 allows 3,600 (x264 encodes it anyway, labelled 3.1)
    const big = encode('beyond-level.mp4', ['-frames:v', '2', ...PREVIEW_VIDEO_ARGS], { size: '1920x1080', audio: PREVIEW_AUDIO_ARGS });
    const b = await validateVideo(big, { preset: 'preview-h264@1.0.0' }, { decode: 'none' });
    expect(b.failed).toEqual(['codec', 'playback']);
    expect(detail(b, 'codec')).toBe('1920x1080 is 8160 macroblocks a frame; level 3.1 allows 3600');
  });

  it('keeps every expectation frozen to its last field (a changed rule is a new validation version)', () => {
    const delivery = VIDEO_EXPECTATIONS['delivery-h264@1.0.0'];
    for (const o of [VIDEO_EXPECTATIONS, delivery, delivery.video, delivery.video.level, delivery.audio, delivery.colour, VIDEO_EXPECTATIONS['master-prores@1.0.0'].colour])
      expect(Object.isFrozen(o)).toBe(true);
    expect(() => ((delivery.video as { pixFmt: string }).pixFmt = 'yuv444p')).toThrow(TypeError);
    expect(delivery.video.pixFmt).toBe('yuv420p');
  });

  it('holds the HEVC and ProRes expectations for files made with their presets (neither is ever a default)', async () => {
    expect(VIDEO_EXPECTATIONS['hevc@1.0.0']).toMatchObject({ video: { codec: 'hevc', profile: 'Main', tag: 'hvc1' }, faststart: true });
    expect(VIDEO_EXPECTATIONS['master-prores@1.0.0']).toMatchObject({ brand: 'qt  ', video: { codec: 'prores', profile: 'HQ', tag: 'apch', pixFmt: 'yuv422p10le' }, audio: { codec: 'pcm_s24le' } });
    const hevc = encode('hevc.mp4', [...HEVC_VIDEO_ARGS, '-r', '30', '-x265-params', 'log-level=error', ...COMMENT]);
    const h = await validateVideo(hevc, { preset: 'hevc@1.0.0', ...FILM });
    expect(h.failed).toEqual([]);
    const master = encode('master.mov', [...MASTER_PRORES_VIDEO_ARGS, '-r', '30'], { audio: MASTER_PRORES_AUDIO_ARGS });
    const m = await validateVideo(master, { preset: 'master-prores@1.0.0', ...FILM });
    expect(m.failed).toEqual([]);
    expect(detail(m, 'faststart')).toMatch(/not required for master-prores@1\.0\.0/);
    // a ProRes file is not a delivery film
    expect((await validateVideo(master, { preset: 'delivery-h264@1.0.0', ...FILM }, { decode: 'none' })).failed).toEqual(expect.arrayContaining(['container', 'codec', 'audio']));
    // nor is ProRes 422 (profile 2) the HQ master the preset makes
    const standard = encode('master-422.mov', [...MASTER_PRORES_VIDEO_ARGS.map((a, i, all) => (all[i - 1] === '-profile:v' ? '2' : a)), '-r', '30'], { audio: MASTER_PRORES_AUDIO_ARGS });
    const s = await validateVideo(standard, { preset: 'master-prores@1.0.0', ...FILM }, { decode: 'none' });
    // (playback follows the codec: a stream other than the preset's is not known to play where the master is used)
    expect(s.failed).toEqual(['codec', 'playback']);
    expect(detail(s, 'codec')).toMatch(/Standard/);
  });

  it('never throws for a missing or unreadable file: the container check fails and the rest is skipped or failed', async () => {
    const missing = await validateVideo(path.join(tmp, 'nope.mp4'), { preset: 'delivery-h264@1.0.0', ...FILM });
    expect(missing.failed).toEqual(['container']);
    expect(detail(missing, 'container')).toBe('the file does not exist');
    expect(missing.checks.filter((c) => c.id !== 'container').every((c) => c.status === 'skipped')).toBe(true);
    const text = path.join(tmp, 'text.mp4');
    fs.writeFileSync(text, 'not a film\n');
    const t = await validateVideo(text, { preset: 'delivery-h264@1.0.0', ...FILM });
    expect(t.ok).toBe(false);
    expect(t.failed).toEqual(expect.arrayContaining(['container', 'codec', 'playback']));
    await expect(validateVideo(good, { preset: 'mp3@1.0.0' as never })).rejects.toThrow(/no expectation for preset "mp3@1.0.0"/);
  });

  // Review fix: ffprobe's error named the file with its directory (facts.probeError and the container detail), so a
  // record that keeps a validation carried a local path
  it('names the file by its base name in the tool messages it keeps, never its directory', async () => {
    const dir = path.join(tmp, 'some', 'local', 'place');
    fs.mkdirSync(dir, { recursive: true });
    const text = path.join(dir, 'unreadable.mp4');
    fs.writeFileSync(text, 'not a film\n');
    for (const decode of ['strict', 'qc', 'none'] as const) {
      const v = await validateVideo(text, { preset: 'delivery-h264@1.0.0', ...FILM }, { decode });
      expect(v.facts.probeError, decode).toMatch(/unreadable\.mp4/);
      expect(JSON.stringify({ facts: v.facts, checks: v.checks }), decode).not.toContain(dir);
      expect(detail(v, 'container')).toContain('unreadable.mp4');
    }
  });

  it('keeps the decode QC has always run in its qc mode (first video stream counted)', async () => {
    const v = await validateVideo(good, { preset: 'review-h264@1.0.0', ...FILM }, { decode: 'qc' });
    expect(v.ok).toBe(true);
    expect(v.facts.decode).toEqual({ mode: 'qc', code: 0, stderr: '', videoFrames: 30, audioFrames: [] });
  });
});

describe('mp4Atoms', () => {
  const atom = (type: string, body: Buffer | number, size?: number) => {
    const b = Buffer.isBuffer(body) ? body : Buffer.alloc(body);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(size ?? 8 + b.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, b]);
  };
  const file = (name: string, ...parts: Buffer[]) => {
    const f = path.join(tmp, name);
    fs.writeFileSync(f, Buffer.concat(parts));
    return f;
  };

  it('reads 32-bit, 64-bit and to-the-end sizes and the major brand', () => {
    const large = Buffer.alloc(16 + 4);
    large.writeUInt32BE(1, 0);
    large.write('mdat', 4, 'latin1');
    large.writeBigUInt64BE(20n, 8);
    const f = file('atoms.mp4', atom('ftyp', Buffer.from('isom\0\0\x02\0isomiso2', 'latin1')), atom('free', 0), large, atom('moov', 12, 0));
    const scan = mp4Atoms(f);
    expect(scan.complete).toBe(true);
    expect(scan.brand).toBe('isom');
    expect(scan.atoms.map((a) => [a.type, a.size, a.header])).toEqual([
      ['ftyp', 24, 8],
      ['free', 8, 8],
      ['mdat', 20, 16],
      ['moov', 20, 8],
    ]);
  });

  it('reports a truncated last atom, a cut-off header and bytes that are no atom', () => {
    const cut = mp4Atoms(file('cut.mp4', atom('ftyp', Buffer.from('qt  \0\0\0\0', 'latin1')), atom('mdat', 10, 100)));
    expect(cut).toMatchObject({ complete: false, brand: 'qt  ', error: 'atom "mdat" at 16 declares 100 bytes but 18 remain: the file is truncated' });
    expect(mp4Atoms(file('short.mp4', atom('ftyp', 4), Buffer.from([0, 0, 0]))).error).toBe('3 byte(s) at 12 are too few for an atom header: the file is truncated');
    expect(mp4Atoms(file('junk.mp4', Buffer.from([0, 0, 0, 16, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0]))).error).toMatch(/^no atom type at 0/);
    expect(mp4Atoms(file('tiny.mp4', atom('free', 0, 4))).error).toBe('atom "free" at 0: size 4 is smaller than its own header');
  });
});
