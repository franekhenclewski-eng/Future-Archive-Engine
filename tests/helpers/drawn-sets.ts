/**
 * The drawn ground of a set in Node: the set's own builder (src/engines/render/runtime/environments/) run with stand-in
 * materials that keep whether a surface is transparent, and rays cast straight down on its meshes. Nothing is rendered.
 * What stands in the set is found the same way: a point is inside an object when it is between the lower and the upper
 * surface of one closed mesh.
 */
import * as THREE from 'three';
import { BuildContext, type RuntimeShot } from '../../src/engines/render/runtime/context.js';
import { environments, QUALITY } from '../../src/engines/render/index.js';
import { buildArray } from '../../src/engines/render/runtime/environments/array.js';
import { buildBiotech } from '../../src/engines/render/runtime/environments/biotech.js';
import { buildControlCenter } from '../../src/engines/render/runtime/environments/control.js';
import { buildCorridor } from '../../src/engines/render/runtime/environments/corridor.js';
import { buildExterior } from '../../src/engines/render/runtime/environments/exterior.js';
import { buildLab } from '../../src/engines/render/runtime/environments/lab.js';
import { buildObservatory } from '../../src/engines/render/runtime/environments/observatory.js';
import { buildPlatform } from '../../src/engines/render/runtime/environments/platform.js';
import { propBuilders } from '../../src/engines/render/runtime/props.js';
import type { CharacterPlacement, PropPlacement } from '../../src/core/schema.js';

/** The builder of every set, as runtime/main.ts chooses it. */
const BUILDERS: Record<string, (ctx: BuildContext) => unknown> = {
  'lab-interior': buildLab,
  'station-exterior': buildExterior,
  'biotech-lab': buildBiotech,
  'control-center': buildControlCenter,
  'service-corridor': buildCorridor,
  observatory: buildObservatory,
  'research-platform': buildPlatform,
  'array-exterior': buildArray,
};

// signs and screens draw their textures on a canvas: irrelevant here
const noop: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop), apply: () => noop });
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };

/** A surface under a point: its height (m), whether it is level there, whether it faces up, and what it is drawn with. */
export interface DrawnHit {
  y: number;
  level: boolean;
  up: boolean;
  material: string;
}

export interface DrawnSet {
  /** the opaque surfaces a vertical line through (x, z) crosses, from `from` down, the highest first */
  hits(x: number, z: number, from: number): DrawnHit[];
  /** the material of an opaque object with the point inside it; null: the point is in the open */
  inside(x: number, y: number, z: number): string | null;
  /** the material of the first opaque surface on the straight line from `a` to `b`; null: `b` is seen from `a` */
  between(a: readonly [number, number, number], b: readonly [number, number, number]): string | null;
}

/**
 * The triangles of a set in the world, found by the squares of the ground plan they reach into. A triangle is kept in the
 * finest grid of which it reaches into a few squares (a console in squares of 0.1 m, the ground outdoors in larger ones).
 */
class Triangles {
  /** the squares of each grid (m) */
  static readonly CELLS = [0.1, 0.4, 1.6, 6.4, 25.6, 102.4, 1638.4];
  /** nine coordinates per triangle */
  private readonly at: number[] = [];
  private readonly material: string[] = [];
  /** the drawn mesh of each triangle (every instance is one) */
  private readonly part: number[] = [];
  private parts = 0;
  private readonly grids = Triangles.CELLS.map(() => new Map<string, number[]>());
  /** no floor is lower (m): what lies below, such as the sea under the platform, is left out */
  static readonly DEEP = -1;

  /** Every triangle of a mesh, of each of its instances. */
  add(mesh: THREE.Mesh, material: string): void {
    const p = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const instances = mesh instanceof THREE.InstancedMesh ? mesh.count : 1;
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    for (let n = 0; n < instances; n++) {
      if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(n, m);
      m.premultiply(mesh.matrixWorld);
      for (let k = 0; k + 2 < (index?.count ?? p.count); k += 3) {
        const t = [0, 1, 2].flatMap((c) =>
          v
            .fromBufferAttribute(p, index ? index.getX(k + c) : k + c)
            .applyMatrix4(m)
            .toArray(),
        );
        if (Math.max(t[1], t[4], t[7]) < Triangles.DEEP) continue;
        const [x0, x1] = [Math.min(t[0], t[3], t[6]), Math.max(t[0], t[3], t[6])];
        const [z0, z1] = [Math.min(t[2], t[5], t[8]), Math.max(t[2], t[5], t[8])];
        const id = this.material.length;
        this.at.push(...t);
        this.material.push(material);
        this.part.push(this.parts);
        const level = Triangles.CELLS.findIndex((c, k, all) => k === all.length - 1 || Math.max(x1 - x0, z1 - z0) <= 8 * c);
        const [i0, i1, j0, j1] = [x0, x1, z0, z1].map((c) => Math.floor(c / Triangles.CELLS[level]));
        for (let i = i0; i <= i1; i++)
          for (let j = j0; j <= j1; j++) {
            const cell = this.grids[level].get(`${i},${j}`);
            if (cell) cell.push(id);
            else this.grids[level].set(`${i},${j}`, [id]);
          }
      }
      m.identity();
      this.parts++;
    }
  }

