/**
 * Terrain of an exterior set as the pictures show it: the heights of the ground mesh, and the height and slope between
 * its vertices on the triangles that are drawn. Pure numbers (no three, no DOM): the set's builder makes its mesh from
 * the same heights (runtime/environments/exterior.ts), the floor table reads them for a foot (floors.ts `ground`).
 *
 * The dunes come from noise of the scene's seed (core/scenes.ts setSeedOf), so the ground has a height only for a shot of a film.
 */
import { noiseField } from '../../../core/math.js';

/** A square grid of vertices about the origin, row by row from −z to +z, each from −x to +x, as THREE.PlaneGeometry has them. */
export interface Terrain {
  /** side of the square (m), and the number of cells along it */
  size: number;
  cells: number;
  /** heights of the (cells + 1)² vertices, in the precision of the mesh */
  heights: Float32Array;
}

/** The ground of the research station (station-exterior): level within 18 m of (0, −20), dunes, and ridges beyond 90 m. */
function stationGround(seed: number): Terrain {
  const [size, cells] = [360, 180];
  const nf = noiseField(128, seed + 5, 4, 4, 0.5);
  const heights = new Float32Array((cells + 1) ** 2);
  for (let row = 0, i = 0; row <= cells; row++)
    for (let col = 0; col <= cells; col++, i++) {
      const x = (col * size) / cells - size / 2;
      const z = (row * size) / cells - size / 2;
      const u = Math.floor(((x / size + 0.5) * 127 + 128) % 128);
      const v = Math.floor(((z / size + 0.5) * 127 + 128) % 128);
      const dist = Math.hypot(x, z + 20);
      // flatten the station pad, raise dunes and distant ridges
      const flat = Math.min(1, Math.max(0, (dist - 18) / 30));
      const dune = (nf[v * 128 + u] - 0.5) * 2.2 + Math.sin(x * 0.08 + z * 0.03) * 0.35;
      const ridge = Math.max(0, dist - 90) * 0.06;
      heights[i] = dune * flat + ridge * (0.5 + nf[(u * 7) % 128] * 0.8);
    }
  return { size, cells, heights };
}

/** The terrains asked for last: a film has one per scene outdoors, 131 kB each. */
const KEPT = 32;
const kept = new Map<number, Terrain>();

export function stationTerrain(seed: number): Terrain {
  let t = kept.get(seed);
  if (!t) {
    t = stationGround(seed);
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
    kept.set(seed, t);
  }
  return t;
}

export interface GroundAt {
  y: number;
  /** rise per metre toward +x and toward +z of the triangle under the point */
  slope: [number, number];
}

/** The drawn ground at (x, z); null beyond the mesh. Each cell is two triangles that share the diagonal from (−x, +z) to (+x, −z). */
export function groundAt(t: Terrain, x: number, z: number): GroundAt | null {
  const step = t.size / t.cells;
  const cx = (x + t.size / 2) / step;
  const cz = (z + t.size / 2) / step;
  if (!(cx >= 0 && cx <= t.cells && cz >= 0 && cz <= t.cells)) return null;
  const col = Math.min(Math.floor(cx), t.cells - 1);
  const row = Math.min(Math.floor(cz), t.cells - 1);
  const [fx, fz] = [cx - col, cz - row];
  const i = row * (t.cells + 1) + col;
  const h = t.heights;
  const [a, d, b, c] = [h[i], h[i + 1], h[i + t.cells + 1], h[i + t.cells + 2]];
  // (a: −x −z, d: +x −z, b: −x +z, c: +x +z; triangles a b d and b c d)
  if (fx + fz <= 1) return { y: a + (d - a) * fx + (b - a) * fz, slope: [(d - a) / step, (b - a) / step] };
  return { y: c + (b - c) * (1 - fx) + (d - c) * (1 - fz), slope: [(c - b) / step, (c - d) / step] };
}
