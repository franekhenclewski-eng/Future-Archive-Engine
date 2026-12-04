/**
 * Read the resolved scene back out of the runtime, for other render backends (scene contract, src/core/scene-contract.ts).
 *
 *  sampleFrame(state, frame) → camera, lights, exposure and fog exactly as the Three.js render of that frame sees them
 *  exportSet(state, frame)   → GLB of the static set (environment + props) at that frame: no characters, no lights,
 *                              no cameras, no particles/sprites (backend-specific effects are rebuilt there)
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
    }
    if (type === 'point') out.distance = (l as THREE.PointLight).distance;
    if (type === 'hemisphere') out.groundColor = v3((l as THREE.HemisphereLight).groundColor);
    lights.push(out);
  });
  const bg = s.scene.background instanceof THREE.Color ? s.scene.background : s.scene.fog ? s.scene.fog.color : new THREE.Color(0, 0, 0);
  const fog = s.scene.fog;
  const fogDensity = fog instanceof THREE.FogExp2 ? fog.density : fog instanceof THREE.Fog ? 2 / Math.max(1, fog.far) : 0;
  return { frame, camera, lights, exposure: round(s.exposure), background: v3(bg), fogDensity: round(fogDensity) };
}

/** Objects a GLB of the set must not contain. */
function excluded(o: THREE.Object3D): boolean {
  if (o.userData?.cast) return true; // character roots (the other backend builds its own characters)
  if ((o as THREE.Light).isLight || (o as THREE.Camera).isCamera) return true;
  if ((o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine) return true;
  return false;
}

export async function exportSet(s: DescribeState): Promise<{ glb: string; meshes: number }> {
  const hidden: THREE.Object3D[] = [];
  s.scene.traverse((o) => {
    if (o !== s.scene && o.visible && excluded(o)) {
      hidden.push(o);
      o.visible = false;
    }
  });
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
    return { glb: btoa(bin), meshes };
  } finally {
    for (const o of hidden) o.visible = true;
  }
}
