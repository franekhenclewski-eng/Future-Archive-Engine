/**
 * Which piece of clothing is outermost: rings cut through the drawn clothes of a procedural figure
 * (src/engines/character/runtime/outfits.ts) in the pose it stands in. Nothing is rendered.
 */
import { THREE, build, type HarnessCharacter } from './character-harness.js';

type Rig = ReturnType<typeof build>['rig'];

/** A drawn mesh in the world: nine numbers a triangle. */
export interface Shell {
  mesh: THREE.Mesh;
  /** the key that outfits.ts gives the material: main, coat-open, legs, under, seam, zip … */
  cloth: string;
  tris: Float64Array;
}

/** The figure at rest in its first frame. */
export const dressed = (character: HarnessCharacter['character']): Rig => {
  const s = build({ character, placement: { cast: 'a', at: [0, 0, 0], actions: [] } });
  s.step(0);
  return s.rig;
};

/** Turn joints (degrees: twist y, bend x, side z, in the rig's own order) and bring the matrices up to date. */
export function pose(rig: Rig, turns: Partial<Record<keyof Rig['joints'], readonly [number, number, number]>>) {
  for (const [j, [x, y, z]] of Object.entries(turns) as Array<[keyof Rig['joints'], readonly [number, number, number]]>)
    rig.joints[j].rotation.set(...([x, y, z].map((d) => (d * Math.PI) / 180) as [number, number, number]), 'YXZ');
  rig.root.updateMatrixWorld(true);
}

/** Every drawn mesh below `from`, as it stands in the world; `leave` ends the way down. */
export function shells(from: THREE.Object3D, leave: readonly THREE.Object3D[] = []): Shell[] {
  const out: Shell[] = [];
  const v = new THREE.Vector3();
  const visit = (o: THREE.Object3D) => {
    if (leave.includes(o) || !o.visible) return;
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      const { index, attributes } = mesh.geometry;
      const at = Array.from({ length: attributes.position.count }, (_, i) => mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).toArray());
      const n = index ? index.count : at.length;
      const tris = new Float64Array(n * 3);
      for (let i = 0; i < n; i++) tris.set(at[index ? index.getX(i) : i], i * 3);
      const name = (mesh.material as THREE.Material).name;
      // (character.ts names a material '<two words>-<key>' or '<character>:<key>:<colour>:<kind>')
      out.push({ mesh, cloth: name.includes(':') ? name.split(':')[1] : name.split('-').slice(2).join('-'), tris });
    }
    o.children.forEach(visit);
  };
  visit(from);
  return out;
}

export interface Ring {
  centre: THREE.Vector3;
  /** the ring lies across this direction */
  up: THREE.Vector3;
  /** azimuth 0, across `up` */
  front: THREE.Vector3;
}

/** The outermost shell in `n` directions around a ring (from `front` towards up x front), and how far out it is. */
export function around(list: readonly Shell[], { centre, up, front }: Ring, n = 72): Array<{ shell: Shell; r: number } | undefined> {
  const side = up.clone().cross(front);
  const out: Array<{ shell: Shell; r: number } | undefined> = Array.from({ length: n });
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const cut: Array<[number, number]> = [];
  for (const shell of list)
    for (let i = 0; i < shell.tris.length; i += 9) {
      const h = p.map((q, k) =>
        q
          .fromArray(shell.tris, i + k * 3)
          .sub(centre)
          .dot(up),
      );
      if (h.every((x) => x > 0) || h.every((x) => x <= 0)) continue;
      cut.length = 0;
      for (const [a, b] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ]) {
        if (h[a] > 0 === h[b] > 0) continue;
        const q = p[a].clone().lerp(p[b], h[a] / (h[a] - h[b]));
        cut.push([q.dot(front), q.dot(side)]);
      }
      // the directions between the two ends of the cut (it does not go round the centre)
      const [[ax, ay], [bx, by]] = cut;
      const from = Math.atan2(ay, ax);
      let turn = Math.atan2(by, bx) - from;
      turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
      const [lo, hi] = turn < 0 ? [from + turn, from] : [from, from + turn];
      for (let k = Math.ceil((lo * n) / (2 * Math.PI)); k <= Math.floor((hi * n) / (2 * Math.PI)); k++) {
        const a = (k * 2 * Math.PI) / n;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const det = c * (by - ay) - s * (bx - ax);
        if (Math.abs(det) < 1e-12) continue;
        const r = (ax * (by - ay) - ay * (bx - ax)) / det;
        const at = ((k % n) + n) % n;
        if (r > (out[at]?.r ?? 0)) out[at] = { shell, r };
      }
    }
  return out;
}

const smooth = (a: number, b: number, x: number) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

