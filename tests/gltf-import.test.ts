import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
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

  const DRESSED = 'output/_characters/e2e-03-senior-petite/b0e876ea4ca48ce1/appearance/e2e-03-90db90720136ba34/dressed.glb';
  it.skipIf(!fs.existsSync(DRESSED))('reads a dressed character the appearance stage exported', () => {
    const r = readGltf('dressed.glb', new Uint8Array(fs.readFileSync(DRESSED)));
    expect(errors(r)).toEqual([]);
    expect(r.summary!.skins[0]!.joints).toBeGreaterThan(100);
    expect(r.summary!.materials.find((m) => m.name === 'fae_bob01')!.alphaMode).toBe('BLEND');
    expect(r.summary!.units).toBe('metres');
  });
});
