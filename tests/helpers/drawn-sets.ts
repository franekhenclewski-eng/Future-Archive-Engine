/**
 * The drawn ground of a set in Node: the set's own builder (src/engines/render/runtime/environments/) run with stand-in
 * materials that keep whether a surface is transparent, and rays cast straight down on its meshes. Nothing is rendered.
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

/** A surface under a point: its height (m), whether it is level there, and the material it is drawn with. */
export interface DrawnHit {
  y: number;
  level: boolean;
  material: string;
}

export interface DrawnSet {
  /** the opaque surfaces a vertical line through (x, z) crosses, from `from` down, the highest first */
  hits(x: number, z: number, from: number): DrawnHit[];
}

/** The triangles of a set in the world, found by the square of the ground plan they reach into (CELL metres). */
class Triangles {
  static readonly CELL = 0.25;
  /** nine coordinates per triangle */
  private readonly at: number[] = [];
  private readonly material: string[] = [];
  private readonly cells = new Map<string, number[]>();
  /** triangles that reach into more than LARGE squares (the ground outdoors): looked at for every ray */
  private readonly large: number[] = [];
  static readonly LARGE = 200;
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
        const [i0, i1, j0, j1] = [x0, x1, z0, z1].map((c) => Math.floor(c / Triangles.CELL));
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > Triangles.LARGE) this.large.push(id);
        else
          for (let i = i0; i <= i1; i++)
            for (let j = j0; j <= j1; j++) {
              const cell = this.cells.get(`${i},${j}`);
              if (cell) cell.push(id);
              else this.cells.set(`${i},${j}`, [id]);
            }
      }
      m.identity();
    }
  }

  /** Where the vertical line through (x, z) crosses them, below `from`, the highest first. */
  under(x: number, z: number, from: number): DrawnHit[] {
    const hits: DrawnHit[] = [];
    for (const id of [...this.large, ...(this.cells.get(`${Math.floor(x / Triangles.CELL)},${Math.floor(z / Triangles.CELL)}`) ?? [])]) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = this.at.slice(id * 9, id * 9 + 9);
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az); // twice the area seen from above
      if (Math.abs(area) < 1e-12) continue;
      const v = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / area;
      const w = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / area;
      if (v < 0 || w < 0 || v + w > 1) continue;
      const y = ay + v * (by - ay) + w * (cy - ay);
      if (y > from) continue;
      const normal = new THREE.Vector3(bx - ax, by - ay, bz - az).cross(new THREE.Vector3(cx - ax, cy - ay, cz - az));
      hits.push({ y, level: Math.abs(normal.y) / normal.length() > 0.999, material: this.material[id] });
    }
    return hits.sort((a, b) => b.y - a.y);
  }
}

/** Build set `envId` for `seed`; its opaque meshes answer the rays. */
export async function drawnSet(envId: string, seed = 7001): Promise<DrawnSet> {
  const preset = Object.keys(environments[envId].lightingPresets)[0];
  const payload = {
    seed,
    fps: 30,
    quality: QUALITY.draft,
    shot: { environment: { template: envId, params: {} }, lighting: { preset }, tracks: {}, characters: [], props: [], camera: {} },
    cast: {},
  } as unknown as RuntimeShot;
  const renderer = new Proxy({}, { get: (_t, k) => (k === 'capabilities' ? { getMaxAnisotropy: () => 1, isWebGL2: true } : k === 'shadowMap' ? {} : () => undefined), set: () => true });
  const ctx = new BuildContext(payload, renderer as THREE.WebGLRenderer);
  const material = (name: string, o?: { transparent?: boolean }) => new THREE.MeshStandardMaterial({ name, side: THREE.DoubleSide, transparent: !!o?.transparent });
  (ctx as { materials: unknown }).materials = new Proxy({}, { get: () => material });
  await BUILDERS[envId](ctx);
  ctx.scene.updateMatrixWorld(true);
  const drawn = new Triangles();
  ctx.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const materials = [mesh.material].flat();
    if (mesh.isMesh && !materials.every((x) => x.transparent)) drawn.add(mesh, materials[0].name);
  });
  return { hits: (x, z, from) => drawn.under(x, z, from) };
}
