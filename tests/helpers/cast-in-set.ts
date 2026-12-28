/**
 * What of the drawn set and props goes through the feet and legs of a shot's cast: the feet of the plan (their drawn
 * outline, stances and swings alike) and the posed legs of the procedural rig, over the whole shot. And how close two
 * characters of the shot come to each other, with what they hold, and when one of them reaches into the other.
 */
import * as THREE from 'three';
import type { ProductionSpec, Vec3 } from '../../src/core/schema.js';
import { setSeedOf } from '../../src/core/scenes.js';
import { shotEndSeconds } from '../../src/core/timeline.js';
import { castCharacter } from '../../src/engines/character/cast.js';
import { DRAWERS, footOutline, sampleAt } from '../../src/engines/character/gait/index.js';
import { planShot } from '../../src/engines/character/index.js';
import { resolveTarget } from '../../src/engines/render/index.js';
import { buildShot } from './character-harness.js';
import { drawnSet } from './drawn-sets.js';

/** An object begins this far over the sole (m): lower than that is the floor itself. */
const OVER = 0.003;
/** The height of a shoe (m): what is drawn lower than this over the sole goes through the foot. */
const SHOE = 0.08;
/** Time between two looks at the cast (s). */
const STEP = 0.1;

/** One part of a character that something drawn goes through, where it was first seen. */
export interface CastInSet {
  shot: string;
  cast: string;
  part: 'foot' | 'shin' | 'thigh';
  /** what it is drawn with */
  material: string;
  t: number;
  at: [x: number, z: number];
}

/** A mesh that is a body; the light of a flashlight, which is added to the picture, is none. */
const solid = (o: THREE.Object3D): o is THREE.Mesh => o instanceof THREE.Mesh && ![o.material].flat().some((m: THREE.Material) => m.blending === THREE.AdditiveBlending);

/** The drawn vertices of what hangs on `joint`, without what hangs on the joint `below` it, in the world. */
function skinOf(joint: THREE.Object3D, below?: THREE.Object3D): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const visit = (o: THREE.Object3D) => {
    if (o === below) return;
    if (solid(o)) {
      const at = o.geometry.getAttribute('position');
      o.updateWorldMatrix(true, false);
      for (let i = 0; i < at.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld));
    }
    o.children.forEach(visit);
  };
  visit(joint);
  return out;
}

/** Two characters this far apart are clear of each other (m); a smaller distance is measured. */
const CLEAR = 0.1;

/** Three directions along no axis: a ray that runs along a face or an edge counts it by chance. */
const RAYS = [
  [1, 0.013, 0.021],
  [-0.017, 1, 0.011],
  [0.012, 0.015, -1],
].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize());
/** What the rays look for: both sides of every face, whatever its material shows. */
const BOTH_SIDES = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

/** Is one of these points inside a part of `o` (every ray from it goes through the part's skin an odd number of times)? */
function reachesInto(points: THREE.Vector3[], o: THREE.Object3D): boolean {
  const ray = new THREE.Raycaster();
  let into = false;
  o.traverse((part) => {
    if (into || !solid(part)) return;
    const box = new THREE.Box3().setFromObject(part, true);
    const near = points.filter((v) => box.containsPoint(v));
    if (!near.length) return;
    const skin = new THREE.Mesh(part.geometry, BOTH_SIDES);
    skin.matrixWorld.copy(part.matrixWorld);
    into = near.some((v) => RAYS.every((way) => (ray.set(v, way), ray.intersectObject(skin, false).length % 2 === 1)));
  });
  return into;
}

/** The smallest distance between the drawn vertices of two characters (m), `CLEAR` at the most; 0 where one reaches into the other. */
function gapBetween(a: THREE.Object3D, b: THREE.Object3D): number {
  const [boxA, boxB] = [a, b].map((o) => new THREE.Box3().setFromObject(o, true).expandByScalar(CLEAR));
  if (!boxA.intersectsBox(boxB)) return CLEAR;
  const shared = boxA.intersect(boxB);
  const vertices = (o: THREE.Object3D) => skinOf(o).filter((v) => shared.containsPoint(v));
  if (reachesInto(vertices(a), b) || reachesInto(vertices(b), a)) return 0;
  const cell = (v: THREE.Vector3) => [v.x, v.y, v.z].map((c) => Math.floor(c / CLEAR));
  const cells = new Map<string, THREE.Vector3[]>();
  for (const v of vertices(a)) {
    const key = cell(v).join();
    const there = cells.get(key);
    if (there) there.push(v);
    else cells.set(key, [v]);
  }
  let gap = CLEAR;
  for (const v of vertices(b)) {
    const [i, j, k] = cell(v);
    for (const di of [-1, 0, 1]) for (const dj of [-1, 0, 1]) for (const dk of [-1, 0, 1]) for (const w of cells.get([i + di, j + dj, k + dk].join()) ?? []) gap = Math.min(gap, v.distanceTo(w));
  }
  return gap;
}

