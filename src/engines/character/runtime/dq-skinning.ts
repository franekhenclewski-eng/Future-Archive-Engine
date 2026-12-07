/**
 * Dual-quaternion skinning for the Three.js runtime: opt-in, off by default (owner decision D3,
 * docs/character-system/SKINNING_STRATEGY_O5.md).
 *
 * Why: Blender deforms generated characters with dual quaternions over every weight; Three.js blends the four
 * strongest bone matrices linearly. The difference is centimetres at bent elbows and knees (candy-wrapper and
 * collapsing joints). With dual quaternions over the same four influences the measured difference falls to
 * millimetres (Part V evaluation). Productions keep linear skinning until the reference scenes are compared with
 * this on: nothing turns it on unless a caller asks for it.
 *
 * How: each bone matrix (bone world × bone inverse, as Three.js computes them) is a rigid transform; it becomes a unit
 * dual quaternion, the four are blended with their signs aligned to the first (shortest path), normalised, and
 * applied to the vertex in bind space. The same arithmetic runs on the CPU (`applyDualQuaternionBoneTransform`, for
 * measurements and tests) and in the vertex shader (`useDualQuaternionSkinning`, which patches a material's
 * skinning chunks). Bone matrices with scale are outside the method: `rigidity` reports how far a skeleton is from
 * rigid, and the CPU path refuses one that is not.
 */
import * as THREE from 'three';

export type SkinningMode = 'linear' | 'dual-quaternion';

/** The runtime default. Changing it is an owner decision (D3): productions are not switched silently. */
export const DEFAULT_SKINNING_MODE: SkinningMode = 'linear';

/** Largest deviation of a column length from 1 tolerated in a bone matrix (pure rotation and translation). */
export const RIGID_TOLERANCE = 1e-3;

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpT = new THREE.Vector3();
const tmpS = new THREE.Vector3();

/** Unit dual quaternion [rx, ry, rz, rw, dx, dy, dz, dw] of a rigid matrix. */
export function dualQuaternionOf(m: THREE.Matrix4, out: Float64Array = new Float64Array(8)): Float64Array {
  m.decompose(tmpT, tmpQ, tmpS);
  const [qx, qy, qz, qw] = [tmpQ.x, tmpQ.y, tmpQ.z, tmpQ.w];
  const [tx, ty, tz] = [tmpT.x, tmpT.y, tmpT.z];
  out[0] = qx;
  out[1] = qy;
  out[2] = qz;
  out[3] = qw;
  // dual = 0.5 · (t, 0) ⊗ q
  out[4] = 0.5 * (tx * qw + ty * qz - tz * qy);
  out[5] = 0.5 * (-tx * qz + ty * qw + tz * qx);
  out[6] = 0.5 * (tx * qy - ty * qx + tz * qw);
  out[7] = -0.5 * (tx * qx + ty * qy + tz * qz);
  return out;
}

/** Blend weighted dual quaternions (signs aligned to the first) and normalise by the real part. */
export function blendDualQuaternions(dqs: Float64Array[], weights: number[]): Float64Array {
  const b = new Float64Array(8);
  const first = dqs[0]!;
  for (let k = 0; k < dqs.length; k++) {
    const w = weights[k]!;
    if (!w) continue;
    const q = dqs[k]!;
    const s = q[0]! * first[0]! + q[1]! * first[1]! + q[2]! * first[2]! + q[3]! * first[3]! < 0 ? -w : w;
    for (let i = 0; i < 8; i++) b[i]! += s * q[i]!;
  }
  const n = Math.hypot(b[0]!, b[1]!, b[2]!, b[3]!);
  if (n > 0) for (let i = 0; i < 8; i++) b[i]! /= n;
  return b;
}

/** Apply a (unit) dual quaternion to a point, in place. */
export function transformPoint(dq: Float64Array, p: THREE.Vector3): THREE.Vector3 {
  const [rx, ry, rz, rw, dx, dy, dz, dw] = dq as unknown as number[];
  // rotation: p + 2 r × (r × p + w p)
  const cx = ry! * p.z - rz! * p.y + rw! * p.x;
  const cy = rz! * p.x - rx! * p.z + rw! * p.y;
  const cz = rx! * p.y - ry! * p.x + rw! * p.z;
  const x = p.x + 2 * (ry! * cz - rz! * cy);
  const y = p.y + 2 * (rz! * cx - rx! * cz);
  const z = p.z + 2 * (rx! * cy - ry! * cx);
  // translation: 2 (w d − dw r + r × d)
  const tx = 2 * (rw! * dx! - dw! * rx! + ry! * dz! - rz! * dy!);
  const ty = 2 * (rw! * dy! - dw! * ry! + rz! * dx! - rx! * dz!);
  const tz = 2 * (rw! * dz! - dw! * rz! + rx! * dy! - ry! * dx!);
  return p.set(x + tx, y + ty, z + tz);
}

