/**
 * Anatomical regions of the body's collision surface (Stage III Part II, global stage 4). Every skin vertex gets one
 * region and a side, from the bone that moves it most (the generator's default rig), the direction its surface faces in
 * the bind pose (chest and abdomen against back; hips against pelvis) and its distance to a joint line (elbows, knees,
 * wrists, ankles). Regions carry their own collision parameters and masks (contracts.ts `BodyCollisionSpec`).
 *
 * Space: the rig's (Z up, the character faces −Y, its left is +X).
 */
import { BODY_REGIONS, type BodyRegion } from './contracts.js';
import { vertexNormals } from './mesh.js';

export type Side = 'L' | 'R' | 'C';

/** radius around a joint line that belongs to the joint region, m */
export const JOINT_RADIUS: Record<'elbows' | 'knees' | 'wrists' | 'ankles', number> = { elbows: 0.045, knees: 0.06, wrists: 0.03, ankles: 0.045 };

const FACE = /^(head|jaw|levator|oculi|orbicularis|oris|risorius|tongue|eye|temporalis|special)/;

/** Region of a bone alone (before the bind-pose refinements). */
export function regionOfBone(bone: string): BodyRegion {
  const b = bone.replace(/\.[LR]$/, '');
  if (FACE.test(b)) return 'head';
  if (b.startsWith('neck')) return 'neck';
  if (b.startsWith('clavicle') || b.startsWith('shoulder') || b === 'upperarm01') return 'shoulders';
  if (b.startsWith('breast') || b === 'spine01' || b === 'spine02' || b === 'spine03') return 'chest';
  if (b === 'spine04') return 'abdomen';
  if (b === 'spine05' || b.startsWith('pelvis') || b === 'root') return 'pelvis';
  if (b.startsWith('upperarm')) return 'upperArms';
  if (b.startsWith('lowerarm')) return 'forearms';
  if (b.startsWith('wrist')) return 'wrists';
  if (b.startsWith('metacarpal') || b.startsWith('finger')) return 'hands';
  if (b.startsWith('upperleg')) return 'thighs';
  if (b.startsWith('lowerleg')) return 'calves';
  if (b.startsWith('foot') || b.startsWith('toe')) return 'feet';
  return 'chest';
}

export function sideOfBone(bone: string, x = 0): Side {
  if (bone.endsWith('.L')) return 'L';
  if (bone.endsWith('.R')) return 'R';
  return x > 0.02 ? 'L' : x < -0.02 ? 'R' : 'C';
}

export interface BodyRegionMap {
  /** index into BODY_REGIONS per skin vertex */
  region: Uint8Array;
  /** 0: centre, 1: left, 2: right */
  side: Uint8Array;
  /** vertices per region */
  counts: Record<BodyRegion, number>;
}

const SIDES: Side[] = ['C', 'L', 'R'];
export const sideName = (i: number): Side => SIDES[i] ?? 'C';
export const regionName = (i: number): BodyRegion => BODY_REGIONS[i];
const R = (r: BodyRegion) => BODY_REGIONS.indexOf(r);

/**
 * Regions of a skin mesh from its vertices' dominant bones and its bind pose. Deterministic: the same mesh always
 * gets the same map.
 */
