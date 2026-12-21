/**
 * The kept-frames library (src/lib/media/frames.ts, ADR-037): version-1 manifests upgraded, key changes discarding a
 * whole set with the difference of its recorded inputs, damaged frames deleted, the writer's key guard (R2), failed-frame
 * records, the batched manifest flush and what a crash loses, PNG layout checks, and the read-only inspection.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closeFrames,
  describeKeyDiff,
  describeSequence,
  flushManifest,
  forgetFrames,
  FRAME_MANIFEST,
  FRAME_RESUME_CAPABLE,
  FRAME_SCHEMA,
  FrameKeyMismatchError,
  frameIndex,
  frameName,
  frameRangeRefusal,
  frameResumeCapable,
  inspectFrames,
  keyDiff,
  manifestSha256,
  pngComplete,
  pngImageHash,
  prepareFrames,
  readManifest,
  recordFailedFrame,
  recordFrame,
  recordFrameFile,
  releaseFrames,
  samePicture,
  upgradeManifest,
  validateSequence,
  writeFrame,
  type FrameSetSpec,
} from '../src/lib/media/frames.js';
import { canaryFrame } from '../src/engines/render/host/render-shot.js';
import { framePng, pngShape, splitImageData, withText } from './frame-helpers.js';

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-frames-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) {
    closeFramesQuietly(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
});
function closeFramesQuietly(d: string) {
  try {
    closeFrames(d);
  } catch {
    // a test that left another writer's key on disk
  }
}

const W = 8;
const H = 4;
const set = (o: Partial<FrameSetSpec> = {}): FrameSetSpec => ({
  key: 'k1',
  facts: { runtimeHash: 'a1', fps: '30' },
  backend: 'threejs',
  shot: 'S01',
  quality: 'draft',
  width: W,
  height: H,
  fps: 30,
  total: 6,
  channels: 'rgba',
  runId: 'run-a',
  ...o,
});
/** Render frames into `dir` as the Three.js writer does (atomic file, then a record). */
function renderInto(dir: string, s: FrameSetSpec, frames: number[], payload = (f: number) => `frame ${f}`) {
  for (const f of frames) recordFrame(dir, f, s.key, writeFrame(dir, f, pngShape(s.width, s.height, payload(f)), s.runId));
  closeFrames(dir);
}
const listing = (dir: string) => fs.readdirSync(dir).sort();

