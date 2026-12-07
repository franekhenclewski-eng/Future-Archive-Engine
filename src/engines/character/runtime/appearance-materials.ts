/**
 * Renderer-aware conversion of a dressed character's materials in Three.js (Stage 2 Part IV,
 * docs/character-system/MATERIAL_ARCHITECTURE.md).
 *
 * The appearance stage exports each material with its surface preset as glTF extras (`fae_surface`, `fae_class`,
 * `fae_alpha`); GLTFLoader puts them in `material.userData`. glTF can say "this material blends its alpha" but not how a
 * real-time renderer should draw thousands of crossing hair cards: sorted blending leaves dark seams where cards
 * overlap in the wrong order, so card surfaces are alpha-tested (with alpha-to-coverage under MSAA) and written to the
 * depth buffer. The cornea blends. Physical parameters come from the same preset as Cycles' (surfaces.ts
 * `threeSurface`), passed in by preset reference, so the two renderers cannot drift apart.
 */
import * as THREE from 'three';
import type { ThreeSurface } from '../system/surfaces.js';

export interface ConvertedMaterial {
  name: string;
  surface?: string;
  cls?: string;
  alpha: 'cards' | 'blend' | 'opaque';
  physical: boolean;
}

/**
 * Convert in place every material under `root` that carries a FAE surface preset. `surfaces` maps a preset reference
 * (`id@version`) to its Three.js parameters. Materials without a preset are left as loaded and reported.
 */
export function convertAppearanceMaterials(root: THREE.Object3D, surfaces: Record<string, ThreeSurface>): ConvertedMaterial[] {
  const done = new Map<THREE.Material, ConvertedMaterial>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const out = list.map((m) => {
      const src = m as THREE.MeshStandardMaterial;
      const ref = src.userData?.fae_surface as string | undefined;
      const s = ref ? surfaces[ref] : undefined;
      if (!s) {
        done.set(src, { name: src.name, alpha: src.transparent ? 'blend' : 'opaque', physical: false });
        return src;
      }
      const p = new THREE.MeshPhysicalMaterial({
        name: src.name,
        map: src.map,
        normalMap: src.normalMap,
        normalScale: src.normalScale,
        color: src.color,
        metalness: s.metalness,
        roughness: s.roughness,
        side: THREE.DoubleSide,
        // wear (appearance 0.4.0): glTF COLOR_0 multiplies the base colour, as the Cycles material does; the roughness
        // increase Cycles also takes from it is not drawn here (THREEJS_APPEARANCE.md)
        vertexColors: src.vertexColors,
      });
      p.specularIntensity = s.specularIntensity;
      if (s.clearcoat) {
        p.clearcoat = s.clearcoat;
        p.clearcoatRoughness = s.clearcoatRoughness ?? 0.03;
      }
      if (s.sheen) {
        p.sheen = s.sheen;
        p.sheenRoughness = s.sheenRoughness ?? 0.5;
        p.sheenColor = new THREE.Color(s.sheenColor ?? '#ffffff');
      }
      if (s.transmission) {
        // the visor: screen-space transmission (Three.js samples a blurred copy of what is behind; no refraction of other
        // glass, no absorption): THREEJS_APPEARANCE.md
        p.transmission = s.transmission;
        p.ior = s.ior ?? 1.5;
        p.thickness = s.thickness ?? 0;
      }
      if (s.alpha === 'cards') {
        p.transparent = false;
        p.alphaTest = s.alphaTest ?? 0.4;
        p.alphaToCoverage = true;
        p.depthWrite = true;
      } else if (s.alpha === 'blend') {
        p.transparent = true;
        p.depthWrite = false;
      }
      p.userData = { ...src.userData };
      done.set(src, { name: src.name, surface: ref, cls: src.userData.fae_class as string | undefined, alpha: s.alpha, physical: true });
      return p;
    });
    mesh.material = Array.isArray(mesh.material) ? out : out[0]!;
    // card surfaces after opaque ones, cornea last: the blended layer then sees what lies behind it
    const a = out.map((m) => done.get(list[out.indexOf(m)]!)?.alpha ?? 'opaque');
    mesh.renderOrder = a.includes('blend') ? 2 : a.includes('cards') ? 1 : 0;
  });
  return [...done.values()];
}
