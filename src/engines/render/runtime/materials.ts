/**
 * Material library. Every surface in Future Archive comes from a named
 * material here so the world stays consistent between shots and films.
 * Materials are cached per shot load; textures are generated once.
 */
import * as THREE from 'three';
import { palette } from '../../../core/style.js';
import { surface, type SurfaceRecipe } from './textures.js';

type MaterialFactory = (lib: MaterialLibrary) => THREE.Material;

const RECIPES: Record<string, Omit<SurfaceRecipe, 'seed'> & { repeat?: number; metalness?: number }> = {
  concreteWall: { base: palette.concreteLight, stain: '#5d5a52', stainAmount: 0.35, speckle: 0.22, roughness: [0.75, 0.95], bump: 0.6 },
  paintLower: {
    base: palette.institutionalGreen,
    stain: '#2f342f',
    stainAmount: 0.45,
    speckle: 0.1,
    roughness: [0.45, 0.8],
    bump: 0.35,
    scratches: 0.8,
    streaks: { amount: 0.8, vertical: true },
  },
  paintUpper: {
    base: palette.paperWhite,
    stain: '#8d8676',
    stainAmount: 0.5,
    speckle: 0.08,
    roughness: [0.55, 0.85],
    bump: 0.3,
    streaks: { amount: 1, vertical: true },
  },
  floorTiles: {
    base: '#5a5e58',
    stain: '#2c2e2a',
    stainAmount: 0.55,
    speckle: 0.18,
    roughness: [0.35, 0.8],
    bump: 0.8,
    grid: { cells: 4, width: 2.2, darkness: 0.55, bevel: 0.5 },
    scratches: 0.35,
  },
  ceiling: { base: '#8f8c84', stain: '#55524b', stainAmount: 0.3, speckle: 0.25, roughness: [0.85, 0.98], bump: 0.4, grid: { cells: 4, width: 1.5, darkness: 0.35 } },
  paintedMetal: { base: '#5b625f', stain: '#3a3d3a', stainAmount: 0.4, speckle: 0.06, roughness: [0.35, 0.65], bump: 0.25, scratches: 1.5 },
  rackMetal: { base: '#3b4043', stain: '#22262a', stainAmount: 0.3, speckle: 0.05, roughness: [0.4, 0.6], bump: 0.2, scratches: 1, grid: { cells: 2, width: 1.2, darkness: 0.4 } },
  brushedSteel: { base: palette.steel, stain: '#4d5257', stainAmount: 0.25, speckle: 0.04, roughness: [0.25, 0.45], bump: 0.15, streaks: { amount: 2, vertical: false }, metalness: 0.85 },
  anodizedDark: { base: '#2b2e33', stain: '#191b1e', stainAmount: 0.2, speckle: 0.04, roughness: [0.3, 0.45], bump: 0.15, streaks: { amount: 1.2, vertical: false }, metalness: 0.7 },
  stationPanel: {
    base: palette.expeditionOrange,
    stain: '#6f4a39',
    stainAmount: 0.6,
    speckle: 0.12,
    roughness: [0.55, 0.85],
    bump: 0.5,
    grid: { cells: 3, width: 1.6, darkness: 0.45 },
    streaks: { amount: 1.5, vertical: true },
  },
  stationGrey: { base: '#8a8d8c', stain: '#4f5252', stainAmount: 0.45, speckle: 0.1, roughness: [0.55, 0.85], bump: 0.45, grid: { cells: 3, width: 1.4, darkness: 0.4 } },
  snow: { base: '#dfe7f0', stain: '#b8c6d6', stainAmount: 0.4, speckle: 0.12, roughness: [0.7, 0.95], bump: 1.3 },
  // ---- modular kit surfaces (v2)
  epoxyFloor: { base: '#b9bcb6', stain: '#8f948e', stainAmount: 0.3, speckle: 0.06, roughness: [0.18, 0.45], bump: 0.15, scratches: 0.6 },
  cleanPanel: { base: '#d3d5cf', stain: '#a9aca5', stainAmount: 0.25, speckle: 0.04, roughness: [0.35, 0.55], bump: 0.15, grid: { cells: 2, width: 1.1, darkness: 0.35, bevel: 0.4 } },
  deckSteel: { base: '#4d524f', stain: '#5b4433', stainAmount: 0.55, speckle: 0.15, roughness: [0.45, 0.85], bump: 0.7, scratches: 1.2, grid: { cells: 4, width: 1.2, darkness: 0.5 } },
  rustSteel: { base: '#5a5650', stain: '#6b4632', stainAmount: 0.7, speckle: 0.2, roughness: [0.55, 0.9], bump: 0.6, streaks: { amount: 1.8, vertical: true } },
  hazardYellow: { base: '#b38a2e', stain: '#4a3d22', stainAmount: 0.5, speckle: 0.12, roughness: [0.45, 0.8], bump: 0.4, scratches: 1.5 },
  darkConcrete: { base: '#45484a', stain: '#2b2d2e', stainAmount: 0.45, speckle: 0.2, roughness: [0.7, 0.95], bump: 0.7 },
  domePanel: { base: '#a7aaa8', stain: '#6e716f', stainAmount: 0.35, speckle: 0.05, roughness: [0.35, 0.6], bump: 0.25, grid: { cells: 6, width: 1.2, darkness: 0.45 } },
  carpetTile: { base: '#2c3136', stain: '#1e2226', stainAmount: 0.35, speckle: 0.35, roughness: [0.85, 1.0], bump: 0.5, grid: { cells: 2, width: 0.8, darkness: 0.25 } },
  saltFlat: { base: '#b9b3a6', stain: '#8c8679', stainAmount: 0.45, speckle: 0.2, roughness: [0.75, 0.95], bump: 1.0, grid: { cells: 3, width: 2.5, darkness: 0.18 } },
  facadePanel: { base: '#8f9496', stain: '#5d6264', stainAmount: 0.3, speckle: 0.05, roughness: [0.3, 0.55], bump: 0.2, grid: { cells: 2, width: 1.0, darkness: 0.5 }, metalness: 0.55 },
  fabric: { base: '#ffffff', stain: '#d8d8d8', stainAmount: 0.25, speckle: 0.2, roughness: [0.8, 0.98], bump: 0.6 },
};

