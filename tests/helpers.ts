import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';

export const ARCHIVE_001 = 'archive-001-the-last-signal';

export function loadArchive001(): ProductionSpec {
  return parseProductionSpec(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'projects', ARCHIVE_001, 'project.json'), 'utf8')));
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** A GLB whose images sit in the binary buffer in the given order (as GLTFExporter writes them as they finish). */
export function glb(images: Buffer[], order: number[]): Buffer {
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
