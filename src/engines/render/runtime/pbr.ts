/**
 * Three.js mapping of the look library's PBR presets (src/core/look/materials.ts): a MeshPhysicalMaterial with
 * procedural, deterministic detail maps — colour (with the wear layer), a packed roughness (G) / metalness (B)
 * texture and a tangent-space normal map from a per-pattern height field. Everything is glTF-expressible, so the set
 * export carries the same material to Cycles (KHR_materials_* extensions → Principled BSDF).
 */
import * as THREE from 'three';
import { prng } from '../../../core/math.js';
import { MATERIAL_PRESETS, type PbrPreset } from '../../../core/look/materials.js';
import { hexToRgb, makeCanvas, noiseField, normalFromHeight, toTexture } from './textures.js';
import type { BuildContext } from './context.js';

export function findPreset(id: string, version = '1.0.0'): PbrPreset {
  const p = MATERIAL_PRESETS.find((m) => m.id === id && m.version === version);
  if (!p) throw new Error(`unknown material preset ${id}@${version}`);
  return p;
}

/**
 * Height field of a detail pattern on a size×size tile: nominally 0..1 around a surface at 0.5, with grooves that go
 * below 0 (cell seams, scratches, grain pits) and ripstop ribs that go above 1. Its users take any range: the normal
 * map reads height differences only, and the colour shade and the roughness are clamped.
 */
function heightField(p: PbrPreset, size: number, seed: number): { h: Float32Array; scratch: Float32Array } {
  const mid = noiseField(size, seed, 8, 4, 0.5);
  const fine = noiseField(size, seed + 1, 64, 2, 0.5);
  const h = new Float32Array(size * size);
  const scratch = new Float32Array(size * size);
  const rand = prng(seed + 5);
  const pat = p.detail.pattern;
  if (pat === 'scratches') {
    for (let s = 0; s < 90; s++) {
      let x = rand() * size;
      let y = rand() * size;
      const a = rand() * Math.PI * 2;
      const len = size * (0.05 + rand() * 0.3);
      for (let k = 0; k < len; k++) {
        const i = (Math.floor(y + size) % size) * size + (Math.floor(x + size) % size);
        scratch[i] = Math.max(scratch[i], 0.6 + rand() * 0.4);
        x += Math.cos(a);
        y += Math.sin(a);
      }
    }
  }
  const rows = noiseField(size, seed + 2, 2, 1, 0.5);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const u = x / size;
      const v = y / size;
      let val = 0.5;
      if (pat === 'brushed') val = rows[y * size] * 0.2 + fine[y * size + ((x * 7) % size)] * 0.1 + fine[((y * 13) % size) * size + (x % 3)] * 0.7;
      else if (pat === 'scratches') val = 0.5 + (mid[i] - 0.5) * 0.2 - scratch[i] * 0.6;
      else if (pat === 'weave' || pat === 'ripstop') {
        const n = pat === 'weave' ? 8 : 16;
        const cx = Math.floor(u * n);
        const cy = Math.floor(v * n);
        const warp = 0.5 + 0.5 * Math.cos(2 * Math.PI * u * n);
        const weft = 0.5 + 0.5 * Math.cos(2 * Math.PI * v * n);
        val = ((cx + cy) % 2 === 0 ? warp : weft) * 0.8 + fine[i] * 0.2;
        if (pat === 'ripstop') {
          const gu = (u * 2) % 1;
          const gv = (v * 2) % 1;
          if (gu < 0.03 || gv < 0.03) val += 0.6;
        }
      } else if (pat === 'orange-peel') val = mid[i] * 0.7 + fine[i] * 0.3;
      else if (pat === 'pores') val = 1 - Math.max(0, fine[i] - 0.62) * 2.5;
      else if (pat === 'grain') val = mid[i] * 0.45 + fine[i] * 0.4 - Math.max(0, fine[(i * 7) % (size * size)] - 0.8) * 1.5;
      else if (pat === 'cells') {
        const gu = (u * 2) % 1;
        const gv = (v * 2) % 1;
        const d = Math.min(gu, gv, 1 - gu, 1 - gv);
        val = d < 0.02 ? d / 0.02 - 0.4 : 0.9 + (mid[i] - 0.5) * 0.1;
      }
      h[i] = val;
    }
  return { h, scratch };
}

/** per build: disposeScene frees every material of the previous shot */
const caches = new WeakMap<BuildContext, Map<string, THREE.MeshPhysicalMaterial>>();

/**
 * The physical material of a preset; `repeat` = pattern tiles across the object's UV range (pattern scale per metre ×
 * the object's size along the UV). Cached per build (materials share textures).
 */
