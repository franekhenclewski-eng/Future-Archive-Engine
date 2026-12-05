/** Frame-level resumption of Cycles shots (src/engines/cycles/resume.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_MANIFEST, frameKey, frameName, glbContentHash, pngComplete, prepareFrames, readManifest, recordFrame } from '../src/engines/cycles/resume.js';

/** Minimal PNG-shaped bytes: signature, IHDR with the size, a payload, IEND (pngComplete checks exactly these). */
function png(w: number, h: number, payload = 'x'): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from(payload)), chunk('IEND', Buffer.alloc(0))]);
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fae-resume-'));
const write = (dir: string, f: number, buf: Buffer) => fs.writeFileSync(path.join(dir, frameName(f)), buf);

describe('cycles resume: PNG integrity', () => {
  it('accepts a complete PNG of the expected size only', () => {
    const ok = png(54, 96);
    expect(pngComplete(ok, 54, 96)).toBe(true);
    expect(pngComplete(ok, 108, 192)).toBe(false); // another resolution (profile)
    expect(pngComplete(ok.subarray(0, ok.length - 10), 54, 96)).toBe(false); // truncated (killed while writing)
    expect(pngComplete(Buffer.from('not a png at all, but long enough to have a header and more bytes'), 54, 96)).toBe(false);
  });
});

describe('cycles resume: frame folder', () => {
  it('starts clean, records frames as Blender reports them and resumes from the first missing one', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'stale.png'), 'old');
    const first = prepareFrames(dir, 'k1', 5, 54, 96);
    expect(first.missing).toEqual([0, 1, 2, 3, 4]);
    expect(first.discarded).toEqual(['stale.png']);
    for (const f of [0, 1, 2]) {
      write(dir, f, png(54, 96, `frame${f}`));
      expect(recordFrame(dir, f)).toBe(true);
    }
    write(dir, 3, png(54, 96).subarray(0, 30)); // the attempt died while writing frame 3
    expect(recordFrame(dir, 3)).toBe(false);
    const again = prepareFrames(dir, 'k1', 5, 54, 96);
    expect(again.reused).toEqual([0, 1, 2]);
    expect(again.missing).toEqual([3, 4]);
    expect(again.discarded).toEqual([frameName(3)]);
    expect(fs.readFileSync(path.join(dir, frameName(1)), 'latin1')).toContain('frame1');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('never mixes outputs of different inputs or sizes', () => {
    const dir = tmp();
    prepareFrames(dir, 'k1', 3, 54, 96);
    write(dir, 0, png(54, 96));
    recordFrame(dir, 0);
    expect(prepareFrames(dir, 'k2', 3, 54, 96)).toMatchObject({ reused: [], missing: [0, 1, 2] }); // a changed input
    expect(fs.existsSync(path.join(dir, frameName(0)))).toBe(false);
    write(dir, 0, png(54, 96));
    recordFrame(dir, 0);
    expect(prepareFrames(dir, 'k2', 3, 108, 192).reused).toEqual([]); // another render size
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects a recorded frame whose file changed afterwards', () => {
    const dir = tmp();
    prepareFrames(dir, 'k', 2, 54, 96);
    write(dir, 0, png(54, 96, 'a'));
    recordFrame(dir, 0);
    write(dir, 0, png(54, 96, 'b')); // same size, valid PNG, different pixels
    expect(prepareFrames(dir, 'k', 2, 54, 96).missing).toEqual([0, 1]);
    expect(readManifest(dir)!.frames).toEqual({});
    expect(fs.readdirSync(dir)).toEqual([FRAME_MANIFEST]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('cycles resume: key', () => {
  it('changes with any input file or fact', () => {
    const dir = tmp();
    const a = path.join(dir, 'scene.json');
    const b = path.join(dir, 'set.glb');
    fs.writeFileSync(a, '{"camera":1}');
    fs.writeFileSync(b, glb([Buffer.from('texture')], [0]));
    const k = frameKey([a, b], { source: 's1', blender: '4.5.17' });
    expect(frameKey([a, b], { blender: '4.5.17', source: 's1' })).toBe(k); // fact order does not matter
    expect(frameKey([a, b], { source: 's2', blender: '4.5.17' })).not.toBe(k);
    expect(frameKey([a, b], { source: 's1', blender: '4.5.18' })).not.toBe(k);
    fs.writeFileSync(b, glb([Buffer.from('texture, edited')], [0]));
    expect(frameKey([a, b], { source: 's1', blender: '4.5.17' })).not.toBe(k);
    fs.writeFileSync(b, glb([Buffer.from('texture')], [0]));
    fs.writeFileSync(a, '{"camera":2}');
    expect(frameKey([a, b], { source: 's1', blender: '4.5.17' })).not.toBe(k);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/** A GLB whose images sit in the binary buffer in the given order (as GLTFExporter writes them as they finish). */
function glb(images: Buffer[], order: number[]): Buffer {
  const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
  const parts: Buffer[] = [];
  const imageView: number[] = [];
  let offset = 0;
  for (const i of order) {
    imageView[i] = views.length;
    views.push({ buffer: 0, byteOffset: offset, byteLength: images[i].length });
    const padded = Buffer.concat([images[i], Buffer.alloc((4 - (images[i].length % 4)) % 4)]);
    parts.push(padded);
    offset += padded.length;
  }
  const bin = Buffer.concat(parts);
  const json = {
    asset: { version: '2.0' },
    images: images.map((_, i) => ({ mimeType: 'image/png', bufferView: imageView[i] })),
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  head.writeUInt32LE(js.length, 12);
  head.write('JSON', 16, 'latin1');
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.write('BIN\0', 4, 'latin1');
  return Buffer.concat([head, js, binHead, bin]);
}

describe('GLB content hash (regression: every resume discarded all frames)', () => {
  const imgs = [Buffer.from('first texture'), Buffer.from('second, longer texture'), Buffer.from('third')];

  it('is the same for the same content in another buffer order, where the bytes differ', () => {
    const a = glb(imgs, [0, 1, 2]);
    const b = glb(imgs, [2, 0, 1]);
    expect(a.equals(b)).toBe(false);
    expect(glbContentHash(a)).toBe(glbContentHash(b));
  });

  it('changes when any content changes, or when images swap roles', () => {
    const a = glbContentHash(glb(imgs, [0, 1, 2]));
    expect(glbContentHash(glb([imgs[0], Buffer.from('second, edited texture'), imgs[2]], [0, 1, 2]))).not.toBe(a);
    expect(glbContentHash(glb([imgs[1], imgs[0], imgs[2]], [0, 1, 2]))).not.toBe(a);
    expect(() => glbContentHash(Buffer.from('not a glb at all, just text'))).toThrow(/GLB/);
  });

  it('keys a Cycles render by the content of the set (frameKey)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-glb-'));
    const a = path.join(dir, 'a', 'set.glb');
    const b = path.join(dir, 'b', 'set.glb');
    fs.mkdirSync(path.dirname(a));
    fs.mkdirSync(path.dirname(b));
    fs.writeFileSync(a, glb(imgs, [0, 1, 2]));
    fs.writeFileSync(b, glb(imgs, [1, 2, 0]));
    expect(frameKey([a], { source: 's' })).toBe(frameKey([b], { source: 's' }));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