/**
 * Every material in the feet and legs of the cast of shot `index`; `looks`: how many poses were looked at; `gap`: the
 * closest two of the cast come to each other (m, 0.1 at the most, 0 when one reaches into the other); `touching`: the times of that (s).
 */
export async function castInSet(spec: ProductionSpec, index: number): Promise<{ hits: CastInSet[]; looks: number; gap: number; touching: number[] }> {
  const shot = spec.shots[index];
  const envId = shot.environment.template;
  const { plans } = planShot(spec, index);
  const set = await drawnSet(envId, setSeedOf(spec, index), { props: shot.props, characters: shot.characters });
  const targets: Record<string, Vec3> = {};
  for (const ref of shot.characters.flatMap((c) => c.actions.flatMap((a) => [a.target, ...(a.path ?? [])]))) {
    if (typeof ref !== 'string' || !ref.startsWith('@')) continue;
    const r = resolveTarget(envId, ref, { props: shot.props, cast: shot.characters });
    if (r.kind === 'static') targets[ref] = r.position as Vec3;
  }
  const drawn = buildShot(
    shot.characters.map((placement) => ({ character: castCharacter(spec, placement.cast)!, placement })),
    { envId, plans, targets, fps: spec.format.fps },
  );
  const hits = new Map<string, CastInSet>();
  const planted = new Set<string>();
  let looks = 0;
  let gap = CLEAR;
  const touching: number[] = [];
  const end = shotEndSeconds(spec, index);
  for (let t = 0; t <= end + 1e-9; t += STEP) {
    drawn.step(t);
    const now = Math.min(CLEAR, ...drawn.rigs.flatMap((a, n) => drawn.rigs.slice(n + 1).map((b) => gapBetween(a.root, b.root))));
    gap = Math.min(gap, now);
    if (now === 0) touching.push(+t.toFixed(2));
    shot.characters.forEach(({ cast }, n) => {
      const see = (part: CastInSet['part'], x: number, z: number, material: string | null | undefined) => {
        if (!material) return;
        const key = `${cast} ${part} ${material}`;
        if (!hits.has(key)) hits.set(key, { shot: shot.id, cast, part, material, t: +t.toFixed(2), at: [+x.toFixed(2), +z.toFixed(2)] });
      };
      looks++;
      for (const drawer of DRAWERS) {
        const { feet } = sampleAt(plans[cast], t, drawer);
        for (const side of ['L', 'R'] as const) {
          // a planted foot is looked at once
          const pose = JSON.stringify([cast, drawer, side, feet[side].sole, feet[side].toe]);
          if (planted.has(pose)) continue;
          planted.add(pose);
          for (const [x, y, z] of footOutline(feet[side], plans[cast].drawers[drawer].foot)) {
            see('foot', x, z, set.hits(x, z, y + SHOE).find((h) => h.y > y + OVER)?.material);
            see('foot', x, z, set.inside(x, y + SHOE / 2, z));
          }
        }
      }
      const sitting = (sampleAt(plans[cast], t, 'procedural').seat ?? 0) > 0;
      const { joints } = drawn.rigs[n];
      for (const side of ['L', 'R'] as const) {
        const limb = (part: 'shin' | 'thigh', joint: THREE.Object3D, below: THREE.Object3D) => {
          for (const v of skinOf(joint, below)) see(part, v.x, v.z, set.inside(v.x, v.y, v.z));
        };
        limb('shin', joints[`knee${side}`], joints[`ankle${side}`]);
        if (!sitting) limb('thigh', joints[`hip${side}`], joints[`knee${side}`]); // a seated thigh lies on the seat, and the seat gives
      }
    });
  }
  return { hits: [...hits.values()], looks, gap, touching };
}