export class MaterialLibrary {
  private cache = new Map<string, THREE.Material>();
  private maps = new Map<string, ReturnType<typeof surface>>();
  private factories: Record<string, MaterialFactory> = {};

  constructor(
    private seed: number,
    private textureSize: number,
    private renderer: THREE.WebGLRenderer,
  ) {}

  surfaceMaps(name: string) {
    let m = this.maps.get(name);
    if (!m) {
      const r = RECIPES[name];
      if (!r) throw new Error(`Unknown surface recipe ${name}`);
      const size = ['floorTiles', 'snow', 'epoxyFloor', 'deckSteel', 'saltFlat'].includes(name) ? this.textureSize : Math.max(256, this.textureSize / 2);
      m = surface(size, { ...r, seed: this.seed * 31 + name.length * 977 + name.charCodeAt(0) });
      this.maps.set(name, m);
    }
    return m;
  }

  /**
   * Textured PBR surface. `repeat` = texture repetitions across UV 0..1;
   * pass a key suffix to get distinct repeat settings for the same recipe.
   */
  surface(name: string, opts: { repeat?: [number, number]; color?: string; key?: string } = {}): THREE.MeshStandardMaterial {
    const key = `surface:${name}:${opts.key ?? ''}:${opts.repeat?.join('x') ?? '1x1'}:${opts.color ?? ''}`;
    const hit = this.cache.get(key);
    if (hit) return hit as THREE.MeshStandardMaterial;
    const base = this.surfaceMaps(name);
    const rep = opts.repeat ?? [1, 1];
    const clone = (t: THREE.Texture) => {
      if (rep[0] === 1 && rep[1] === 1) return t;
      const c = t.clone();
      c.repeat.set(rep[0], rep[1]);
      c.needsUpdate = true;
      return c;
    };
    const r = RECIPES[name];
    const m = new THREE.MeshStandardMaterial({
      map: clone(base.map),
      roughnessMap: clone(base.roughnessMap),
      normalMap: clone(base.normalMap),
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 1,
      metalness: r.metalness ?? 0.05,
      color: opts.color ? new THREE.Color(opts.color) : new THREE.Color(0xffffff),
    });
    this.cache.set(key, m);
    return m;
  }

  /** Untextured material with consistent naming (cached). */
  plain(key: string, params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    const hit = this.cache.get('plain:' + key);
    if (hit) return hit as THREE.MeshStandardMaterial;
    const m = new THREE.MeshStandardMaterial(params);
    this.cache.set('plain:' + key, m);
    return m;
  }

  /** Emissive material whose intensity is animated by the caller. */
  emissive(key: string, color: string, intensity = 1, base = '#111111'): THREE.MeshStandardMaterial {
    return this.plain('emissive:' + key, {
      color: base,
      emissive: new THREE.Color(color),
      emissiveIntensity: intensity,
      roughness: 0.5,
      metalness: 0,
    });
  }

  register(name: string, f: MaterialFactory) {
    this.factories[name] = f;
  }

  dispose() {
    this.cache.forEach((m) => m.dispose());
    this.maps.forEach((m) => {
      m.map.dispose();
      m.roughnessMap.dispose();
      m.normalMap.dispose();
    });
    void this.renderer;
  }
}