describe('frames: names, capability table and PNG layout', () => {
  it('names frames f0000.png … and reads the number back', () => {
    expect(frameName(42)).toBe('f0042.png');
    expect(frameIndex('f0042.png')).toBe(42);
    expect(frameIndex('f12345.png')).toBe(12345);
    expect(frameIndex('frames.json')).toBeNull();
    expect(frameIndex('.f0001.png.run-a.fae-tmp')).toBeNull();
  });

  it('marks a Three.js tier resume-capable only where its seek gate passed (draft, final), every Cycles tier, frozen', () => {
    for (const q of ['draft', 'preview', 'high', 'final']) {
      expect(frameResumeCapable('cycles', q)).toBe(true);
    }
    // tests/frame-seek-determinism.test.ts ran at draft and final; preview and high wait for their run
    expect(frameResumeCapable('threejs', 'draft')).toBe(true);
    expect(frameResumeCapable('threejs', 'final')).toBe(true);
    expect(frameResumeCapable('threejs', 'preview')).toBe(false);
    expect(frameResumeCapable('threejs', 'high')).toBe(false);
    expect(frameResumeCapable('threejs', 'nonsense')).toBe(false);
    expect(Object.isFrozen(FRAME_RESUME_CAPABLE) && Object.isFrozen(FRAME_RESUME_CAPABLE.threejs)).toBe(true);
    expect(frameResumeCapable('threejs', 'preview', { threejs: { preview: true }, cycles: {} })).toBe(true);
  });

  it('rejects a frame of another bit depth or colour type when the layout is asked for (depth/channel mix)', () => {
    const rgba = pngShape(W, H);
    expect(pngComplete(rgba, W, H)).toBe(true);
    expect(pngComplete(rgba, W, H, 8, 'rgba')).toBe(true);
    expect(pngComplete(rgba, W, H, 8, 'rgb')).toBe(false);
    expect(pngComplete(pngShape(W, H, 'x', 16, 6), W, H, 8, 'rgba')).toBe(false);
    expect(pngComplete(pngShape(W, H, 'x', 8, 2), W, H, 8, 'rgb')).toBe(true);
    expect(pngComplete(rgba, W + 2, H)).toBe(false);
    expect(pngComplete(rgba.subarray(0, rgba.length - 6), W, H)).toBe(false);
  });

  it('walks the chunks: IHDR first, image data, IEND last and at the end; a forged or broken structure is no frame', () => {
    const real = pngShape(W, H);
    const head = real.subarray(0, 8 + 25); // signature and the IHDR chunk
    const iend = real.subarray(real.length - 12);
    const chunk = (len: number, type: string, data: string | Buffer) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(len);
      return Buffer.concat([n, Buffer.from(type, 'latin1'), Buffer.from(data), Buffer.alloc(4)]);
    };
    const notFrames = {
      'the text IEND at the end, no image data': Buffer.concat([head, Buffer.from('no image data in here'), Buffer.from('IEND'), Buffer.alloc(4)]),
      'IHDR and IEND only': Buffer.concat([head, iend]),
      'a chunk running past the end': Buffer.concat([head, chunk(4096, 'IDAT', 'x'), iend]),
      'an IHDR of 17 bytes': Buffer.concat([real.subarray(0, 8), chunk(17, 'IHDR', Buffer.concat([head.subarray(16, 29), Buffer.alloc(4)])), chunk(1, 'IDAT', 'x'), iend]),
      'IEND before the image data': Buffer.concat([head, iend, chunk(1, 'IDAT', 'x'), iend]),
      'an IEND with data': Buffer.concat([head, chunk(1, 'IDAT', 'x'), chunk(4, 'IEND', 'tail')]),
      'bytes after IEND': Buffer.concat([real, Buffer.from('x')]),
      'an IDAT with no data': Buffer.concat([head, chunk(0, 'IDAT', ''), iend]),
    };
    for (const [what, buf] of Object.entries(notFrames)) expect(pngComplete(buf, W, H), what).toBe(false);
    // no image data is no picture either: pngImageHash agrees
    expect(pngImageHash(notFrames['an IDAT with no data'])).toBeNull();
    // the frames the engine writes: zlib frames like the runtime's, Blender's text chunks and split image data, ffmpeg's
    const frame = framePng(W, H, 3);
    for (const png of [real, frame, withText(frame, 'Date', '2026/12/20'), splitImageData(withText(frame, 'RenderTime', '00:01.25'))]) {
      expect(pngComplete(png, W, H, 8, 'rgba')).toBe(true);
    }
    const dir = tmp();
    const out = path.join(dir, 'ffmpeg.png');
    const ff = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x32', '-frames:v', '1', out], { encoding: 'utf8' });
    expect(ff.status, ff.stderr).toBe(0);
    expect(pngComplete(fs.readFileSync(out), 64, 32, 8, 'rgb')).toBe(true);
  });

  it('never records or reuses a frame of another layout, and treats a layout change as another set', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    // a frame file of the right size but RGB in an RGBA set: not recorded
    fs.writeFileSync(path.join(dir, frameName(0)), pngShape(W, H, 'rgb', 8, 2));
    expect(recordFrameFile(dir, 0, s.key, s.runId)).toBe(false);
    // a 16-bit frame that somehow got a record (its hash matches): dropped and deleted at the next prepare
    const deep = pngShape(W, H, 'deep', 16, 6);
    fs.writeFileSync(path.join(dir, frameName(1)), deep);
    recordFrame(dir, 1, s.key, { sha256: sha(deep), bytes: deep.length, runId: s.runId });
    closeFrames(dir);
    const again = prepareFrames(dir, s);
    expect(again.reused).toEqual([]);
    expect(again.discarded).toEqual(expect.arrayContaining([frameName(0), frameName(1)]));
    // the same key declared RGB: every frame of the RGBA set is discarded, and the log names the channels
    renderInto(dir, s, [0, 1, 2]);
    const rgb = prepareFrames(dir, set({ channels: 'rgb', runId: 'run-b' }));
    expect(rgb.stale).toBe(true);
    expect(rgb.reused).toEqual([]);
    expect(rgb.keyDiff?.changes).toContainEqual({ fact: 'channels', was: 'rgba', now: 'rgb' });
  });
});