/** Largest deviation of a bone matrix column length from 1 over the skeleton's current pose. */
export function rigidity(mesh: THREE.SkinnedMesh): number {
  mesh.skeleton.update();
  const m = mesh.skeleton.boneMatrices!;
  let worst = 0;
  for (let b = 0; b < mesh.skeleton.bones.length; b++) {
    tmpM.fromArray(m, b * 16);
    const e = tmpM.elements;
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(Math.hypot(e[4 * c]!, e[4 * c + 1]!, e[4 * c + 2]!) - 1));
  }
  return worst;
}

/**
 * The dual-quaternion counterpart of `SkinnedMesh.applyBoneTransform`: vertex `index` (bind-space position in `v`,
 * morphs already applied) to its skinned position in the mesh's local space. Call `mesh.skeleton.update()` first.
 */
export function applyDualQuaternionBoneTransform(mesh: THREE.SkinnedMesh, index: number, v: THREE.Vector3): THREE.Vector3 {
  const geo = mesh.geometry;
  const si = geo.attributes.skinIndex!;
  const sw = geo.attributes.skinWeight!;
  const mats = mesh.skeleton.boneMatrices!;
  const dqs: Float64Array[] = [];
  const ws: number[] = [];
  for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(index, k);
    if (w === 0) continue;
    tmpM.fromArray(mats, si.getComponent(index, k) * 16);
    dqs.push(dualQuaternionOf(tmpM));
    ws.push(w);
  }
  v.applyMatrix4(mesh.bindMatrix);
  if (dqs.length) transformPoint(blendDualQuaternions(dqs, ws), v);
  return v.applyMatrix4(mesh.bindMatrixInverse);
}

/** Skinned positions of every vertex of a mesh in its local space, linear (Three.js) or dual-quaternion. */
export function skinnedLocalPositions(mesh: THREE.SkinnedMesh, mode: SkinningMode): Float64Array {
  mesh.skeleton.update();
  if (mode === 'dual-quaternion') {
    const r = rigidity(mesh);
    if (r > RIGID_TOLERANCE) throw new Error(`dual-quaternion skinning needs rigid bone matrices; this skeleton is off by ${r.toFixed(4)}`);
  }
  const pos = mesh.geometry.attributes.position!;
  const out = new Float64Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    if (mode === 'dual-quaternion') applyDualQuaternionBoneTransform(mesh, i, v);
    else mesh.applyBoneTransform(i, v);
    out[3 * i] = v.x;
    out[3 * i + 1] = v.y;
    out[3 * i + 2] = v.z;
  }
  return out;
}

/** GLSL: the same blend in the vertex shader, after `skinbase_vertex` (which reads boneMatX…W). */
export const DQ_SKINBASE = /* glsl */ `
#include <skinbase_vertex>
#ifdef USE_SKINNING
  vec4 faeDqReal = vec4( 0.0 );
  vec4 faeDqDual = vec4( 0.0 );
  {
    mat4 faeM[ 4 ];
    faeM[ 0 ] = boneMatX; faeM[ 1 ] = boneMatY; faeM[ 2 ] = boneMatZ; faeM[ 3 ] = boneMatW;
    vec4 faeQ0 = vec4( 0.0 );
    for ( int k = 0; k < 4; k ++ ) {
      float w = skinWeight[ k ];
      if ( w == 0.0 ) continue;
      mat3 r = mat3( normalize( faeM[ k ][ 0 ].xyz ), normalize( faeM[ k ][ 1 ].xyz ), normalize( faeM[ k ][ 2 ].xyz ) );
      vec4 q;
      float tr = r[ 0 ][ 0 ] + r[ 1 ][ 1 ] + r[ 2 ][ 2 ];
      if ( tr > 0.0 ) {
        float s = sqrt( tr + 1.0 ) * 2.0;
        q = vec4( ( r[ 1 ][ 2 ] - r[ 2 ][ 1 ] ) / s, ( r[ 2 ][ 0 ] - r[ 0 ][ 2 ] ) / s, ( r[ 0 ][ 1 ] - r[ 1 ][ 0 ] ) / s, 0.25 * s );
      } else if ( r[ 0 ][ 0 ] > r[ 1 ][ 1 ] && r[ 0 ][ 0 ] > r[ 2 ][ 2 ] ) {
        float s = sqrt( 1.0 + r[ 0 ][ 0 ] - r[ 1 ][ 1 ] - r[ 2 ][ 2 ] ) * 2.0;
        q = vec4( 0.25 * s, ( r[ 1 ][ 0 ] + r[ 0 ][ 1 ] ) / s, ( r[ 2 ][ 0 ] + r[ 0 ][ 2 ] ) / s, ( r[ 1 ][ 2 ] - r[ 2 ][ 1 ] ) / s );
      } else if ( r[ 1 ][ 1 ] > r[ 2 ][ 2 ] ) {
        float s = sqrt( 1.0 + r[ 1 ][ 1 ] - r[ 0 ][ 0 ] - r[ 2 ][ 2 ] ) * 2.0;
        q = vec4( ( r[ 1 ][ 0 ] + r[ 0 ][ 1 ] ) / s, 0.25 * s, ( r[ 2 ][ 1 ] + r[ 1 ][ 2 ] ) / s, ( r[ 2 ][ 0 ] - r[ 0 ][ 2 ] ) / s );
      } else {
        float s = sqrt( 1.0 + r[ 2 ][ 2 ] - r[ 0 ][ 0 ] - r[ 1 ][ 1 ] ) * 2.0;
        q = vec4( ( r[ 2 ][ 0 ] + r[ 0 ][ 2 ] ) / s, ( r[ 2 ][ 1 ] + r[ 1 ][ 2 ] ) / s, 0.25 * s, ( r[ 0 ][ 1 ] - r[ 1 ][ 0 ] ) / s );
      }
      vec3 t = faeM[ k ][ 3 ].xyz;
      vec4 d = 0.5 * vec4( q.w * t + cross( t, q.xyz ), - dot( t, q.xyz ) );
      if ( faeDqReal == vec4( 0.0 ) ) faeQ0 = q;
      float sgn = dot( q, faeQ0 ) < 0.0 ? - w : w;
      faeDqReal += sgn * q;
      faeDqDual += sgn * d;
    }
    float n = length( faeDqReal );
    faeDqReal /= n;
    faeDqDual /= n;
  }
#endif
`;

