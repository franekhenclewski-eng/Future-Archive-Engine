/**
 * Read the resolved scene back out of the runtime, for other render backends (scene contract, src/core/scene-contract.ts).
 *
 *  sampleFrame(state, frame) → camera, lights, exposure and fog exactly as the Three.js render of that frame sees them
 *  exportSet(state, frame)   → GLB of the static set (environment + props) at that frame: no characters, no lights,
 *                              no cameras, no particles/sprites/lines (backend-specific effects are rebuilt there)
 *
 * Custom shaders (THREE.ShaderMaterial) have no glTF form: exported as-is they arrive as opaque white. A mesh with
 * one is exported only through its `userData.exportMaterial()` substitute (a standard material that carries what
 * glTF can: colour, emission); otherwise it is left out and listed in `skipped` with `userData.exportNote` (fake
 * atmospherics such as haze cones and sky domes, which the other backend makes natively: fog volume, world colour).
 *
 * Nothing here changes what the Three.js backend renders: the export hides objects only for the duration of the
 * export and restores their visibility.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { CameraSample, FrameSample, LightSample } from '../../../core/scene-contract.js';

export interface DescribeState {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  lights: THREE.Light[];
  hemis: THREE.HemisphereLight[];
  focus: (() => number) | null;
  fStop: number;
  exposure: number;
  /** diffuse light of the environment probe (EnvironmentProbe.ambient); absent without a probe */
  ambientProbe?: () => [number, number, number];
}

const v3 = (v: THREE.Vector3 | THREE.Color): [number, number, number] => (v instanceof THREE.Color ? [round(v.r), round(v.g), round(v.b)] : [round(v.x), round(v.y), round(v.z)]);
const round = (x: number) => Math.round(x * 1e5) / 1e5;

function lightType(l: THREE.Light): LightSample['type'] | null {
  if ((l as THREE.SpotLight).isSpotLight) return 'spot';
  if ((l as THREE.PointLight).isPointLight) return 'point';
  if ((l as THREE.DirectionalLight).isDirectionalLight) return 'directional';
  if ((l as THREE.RectAreaLight).isRectAreaLight) return 'rect';
  if ((l as THREE.HemisphereLight).isHemisphereLight) return 'hemisphere';
  return null; // ambient and anything exotic: folded into the backend's world light
}

export function sampleFrame(s: DescribeState, frame: number): FrameSample {
  const cam = s.camera;
  cam.updateMatrixWorld(true);
  const camera: CameraSample = {
    position: v3(cam.getWorldPosition(new THREE.Vector3())),
    quaternion: cam.getWorldQuaternion(new THREE.Quaternion()).toArray() as [number, number, number, number],
    fovDeg: round(cam.fov),
    near: cam.near,
    far: cam.far,
    focus: s.focus ? round(s.focus()) : null,
    fStop: s.fStop,
  };
  const lights: LightSample[] = [];
  [...s.lights, ...s.hemis].forEach((l, i) => {
    const type = lightType(l);
    if (!type || l.intensity <= 1e-4) return;
    const pos = l.getWorldPosition(new THREE.Vector3());
    const out: LightSample = { id: `L${i}:${l.name || type}`, type, color: v3(l.color), intensity: round(l.intensity), position: v3(pos), castShadow: l.castShadow };
    // look rig lights (runtime/look.ts): their role and source radius (contract 1.2.0)
    if (typeof l.userData.lightGroup === 'string') out.group = l.userData.lightGroup;
    if (typeof l.userData.radius === 'number') out.radius = round(l.userData.radius);
    if (type === 'spot' || type === 'directional') {
      const t = (l as THREE.SpotLight).target;
      t.updateMatrixWorld(true);
      out.direction = v3(t.getWorldPosition(new THREE.Vector3()).sub(pos).normalize());
    }
    if (type === 'rect') {
      const r = l as THREE.RectAreaLight;
      out.direction = v3(new THREE.Vector3(0, 0, -1).applyQuaternion(r.getWorldQuaternion(new THREE.Quaternion())));
      out.width = r.width;
      out.height = r.height;
    }
    if (type === 'spot') {
      const sp = l as THREE.SpotLight;
      out.angle = round(sp.angle);
      out.penumbra = round(sp.penumbra);
      out.distance = sp.distance;
      out.decay = round(sp.decay);
    }
    if (type === 'point') {
      out.distance = (l as THREE.PointLight).distance;
      out.decay = round((l as THREE.PointLight).decay);
    }
    if (type === 'hemisphere') out.groundColor = v3((l as THREE.HemisphereLight).groundColor);
    lights.push(out);
  });
  const bg = s.scene.background instanceof THREE.Color ? s.scene.background : s.scene.fog ? s.scene.fog.color : new THREE.Color(0, 0, 0);
  const fog = s.scene.fog;
  const fogDensity = fog instanceof THREE.FogExp2 ? fog.density : fog instanceof THREE.Fog ? 2 / Math.max(1, fog.far) : 0;
  const probe = s.ambientProbe?.();
  return {
    frame,
    camera,
    lights,
    exposure: round(s.exposure),
    background: v3(bg),
    fogDensity: round(fogDensity),
    ...(probe ? { ambientProbe: probe.map(round) as [number, number, number] } : {}),
  };
}

const isShader = (m: THREE.Material | THREE.Material[]) => (Array.isArray(m) ? m : [m]).some((x) => (x as THREE.ShaderMaterial).isShaderMaterial);

/** Objects a GLB of the set must not contain. */
function excluded(o: THREE.Object3D): boolean {
  if (o.userData?.cast) return true; // character roots (the other backend builds its own characters)
  if ((o as THREE.Light).isLight || (o as THREE.Camera).isCamera) return true;
  if ((o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine) return true;
  if ((o as THREE.Mesh).isMesh && isShader((o as THREE.Mesh).material) && typeof o.userData?.exportMaterial !== 'function') return true;
  return false;
}

export interface SetExport {
  glb: string;
  meshes: number;
  /** custom-shader meshes exported through their substitute material */
  substituted: string[];
  /** visible objects left out because glTF cannot carry them (with the reason) */
  skipped: string[];
}

export async function exportSet(s: DescribeState): Promise<SetExport> {
  const hidden: THREE.Object3D[] = [];
  const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  const skipped = new Map<string, number>();
  const substituted = new Map<string, number>();
  const count = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  s.scene.traverse((o) => {
    if (o === s.scene || !o.visible) return;
    if (excluded(o)) {
      hidden.push(o);
      o.visible = false;
      if ((o as THREE.Mesh).isMesh && !o.userData?.cast) count(skipped, `custom shader: ${o.userData?.exportNote ?? o.name ?? 'unnamed'}`);
      return;
    }
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && isShader(mesh.material)) {
      swapped.push([mesh, mesh.material]);
      mesh.material = (o.userData.exportMaterial as () => THREE.Material)();
      count(substituted, o.userData.exportNote ?? o.name ?? 'unnamed');
    }
  });
  const list = (m: Map<string, number>) => [...m].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
  let meshes = 0;
  s.scene.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) meshes++;
  });
  try {
    const exporter = new GLTFExporter();
    const buf = (await exporter.parseAsync(s.scene, { binary: true, onlyVisible: true, maxTextureSize: 1024 })) as ArrayBuffer;
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { glb: btoa(bin), meshes, substituted: list(substituted), skipped: list(skipped) };
  } finally {
    for (const o of hidden) o.visible = true;
    for (const [m, mat] of swapped) {
      (m.material as THREE.Material).dispose();
      m.material = mat;
    }
  }
}