describe('frames: version-1 manifests', () => {
  it('reads a version-1 manifest, upgrades it in memory, and keeps its verified frames under the same key', () => {
    const dir = tmp();
    const f0 = pngShape(W, H, 'v1 frame', 8, 2);
    fs.writeFileSync(path.join(dir, frameName(0)), f0);
    fs.writeFileSync(path.join(dir, FRAME_MANIFEST), JSON.stringify({ key: 'cyc', width: W, height: H, frames: { [frameName(0)]: { sha256: sha(f0), bytes: f0.length } } }));
    const m = readManifest(dir)!;
    expect(m.schema).toBe(FRAME_SCHEMA);
    expect(m.backend).toBe('cycles');
    expect(m.facts).toEqual({});
    expect(m.total).toBe(0);
    expect(m.runs).toEqual(['v1']);
    expect(m.frames[frameName(0)]).toEqual({ sha256: sha(f0), bytes: f0.length, runId: 'v1' });
    const prep = prepareFrames(dir, set({ key: 'cyc', backend: 'cycles', channels: 'rgb', total: 2, facts: { source: 's1' } }));
    expect(prep.reused).toEqual([0]);
    expect(prep.missing).toEqual([1]);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, FRAME_MANIFEST), 'utf8'));
    expect(disk.schema).toBe(FRAME_SCHEMA);
    expect(disk.channels).toBe('rgb');
    expect(disk.runs).toEqual(['v1']);
  });

  it('discards a version-1 set whose key changed and says its inputs were not recorded', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, frameName(0)), pngShape(W, H));
    fs.writeFileSync(path.join(dir, FRAME_MANIFEST), JSON.stringify({ key: 'old', width: W, height: H, frames: {} }));
    const prep = prepareFrames(dir, set({ key: 'new' }));
    expect(prep.stale).toBe(true);
    expect(prep.keyDiff?.recorded).toBe(false);
    expect(describeKeyDiff(prep.keyDiff!)).toContain('recorded no inputs');
  });

  it('trusts nothing in a folder whose manifest has another schema', () => {
    expect(upgradeManifest({ schema: 'fae.frames/9', key: 'k', width: 1, height: 1, frames: {} })).toBeNull();
    expect(upgradeManifest('not a manifest')).toBeNull();
    const dir = tmp();
    fs.writeFileSync(path.join(dir, frameName(0)), pngShape(W, H));
    fs.writeFileSync(path.join(dir, FRAME_MANIFEST), JSON.stringify({ schema: 'fae.frames/9', key: 'k1', width: W, height: H, frames: {} }));
    const prep = prepareFrames(dir, set());
    expect(prep.reused).toEqual([]);
    expect(prep.discarded).toContain(frameName(0));
  });
  it('drops the malformed entries of a version-2 manifest: a failure, an input, a release of the wrong type count as absent', () => {
    const m = upgradeManifest({
      schema: FRAME_SCHEMA,
      key: 'k1',
      width: W,
      height: H,
      total: -3,
      frames: { [frameName(0)]: { sha256: 'a', bytes: 1, runId: 'r' }, [frameName(1)]: { sha256: 5, bytes: 1 } },
      failed: {
        [frameName(1)]: null,
        [frameName(2)]: { error: 'x', attempts: '2', at: 't' },
        [frameName(3)]: { error: 'boom', attempts: 2, at: 't' },
        'junk.png': { error: 'x', attempts: 1, at: 't' },
      },
      facts: { seed: 7, fps: '30', models: null },
      released: 'yes',
      runs: ['r', 3],
    })!;
    expect(Object.keys(m.frames)).toEqual([frameName(0)]);
    expect(m.failed).toEqual({ [frameName(3)]: { error: 'boom', attempts: 2, at: 't' } });
    expect(m.facts).toEqual({ fps: '30' });
    expect(m.released).toBeUndefined();
    expect(m.total).toBe(0);
    expect(m.runs).toEqual(['r']);
    // a well-formed release stays
    const release = { at: 't', reason: 'until-shot-verified', frames: 6, manifestSha256: 'abc' };
    expect(upgradeManifest({ schema: FRAME_SCHEMA, key: 'k1', width: W, height: H, frames: {}, released: release })!.released).toEqual(release);
  });
});

