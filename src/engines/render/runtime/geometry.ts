/**
 * Geometry helpers. Two rules from the Visual Bible are enforced here:
 *  1. No razor-sharp CG edges on manufactured objects: use bevelled boxes so
 *     edges catch light (biggest single step away from a "game asset" look).
 *  2. Textures are mapped in world units so a tile is the same size on every
 *     wall regardless of the mesh dimensions.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Box whose UVs are in metres / tileSize (so material repeat is size-independent). */
export function worldBox(w: number, h: number, d: number, tile = 1, bevel = 0): THREE.BufferGeometry {
  const g = bevel > 0 ? new RoundedBoxGeometry(w, h, d, 2, bevel) : new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const ax = Math.abs(n.getX(i));
    const ay = Math.abs(n.getY(i));
    let su: number;
    let sv: number;
    if (ax >= ay && ax >= Math.abs(n.getZ(i))) {
      su = d;
      sv = h;
    } else if (ay >= Math.abs(n.getZ(i))) {
      su = w;
      sv = d;
    } else {
      su = w;
      sv = h;
    }
    uv.setXY(i, (uv.getX(i) * su) / tile, (uv.getY(i) * sv) / tile);
  }
  uv.needsUpdate = true;
  return g;
}

/** Plane with UVs in metres / tileSize. */
export function worldPlane(w: number, h: number, tile = 1): THREE.PlaneGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * h) / tile);
  return g;
}

export function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, pos?: [number, number, number], rot?: [number, number, number]) {
  const m = new THREE.Mesh(geo, mat);
  if (pos) m.position.set(...pos);
  if (rot) m.rotation.set(...rot);
  return m;
}

/** Bevelled box mesh shortcut. */
export function bbox(w: number, h: number, d: number, mat: THREE.Material, pos: [number, number, number], bevel = 0.012, tile = 1): THREE.Mesh {
  return mesh(worldBox(w, h, d, tile, Math.min(bevel, w / 2.2, h / 2.2, d / 2.2)), mat, pos);
}

export function cylinder(r: number, h: number, mat: THREE.Material, pos: [number, number, number], seg = 24, rTop?: number) {
  return mesh(new THREE.CylinderGeometry(rTop ?? r, r, h, seg), mat, pos);
}

/** Tube that lies along a list of points (cables, pipes). */
export function tube(points: THREE.Vector3[], radius: number, mat: THREE.Material, segments = 64) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  return new THREE.Mesh(new THREE.TubeGeometry(curve, segments, radius, 8, false), mat);
}

/** Lathe (machined / turned parts) from a [radius, height] profile. */
export function lathe(profile: Array<[number, number]>, mat: THREE.Material, segments = 48) {
  return new THREE.Mesh(
    new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      segments,
    ),
    mat,
  );
}

/** Part of a level floor in another material: a convex outline seen from above, its corners as [x, z] in the world. */
export interface FloorPatch {
  /** null: an opening, nothing is drawn there */
  material: THREE.Material | null;
  outline: ReadonlyArray<readonly [x: number, z: number]>;
}

/** The outline of a rectangle of w × d metres around (x, z), turned by `turn` radians about the vertical. */
export function patchOutline(x: number, z: number, w: number, d: number, turn = 0): Array<[number, number]> {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ].map(([a, b]) => [x + a * c + b * s, z - a * s + b * c]);
}

type FloorCell = Array<[number, number]>;

/** Which side of the line a → b the point p is on (m from the line, left positive). */
const sideOf = (a: readonly [number, number], b: readonly [number, number], p: readonly [number, number]): number =>
  ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Cut every cell along the whole line a → b. Two cells that share an edge get the same new corner on it. */