/** GLSL: normals rotated by the blended rotation (replaces `skinnormal_vertex`). */
export const DQ_SKINNORMAL = /* glsl */ `
#ifdef USE_SKINNING
  {
    vec3 n = ( bindMatrix * vec4( objectNormal, 0.0 ) ).xyz;
    n += 2.0 * cross( faeDqReal.xyz, cross( faeDqReal.xyz, n ) + faeDqReal.w * n );
    objectNormal = ( bindMatrixInverse * vec4( n, 0.0 ) ).xyz;
    #ifdef USE_TANGENT
      vec3 tg = ( bindMatrix * vec4( objectTangent, 0.0 ) ).xyz;
      tg += 2.0 * cross( faeDqReal.xyz, cross( faeDqReal.xyz, tg ) + faeDqReal.w * tg );
      objectTangent = ( bindMatrixInverse * vec4( tg, 0.0 ) ).xyz;
    #endif
  }
#endif
`;

/** GLSL: positions (replaces `skinning_vertex`). */
export const DQ_SKINNING = /* glsl */ `
#ifdef USE_SKINNING
  {
    vec3 p = ( bindMatrix * vec4( transformed, 1.0 ) ).xyz;
    p += 2.0 * cross( faeDqReal.xyz, cross( faeDqReal.xyz, p ) + faeDqReal.w * p );
    p += 2.0 * ( faeDqReal.w * faeDqDual.xyz - faeDqDual.w * faeDqReal.xyz + cross( faeDqReal.xyz, faeDqDual.xyz ) );
    transformed = ( bindMatrixInverse * vec4( p, 1.0 ) ).xyz;
  }
#endif
`;

/** Patch a material's vertex shader to skin with dual quaternions. Idempotent. */
export function useDualQuaternionSkinning(material: THREE.Material): THREE.Material {
  const ud = material.userData as { faeSkinning?: SkinningMode };
  if (ud.faeSkinning === 'dual-quaternion') return material;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <skinbase_vertex>', DQ_SKINBASE)
      .replace('#include <skinnormal_vertex>', DQ_SKINNORMAL)
      .replace('#include <skinning_vertex>', DQ_SKINNING);
  };
  const prevKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${prevKey()}|fae-dq`;
  ud.faeSkinning = 'dual-quaternion';
  material.needsUpdate = true;
  return material;
}

/**
 * Set the skinning of every skinned mesh under `root`. 'linear' leaves the materials as they are (the default);
 * 'dual-quaternion' patches them. Returns the number of skinned meshes changed.
 */
export function applySkinningMode(root: THREE.Object3D, mode: SkinningMode = DEFAULT_SKINNING_MODE): number {
  if (mode === 'linear') return 0;
  let n = 0;
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) useDualQuaternionSkinning(mat);
    n++;
  });
  return n;
}
