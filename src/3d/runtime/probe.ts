/**
 * Environment probe: a prefiltered (PMREM) radiance map used for reflections on visors, glass, metal and
 * glossy floors, and as a soft image-based ambient term.
 *
 * Interiors use three's RoomEnvironment (a neutral box room with area-light panels — gives believable
 * window/fixture reflections on glossy surfaces) tinted toward the set's fog colour. Exteriors use a
 * gradient sky sphere built from the set's fog/background colours. The probe is static per shot; its
 * strength follows the set's hemisphere (ambient) lights every frame, so a blackout also kills reflections.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { BuildContext } from './context.js';

export interface EnvironmentProbe {
  setLevel(ambient: number): void;
  dispose(): void;
}

function skyProbeScene(top: THREE.Color, horizon: THREE.Color, ground: THREE.Color) {
  const scene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(10, 32, 16);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const col: number[] = [];
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 10;
    if (y >= 0) c.copy(horizon).lerp(top, Math.pow(y, 0.5));
    else c.copy(horizon).lerp(ground, Math.min(1, -y * 4));
    col.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  return scene;
}

export function createEnvironmentProbe(renderer: THREE.WebGLRenderer, ctx: BuildContext): EnvironmentProbe {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const fog = (ctx.scene.fog as THREE.FogExp2 | null)?.color ?? new THREE.Color('#10141a');
  const exterior = ctx.environment.space === 'exterior';
  let src: THREE.Scene;
  if (exterior) {
    const horizon = fog.clone().multiplyScalar(3);
    src = skyProbeScene(horizon.clone().multiplyScalar(0.5), horizon, new THREE.Color('#111'));
  } else {
    src = new RoomEnvironment();
    // tint the room panels toward the set's dominant colour so reflections match the grade
    src.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.color) m.color.lerp(fog.clone().multiplyScalar(4), 0.35);
    });
  }
  const rt = pmrem.fromScene(src, 0.04);
  ctx.scene.environment = rt.texture;
  ctx.scene.environmentIntensity = 0;
  const gain = exterior ? 0.5 : 0.35;
  return {
    setLevel(ambient) {
      ctx.scene.environmentIntensity = Math.min(0.6, ambient * gain);
    },
    dispose() {
      rt.dispose();
      pmrem.dispose();
      src.traverse((o) => {
        (o as THREE.Mesh).geometry?.dispose();
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        m?.dispose?.();
      });
    },
  };
}
