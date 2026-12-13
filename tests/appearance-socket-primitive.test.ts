/**
 * face-eye-oral@1.3.0 and later give the body's eye-socket lining a second material slot (`fae_skin_socket`, a copy of
 * the skin material with a flat base colour), so the body mesh of dressed.glb has two primitives. The Three.js
 * appearance path (GLTFLoader.parseAsync, then convertAppearanceMaterials, as appearance-view.ts and the runtime load
 * it) must load and draw both: each as a skinned mesh on the one skeleton, both with the skin preset's settings, the
 * socket keeping its flat colour. The GLB here is built in memory with the structure the appearance stage exports
 * (materials, extras, skin) and no texture (Node has no image decoder).
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { convertAppearanceMaterials } from '../src/engines/character/runtime/appearance-materials.js';
import { surfacePreset, threeSurface } from '../src/engines/character/system/surfaces.js';

const SKIN_EXTRAS = { fae_surface: 'skin-subsurface@1.0.0', fae_class: 'skin', fae_alpha: 'opaque' };
const SOCKET_RGB = [0.5076216459274292, 0.23347577452659607, 0.13772501051425934];

/** A GLB with one skinned body mesh of two primitives (skin, socket lining) on a one-joint skeleton. */
function bodyGlb(): ArrayBuffer {
  const tri = (dx: number) => new Float32Array([dx, 0, 0, dx + 0.01, 0, 0, dx, 0.01, 0]);
  const joints = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const ibm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const parts: Uint8Array[] = [];
  const views: Array<{ buffer: 0; byteOffset: number; byteLength: number }> = [];
  let off = 0;
  for (const a of [tri(0), tri(0.02), joints, weights, ibm]) {
    const u = new Uint8Array(a.buffer.slice(0));
    views.push({ buffer: 0, byteOffset: off, byteLength: u.byteLength });
    parts.push(u);
    off += u.byteLength;
  }
  const pos = (view: number, dx: number) => ({ bufferView: view, componentType: 5126, count: 3, type: 'VEC3', min: [dx, 0, 0], max: [dx + 0.01, 0.01, 0] });
  const prim = (p: number, material: number) => ({ attributes: { POSITION: p, JOINTS_0: 2, WEIGHTS_0: 3 }, material });
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'GenBody', mesh: 0, skin: 0 },
      { name: 'head', translation: [0, 0, 0] },
    ],
    skins: [{ joints: [1], inverseBindMatrices: 4 }],
    meshes: [{ name: 'GenBody', primitives: [prim(0, 0), prim(1, 1)] }],
    materials: [
      { name: 'fae_skin', doubleSided: true, extras: SKIN_EXTRAS, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
      { name: 'fae_skin_socket', doubleSided: true, extras: SKIN_EXTRAS, pbrMetallicRoughness: { baseColorFactor: [...SOCKET_RGB, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
    ],
    accessors: [
      pos(0, 0),
      pos(1, 0.02),
      { bufferView: 2, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 4, componentType: 5126, count: 1, type: 'MAT4' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: off }],
  };
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let js = JSON.stringify(json);
  js += ' '.repeat(pad(js.length));
  const jb = new TextEncoder().encode(js);
  const binLen = off + pad(off);
  const total = 12 + 8 + jb.byteLength + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jb.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20);
  let at = 20 + jb.byteLength;
  dv.setUint32(at, binLen, true);
  dv.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out.buffer;
}

describe('Three.js appearance path: a body with a second (socket) primitive', () => {
  it('loads both primitives as skinned meshes on one skeleton and converts both with the skin preset', async () => {
    const gltf = await new GLTFLoader().parseAsync(bodyGlb(), '');
    const meshes: THREE.SkinnedMesh[] = [];
    gltf.scene.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.SkinnedMesh);
    });
    expect(meshes).toHaveLength(2);
    expect(meshes[0]!.skeleton.bones.map((b) => b.name)).toEqual(meshes[1]!.skeleton.bones.map((b) => b.name));
    const skin = threeSurface(surfacePreset('skin'));
    const rep = convertAppearanceMaterials(gltf.scene, { 'skin-subsurface@1.0.0': skin });
    expect(rep.map((r) => r.name).sort()).toEqual(['fae_skin', 'fae_skin_socket']);
    for (const r of rep) expect(r).toMatchObject({ surface: 'skin-subsurface@1.0.0', cls: 'skin', alpha: 'opaque', physical: true });
    const mats = meshes.map((m) => m.material as THREE.MeshPhysicalMaterial);
    const byName = Object.fromEntries(mats.map((m) => [m.name, m]));
    for (const m of mats) {
      expect(m.isMeshPhysicalMaterial).toBe(true);
      expect(m.roughness).toBe(skin.roughness);
      expect(m.metalness).toBe(skin.metalness);
      expect(m.specularIntensity).toBe(skin.specularIntensity);
      expect(m.side).toBe(THREE.DoubleSide);
      expect(m.transparent).toBe(false);
      expect(m.visible).toBe(true);
    }
    // the socket keeps its flat (linear) colour; the skin its own
    const c = byName.fae_skin_socket!.color;
    expect([c.r, c.g, c.b].map((x) => Number(x.toFixed(4)))).toEqual(SOCKET_RGB.map((x) => Number(x.toFixed(4))));
    expect(byName.fae_skin!.color.r).toBeCloseTo(1, 6);
    // both are drawn: each primitive mesh has its own triangle and is in the scene
    for (const m of meshes) {
      expect(m.geometry.getAttribute('position').count).toBe(3);
      let p: THREE.Object3D | null = m;
      while (p && p !== gltf.scene) p = p.parent;
      expect(p).toBe(gltf.scene);
    }
  });
});
