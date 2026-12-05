/** Frame-level resumption of Cycles shots (src/engines/cycles/resume.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_MANIFEST, frameKey, frameName, pngComplete, prepareFrames, readManifest, recordFrame } from '../src/engines/cycles/resume.js';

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
    fs.writeFileSync(b, 'glb');
    const k = frameKey([a, b], { source: 's1', blender: '4.5.17' });
    expect(frameKey([a, b], { blender: '4.5.17', source: 's1' })).toBe(k); // fact order does not matter
    expect(frameKey([a, b], { source: 's2', blender: '4.5.17' })).not.toBe(k);
    expect(frameKey([a, b], { source: 's1', blender: '4.5.18' })).not.toBe(k);
    fs.writeFileSync(a, '{"camera":2}');
    expect(frameKey([a, b], { source: 's1', blender: '4.5.17' })).not.toBe(k);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