/** The ring around the bent trunk at the height `y` over the waist joint (shares of the body height). */
export function trunkRing(rig: Rig, y: number): Ring {
  const { pelvis, spine, chest, neck } = rig.joints;
  const H = rig.H;
  const [pel, wai, che] = [pelvis, spine, chest].map((j) => j.getWorldQuaternion(new THREE.Quaternion()));
  const way = chest.position.y / H;
  const turn = pel
    .clone()
    .slerp(wai, smooth(-0.05, 0.05, y))
    .slerp(che, smooth(way - 0.05, way + 0.05, y));
  const centre =
    y < 0
      ? pelvis.localToWorld(new THREE.Vector3(0, spine.position.y + y * H, 0))
      : y < way
        ? spine.localToWorld(new THREE.Vector3(0, y * H, 0))
        : chest.localToWorld(new THREE.Vector3(0, Math.min(y * H - chest.position.y, neck.position.y), 0));
  return { centre, up: new THREE.Vector3(0, 1, 0).applyQuaternion(turn), front: new THREE.Vector3(0, 0, 1).applyQuaternion(turn) };
}

/** The cloth of a kind that covers the trunk: the tallest shell of it (a hood or a collar is made of the same). */
export function tallest(list: readonly Shell[], cloth: string): Shell {
  const height = ({ tris }: Shell) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = 1; i < tris.length; i += 3) [lo, hi] = [Math.min(lo, tris[i]), Math.max(hi, tris[i])];
    return hi - lo;
  };
  return list.filter((s) => s.cloth === cloth).sort((a, b) => height(b) - height(a))[0];
}

/** How far each corner of `piece` is out of `cloth` (m; negative: inside). */
export function liftOff(piece: Shell, cloth: Shell): number[] {
  const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const flat = new THREE.Triangle(...tri);
  const [q, near, n, out] = Array.from({ length: 4 }, () => new THREE.Vector3());
  const seen = new Map<string, number>();
  for (let v = 0; v < piece.tris.length; v += 3) {
    const p = new THREE.Vector3().fromArray(piece.tris, v);
    const key = p.toArray().map((x) => x.toFixed(5)).join(); // prettier-ignore
    if (seen.has(key)) continue;
    let best = Infinity;
    for (let i = 0; i < cloth.tris.length; i += 9) {
      if (Math.abs(cloth.tris[i + 1] - p.y) > best + 0.06) continue;
      tri.forEach((t, k) => t.fromArray(cloth.tris, i + k * 3));
      flat.closestPointToPoint(p, q);
      const d = q.distanceTo(p);
      if (d >= best) continue;
      best = d;
      near.copy(q);
      flat.getNormal(n);
    }
    seen.set(key, best * (out.copy(p).sub(near).dot(n) < 0 ? -1 : 1));
  }
  return [...seen.values()];
}

interface Edge {
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** the normals of the triangles that meet in it */
  n: THREE.Vector3[];
}

/** The edges of a shell; corners at the same place (0.01 mm) are one corner. */
function edgesOf(s: Shell): Edge[] {
  const edges = new Map<string, Edge>();
  const key = (q: THREE.Vector3) => q.toArray().map((x) => Math.round(x * 1e5)).join(); // prettier-ignore
  for (let i = 0; i < s.tris.length; i += 9) {
    const [a, b, c] = [0, 3, 6].map((k) => new THREE.Vector3().fromArray(s.tris, i + k));
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    if (n.length() < 1e-12) continue;
    n.normalize();
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const ends = [key(p), key(q)];
      if (ends[0] === ends[1]) continue;
      const k = ends.sort().join(' ');
      const e = edges.get(k);
      if (e) e.n.push(n);
      else edges.set(k, { a: p, b: q, n: [n] });
    }
  }
  return [...edges.values()];
}

/** The length (m) of the open edges of each shell: where its surface ends. */
export const openEdges = (list: readonly Shell[]): number[] => list.map((s) => edgesOf(s).reduce((sum, { a, b, n }) => sum + (n.length < 2 ? a.distanceTo(b) : 0), 0));

/**
 * The length (m) of the edges of `parts` near `joint` that are open or sharper than `over` degrees and that nothing covers:
 * looked at from outside, along the line to the joint.
 */
export function standingEdges(all: readonly Shell[], parts: readonly Shell[], joint: THREE.Vector3, within: number, over = 50): number {
  const ray = new THREE.Ray();
  const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const hit = new THREE.Vector3();
  const covered = (p: THREE.Vector3) => {
    const out = p.clone().sub(joint).normalize();
    ray.set(p.clone().addScaledVector(out, 0.6), out.negate());
    return all.some((s) => {
      for (let i = 0; i < s.tris.length; i += 9) {
        tri.forEach((q, k) => q.fromArray(s.tris, i + k * 3));
        if (ray.intersectTriangle(tri[0], tri[1], tri[2], false, hit) && hit.distanceTo(ray.origin) < 0.6 - 0.0015) return true;
      }
      return false;
    });
  };
  let sum = 0;
  for (const s of parts)
    for (const { a, b, n } of edgesOf(s)) {
      if (n.length > 1 && n[0].dot(n[1]) > Math.cos((over * Math.PI) / 180)) continue;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      if (mid.distanceTo(joint) < within && !covered(mid)) sum += a.distanceTo(b);
    }
  return sum;
}
