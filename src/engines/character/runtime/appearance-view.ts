/**
 * Browser-side renderer for the appearance comparison (Stage 2 Part IV, docs/character-system/THREEJS_APPEARANCE.md):
 * load a dressed GLB the way the runtime does, convert its materials by surface preset (appearance-materials.ts) and
 * draw the same orthographic views, under the same light, as the Cycles side (appearance_views.py). Bundled on demand
 * by src/pipeline/appearance-compare.ts; not part of the render runtime.
 *
 * Light: one sun (irradiance E, direction towards the light) and a uniform world of radiance C. Three.js's physically
 * based lights match Blender's units here: a directional light of intensity E and a sun of strength E both give a
 * white Lambert surface facing them a radiance E/π; a uniform environment of radiance C (PMREM of a plain background)
 * gives it C, as Cycles' world does. Output: linear → sRGB, no tone mapping (Cycles: view transform Standard).
 * Coordinates are Blender's (Z up) and converted here: Blender (x, y, z) → three (x, z, −y).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { convertAppearanceMaterials, type ConvertedMaterial } from './appearance-materials.js';
import type { ThreeSurface } from '../system/surfaces.js';

export interface ViewSpec {
  name: string;
  /** camera position and target, Blender coordinates (m) */
  eye: [number, number, number];
  target: [number, number, number];
  /** orthographic: width of the larger image side in metres */
  orthoScale: number;
  width: number;
  height: number;
}

export interface LightSpec {
  /** direction towards the sun, Blender coordinates */
  sun: [number, number, number];
  irradiance: number;
  /** uniform world radiance, linear RGB */
  world: [number, number, number];
}

export interface ViewResult {
  name: string;
  png: string;
}

const toThree = (v: [number, number, number]) => new THREE.Vector3(v[0], v[2], -v[1]);

export async function renderAppearance(
  glbBase64: string,
  views: ViewSpec[],
  light: LightSpec,
  surfaces: Record<string, ThreeSurface>,
): Promise<{ views: ViewResult[]; materials: ConvertedMaterial[]; meshes: number }> {
  const bin = Uint8Array.from(atob(glbBase64), (c) => c.charCodeAt(0));
  const gltf = await new GLTFLoader().parseAsync(bin.buffer, '');
  const model = gltf.scene;
  const materials = convertAppearanceMaterials(model, surfaces);
  let meshes = 0;
  model.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      meshes++;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
    }
  });

  const scene = new THREE.Scene();
  scene.add(model);
  const w0 = views[0]!;
  const canvas = document.createElement('canvas');
  canvas.width = w0.width;
  canvas.height = w0.height;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 0);

  // uniform world: a plain background prefiltered into an environment map
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color().setRGB(...light.world, THREE.LinearSRGBColorSpace);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0).texture;

  const box = new THREE.Box3().setFromObject(model);
  const centre = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const sun = new THREE.DirectionalLight(0xffffff, light.irradiance);
  sun.position.copy(centre).addScaledVector(toThree(light.sun).normalize(), radius * 3);
  sun.target.position.copy(centre);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.002;
  const sc = sun.shadow.camera as THREE.OrthographicCamera;
  sc.left = -radius;
  sc.right = radius;
  sc.top = radius;
  sc.bottom = -radius;
  sc.near = 0.01;
  sc.far = radius * 6;
  scene.add(sun, sun.target);

  const out: ViewResult[] = [];
  for (const v of views) {
    renderer.setSize(v.width, v.height, false);
    const aspect = v.width / v.height;
    const half = v.orthoScale / 2;
    const [hw, hh] = aspect >= 1 ? [half, half / aspect] : [half * aspect, half];
    const cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 0.01, 50);
    cam.position.copy(toThree(v.eye));
    cam.up.set(0, 1, 0);
    cam.lookAt(toThree(v.target));
    renderer.render(scene, cam);
    out.push({ name: v.name, png: canvas.toDataURL('image/png') });
  }
  pmrem.dispose();
  renderer.dispose();
  return { views: out, materials, meshes };
}

(globalThis as unknown as { faeAppearanceView: typeof renderAppearance }).faeAppearanceView = renderAppearance;
