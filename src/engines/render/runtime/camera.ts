/**
 * Cinematic camera rigs. The camera serves the story: every move is
 * motivated (reveal, follow, approach, isolate). Movement is a pure function
 * of shot time; handheld and shake are deterministic fractal noise.
 */
import * as THREE from 'three';
import type { CameraSpec, PointRef } from '../../../core/schema.js';
import type { BuildContext } from './context.js';
import { ease, fbm1 } from '../../../core/math.js';
import { evaluateLocomotion } from '../../character/locomotion.js';
import { rootAt } from '../../character/gait/plan.js';

// optics shared with the story engine's framing (src/core/framing.ts)
export { lensToFov } from '../../../core/framing.js';
import { lensToFov } from '../../../core/framing.js';

export interface CameraRigRuntime {
  camera: THREE.PerspectiveCamera;
  update(t: number): void;
}

export function createCameraRig(ctx: BuildContext, spec: CameraSpec, aspect: number, duration: number): CameraRigRuntime {
  const camera = new THREE.PerspectiveCamera(lensToFov(spec.lens), aspect, 0.05, 600);
  const rig = spec.rig;
  const p = (ref: PointRef) => ctx.anchor(ref);
  const seed = ctx.payload.seed % 997;
  const tmpTarget = new THREE.Vector3();

  const subjectAt = (castId: string, t: number) => {
    const placement = ctx.shot.characters.find((c) => c.cast === castId);
    if (!placement) throw new Error(`Camera subject "${castId}" is not in the shot`);
    // the root the controller draws: the locomotion plan (2.0.0), or the legacy root path (1.0.0)
    const plan = ctx.payload.locomotion?.mode === 'plan' ? ctx.payload.locomotion.plans[castId] : undefined;
    if (plan) return new THREE.Vector3(...rootAt(plan, Math.max(0, t)).position);
    const gait = ctx.payload.cast[castId]?.gait ?? 1;
    const s = evaluateLocomotion(ctx.envId, placement, Math.max(0, t), gait);
    return new THREE.Vector3(...s.position);
  };

  const base = (t: number): { pos: THREE.Vector3; target: THREE.Vector3 } => {
    const u = Math.min(1, Math.max(0, t / duration));
    switch (rig.type) {
      case 'static':
        return { pos: p(rig.position), target: p(rig.target) };
      case 'dolly':
      case 'crane': {
        const e = ease(rig.easing, u);
        return {
          pos: p(rig.from.position).lerp(p(rig.to.position), e),
          target: p(rig.from.target).lerp(p(rig.to.target), e),
        };
      }
      case 'orbit': {
        const e = ease(rig.easing, u);
        const a = THREE.MathUtils.degToRad(rig.fromAngle + (rig.toAngle - rig.fromAngle) * e);
        const c = p(rig.center);
        return {
          pos: new THREE.Vector3(c.x + Math.sin(a) * rig.radius, c.y + rig.height, c.z + Math.cos(a) * rig.radius),
          target: new THREE.Vector3(c.x, c.y + rig.targetHeight, c.z),
        };
      }
      case 'track': {
        const lagged = subjectAt(rig.subject, t - rig.lag);
        const now = subjectAt(rig.subject, t - rig.lag * 0.5);
        return {
          pos: lagged.add(new THREE.Vector3(...rig.offset)),
          target: now.add(new THREE.Vector3(...rig.targetOffset)),
        };
      }
      case 'pov': {
        const eyes = ctx.anchor(`@${rig.subject}.eyes`);
        return { pos: eyes, target: p(rig.lookAt) };
      }
    }
  };

  return {
    camera,
    update(t: number) {
      const { pos, target } = base(t);
      const h = spec.handheld;
      const shake = ctx.controls.get('post.shake');
      // documentary handheld: slow drift + breathing, more on POV
      const drift = 0.028 * h;
      pos.x += fbm1(t * 0.55, seed + 1) * drift;
      pos.y += fbm1(t * 0.5, seed + 2) * drift * 0.8 + Math.sin(t * 1.6) * 0.004 * h;
      pos.z += fbm1(t * 0.45, seed + 3) * drift;
      const sh = 0.045 * shake;
      pos.x += fbm1(t * 9, seed + 11) * sh;
      pos.y += fbm1(t * 10, seed + 12) * sh;
      pos.z += fbm1(t * 8, seed + 13) * sh * 0.5;
      tmpTarget.copy(target);
      tmpTarget.x += fbm1(t * 0.35, seed + 4) * 0.05 * h;
      tmpTarget.y += fbm1(t * 0.3, seed + 5) * 0.04 * h;
      camera.position.copy(pos);
      camera.lookAt(tmpTarget);
      const roll = THREE.MathUtils.degToRad(spec.roll) + fbm1(t * 0.4, seed + 6) * 0.012 * h + fbm1(t * 7, seed + 14) * 0.02 * shake;
      camera.rotateZ(roll);
      camera.updateMatrixWorld();
    },
  };
}
