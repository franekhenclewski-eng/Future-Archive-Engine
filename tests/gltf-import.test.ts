import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gltfAccepted, parseGlb, readGltf } from '../src/engines/character/system/gltf-import.js';

/** A one-triangle glTF; `patch` edits the JSON before it is packed. */
function doc(patch: (j: Record<string, any>) => void = () => {}) {
  const pos = new Float32Array([0, 0, 0, 0.5, 0, 0, 0, 1.75, 0]);
  const bin = new Uint8Array(pos.buffer);
  const j: Record<string, any> = {
    asset: { version: '2.0', generator: 'test' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0.5, 1.75, 0] }],
    meshes: [{ name: 'tri', primitives: [{ attributes: { POSITION: 0 } }] }],
    materials: [{ name: 'm', pbrMetallicRoughness: { metallicFactor: 0 } }],
  };
  patch(j);
  return { j, bin };
}

function glb(j: object, bin?: Uint8Array): Uint8Array {
  const pad = (b: Uint8Array, c: number) => {
    const n = Math.ceil(b.length / 4) * 4;
    const o = new Uint8Array(n).fill(c);
    o.set(b);
    return o;
  };
  const js = pad(new TextEncoder().encode(JSON.stringify(j)), 0x20);
  const bn = bin ? pad(bin, 0) : undefined;
  const total = 12 + 8 + js.length + (bn ? 8 + bn.length : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  if (bn) {
    dv.setUint32(20 + js.length, bn.length, true);
    dv.setUint32(24 + js.length, 0x004e4942, true);
    out.set(bn, 28 + js.length);
  }
  return out;
}

const errors = (r: ReturnType<typeof readGltf>) => r.findings.filter((f) => f.severity === 'error').map((f) => f.message);

describe('glTF reader', () => {
  it('reads a GLB: geometry, bounds, metres, +Y up conversion', () => {
    const { j, bin } = doc();
    const r = readGltf('a.glb', glb(j, bin));
    expect(errors(r)).toEqual([]);
    expect(gltfAccepted(r)).toBe(true);
    expect(r.summary).toMatchObject({ container: 'glb', meshes: 1, primitives: 1, vertices: 3, triangles: 1, height: 1.75, units: 'metres', maxInfluences: 0 });
  });

  it('reads the same document as .gltf text with an external buffer next to it, which it lists and does not load', () => {
    const { j } = doc((d) => (d.buffers[0].uri = 'tri.bin'));
    const r = readGltf('a.gltf', new TextEncoder().encode(JSON.stringify(j)));
    expect(errors(r)).toEqual([]);
    expect(r.summary!.externalFiles).toEqual(['tri.bin']);
  });

  it('refuses remote, absolute and parent-directory URIs (nothing is fetched)', () => {
    for (const uri of ['https://example.com/x.bin', '/etc/passwd', '../x.bin', 'sub/x.bin', 'file:///x.bin']) {
      const { j } = doc((d) => (d.buffers[0].uri = uri));
      const r = readGltf('a.gltf', new TextEncoder().encode(JSON.stringify(j)));
      expect(gltfAccepted(r)).toBe(false);
      expect(errors(r).join()).toMatch(/leaves the asset's directory or is remote/);
    }
  });

  it('refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)', () => {
    for (const uri of ['%ZZ', 'tex%E0%A4%A.png', '%']) {
      const { j } = doc((d) => {
        d.buffers[0].uri = uri;
        d.images = [{ uri }];
      });
      let r: ReturnType<typeof readGltf> | undefined;
      expect(() => (r = readGltf('a.gltf', new TextEncoder().encode(JSON.stringify(j))))).not.toThrow();
      expect(gltfAccepted(r!)).toBe(false);
      expect(errors(r!).filter((e) => /malformed percent-escape \(not followed\)/.test(e))).toHaveLength(2);
      expect(r!.summary?.externalFiles ?? []).toEqual([]);
    }
  });

  it('refuses an unsupported required extension and reports a dropped used one', () => {
    const { j, bin } = doc((d) => {
      d.extensionsUsed = ['KHR_draco_mesh_compression', 'EXT_unknown_thing', 'KHR_materials_clearcoat'];
      d.extensionsRequired = ['KHR_draco_mesh_compression'];
    });
    const r = readGltf('a.glb', glb(j, bin));
    expect(errors(r)).toEqual([expect.stringMatching(/required extension KHR_draco_mesh_compression/)]);
    expect(r.findings.filter((f) => f.severity === 'warning').map((f) => f.message)).toEqual([expect.stringMatching(/EXT_unknown_thing is unknown to FAE/)]);
  });

  it('refuses an accessor that reads past its buffer view, and a buffer view past its buffer', () => {
    const { j, bin } = doc((d) => (d.accessors[0].count = 30));
    expect(errors(readGltf('a.glb', glb(j, bin)))).toEqual([expect.stringMatching(/accessor 0: needs 360 bytes/)]);
    const b = doc((d) => (d.bufferViews[0].byteLength = 400));
    expect(errors(readGltf('a.glb', glb(b.j, b.bin))).join()).toMatch(/bufferView 0: ends at 400/);
  });

  // glTF 2.0, "Buffer Views" and "Accessing Data from Buffer Views": a byteStride is a multiple of 4 from 4 to 252 and
  // at least one element of the accessor. The reader took any non-negative integer, so a stride of 0, or one shorter
  // than the element, made it count fewer bytes than a loader reads, and the bounds check passed
  it('refuses a byteStride outside the glTF range, or shorter than the element, instead of counting bytes with it', () => {
    const read = (byteStride: number, count: number, more: (d: Record<string, any>) => void = () => {}) => {
      const { j, bin } = doc((d) => {
        d.bufferViews[0].byteStride = byteStride;
        d.accessors[0].count = count;
        more(d);
      });
      const r = readGltf('a.glb', glb(j, bin));
      expect(gltfAccepted(r)).toBe(errors(r).length === 0);
      return errors(r);
    };
    // a valid stride is the distance between elements: the 36-byte view holds two 12-byte elements 16 bytes apart
    expect(read(12, 3)).toEqual([]);
    expect(read(16, 2)).toEqual([]);
    expect(read(16, 3)).toEqual(['accessor 0: needs 44 bytes, its bufferView has 36']);
    // 0 is not "tightly packed" (that is no byteStride): loaders read count × 12 bytes, the reader counted 12
    expect(read(0, 100)).toEqual(['bufferView 0: byteStride 0 is not a multiple of 4 from 4 to 252']);
    expect(read(2, 3)).toEqual(['bufferView 0: byteStride 2 is not a multiple of 4 from 4 to 252']);
    expect(read(13, 2)).toEqual(['bufferView 0: byteStride 13 is not a multiple of 4 from 4 to 252']);
    expect(read(256, 1)).toEqual(['bufferView 0: byteStride 256 is not a multiple of 4 from 4 to 252']);
    // in range, but the 12-byte elements would overlap: three of them were counted as 20 bytes
    expect(read(4, 3)).toEqual(['accessor 0: byteStride 4 of bufferView 0 is shorter than one element (12 bytes)']);
    expect(read(8, 3)).toEqual(['accessor 0: byteStride 8 of bufferView 0 is shorter than one element (12 bytes)']);
    // a multiple of the 2-byte component and equal to the 6-byte element, and still not a multiple of 4
    const int16 = (d: Record<string, any>) => (d.accessors[0].componentType = 5122);
    expect(read(6, 3, int16)).toEqual(['bufferView 0: byteStride 6 is not a multiple of 4 from 4 to 252']);
    expect(read(8, 3, int16)).toEqual([]);
  });

  // glTF 2.0, "Buffer Views": a byteStride is also at most the view's byteLength. Three.js reads count × byteStride
  // bytes, so one element through a view shorter than its stride already reads past the view (GLTFLoader: "Invalid
  // typed array length"); the reader counted only the element and accepted the asset
  it('refuses a byteStride longer than its buffer view', () => {
    const read = (byteStride: number, count: number) => {
      const { j, bin } = doc((d) => {
        d.bufferViews[0].byteStride = byteStride;
        d.accessors[0].count = count;
      });
      const r = readGltf('a.glb', glb(j, bin));
      expect(gltfAccepted(r)).toBe(errors(r).length === 0);
      return errors(r);
    };
    // the view holds 36 bytes: a stride of 36 is the longest one it allows
    expect(read(36, 1)).toEqual([]);
    expect(read(40, 1)).toEqual(['bufferView 0: byteStride 40 is longer than the view (36 bytes)']);
    expect(read(252, 1)).toEqual(['bufferView 0: byteStride 252 is longer than the view (36 bytes)']);
    // the accessor's own bounds check is unchanged for a stride the view allows
    expect(read(36, 2)).toEqual(['accessor 0: needs 48 bytes, its bufferView has 36']);
  });

  it('flags a figure exported in centimetres and more than four influences', () => {
    const { j, bin } = doc((d) => {
      d.accessors[0].max = [50, 175, 0];
      d.meshes[0].primitives[0].attributes.JOINTS_0 = 0;
      d.meshes[0].primitives[0].attributes.JOINTS_1 = 0;
    });
    const r = readGltf('a.glb', glb(j, bin));
    expect(r.summary!.units).toBe('centimetres?');
    expect(r.summary!.maxInfluences).toBe(8);
    expect(r.findings.map((f) => f.message).join()).toMatch(/first 4 only/);
  });

  it('rejects malformed containers without throwing', () => {
    expect(parseGlb('x', new Uint8Array(8)).findings[0]!.message).toMatch(/too short/);
    const bad = glb(doc().j);
    new DataView(bad.buffer).setUint32(4, 1, true);
    expect(errors(readGltf('a.glb', bad))).toEqual([expect.stringMatching(/version 1/)]);
    expect(errors(readGltf('a.gltf', new TextEncoder().encode('{"asset":{"version":"1.0"}}')))).toEqual([expect.stringMatching(/only 2.x/)]);
    expect(errors(readGltf('a.gltf', new TextEncoder().encode('{nope')))).toEqual([expect.stringMatching(/does not parse/)]);
  });

  // Part V carryover #8: a value of the wrong JSON type was coerced with String() (a number or null became a file name,
  // an object without a callable toString threw TypeError) and a null array member was dereferenced (TypeError)
  const NO_STRING = { toString: 1, valueOf: 1 };
  const WRONG_TYPE: Array<[string, (d: Record<string, any>) => void, RegExp]> = [
    ['buffer uri 42', (d) => (d.buffers[0].uri = 42), /^buffer 0: uri is number, not a string$/],
    ['buffer uri null', (d) => (d.buffers[0].uri = null), /^buffer 0: uri is null, not a string$/],
    ['buffer uri []', (d) => (d.buffers[0].uri = []), /^buffer 0: uri is array, not a string$/],
    ['buffer uri ["x.bin"]', (d) => (d.buffers[0].uri = ['x.bin']), /^buffer 0: uri is array, not a string$/],
    ['buffer uri {}', (d) => (d.buffers[0].uri = {}), /^buffer 0: uri is object, not a string$/],
    ['buffer uri {toString: 1}', (d) => (d.buffers[0].uri = { toString: 1 }), /^buffer 0: uri is object, not a string$/],
    ['buffer uri {toString: 1, valueOf: 1}', (d) => (d.buffers[0].uri = NO_STRING), /^buffer 0: uri is object, not a string$/],
    ['buffer byteLength {toString: 1, valueOf: 1}', (d) => (d.buffers[0].byteLength = NO_STRING), /^buffer 0: invalid byteLength$/],
    ['image uri 7', (d) => (d.images = [{ uri: 7 }]), /^image 0: uri is number, not a string$/],
    ['image uri null', (d) => (d.images = [{ uri: null }]), /^image 0: uri is null, not a string$/],
    ['image uri {toString: 1, valueOf: 1}', (d) => (d.images = [{ uri: NO_STRING }]), /^image 0: uri is object, not a string$/],
    ['buffers[0] null', (d) => (d.buffers[0] = null), /^buffer 0 is null, not a JSON object$/],
    ['images[0] null', (d) => (d.images = [null]), /^image 0 is null, not a JSON object$/],
    ['bufferViews[0] null', (d) => (d.bufferViews[0] = null), /^bufferView 0 is null, not a JSON object$/],
    ['accessors[0] null', (d) => (d.accessors[0] = null), /^accessor 0 is null, not a JSON object$/],
    ['meshes[0] null', (d) => (d.meshes[0] = null), /^mesh 0 is null, not a JSON object$/],
    ['meshes[0].primitives[0] null', (d) => (d.meshes[0].primitives[0] = null), /^mesh tri: primitive 0 is null, not a JSON object$/],
    ['meshes[0].primitives[0] a string', (d) => (d.meshes[0].primitives[0] = 'p'), /^mesh tri: primitive 0 is string, not a JSON object$/],
    ['materials[0] null', (d) => (d.materials[0] = null), /^material 0 is null, not a JSON object$/],
    ['nodes[0] null', (d) => (d.nodes = [null]), /^node 0 is null, not a JSON object$/],
    ['skins[0] null', (d) => (d.skins = [null]), /^skin 0 is null, not a JSON object$/],
    ['extensionsUsed [{toString: 1, valueOf: 1}]', (d) => (d.extensionsUsed = [NO_STRING]), /^extensionsUsed 0 is object, not a string$/],
    ['extensionsUsed [42]', (d) => (d.extensionsUsed = [42]), /^extensionsUsed 0 is number, not a string$/],
    ['extensionsRequired [null]', (d) => (d.extensionsRequired = [null]), /^extensionsRequired 0 is null, not a string$/],
    ['asset.generator {toString: 1, valueOf: 1}', (d) => (d.asset.generator = NO_STRING), /^asset\.generator is object, not a string$/],
    // review of the batch: a list of the wrong type was read as empty (a string extensionsRequired skipped the
    // required-extension refusal), an index of the wrong type was used as a property key ("0" and [0] found the
    // member, "length" found a number), and a missing length or count let every bounds check pass (NaN > x is false)
    ['extensionsRequired "KHR_draco_mesh_compression" (not a list)', (d) => (d.extensionsRequired = 'KHR_draco_mesh_compression'), /^extensionsRequired is string, not an array$/],
    ['buffers an object', (d) => (d.buffers = { 0: d.buffers[0] }), /^buffers is object, not an array$/],
    ['bufferView buffer "0"', (d) => (d.bufferViews[0].buffer = '0'), /^bufferView 0: buffer is string, not a non-negative integer$/],
    ['bufferView buffer [0]', (d) => (d.bufferViews[0].buffer = [0]), /^bufferView 0: buffer is array, not a non-negative integer$/],
    ['bufferView buffer {toString: 1, valueOf: 1}', (d) => (d.bufferViews[0].buffer = NO_STRING), /^bufferView 0: buffer is object, not a non-negative integer$/],
    ['bufferView byteLength missing', (d) => delete d.bufferViews[0].byteLength, /^bufferView 0: byteLength is missing$/],
    ['bufferView byteOffset "0"', (d) => (d.bufferViews[0].byteOffset = '0'), /^bufferView 0: byteOffset is string, not a non-negative integer$/],
    ['accessor bufferView "length"', (d) => (d.accessors[0].bufferView = 'length'), /^accessor 0: bufferView is string, not a non-negative integer$/],
    ['accessor bufferView {toString: 1, valueOf: 1}', (d) => (d.accessors[0].bufferView = NO_STRING), /^accessor 0: bufferView is object, not a non-negative integer$/],
    ['accessor count missing', (d) => delete d.accessors[0].count, /^accessor 0: count is missing$/],
    ['accessor count -1', (d) => (d.accessors[0].count = -1), /^accessor 0: count is -1, not a non-negative integer$/],
    ['accessor componentType "5126"', (d) => (d.accessors[0].componentType = '5126'), /^accessor 0: componentType is string, not a number$/],
    ['accessor type {toString: 1, valueOf: 1}', (d) => (d.accessors[0].type = NO_STRING), /^accessor 0: type is object, not a string$/],
    ['POSITION "0"', (d) => (d.meshes[0].primitives[0].attributes.POSITION = '0'), /^mesh tri: POSITION is string, not a non-negative integer$/],
    ['POSITION "length"', (d) => (d.meshes[0].primitives[0].attributes.POSITION = 'length'), /^mesh tri: POSITION is string, not a non-negative integer$/],
    ['POSITION {toString: 1, valueOf: 1}', (d) => (d.meshes[0].primitives[0].attributes.POSITION = NO_STRING), /^mesh tri: POSITION is object, not a non-negative integer$/],
    ['indices "length"', (d) => (d.meshes[0].primitives[0].indices = 'length'), /^mesh tri: indices is string, not a non-negative integer$/],
  ];
  it.each(WRONG_TYPE)('refuses a value of the wrong JSON type with a finding, neither coercing nor throwing: %s', (_name, patch, message) => {
    const { j } = doc((d) => {
      d.buffers[0].uri = 'tri.bin';
      patch(d);
    });
    let r: ReturnType<typeof readGltf> | undefined;
    expect(() => (r = readGltf('a.gltf', new TextEncoder().encode(JSON.stringify(j))))).not.toThrow();
    expect(gltfAccepted(r!)).toBe(false);
    expect(errors(r!)).toContainEqual(expect.stringMatching(message));
    // nothing coerced into a file name or an extension name ("42", "null", "x.bin", "[object Object]")
    expect((r!.summary?.externalFiles ?? []).filter((f) => f !== 'tri.bin')).toEqual([]);
    expect(r!.summary?.extensionsUsed ?? []).toEqual([]);
    expect(r!.summary?.extensionsRequired ?? []).toEqual([]);
  });

  it('the character gltf command reports a malformed asset as findings, never a stack trace (Part V carryover #8)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-gltf-'));
    const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
    const run = (patch: (d: Record<string, any>) => void) => {
      const file = path.join(dir, 'a.gltf');
      fs.writeFileSync(file, JSON.stringify(doc(patch).j));
      const p = spawnSync(tsx, ['src/cli/character.ts', 'gltf', file], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
      expect(p.stderr).not.toMatch(/TypeError|\n\s+at /);
      expect(p.status).toBe(1);
      const out = JSON.parse(p.stdout) as { accepted: boolean; findings: Array<{ severity: string; message: string }> };
      expect(out.accepted).toBe(false);
      return out.findings.filter((f) => f.severity === 'error').map((f) => f.message);
    };
    try {
      // read and refused by the reader itself
      expect(run((d) => (d.buffers[0].uri = NO_STRING))).toEqual(['buffer 0: uri is object, not a string']);
      // a mime type that is an object still makes the reader throw (it is matched as text); the command reports that too
      expect(run((d) => (d.images = [{ bufferView: 0, mimeType: NO_STRING }]))).toEqual([expect.stringMatching(/^the reader failed on this asset: Cannot convert object to primitive value/)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('the character gltf command reports an external file it cannot read (a directory, a socket, no permission) as a finding, never a crash', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-gltf-'));
    const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
    const socket = net.createServer();
    try {
      // each name is a plain file name next to the asset, so the reader lists it; what is there is not a readable file
      fs.mkdirSync(path.join(dir, 'textures'));
      await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(path.join(dir, 'live.bin'), resolve));
      fs.writeFileSync(path.join(dir, 'locked.png'), 'x');
      fs.chmodSync(path.join(dir, 'locked.png'), 0o000);
      fs.writeFileSync(path.join(dir, 'ok.png'), 'x');
      const file = path.join(dir, 'a.gltf');
      const names = ['live.bin', 'locked.png', 'ok.png', 'gone.png'];
      fs.writeFileSync(
        file,
        JSON.stringify(
          doc((d) => {
            d.buffers[0].uri = 'textures';
            d.images = names.map((uri) => ({ uri }));
          }).j,
        ),
      );
      const p = spawnSync(tsx, ['src/cli/character.ts', 'gltf', file], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
      expect(p.stderr).not.toMatch(/EISDIR|\n\s+at /);
      expect(p.status).toBe(1);
      const out = JSON.parse(p.stdout) as { accepted: boolean; external: Array<Record<string, unknown>>; findings: Array<{ severity: string; file: string; message: string }> };
      expect(out.accepted).toBe(false);
      const problems = Object.fromEntries(out.findings.filter((f) => f.severity === 'error').map((f) => [f.file, f.message]));
      expect(problems.textures).toBe('referenced by the asset and not readable as a file next to it (not a regular file)');
      expect(problems['live.bin']).toBe('referenced by the asset and not readable as a file next to it (not a regular file)');
      expect(problems['gone.png']).toBe('referenced by the asset and missing next to it');
      // root reads a file of mode 000 (and Windows has no such mode), so only an ordinary user, as in CI, sees it refused
      const root = (process.getuid?.() ?? 0) === 0;
      expect(problems['locked.png']).toBe(root ? undefined : 'referenced by the asset and not readable as a file next to it (EACCES)');
      expect(Object.keys(problems).sort()).toEqual(['gone.png', 'live.bin', ...(root ? [] : ['locked.png']), 'textures']);
      // a file that is read is fingerprinted as before; one that is not has no hash
      expect(out.external.find((e) => e.file === 'ok.png')).toEqual({ file: 'ok.png', sha256: createHash('sha256').update('x').digest('hex') });
      expect(out.external.find((e) => e.file === 'textures')).toEqual({ file: 'textures', unreadable: 'not a regular file' });
      expect(out.external.find((e) => e.file === 'gone.png')).toEqual({ file: 'gone.png', missing: true });
    } finally {
      socket.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // only a regular file is an external file. The command read whatever had the name: the read of a FIFO does not end
  // (no report, the command never returned), and a link to a device was read as a file: /dev/null as an empty one,
  // fingerprinted and accepted, /dev/zero without end and into memory
  it.skipIf(process.platform === 'win32')(
    'the character gltf command reads no FIFO and no device as an external file: a finding, never a read without end',
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-gltf-'));
      const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
      try {
        expect(spawnSync('mkfifo', [path.join(dir, 'pipe.bin')]).status).toBe(0);
        fs.symlinkSync('/dev/null', path.join(dir, 'device.png'));
        fs.writeFileSync(path.join(dir, 'real.png'), 'x');
        fs.symlinkSync('real.png', path.join(dir, 'linked.png'));
        const file = path.join(dir, 'a.gltf');
        fs.writeFileSync(
          file,
          JSON.stringify(
            doc((d) => {
              d.buffers[0].uri = 'pipe.bin';
              d.images = ['device.png', 'linked.png'].map((uri) => ({ uri }));
            }).j,
          ),
        );
        // the time limit ends a command that waits on the FIFO (tsx passes the signal on to the process it started)
        const p = spawnSync(tsx, ['src/cli/character.ts', 'gltf', file], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NODE_NO_WARNINGS: '1' } });
        expect(p.error).toBeUndefined();
        expect(p.status).toBe(1);
        const out = JSON.parse(p.stdout) as { accepted: boolean; external: Array<Record<string, unknown>>; findings: Array<{ severity: string; file: string; message: string }> };
        expect(out.accepted).toBe(false);
        expect(Object.fromEntries(out.findings.filter((f) => f.severity === 'error').map((f) => [f.file, f.message]))).toEqual({
          'pipe.bin': 'referenced by the asset and not readable as a file next to it (not a regular file)',
          'device.png': 'referenced by the asset and not readable as a file next to it (not a regular file)',
        });
        expect(out.external.find((e) => e.file === 'device.png')).toEqual({ file: 'device.png', unreadable: 'not a regular file' });
        // a link to a regular file is still read
        expect(out.external.find((e) => e.file === 'linked.png')).toEqual({ file: 'linked.png', sha256: createHash('sha256').update('x').digest('hex') });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  // The gated test below reads what the appearance stage made; a character may wear no hair (CF15: `find(...)!.id` threw
  // a TypeError there, in this test, not in the importer).
  const hairModes = (request: { items: Array<{ id: string; kind: string }> }, materials: Array<{ name?: string | null; alphaMode?: string | null }>) =>
    request.items.filter((i) => i.kind === 'hair').map((i) => ({ material: `fae_${i.id}`, alphaMode: materials.find((m) => m.name === `fae_${i.id}`)?.alphaMode ?? null }));
  it('an appearance request without hair has no hair material to check; one with hair names it', () => {
    const shirt = { id: 'shirt', kind: 'garment' };
    expect(hairModes({ items: [shirt] }, [{ name: 'fae_shirt', alphaMode: 'OPAQUE' }])).toEqual([]);
    expect(hairModes({ items: [] }, [])).toEqual([]);
    expect(hairModes({ items: [shirt, { id: 'bob01', kind: 'hair' }] }, [{ name: 'fae_bob01', alphaMode: 'BLEND' }])).toEqual([{ material: 'fae_bob01', alphaMode: 'BLEND' }]);
    // a hair item without its material is still a failure of the gated test
    expect(hairModes({ items: [{ id: 'bob01', kind: 'hair' }] }, [])).toEqual([{ material: 'fae_bob01', alphaMode: null }]);
  });

  // Found by pattern: the request-hash directories change with every generator or appearance version, and a literal
  // path then skipped this test for ever without saying why. The appearance stage makes it (Blender):
  // `npx tsx src/cli/character.ts dress <e2e-03 body dir> <appearance.json>`, or scripts/blender-validation.mjs.
  const PATTERN = 'output/_characters/e2e-03-senior-petite/*/appearance/*/dressed.glb';
  const base = 'output/_characters/e2e-03-senior-petite';
  const subdirs = (dir: string) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => path.join(dir, d.name))
      : [];
  const dressed = subdirs(base)
    .flatMap((body) => subdirs(path.join(body, 'appearance')))
    .map((dir) => path.join(dir, 'dressed.glb'))
    .filter((file) => fs.existsSync(file))
    .sort();
  it.skipIf(!dressed.length)(
    dressed.length
      ? `reads the dressed e2e-03 characters the appearance stage exported (${dressed.length})`
      : `reads a dressed character the appearance stage exported: SKIPPED, no file matches ${PATTERN}`,
    () => {
      for (const file of dressed) {
        const r = readGltf('dressed.glb', new Uint8Array(fs.readFileSync(file)));
        expect(errors(r), file).toEqual([]);
        expect(r.summary!.skins[0]!.joints, file).toBeGreaterThan(100);
        // every hair item of the appearance request next to the GLB is drawn as blended cards
        const request = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'request.json'), 'utf8')) as { items: Array<{ id: string; kind: string }> };
        for (const h of hairModes(request, r.summary!.materials)) expect(h.alphaMode, `${file}: ${h.material}`).toBe('BLEND');
        expect(r.summary!.units, file).toBe('metres');
      }
    },
    60_000,
  );
});
