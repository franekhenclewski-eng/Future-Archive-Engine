/**
 * What of the drawn set and props goes through the feet and legs of a shot's cast: the feet of the plan (their drawn
 * outline, stances and swings alike) and the posed legs of the procedural rig, over the whole shot.
 */
import * as THREE from 'three';
import type { ProductionSpec, Vec3 } from '../../src/core/schema.js';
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
/** The cable runs on the floor of the laboratory (lab.ts): a shoe on one is on a cable, not in a piece of furniture. */
const LAID_ON_THE_FLOOR = ['cable'];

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

/** The drawn vertices of the limb that hangs on `joint`, without what hangs on the joint below it, in the world. */
function skinOf(joint: THREE.Object3D, below: THREE.Object3D): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const visit = (o: THREE.Object3D) => {
    if (o === below) return;
    if (o instanceof THREE.Mesh) {
      const at = o.geometry.getAttribute('position');
      o.updateWorldMatrix(true, false);
      for (let i = 0; i < at.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld));
    }
    o.children.forEach(visit);
  };
  visit(joint);
  return out;
}

/** Every material in the feet and legs of the cast of shot `index`; `looks`: how many poses were looked at. */
export async function castInSet(spec: ProductionSpec, index: number, opts: { pins?: readonly string[] } = {}): Promise<{ hits: CastInSet[]; looks: number }> {
  const shot = spec.shots[index];
  const envId = shot.environment.template;
  const { plans } = planShot(spec, index, opts);
  const set = await drawnSet(envId, spec.seed * 1000 + index + 1, { props: shot.props });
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
  const end = shotEndSeconds(spec, index);
  for (let t = 0; t <= end + 1e-9; t += STEP) {
    drawn.step(t);
    shot.characters.forEach(({ cast }, n) => {
      const see = (part: CastInSet['part'], x: number, z: number, material: string | null | undefined) => {
        if (!material || (part === 'foot' && LAID_ON_THE_FLOOR.includes(material))) return;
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
            see('foot', x, z, set.hits(x, z, y + SHOE).find((h) => h.y > y + OVER && !LAID_ON_THE_FLOOR.includes(h.material))?.material);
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
  return { hits: [...hits.values()], looks };
}