function cutCells(cells: FloorCell[], a: readonly [number, number], b: readonly [number, number]): FloorCell[] {
  const ON = 1e-6;
  const crossing = new Map<string, [number, number]>();
  const cross = (p: [number, number], q: [number, number], dp: number, dq: number): [number, number] => {
    // the same corner whichever way round the edge is walked
    const [u, v, du, dv] = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? [p, q, dp, dq] : [q, p, dq, dp];
    const key = `${u[0]},${u[1]},${v[0]},${v[1]}`;
    let x = crossing.get(key);
    if (!x) crossing.set(key, (x = [u[0] + ((v[0] - u[0]) * du) / (du - dv), u[1] + ((v[1] - u[1]) * du) / (du - dv)]));
    return x;
  };
  return cells.flatMap((cell) => {
    const d = cell.map((p) => {
      const s = sideOf(a, b, p);
      return Math.abs(s) < ON ? 0 : s;
    });
    if (d.every((s) => s >= 0) || d.every((s) => s <= 0)) return [cell];
    const left: FloorCell = [];
    const right: FloorCell = [];
    cell.forEach((p, i) => {
      const j = (i + 1) % cell.length;
      if (d[i] >= 0) left.push(p);
      if (d[i] <= 0) right.push(p);
      if (d[i] * d[j] < 0) {
        const x = cross(p, cell[j], d[i], d[j]);
        left.push(x);
        right.push(x);
      }
    });
    return [left, right];
  });
}

/**
 * A level floor with paint, a road or an opening flush in it. Paint has no height, but a plane laid on the floor needs
 * one or it flickers (and Cycles has no depth offset), and a foot on it then stands in it or over it. Here the floor is
 * cut along the outlines and every piece has one material, so nothing overlaps in either renderer and the whole floor is
 * at `y`. The cuts run right across the floor, so neighbouring pieces share their corners and leave no cracks.
 * Where patches overlap the later one is drawn. `tile` is the size of a texture tile (m), as in worldPlane.
 */
export function levelFloor(f: { y?: number; x: readonly [number, number]; z: readonly [number, number]; tile: number; material: THREE.Material; patches: readonly FloorPatch[] }): THREE.Group {
  const { x, z, tile } = f;
  let cells: FloorCell[] = [
    [
      [x[0], z[0]],
      [x[1], z[0]],
      [x[1], z[1]],
      [x[0], z[1]],
    ],
  ];
  for (const { outline } of f.patches) outline.forEach((a, i) => (cells = cutCells(cells, a, outline[(i + 1) % outline.length])));
  const pieces = new Map<THREE.Material, { position: number[]; uv: number[] }>();
  for (const cell of cells) {
    const mid: [number, number] = [cell.reduce((s, p) => s + p[0], 0) / cell.length, cell.reduce((s, p) => s + p[1], 0) / cell.length];
    const inside = ({ outline }: FloorPatch) => {
      const sides = outline.map((a, i) => sideOf(a, outline[(i + 1) % outline.length], mid));
      return sides.every((s) => s > 0) || sides.every((s) => s < 0);
    };
    const patch = [...f.patches].reverse().find(inside);
    const material = patch ? patch.material : f.material;
    if (!material) continue;
    let piece = pieces.get(material);
    if (!piece) pieces.set(material, (piece = { position: [], uv: [] }));
    // the cells keep the turn of the first one: (x0, z0) → (x1, z0) → (x1, z1), which faces down; so back to front
    for (let k = 1; k + 1 < cell.length; k++)
      for (const [px, pz] of [cell[0], cell[k + 1], cell[k]]) {
        piece.position.push(px, f.y ?? 0, pz);
        piece.uv.push((px - x[0]) / tile, (z[1] - pz) / tile);
      }
  }
  const g = new THREE.Group();
  for (const [material, { position, uv }] of pieces) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geo.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(
        position.map((_, i) => (i % 3 === 1 ? 1 : 0)),
        3,
      ),
    );
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const m = new THREE.Mesh(geo, material);
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

/** Merge static meshes sharing a material to cut draw calls. */
export function mergeStatic(meshes: THREE.Mesh[], mat: THREE.Material): THREE.Mesh {
  const geos = meshes.map((m) => {
    m.updateMatrix();
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrix);
    return g.index ? g.toNonIndexed() : g;
  });
  const merged = mergeGeometries(geos, false);
  return new THREE.Mesh(merged!, mat);
}
