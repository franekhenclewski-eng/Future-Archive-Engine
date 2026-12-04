/**
 * Parity shadow plate (src/cli/parity.ts): the characters keep casting shadows (and the set keeps receiving them)
 * but the camera does not see them, so frame minus plate is the character alone, without its contact shadow.
 *
 * Meshes added after `before` (the characters) move to SHADOW_ONLY_LAYER, which the camera does not render; every
 * light's shadow camera enables that layer. three.js renders a shadow map with the shadow camera's layers whenever
 * any layer beyond 0 is set on it, so the hidden meshes still cast. Lights stay on layer 0.
 */
import * as THREE from 'three';

export const SHADOW_ONLY_LAYER = 5;

export function hideFromCamera(scene: THREE.Scene, before: Set<THREE.Object3D>): number {
  let hidden = 0;
  for (const root of scene.children) {
    if (before.has(root)) continue;
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh || (o as THREE.SkinnedMesh).isSkinnedMesh) {
        o.layers.set(SHADOW_ONLY_LAYER);
        hidden++;
      }
    });
  }
  scene.traverse((o) => {
    const l = o as THREE.Light & { shadow?: THREE.LightShadow };
    if (l.isLight && l.shadow) l.shadow.camera.layers.enable(SHADOW_ONLY_LAYER);
  });
  return hidden;
}