describe('frames: keys', () => {
  it('discards every frame of another key and reports which recorded inputs changed (KeyDiff)', () => {
    const dir = tmp();
    const a = set();
    prepareFrames(dir, a);
    renderInto(dir, a, [0, 1, 2, 3]);
    const b = set({ key: 'k2', facts: { runtimeHash: 'b2', fps: '30', seed: '7' }, runId: 'run-b' });
    const prep = prepareFrames(dir, b);
    expect(prep.stale).toBe(true);
    expect(prep.reused).toEqual([]);
    expect(prep.missing).toEqual([0, 1, 2, 3, 4, 5]);
    expect(prep.discarded).toEqual(expect.arrayContaining([0, 1, 2, 3].map(frameName)));
    expect(prep.keyDiff).toEqual({
      was: 'k1',
      now: 'k2',
      recorded: true,
      changes: [
        { fact: 'runtimeHash', was: 'a1', now: 'b2' },
        { fact: 'seed', was: null, now: '7' },
      ],
    });
    expect(describeKeyDiff(prep.keyDiff!)).toBe('runtimeHash a1 → b2; seed (none) → 7');
    expect(listing(dir)).toEqual([FRAME_MANIFEST]);
    expect(readManifest(dir)!.runs).toEqual([]);
  });

  it('discards a set of another size, and names the size in the difference', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    renderInto(dir, set(), [0]);
    const prep = prepareFrames(dir, set({ width: 16, height: 8 }));
    expect(prep.stale).toBe(true);
    expect(prep.keyDiff!.changes).toEqual([{ fact: 'size', was: `${W}x${H}`, now: '16x8' }]);
    // the manifest now describes the new set: against it nothing differs
    expect(keyDiff(readManifest(dir)!, set({ width: 16, height: 8 })).changes).toEqual([]);
  });

  it('keeps the verified frames of the same set and the runs that wrote them', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    renderInto(dir, set(), [0, 1, 2]);
    const prep = prepareFrames(dir, set({ runId: 'run-b' }));
    expect(prep.stale).toBe(false);
    expect(prep.reused).toEqual([0, 1, 2]);
    expect(prep.missing).toEqual([3, 4, 5]);
    expect(readManifest(dir)!.runs).toEqual(['run-a']);
    renderInto(dir, set({ runId: 'run-b' }), [3]);
    expect(readManifest(dir)!.runs).toEqual(['run-a', 'run-b']);
  });
});

describe('frames: damaged frames', () => {
  it('deletes a recorded frame whose file changed, and renders it again', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    renderInto(dir, set(), [0, 1, 2]);
    fs.writeFileSync(path.join(dir, frameName(1)), pngShape(W, H, 'changed after recording'));
    fs.writeFileSync(path.join(dir, frameName(2)), pngShape(W, H, 'frame 2').subarray(0, 20));
    const prep = prepareFrames(dir, set());
    expect(prep.reused).toEqual([0]);
    expect(prep.missing).toEqual([1, 2, 3, 4, 5]);
    expect(listing(dir)).toEqual([frameName(0), FRAME_MANIFEST]);
  });

  it('validateSequence re-hashes before an encode: damaged frames lose record and file, unrecorded frame files go', () => {
    const dir = tmp();
    const s = set({ total: 3 });
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2]);
    fs.writeFileSync(path.join(dir, frameName(7)), pngShape(W, H, 'beyond the shot'));
    const ok = validateSequence(dir, s);
    expect(ok).toMatchObject({ ok: true, count: 3, missing: [], corrupt: [], extra: [frameName(7)], stale: false });
    expect(ok.manifestSha256).toBe(sha(fs.readFileSync(path.join(dir, FRAME_MANIFEST))));
    expect(ok.manifestSha256).toBe(manifestSha256(dir));
    fs.writeFileSync(path.join(dir, frameName(2)), pngShape(W, H, 'tampered'));
    const bad = validateSequence(dir, s);
    expect(bad).toMatchObject({ ok: false, count: 2, missing: [], corrupt: [2] });
    expect(describeSequence(bad)).toContain('damaged f0002');
    expect(fs.existsSync(path.join(dir, frameName(2)))).toBe(false);
    expect(readManifest(dir)!.frames[frameName(2)]).toBeUndefined();
    expect(validateSequence(dir, set({ key: 'other', total: 3 })).stale).toBe(true);
  });
});

