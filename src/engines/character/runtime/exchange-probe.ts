/**
 * Browser-side probe for the exchange test (docs/character-system/COMPATIBILITY_MATRIX.md): load a GLB the way the
 * runtime does (GLTFLoader.parseAsync, as loadIdentityModel), play its animation to a time, and return the CPU-skinned
 * positions of the largest skinned mesh, with its morph targets applied. Bundled on demand by src/pipeline/exchange.ts;
 * not part of the render runtime.
 *
 * Positions are returned in Blender's axes (Z up): three (x, y, z) → Blender (x, −z, y).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { applyDualQuaternionBoneTransform, rigidity } from './dq-skinning.js';

export interface ProbeResult {
  meshes: number;
  skinned: boolean;
  bones: number;
  vertices: number;
  morphTargets: number;
  morphNames: string[];
  clips: Array<{ name: string; duration: number; tracks: number }>;
  materials: number;
  texture: boolean;
  maxInfluences: number;
  /** positions per requested time, flattened xyz in Blender axes */
  positions: number[][];
  /** the same with dual-quaternion skinning (opt-in mode, decision D3); empty when the bones are not rigid */
  positionsDualQuaternion: number[][];
  /** largest bone-matrix column deviation from unit length over the requested times */
  boneScaleDeviation: number;
}

function skinnedPositions(mesh: THREE.SkinnedMesh, dualQuaternion = false): number[] {
  const pos = mesh.geometry.attributes.position!;
  const morphs = mesh.geometry.morphAttributes.position ?? [];
  const infl = mesh.morphTargetInfluences ?? [];
  const relative = mesh.geometry.morphTargetsRelative;
  const v = new THREE.Vector3();
  const m = new THREE.Vector3();
  const out: number[] = [];
  mesh.updateMatrixWorld(true);
  mesh.skeleton.update();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    if (morphs.length) {
      const base = v.clone();
      for (let k = 0; k < morphs.length; k++) {
        const w = infl[k] ?? 0;
        if (!w) continue;
        m.fromBufferAttribute(morphs[k]!, i);
        if (relative) v.addScaledVector(m, w);
        else v.addScaledVector(m.sub(base), w);
      }
    }
    if (dualQuaternion) applyDualQuaternionBoneTransform(mesh, i, v);
    else mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out.push(v.x, -v.z, v.y);
  }
  return out;
}

export async function probe(glbBase64: string, times: number[]): Promise<ProbeResult> {
  const bin = Uint8Array.from(atob(glbBase64), (c) => c.charCodeAt(0));
  const gltf = await new GLTFLoader().parseAsync(bin.buffer, '');
  const scene = gltf.scene;
  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const skinned = meshes.filter((x) => (x as THREE.SkinnedMesh).isSkinnedMesh) as THREE.SkinnedMesh[];
  const main = (skinned.length ? skinned : meshes).reduce((a, b) => (b.geometry.attributes.position!.count > a.geometry.attributes.position!.count ? b : a));
  const mats = (Array.isArray(main.material) ? main.material : [main.material]) as THREE.MeshStandardMaterial[];
  const sw = main.geometry.attributes.skinWeight;
  let maxInfluences = 0;
  if (sw) for (let i = 0; i < sw.count; i++) maxInfluences = Math.max(maxInfluences, [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)].filter((w) => w > 1e-4).length);
  const mixer = new THREE.AnimationMixer(scene);
  for (const clip of gltf.animations) mixer.clipAction(clip).play();
  const positions: number[][] = [];
  const positionsDualQuaternion: number[][] = [];
  let boneScaleDeviation = 0;
  for (const t of times) {
    mixer.setTime(t);
    scene.updateMatrixWorld(true);
    const sk = (main as THREE.SkinnedMesh).isSkinnedMesh ? (main as THREE.SkinnedMesh) : null;
    positions.push(sk ? skinnedPositions(sk) : []);
    if (sk) boneScaleDeviation = Math.max(boneScaleDeviation, rigidity(sk));
    positionsDualQuaternion.push(sk && boneScaleDeviation <= 1e-3 ? skinnedPositions(sk, true) : []);
  }
  return {
    meshes: meshes.length,
    skinned: (main as THREE.SkinnedMesh).isSkinnedMesh === true,
    bones: (main as THREE.SkinnedMesh).skeleton?.bones.length ?? 0,
    vertices: main.geometry.attributes.position!.count,
    morphTargets: main.geometry.morphAttributes.position?.length ?? 0,
    morphNames: Object.keys(main.morphTargetDictionary ?? {}),
    clips: gltf.animations.map((c) => ({ name: c.name, duration: c.duration, tracks: c.tracks.length })),
    materials: mats.length,
    texture: mats.some((x) => !!x.map),
    maxInfluences,
    positions,
    positionsDualQuaternion,
    boneScaleDeviation,
  };
}

(globalThis as unknown as { faeExchangeProbe: typeof probe }).faeExchangeProbe = probe;
