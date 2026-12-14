/**
 * Environment probe: a prefiltered (PMREM) radiance map used for reflections on visors, glass, metal and
 * glossy floors, and as a soft image-based ambient term.
 *
 * Interiors use three's RoomEnvironment (a neutral box room with area-light panels — gives believable
 * window/fixture reflections on glossy surfaces) tinted toward the set's fog colour. Exteriors use a
 * gradient sky sphere built from the set's fog/background colours. The probe is static per shot; its
 * strength follows the set's hemisphere (ambient) lights every frame, so a blackout also kills reflections.
 *
 * The level is capped at PROBE_CAP (0.6). The cap binds only in the bright exterior (station-exterior: uncapped
 * level 0.74 in the reference suite; interiors at most 0.22, docs/LIGHTING.md "Environment probe cap"). The exported
 * diffuse term (`ambient()`, scene contract `ambientProbe`) follows the same level by default ("occluded" cap: legacy,
 * every production). With a look whose rig has a Three.js ambient occlusion factor below 1, the hemisphere lights
 * already carry that factor, and Cycles divides it back out (contract look.ambientScale); a capped level does not
 * scale with the factor, so Cycles' share of it grows by 1 / factor. The opt-in "unoccluded" cap applies the cap to
 * the level before the factor, so Cycles gets min(cap, unoccluded level) whatever the factor. Three.js' own render
 * is the same in both modes; with a factor of 1 (no look) the two modes are identical.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { BuildContext } from './context.js';

/** Upper limit of the probe's environmentIntensity (Three.js). */
export const PROBE_CAP = 0.6;

/** Where the cap applies to the exported diffuse term: see the module comment. */
export type ProbeCapMode = 'occluded' | 'unoccluded';

/**
 * Probe levels for a total hemisphere intensity `ambient` that carries the Three.js ambient occlusion factor
 * `occlusion`: the Three.js environmentIntensity, and the level the exported diffuse term uses. Pure.
 */
export function probeLevels(ambient: number, gain: number, occlusion = 1, mode: ProbeCapMode = 'occluded'): { render: number; exported: number } {
  const render = Math.min(PROBE_CAP, ambient * gain);
  if (mode === 'occluded' || occlusion >= 1 || occlusion <= 0) return { render, exported: render };
  return { render, exported: Math.min(PROBE_CAP, (ambient * gain) / occlusion) * occlusion };
}

export interface EnvironmentProbe {
  /** `ambient`: total hemisphere intensity of the frame; `occlusion`: the look's Three.js ambient factor (1 = none) */
  setLevel(ambient: number, occlusion?: number): void;
  /**
   * Diffuse light the probe adds at the current level, as the uniform world radiance (linear RGB) that lights a
   * Lambert surface the same: the mean shade of a white rough sphere lit by the probe alone at intensity 1
   * (measured once, see measureIrradiance), times the current environmentIntensity. Other backends add it to their
   * world light (scene contract FrameSample.ambientProbe). The level follows the cap mode (module comment).
   */
  ambient(): [number, number, number];
  dispose(): void;
}

/** Mean shade of a white Lambert-like sphere lit only by `env` at intensity 1, linear, no tone mapping. */
function measureIrradiance(renderer: THREE.WebGLRenderer, env: THREE.Texture): [number, number, number] {
  const N = 32;
  const scene = new THREE.Scene();
  scene.environment = env;
  scene.environmentIntensity = 1;
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0 }));
  scene.add(sphere);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  cam.position.set(0, 0, 5);
  const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType });
  const prevTarget = renderer.getRenderTarget();
  const prevTone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  const px = new Float32Array(N * N * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, N, N, px);
  renderer.setRenderTarget(prevTarget);
  renderer.toneMapping = prevTone;
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = ((x + 0.5) / N) * 2 - 1;
      const v = ((y + 0.5) / N) * 2 - 1;
      if (u * u + v * v > 0.8) continue; // the sphere's face, away from the silhouette
      const i = (y * N + x) * 4;
      sum[0] += px[i];
      sum[1] += px[i + 1];
      sum[2] += px[i + 2];
      n++;
    }
  rt.dispose();
  sphere.geometry.dispose();
  (sphere.material as THREE.Material).dispose();
  return [sum[0] / n, sum[1] / n, sum[2] / n];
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

export function createEnvironmentProbe(renderer: THREE.WebGLRenderer, ctx: BuildContext, capMode: ProbeCapMode = 'occluded'): EnvironmentProbe {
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
  const unit = measureIrradiance(renderer, rt.texture);
  let exported = 0;
  return {
    setLevel(ambient, occlusion = 1) {
      const lv = probeLevels(ambient, gain, occlusion, capMode);
      ctx.scene.environmentIntensity = lv.render;
      exported = lv.exported;
    },
    ambient() {
      const k = exported;
      return [unit[0] * k, unit[1] * k, unit[2] * k];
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