describe('frames: the writer key guard (R2)', () => {
  it('refuses to record a frame into a folder prepared for another key', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    // another writer (a look-dev tool, a second run) prepares the folder for its own key
    prepareFrames(dir, set({ key: 'k-other', runId: 'run-b' }));
    const rec = writeFrame(dir, 0, pngShape(W, H), 'run-a');
    expect(() => recordFrame(dir, 0, 'k1', rec)).toThrow(FrameKeyMismatchError);
    expect(() => recordFrameFile(dir, 0, 'k1', 'run-a')).toThrow(FrameKeyMismatchError);
    expect(() => recordFailedFrame(dir, 0, 'k1', 'x')).toThrow(FrameKeyMismatchError);
    expect(readManifest(dir)!.key).toBe('k-other');
    expect(readManifest(dir)!.frames).toEqual({});
  });

  it('never overwrites another writer’s manifest with pending records: the flush fails and forgets them', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    recordFrame(dir, 0, 'k1', writeFrame(dir, 0, pngShape(W, H), 'run-a'));
    // another process prepares the folder meanwhile (its manifest is written on disk, not through this process)
    const theirs = JSON.stringify({ ...readManifest(dir), key: 'k-theirs', frames: {} });
    fs.writeFileSync(path.join(dir, FRAME_MANIFEST), theirs);
    expect(() => flushManifest(dir)).toThrow(FrameKeyMismatchError);
    expect(fs.readFileSync(path.join(dir, FRAME_MANIFEST), 'utf8')).toBe(theirs);
    // the pending records are gone: nothing is written later either
    expect(() => closeFrames(dir)).not.toThrow();
    expect(fs.readFileSync(path.join(dir, FRAME_MANIFEST), 'utf8')).toBe(theirs);
  });

  it('refuses a folder nobody prepared, and a frame outside the shot', () => {
    const dir = tmp();
    expect(() => recordFrame(dir, 0, 'k1', { sha256: 'x', bytes: 1, runId: 'run-a' })).toThrow(FrameKeyMismatchError);
    prepareFrames(dir, set());
    expect(() => recordFrame(dir, 6, 'k1', { sha256: 'x', bytes: 1, runId: 'run-a' })).toThrow(RangeError);
    expect(() => prepareFrames(dir, set({ runId: 'run a/b' }))).toThrow(/run id/);
  });
});

/** A Blender failure as render-shot.ts words it (X19 R2g): its exception comes after more than 500 characters of traceback. */
const BLENDER_FAILURE = `blender failed for S03 (exit 1): Blender 5.0.1 | Traceback (most recent call last): | ${'  File "/srv/fae/src/engines/cycles/blender/render_contract.py", line 669, in main | '.repeat(6)}TypeError: 'str' object cannot be interpreted as an integer | Blender quit`;

describe('frames: failed frames', () => {
  it("X19 O6: keeps a long error's start and its end (the exception), within 500 characters", () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    expect(BLENDER_FAILURE.slice(0, 500)).not.toContain('TypeError');
    const { error } = recordFailedFrame(dir, 0, s.key, BLENDER_FAILURE);
    expect(error.length).toBeLessThanOrEqual(500);
    expect(error.startsWith('blender failed for S03 (exit 1)')).toBe(true);
    expect(error, 'the exception line is lost').toContain("TypeError: 'str' object cannot be interpreted as an integer");
    expect(readManifest(dir)!.failed[frameName(0)]!.error).toBe(error);
  });

  it('records each failure at once, counts the attempts across attempts, and clears them when the frame renders', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1]);
    expect(recordFailedFrame(dir, 2, s.key, 'browser closed').attempts).toBe(1);
    // flushed at once (an error path): on disk before any close
    expect(readManifest(dir)!.failed[frameName(2)]).toMatchObject({ error: 'browser closed', attempts: 1 });
    expect(recordFailedFrame(dir, 2, s.key, 'browser closed again').attempts).toBe(2);
    // a failed frame's record and file are not trusted
    expect(recordFailedFrame(dir, 1, s.key, 'late failure').attempts).toBe(1);
    expect(readManifest(dir)!.frames[frameName(1)]).toBeUndefined();
    const prep = prepareFrames(dir, set({ runId: 'run-b' }));
    expect(prep.failed).toEqual([1, 2]);
    expect(prep.missing).toEqual([1, 2, 3, 4, 5]);
    expect(readManifest(dir)!.failed[frameName(2)].attempts).toBe(2);
    renderInto(dir, set({ runId: 'run-b' }), [2]);
    expect(readManifest(dir)!.failed[frameName(2)]).toBeUndefined();
    // a key change forgets the failures with the frames
    expect(prepareFrames(dir, set({ key: 'k2' })).failed).toEqual([]);
  });
  it('keeps the failure records of the same key when every frame is discarded (a render again from frame 0)', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2]);
    recordFailedFrame(dir, 3, s.key, 'browser closed');
    recordFailedFrame(dir, 3, s.key, 'browser closed');
    // a tier that cannot seek, or an overlap canary that did not match, renders the shot again from frame 0
    const again = prepareFrames(dir, set({ runId: 'run-b' }), { discard: true });
    expect(again.reused).toEqual([]);
    expect(again.failed).toEqual([3]);
    expect(readManifest(dir)!.failed[frameName(3)]).toMatchObject({ attempts: 2 });
    expect(recordFailedFrame(dir, 3, s.key, 'browser closed').attempts).toBe(3);
  });
});

