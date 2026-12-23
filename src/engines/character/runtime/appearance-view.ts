/**
 * Browser-side renderer for the appearance comparison (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/THREEJS_APPEARANCE.md): load a dressed GLB the way the runtime does, convert its materials by
 * surface preset (appearance-materials.ts) and draw the same orthographic views, under the same light, as the Cycles
 * side (appearance_views.py). Bundled on demand by src/pipeline/appearance-compare.ts; not part of the render runtime.
 * The stage (light, cameras, colour output) is view-stage.ts, shared with the grasp viewer.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { castsShadow, convertAppearanceMaterials, type ConvertedMaterial } from './appearance-materials.js';
import { renderViews, type LightSpec, type ViewResult, type ViewSpec } from './view-stage.js';
import type { ThreeSurface } from '../system/surfaces.js';

export type { LightSpec, ViewResult, ViewSpec } from './view-stage.js';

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
      o.castShadow = castsShadow(o as THREE.Mesh);
      o.receiveShadow = true;
      o.frustumCulled = false;
    }
  });
  const scene = new THREE.Scene();
  scene.add(model);
  return { views: renderViews(scene, model, views, light), materials, meshes };
}

(globalThis as unknown as { faeAppearanceView: typeof renderAppearance }).faeAppearanceView = renderAppearance;