export function pbrMaterial(ctx: BuildContext, preset: PbrPreset, repeat = 1): THREE.MeshPhysicalMaterial {
  const key = `${preset.id}@${preset.version}:${repeat.toFixed(2)}`;
  let cache = caches.get(ctx);
  if (!cache) caches.set(ctx, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const size = Math.max(256, Math.min(1024, ctx.payload.quality.textureSize / 2));
  const seed = ctx.payload.setSeed * 13 + preset.id.length * 101 + preset.id.charCodeAt(0);
  const m = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 1,
    metalness: 1,
    clearcoat: preset.clearcoat ?? 0,
    clearcoatRoughness: preset.clearcoatRoughness ?? 0,
    transmission: preset.transmission ?? 0,
    ior: preset.ior ?? 1.5,
    thickness: preset.thickness ?? 0,
    sheen: preset.sheen ?? 0,
    sheenRoughness: preset.sheenRoughness ?? 1,
    sheenColor: new THREE.Color(preset.sheenColor ?? '#000000'),
    specularIntensity: preset.specularIntensity ?? 1,
    anisotropy: preset.anisotropy ?? 0,
  });
  if (preset.attenuationColor) m.attenuationColor = new THREE.Color(preset.attenuationColor);
  if (preset.attenuationDistance) m.attenuationDistance = preset.attenuationDistance;
  const { h, scratch } = heightField(preset, size, seed);
  const wearNoise = preset.wear ? noiseField(size, seed + 9, 6, 5, 0.55) : null;
  const base = hexToRgb(preset.base);
  const wearBase = preset.wear ? hexToRgb(preset.wear.base) : base;
  const col = makeCanvas(size, size);
  const orm = makeCanvas(size, size);
  const cImg = col.g.createImageData(size, size);
  const oImg = orm.g.createImageData(size, size);
  const variation = preset.roughnessVariation ?? 0;
  for (let i = 0; i < size * size; i++) {
    // wear: patches where the noise exceeds 1 − amount, with a soft 4 % edge
    const w = wearNoise ? Math.min(1, Math.max(0, (wearNoise[i] - (1 - preset.wear!.amount)) / 0.04)) : 0;
    const shade = 0.94 + (h[i] - 0.5) * 0.12;
    for (let c = 0; c < 3; c++) cImg.data[i * 4 + c] = Math.max(0, Math.min(255, (base[c] * (1 - w) + wearBase[c] * w) * shade));
    cImg.data[i * 4 + 3] = 255;
    const r0 = preset.roughness + variation * (h[i] - 0.5) * 2 - scratch[i] * 0.1;
    const r = r0 * (1 - w) + (preset.wear?.roughness ?? r0) * w;
    const metal = preset.metalness * (1 - w) + (preset.wear?.metalness ?? preset.metalness) * w;
    oImg.data[i * 4] = 255;
    oImg.data[i * 4 + 1] = Math.max(8, Math.min(255, r * 255));
    oImg.data[i * 4 + 2] = Math.max(0, Math.min(255, metal * 255));
    oImg.data[i * 4 + 3] = 255;
  }
  col.g.putImageData(cImg, 0, 0);
  orm.g.putImageData(oImg, 0, 0);
  const maps = [toTexture(col.c, true), toTexture(orm.c, false)];
  m.map = maps[0];
  m.roughnessMap = m.metalnessMap = maps[1];
  if (preset.detail.normal > 0) {
    const n = toTexture(normalFromHeight(h, size, preset.detail.normal * 6), false);
    m.normalMap = n;
    maps.push(n);
  }
  for (const t of maps) t.repeat.set(repeat, repeat);
  m.name = `pbr:${preset.id}@${preset.version}`;
  cache.set(key, m);
  return m;
}

export const SWATCH_SETS: Record<string, string[]> = {
  metals: ['metal-brushed', 'metal-polished', 'metal-anodized', 'metal-painted', 'metal-scratched', 'metal-worn'],
  glass: ['glass-clear', 'glass-tinted', 'glass-visor', 'glass-reflective', 'glass-frosted', 'glass-layered'],
  soft: ['fabric-suit', 'fabric-canvas', 'rubber-matte', 'polymer-glossy', 'plastic-matte', 'carbon-fibre', 'composite-panel'],
  surfaces: ['concrete', 'paint-wall', 'ceramic-glazed', 'floor-epoxy', 'equipment-powdercoat', 'organic-specimen'],
};

/**
 * Material reference row: one sphere per preset on a matte pedestal, left to right in the order of the set.
 * params.set: metals | glass | soft | surfaces (default metals); params.version: preset version (default 1.0.0).
 */
export function materialSwatches(ctx: BuildContext, params: Record<string, number | string | boolean>): THREE.Object3D {
  const g = new THREE.Group();
  const ids = SWATCH_SETS[String(params.set ?? 'metals')];
  if (!ids) throw new Error(`material-swatches: unknown set "${params.set}" (${Object.keys(SWATCH_SETS).join(', ')})`);
  const version = String(params.version ?? '1.0.0');
  const pedestal = pbrMaterial(ctx, findPreset('plastic-matte'), 1);
  const spacing = 0.38;
  const r = 0.15;
  ids.forEach((id, i) => {
    const x = (i - (ids.length - 1) / 2) * spacing;
    const preset = findPreset(id, version);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 64, 48), pbrMaterial(ctx, preset, Math.max(1, Math.round(preset.detail.scale * Math.PI * r * 2))));
    ball.position.set(x, 0.9 + r, 0);
    ball.name = `swatch:${id}`;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.9, 24), pedestal);
    post.position.set(x, 0.45, 0);
    g.add(ball, post);
  });
  return ctx.shadows(g);
}