describe('frames: batched manifest flush', () => {
  it('writes the manifest every 8 records, not at every frame', () => {
    const dir = tmp();
    const s = set({ total: 20 });
    prepareFrames(dir, s);
    for (let f = 0; f < 7; f++) recordFrame(dir, f, s.key, writeFrame(dir, f, pngShape(W, H, `f${f}`), s.runId));
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(0);
    recordFrame(dir, 7, s.key, writeFrame(dir, 7, pngShape(W, H, 'f7'), s.runId));
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(8);
    recordFrame(dir, 8, s.key, writeFrame(dir, 8, pngShape(W, H, 'f8'), s.runId));
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(8);
    closeFrames(dir);
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(9);
  });

  it('writes the manifest once 2 s have passed since the last write', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    recordFrame(dir, 0, s.key, writeFrame(dir, 0, pngShape(W, H, 'a'), s.runId));
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(0);
    vi.setSystemTime(new Date('2026-12-17T10:00:02.500Z'));
    recordFrame(dir, 1, s.key, writeFrame(dir, 1, pngShape(W, H, 'b'), s.runId));
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(2);
  });

  it('leaves no temporary file beside a written frame', () => {
    const dir = tmp();
    prepareFrames(dir, set());
    renderInto(dir, set(), [0, 1]);
    expect(listing(dir).filter((f) => f.endsWith('.fae-tmp'))).toEqual([]);
  });

  // a child process records 10 frames (flushed at 8) and then dies: SIGKILL loses the last 2 records, whose files the
  // next prepare deletes; ending through the synchronous exit hooks (the signal handler's path) loses none
  const child = (dir: string, how: 'kill' | 'exit-hooks') => {
    const script = path.join(dir, '..', `${path.basename(dir)}-writer.mts`);
    const lib = pathToFileURL(path.resolve('src/lib/media/frames.ts')).href;
    const hooks = pathToFileURL(path.resolve('src/core/exit-hooks.ts')).href;
    fs.writeFileSync(
      script,
      `import { prepareFrames, recordFrame, writeFrame } from ${JSON.stringify(lib)};
import { runSyncExitHooks } from ${JSON.stringify(hooks)};
const [dir, how] = process.argv.slice(2);
const png = (f: number) => {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(${W}, 0); ihdr.writeUInt32BE(${H}, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from('frame ' + f)), chunk('IEND', Buffer.alloc(0))]);
};
const set = { key: 'k-crash', backend: 'threejs' as const, shot: 'S01', quality: 'draft', width: ${W}, height: ${H}, fps: 30, total: 12, channels: 'rgba' as const, runId: 'run-a' };
prepareFrames(dir, set);
for (let f = 0; f < 10; f++) recordFrame(dir, f, set.key, writeFrame(dir, f, png(f), set.runId));
if (how === 'kill') process.kill(process.pid, 'SIGKILL');
runSyncExitHooks();
process.exit(0);
`,
    );
    dirs.push(script);
    // node itself (with the tsx loader), so the SIGKILL reaches the process that writes, not a wrapper
    return spawnSync(process.execPath, ['--import', 'tsx', script, dir, how], { encoding: 'utf8', timeout: 60_000, cwd: path.join(import.meta.dirname, '..') });
  };
  const crashSet = set({ key: 'k-crash', total: 12, facts: {} });

  it('a crash after a batched flush loses only the unflushed records; their files are deleted, never trusted', () => {
    const dir = tmp();
    const r = child(dir, 'kill');
    expect(r.signal).toBe('SIGKILL');
    expect(Object.keys(readManifest(dir)!.frames).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(frameName));
    expect(fs.existsSync(path.join(dir, frameName(9)))).toBe(true);
    const prep = prepareFrames(dir, { ...crashSet, runId: 'run-b' });
    expect(prep.reused).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(prep.missing).toEqual([8, 9, 10, 11]);
    expect(prep.discarded.sort()).toEqual([frameName(8), frameName(9)]);
  }, 60_000);

  it('the synchronous exit hooks flush the pending records when the process ends through runSyncExitHooks (the signal handler’s path once it runs them)', () => {
    const dir = tmp();
    const r = child(dir, 'exit-hooks');
    expect(r.status).toBe(0);
    expect(Object.keys(readManifest(dir)!.frames)).toHaveLength(10);
    expect(prepareFrames(dir, { ...crashSet, runId: 'run-b' }).reused).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  }, 60_000);
});