export function bodyRegions(dom: string[], bind: ArrayLike<number>, tris: ArrayLike<number>): BodyRegionMap {
  const n = dom.length;
  const region = new Uint8Array(n);
  const side = new Uint8Array(n);
  const N = vertexNormals({ positions: Float64Array.from(bind), tris: Uint32Array.from(tris) });
  for (let v = 0; v < n; v++) {
    const base = regionOfBone(dom[v]);
    side[v] = SIDES.indexOf(sideOfBone(dom[v], bind[v * 3]));
    const nx = N[v * 3],
      ny = N[v * 3 + 1];
    let r: BodyRegion = base;
    // the trunk: what faces backwards is the back
    if ((base === 'chest' || base === 'abdomen') && !dom[v].startsWith('breast') && ny > 0.3 && Math.abs(nx) < 0.8) r = 'back';
    // the sides of the pelvis and the top of the thigh are the hips
    if (base === 'pelvis' && Math.abs(nx) > 0.6) r = 'hips';
    if (dom[v].startsWith('upperleg01') && Math.abs(nx) > 0.6 && (bind[v * 3] > 0 ? nx > 0 : nx < 0)) r = 'hips';
    region[v] = R(r);
  }
  // joint regions: within a radius of the line where two bone groups meet
  const joint = (a: RegExp, b: RegExp, name: 'elbows' | 'knees' | 'wrists' | 'ankles') => {
    const line: number[] = [];
    for (let t = 0; t < tris.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const p = tris[t + k],
          q = tris[t + ((k + 1) % 3)];
        if ((a.test(dom[p]) && b.test(dom[q])) || (b.test(dom[p]) && a.test(dom[q]))) line.push(p, q);
      }
    if (!line.length) return;
    const rad2 = JOINT_RADIUS[name] ** 2;
    for (let v = 0; v < n; v++) {
      if (!a.test(dom[v]) && !b.test(dom[v])) continue;
      for (const l of line) {
        if (side[l] !== side[v]) continue;
        const dx = bind[v * 3] - bind[l * 3],
          dy = bind[v * 3 + 1] - bind[l * 3 + 1],
          dz = bind[v * 3 + 2] - bind[l * 3 + 2];
        if (dx * dx + dy * dy + dz * dz <= rad2) {
          region[v] = R(name);
          break;
        }
      }
    }
  };
  joint(/^upperarm02/, /^lowerarm01/, 'elbows');
  joint(/^upperleg02/, /^lowerleg01/, 'knees');
  joint(/^lowerleg02/, /^(foot|toe)/, 'ankles');
  joint(/^lowerarm02/, /^wrist/, 'wrists');
  const counts = Object.fromEntries(BODY_REGIONS.map((r) => [r, 0])) as Record<BodyRegion, number>;
  for (let v = 0; v < n; v++) counts[BODY_REGIONS[region[v]]]++;
  return { region, side, counts };
}

const ARM: BodyRegion[] = ['upperArms', 'elbows', 'forearms', 'wrists', 'hands'];
const LEG: BodyRegion[] = ['thighs', 'knees', 'calves', 'ankles', 'feet'];

/** The limb of each skin vertex: 0 for head and trunk (shoulders and hips included), 1 to 3 for an arm and 4 to 6 for a leg (centre, left, right). */
export function limbs(map: Pick<BodyRegionMap, 'region' | 'side'>): Uint8Array {
  return map.region.map((r, v) => (ARM.includes(BODY_REGIONS[r]) ? 1 + map.side[v] : LEG.includes(BODY_REGIONS[r]) ? 4 + map.side[v] : 0));
}

/** Label of a (region, side) pair as one number, and the adjacency of those labels over the mesh. */
export const regionLabel = (region: number, side: number): number => region * 3 + side;

/** Hops between (region, side) labels over the skin mesh (labels joined by an edge are 1 apart). */
export function regionDistances(map: BodyRegionMap, tris: ArrayLike<number>): Int16Array {
  const L = BODY_REGIONS.length * 3;
  const adj: Set<number>[] = Array.from({ length: L }, () => new Set<number>());
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const p = tris[t + k],
        q = tris[t + ((k + 1) % 3)];
      const a = regionLabel(map.region[p], map.side[p]),
        b = regionLabel(map.region[q], map.side[q]);
      if (a !== b) {
        adj[a].add(b);
        adj[b].add(a);
      }
    }
  const D = new Int16Array(L * L).fill(-1);
  for (let s = 0; s < L; s++) {
    D[s * L + s] = 0;
    const queue = [s];
    while (queue.length) {
      const u = queue.shift()!;
      for (const w of [...adj[u]].sort((x, y) => x - y))
        if (D[s * L + w] < 0) {
          D[s * L + w] = D[s * L + u] + 1;
          queue.push(w);
        }
    }
  }
  return D;
}