  /** Where the vertical line through (x, z) crosses the triangles, in no order. */
  private *crossings(x: number, z: number): Generator<{ id: number; y: number; up: number }> {
    const { at } = this;
    for (const [level, grid] of this.grids.entries())
      for (const id of grid.get(`${Math.floor(x / Triangles.CELLS[level])},${Math.floor(z / Triangles.CELLS[level])}`) ?? []) {
        const k = id * 9;
        const [ax, az] = [at[k], at[k + 2]];
        const [bx, bz] = [at[k + 3] - ax, at[k + 5] - az];
        const [cx, cz] = [at[k + 6] - ax, at[k + 8] - az];
        const area = bx * cz - cx * bz; // twice the area seen from above, negative when the triangle faces up
        if (Math.abs(area) < 1e-12) continue;
        const v = ((x - ax) * cz - cx * (z - az)) / area;
        const w = (bx * (z - az) - (x - ax) * bz) / area;
        if (v < 0 || w < 0 || v + w > 1) continue;
        yield { id, y: at[k + 1] + v * (at[k + 4] - at[k + 1]) + w * (at[k + 7] - at[k + 1]), up: -area };
      }
  }

  /** The material of the first triangle that the line from `a` to `b` crosses. */
  first(a: THREE.Vector3, b: THREE.Vector3): string | null {
    const ray = new THREE.Ray(a, b.clone().sub(a).normalize());
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
    const hit = new THREE.Vector3();
    let near = a.distanceTo(b);
    let material: string | null = null;
    for (let id = 0; id < this.material.length; id++) {
      corners.forEach((c, k) => c.fromArray(this.at, id * 9 + k * 3));
      if (!ray.intersectTriangle(...corners, false, hit) || a.distanceTo(hit) >= near) continue;
      near = a.distanceTo(hit);
      material = this.material[id];
    }
    return material;
  }

  /** The surfaces under (x, z), below `from`, the highest first. */
  under(x: number, z: number, from: number): DrawnHit[] {
    const hits: DrawnHit[] = [];
    for (const { id, y, up } of this.crossings(x, z)) {
      if (y > from) continue;
      const [a, b, c] = [0, 3, 6].map((k) => new THREE.Vector3().fromArray(this.at, id * 9 + k));
      const normal = b.sub(a).cross(c.sub(a));
      hits.push({ y, level: Math.abs(normal.y) / normal.length() > 0.999, up: up > 0, material: this.material[id] });
    }
    return hits.sort((a, b) => b.y - a.y);
  }

  /** The material of a mesh with (x, y, z) between a surface that faces down below it and one that faces up over it. */
  inside(x: number, y: number, z: number): string | null {
    const layers = new Map<number, { over: number; below: number; material: string }>();
    for (const { id, y: h, up } of this.crossings(x, z)) {
      const n = this.part[id];
      let l = layers.get(n);
      if (!l) layers.set(n, (l = { over: 0, below: 0, material: this.material[id] }));
      if (h > y) l.over += Math.sign(up);
      else l.below -= Math.sign(up);
    }
    // a sheet has one of the two only, and a point over, under or beside a closed mesh has as many of each kind
    for (const l of layers.values()) if (l.over > 0 && l.below > 0) return l.material;
    return null;
  }
}

/**
 * Set `envId` built for `seed`. `pinned`: as a production pinned to legacy is drawn; `props`: the props of a shot in it,
 * placed as runtime/main.ts does; `characters`: those of the shot (not built: a set may look at where they are).
 */
export async function builtShot(envId: string, seed = 7001, { pinned = false, props = [] as PropPlacement[], characters = [] as CharacterPlacement[] } = {}): Promise<BuildContext> {
  const preset = Object.keys(environments[envId].lightingPresets)[0];
  const payload = {
    seed,
    fps: 30,
    quality: QUALITY.draft,
    shot: { environment: { template: envId, params: {} }, lighting: { preset }, tracks: {}, characters, props, camera: {} },
    cast: {},
    locomotion: { mode: pinned ? 'legacy' : 'plan' },
  } as unknown as RuntimeShot;
  const renderer = new Proxy({}, { get: (_t, k) => (k === 'capabilities' ? { getMaxAnisotropy: () => 1, isWebGL2: true } : k === 'shadowMap' ? {} : () => undefined), set: () => true });
  const ctx = new BuildContext(payload, renderer as THREE.WebGLRenderer);
  const material = (name: string, o?: { transparent?: boolean }) => new THREE.MeshStandardMaterial({ name, side: THREE.DoubleSide, transparent: !!o?.transparent });
  (ctx as { materials: unknown }).materials = new Proxy({}, { get: () => material });
  await BUILDERS[envId](ctx);
  for (const p of props) ctx.placeProp(propBuilders[p.asset](ctx, p), p);
  ctx.scene.updateMatrixWorld(true);
  return ctx;
}

export const builtSet = async (...args: Parameters<typeof builtShot>): Promise<THREE.Scene> => (await builtShot(...args)).scene;

/** The opaque meshes of a built set, which answer the rays. */
export async function drawnSet(...args: Parameters<typeof builtShot>): Promise<DrawnSet> {
  const scene = await builtSet(...args);
  const drawn = new Triangles();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const materials = [mesh.material].flat();
    if (mesh.isMesh && !materials.every((x) => x.transparent)) drawn.add(mesh, materials[0].name);
  });
  return {
    hits: (x, z, from) => drawn.under(x, z, from),
    inside: (x, y, z) => drawn.inside(x, y, z),
    between: (a, b) => drawn.first(new THREE.Vector3(...a), new THREE.Vector3(...b)),
  };
}
