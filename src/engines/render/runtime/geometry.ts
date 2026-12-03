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