describe('frames: inspection, re-render ranges and release', () => {
  it('inspectFrames reports damaged, missing, failed and unrecorded frames and changes nothing', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2, 3]);
    recordFailedFrame(dir, 4, s.key, 'boom');
    fs.writeFileSync(path.join(dir, frameName(2)), pngShape(W, H, 'changed'));
    fs.writeFileSync(path.join(dir, frameName(5)), pngShape(W, H, 'unrecorded'));
    fs.writeFileSync(path.join(dir, 'junk.tmp'), 'x');
    const before = listing(dir).map((f) => `${f}:${sha(fs.readFileSync(path.join(dir, f)))}`);
    const i = inspectFrames(dir, s);
    expect(i).toMatchObject({ stale: false, total: 6, recorded: 4, reusable: 3, corrupt: [2], missing: [2, 4, 5], failed: [4] });
    expect(i.unrecorded).toEqual([frameName(5), 'junk.tmp']);
    expect(i.bytes).toBeGreaterThan(0);
    const fast = inspectFrames(dir, s, { hash: false });
    // sizes only: a same-size change is not seen without the hash
    expect(fast.reusable).toBe(4);
    const stale = inspectFrames(dir, set({ key: 'k9', facts: { runtimeHash: 'z' } }));
    expect(stale.stale).toBe(true);
    expect(stale.reusable).toBe(0);
    expect(stale.keyDiff!.changes).toContainEqual({ fact: 'runtimeHash', was: 'a1', now: 'z' });
    expect(inspectFrames(path.join(dir, 'none'))).toMatchObject({ manifest: null, total: 0, bytes: 0 });
    expect(listing(dir).map((f) => `${f}:${sha(fs.readFileSync(path.join(dir, f)))}`)).toEqual(before);
  });

  it('inspectFrames counts a frame deleted while it reads (a render releasing the set meanwhile) as damaged, never throws', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2, 3]);
    // inspectFrames holds no lock: the file goes between its stat and its read (the folder listing stats it first)
    const statSync = fs.statSync.bind(fs);
    let stats = 0;
    const spy = vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const st = (statSync as (...a: unknown[]) => fs.Stats)(p, ...rest);
      if (String(p).endsWith(frameName(2)) && ++stats === 2) fs.rmSync(p);
      return st;
    }) as typeof fs.statSync);
    try {
      const i = inspectFrames(dir, s);
      expect(i).toMatchObject({ reusable: 3, corrupt: [2], missing: [2, 4, 5] });
    } finally {
      spy.mockRestore();
    }
  });

  it('releases the frames of a verified shot and keeps a record of the release', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2, 3, 4, 5]);
    const sum = validateSequence(dir, s).manifestSha256;
    const freed = releaseFrames(dir, s.key, 'until-shot-verified');
    expect(freed).toBeGreaterThan(0);
    expect(listing(dir)).toEqual([FRAME_MANIFEST]);
    const m = readManifest(dir)!;
    expect(m.frames).toEqual({});
    expect(m.released).toMatchObject({ reason: 'until-shot-verified', frames: 6, manifestSha256: sum });
    expect(() => releaseFrames(dir, 'k-other', 'always')).toThrow(FrameKeyMismatchError);
    // the next render of the shot starts from frame 0 and forgets the release
    const prep = prepareFrames(dir, set({ runId: 'run-b' }));
    expect(prep.missing).toEqual([0, 1, 2, 3, 4, 5]);
    expect(readManifest(dir)!.released).toBeUndefined();
  });

  it('refuses a selected-frame re-render on released, stale, missing or incomplete frames', () => {
    const dir = tmp();
    const s = set();
    const range = { first: 2, last: 3 };
    expect(frameRangeRefusal(inspectFrames(dir, s), 'S05', range)).toMatch(/S05 has no kept frames/);
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2, 3, 4]);
    expect(frameRangeRefusal(inspectFrames(dir, s), 'S05', range)).toBe('frames of S05 are incomplete outside 2-3 (missing f0005); re-render the shot');
    renderInto(dir, s, [5]);
    expect(frameRangeRefusal(inspectFrames(dir, s), 'S05', range)).toBeNull();
    expect(frameRangeRefusal(inspectFrames(dir, s), 'S05', { first: 4, last: 6 })).toMatch(/outside S05 \(frames 0-5\)/);
    expect(frameRangeRefusal(inspectFrames(dir, set({ key: 'k2', facts: { runtimeHash: 'b2', fps: '30' } })), 'S05', range)).toMatch(
      /^the kept frames of S05 are stale \(runtimeHash a1 → b2\); render it whole$/,
    );
    releaseFrames(dir, s.key, 'until-shot-verified');
    expect(frameRangeRefusal(inspectFrames(dir, s), 'S05', range)).toBe('frames of S05 were deleted after verification (retain: until-shot-verified); re-render the shot');
  });

  it('forgetFrames drops frames for a re-render and returns their records (the determinism canary)', () => {
    const dir = tmp();
    const s = set();
    prepareFrames(dir, s);
    renderInto(dir, s, [0, 1, 2, 3, 4, 5]);
    const old = forgetFrames(dir, [2, 3], s.key);
    expect([...old.keys()]).toEqual([2, 3]);
    expect(old.get(2)!.sha256).toBe(sha(pngShape(W, H, 'frame 2')));
    expect(fs.existsSync(path.join(dir, frameName(2)))).toBe(false);
    expect(readManifest(dir)!.frames[frameName(3)]).toBeUndefined();
    expect(() => forgetFrames(dir, [1], 'k-other')).toThrow(FrameKeyMismatchError);
  });
});

