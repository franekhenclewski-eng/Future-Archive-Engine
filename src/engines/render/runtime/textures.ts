/**
 * Procedural texture generation (seeded, tileable, generated at load time).
 *
 * Why procedural: no third-party texture licensing, nothing heavy in git,
 * infinite variation from a seed, and the look is controlled by the Visual
 * Bible palette instead of whatever a downloaded scan happens to contain.
 */
import * as THREE from 'three';
import { prng } from '../../../core/math.js';

/** Tileable fractal value noise field in [0,1]. */
export function noiseField(size: number, seed: number, baseCells = 4, octaves = 5, persistence = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  const rand = prng(seed);
  let amp = 1;
  let norm = 0;
  let cells = baseCells;
  for (let o = 0; o < octaves; o++) {
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) grid[i] = rand();
    const scale = cells / size;
    for (let y = 0; y < size; y++) {
      const gy = y * scale;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      const r0 = (y0 % cells) * cells;
      const r1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const gx = x * scale;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const c0 = x0 % cells;
        const c1 = (x0 + 1) % cells;
        const a = grid[r0 + c0] + (grid[r0 + c1] - grid[r0 + c0]) * sx;
        const b = grid[r1 + c0] + (grid[r1 + c1] - grid[r1 + c0]) * sx;
        out[y * size + x] += (a + (b - a) * sy) * amp;
      }
    }
    norm += amp;
    amp *= persistence;
    cells *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

export function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  return { c, g };
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface SurfaceMaps {
  map: THREE.Texture;
  roughnessMap: THREE.Texture;
  normalMap: THREE.Texture;
}

export function toTexture(canvas: HTMLCanvasElement, srgb: boolean) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

/** Height field → tangent-space normal map (Sobel). */
export function normalFromHeight(h: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const { c, g } = makeCanvas(size, size);
  const img = g.createImageData(size, size);
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = (1 / len) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

export interface SurfaceRecipe {
  base: string;
  /** Secondary color mixed by low-frequency noise (stains, fading). */
  stain?: string;
  stainAmount?: number;
  /** Fine speckle contrast. */
  speckle?: number;
  roughness: [number, number]; // min, max
  bump?: number;
  /** Grid lines (tiles/panels): cells per texture and line darkness. */
  grid?: { cells: number; width: number; darkness: number; bevel?: number };
  /** Directional streaks (brushed metal, rain runs). */
  streaks?: { amount: number; vertical: boolean };
  scratches?: number;
  seed: number;
}

/** Generate albedo + roughness + normal maps for a surface recipe. */
export function surface(size: number, r: SurfaceRecipe): SurfaceMaps {
  const low = noiseField(size, r.seed, 3, 4, 0.55);
  const mid = noiseField(size, r.seed + 1, 12, 4, 0.5);
  const fine = noiseField(size, r.seed + 2, 64, 2, 0.5);
  const height = new Float32Array(size * size);
  const base = hexToRgb(r.base);
  const stain = hexToRgb(r.stain ?? r.base);
  const albedo = makeCanvas(size, size);
  const rough = makeCanvas(size, size);
  const aImg = albedo.g.createImageData(size, size);
  const rImg = rough.g.createImageData(size, size);
  const rand = prng(r.seed + 7);
  const scratchMask = new Float32Array(size * size);
  if (r.scratches) {
    const n = Math.floor(r.scratches * 120);
    for (let s = 0; s < n; s++) {
      let x = rand() * size;
      let y = rand() * size;
      const ang = rand() * Math.PI * 2;
      const len = 10 + rand() * size * 0.15;
      for (let k = 0; k < len; k++) {
        x += Math.cos(ang);
        y += Math.sin(ang);
        const xi = ((Math.floor(x) % size) + size) % size;
        const yi = ((Math.floor(y) % size) + size) % size;
        scratchMask[yi * size + xi] = 1;
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      let st = Math.max(0, (low[i] - 0.45) * 2.4) * (r.stainAmount ?? 0.5);
      let shade = 0.88 + (mid[i] - 0.5) * 0.25 + (fine[i] - 0.5) * (r.speckle ?? 0.15);
      let h = mid[i] * 0.6 + fine[i] * 0.4;
      let groove = 0;
      if (r.grid) {
        const cell = size / r.grid.cells;
        const gx = x % cell;
        const gy = y % cell;
        const d = Math.min(gx, gy, cell - gx, cell - gy);
        if (d < r.grid.width) {
          groove = 1 - d / r.grid.width;
          shade *= 1 - r.grid.darkness * groove;
          st = Math.min(1, st + groove * 0.4);
        }
        h -= groove * (r.grid.bevel ?? 0.6);
        // per-tile tonal variation
        const tileId = Math.floor(x / cell) * 31 + Math.floor(y / cell) * 17;
        const tv = (Math.sin(tileId * 12.9898 + r.seed) * 43758.5453) % 1;
        shade *= 0.95 + Math.abs(tv) * 0.08;
      }
      if (r.streaks) {
        const coord = r.streaks.vertical ? x : y;
        const sv = Math.sin(coord * 0.9 + fine[(coord * 37) % (size * size)] * 6);
        shade *= 1 + sv * 0.02 * r.streaks.amount;
        if (r.streaks.vertical) st += Math.max(0, mid[(x * 13) % size] - 0.55) * (y / size) * r.streaks.amount;
      }
      const sc = scratchMask[i];
      const k = i * 4;
      for (let c = 0; c < 3; c++) {
        let v = base[c] * (1 - st) + stain[c] * st;
        v = v * shade + sc * 10;
        aImg.data[k + c] = Math.max(0, Math.min(255, v));
      }
      aImg.data[k + 3] = 255;
      const rv = r.roughness[0] + (r.roughness[1] - r.roughness[0]) * (0.5 * mid[i] + 0.3 * st + 0.2 * fine[i]) - sc * 0.12;
      const rb = Math.max(0, Math.min(255, (rv + groove * 0.1) * 255));
      rImg.data[k] = rImg.data[k + 1] = rImg.data[k + 2] = rb;
      rImg.data[k + 3] = 255;
      height[i] = h - sc * 0.3;
    }
  }
  albedo.g.putImageData(aImg, 0, 0);
  rough.g.putImageData(rImg, 0, 0);
  const normal = normalFromHeight(height, size, (r.bump ?? 1) * 3);
  return { map: toTexture(albedo.c, true), roughnessMap: toTexture(rough.c, false), normalMap: toTexture(normal, false) };
}

/** Radial gradient sprite texture (glows, halos, decals). */
export function radialTexture(size: number, stops: Array<[number, string]>): THREE.Texture {
  const { c, g } = makeCanvas(size, size);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Static printed label / sign / poster texture. */
export function labelTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const { c, g } = makeCanvas(w, h);
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