describe('frames: the picture hash of the determinism canary', () => {
  it('is equal for the same picture with other metadata or other chunks, differs for other pixels, null for a non-PNG', () => {
    const a = framePng(16, 8, 3);
    const dated = withText(a, 'Date', '2026/12/17 19:49:20');
    expect(sha(dated)).not.toBe(sha(a));
    expect(pngImageHash(dated)).toBe(pngImageHash(a));
    expect(pngImageHash(splitImageData(a))).toBe(pngImageHash(a));
    expect(pngImageHash(framePng(16, 8, 4))).not.toBe(pngImageHash(a));
    expect(pngImageHash(Buffer.from('not a png'))).toBeNull();
    expect(pngImageHash(a.subarray(0, a.length - 12))).toBeNull();
  });

  it('forgetFrames keeps each dropped file’s picture hash; samePicture compares pictures, else files', () => {
    const dir = tmp();
    const s = set({ width: 16, height: 8 });
    prepareFrames(dir, s);
    for (const f of [0, 1, 2]) recordFrame(dir, f, s.key, writeFrame(dir, f, withText(framePng(16, 8, f), 'Date', 'first render'), s.runId));
    closeFrames(dir);
    const old = forgetFrames(dir, [1], s.key).get(1)!;
    expect(old.image).toBe(pngImageHash(framePng(16, 8, 1)));
    // rendered again: the same picture with another render date is the same frame; another picture is not
    expect(samePicture(old, withText(framePng(16, 8, 1), 'Date', 'second render'))).toBe(true);
    expect(samePicture(old, framePng(16, 8, 2))).toBe(false);
    // no picture hash (the old file was not a readable PNG): the file hashes decide
    expect(samePicture({ sha256: sha('x'), bytes: 1, runId: 'r' }, Buffer.from('x'))).toBe(true);
    expect(samePicture({ sha256: sha('x'), bytes: 1, runId: 'r' }, Buffer.from('y'))).toBe(false);
  });
});

describe('frames: the overlap canary frame', () => {
  const m = (frames: number[]) => ({ frames: Object.fromEntries(frames.map((f) => [frameName(f), { sha256: 'x', bytes: 1, runId: 'r' }])) });
  it('is the last recorded frame before the first frame to render, else the last recorded frame', () => {
    expect(canaryFrame(m([0, 1, 2, 3, 4]), [5, 6, 7])).toBe(4);
    expect(canaryFrame(m([0, 1, 3, 4, 5, 6]), [2, 7])).toBe(1);
    expect(canaryFrame(m([5, 6]), [0, 1, 2])).toBe(6);
    expect(canaryFrame(m([0, 1]), [])).toBe(1);
    expect(canaryFrame(m([]), [0])).toBeNull();
  });
});
