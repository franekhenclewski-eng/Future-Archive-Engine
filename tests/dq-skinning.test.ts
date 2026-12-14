import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applySkinningMode,
  blendDualQuaternions,
  DEFAULT_SKINNING_MODE,
  dualQuaternionOf,
  rigidity,
  skinnedLocalPositions,
  transformPoint,
  useDualQuaternionSkinning,
} from '../src/engines/character/runtime/dq-skinning.js';

/** Two bones along +Y (root at the origin, child at y = 1); vertices around the joint with the given weights. */
function twoBoneMesh(points: Array<[number, number, number]>, weights: Array<[number, number]>) {
  const root = new THREE.Bone();
  const child = new THREE.Bone();
  child.position.set(0, 1, 0);
  root.add(child);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
  geo.setAttribute(
    'skinIndex',
    new THREE.Uint16BufferAttribute(
      points.flatMap(() => [0, 1, 0, 0]),
      4,
    ),
  );
  geo.setAttribute(
    'skinWeight',
    new THREE.Float32BufferAttribute(
      weights.flatMap(([a, b]) => [a, b, 0, 0]),
      4,
    ),
  );
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
  mesh.add(root);
  mesh.bind(new THREE.Skeleton([root, child]));
  return { mesh, root, child };
}

describe('dual-quaternion skinning (D3, opt-in)', () => {
  it('is off by default: the runtime default is linear and applying it changes nothing', () => {
    expect(DEFAULT_SKINNING_MODE).toBe('linear');
    const { mesh } = twoBoneMesh([[0.1, 1, 0]], [[0.5, 0.5]]);
    const before = mesh.material;
    expect(applySkinningMode(mesh)).toBe(0);
    expect(mesh.material).toBe(before);
    expect((mesh.material as THREE.Material).userData.faeSkinning).toBeUndefined();
  });

  it('a dual quaternion reproduces its rigid matrix', () => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(0.3, -1.2, 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.1, 2.5)), new THREE.Vector3(1, 1, 1));
    const p = new THREE.Vector3(0.7, 0.2, -0.5);
    const expected = p.clone().applyMatrix4(m);
    transformPoint(dualQuaternionOf(m), p);
    expect(p.distanceTo(expected)).toBeLessThan(1e-9);
  });

  it('with one influence per vertex it equals linear skinning', () => {
    const pts: Array<[number, number, number]> = [
      [0.1, 0.5, 0],
      [-0.1, 1.5, 0.05],
      [0, 1.8, -0.1],
    ];
    const { mesh, child } = twoBoneMesh(pts, [
      [1, 0],
      [0, 1],
      [0, 1],
    ]);
    child.rotation.set(0.3, 0.9, -1.2);
    mesh.updateMatrixWorld(true);
    const lin = skinnedLocalPositions(mesh, 'linear');
    const dq = skinnedLocalPositions(mesh, 'dual-quaternion');
    for (let i = 0; i < lin.length; i++) expect(Math.abs(lin[i]! - dq[i]!)).toBeLessThan(1e-6);
  });

  it('keeps the volume at a twisted joint where linear blending collapses it (candy wrapper)', () => {
    const r = 0.1;
    const { mesh, child } = twoBoneMesh([[r, 1, 0]], [[0.5, 0.5]]);
    child.rotation.set(0, Math.PI * 0.95, 0); // twist about the bone axis
    mesh.updateMatrixWorld(true);
    const radius = (a: Float64Array) => Math.hypot(a[0]!, a[2]!);
    const lin = radius(skinnedLocalPositions(mesh, 'linear'));
    const dq = radius(skinnedLocalPositions(mesh, 'dual-quaternion'));
    expect(lin).toBeLessThan(0.02);
    expect(dq).toBeCloseTo(r, 6);
  });

  it('aligns signs before blending (q and −q are the same rotation)', () => {
    const m = new THREE.Matrix4().makeRotationY(0.5);
    const a = dualQuaternionOf(m);
    const b = a.map((x) => -x) as Float64Array;
    const blended = blendDualQuaternions([a, b], [0.5, 0.5]);
    for (let i = 0; i < 8; i++) expect(blended[i]!).toBeCloseTo(a[i]!, 12);
  });

  it('refuses a skeleton with scaled bones', () => {
    const { mesh, child } = twoBoneMesh([[0.1, 1, 0]], [[0.5, 0.5]]);
    child.scale.set(1.2, 1, 1);
    mesh.updateMatrixWorld(true);
    expect(rigidity(mesh)).toBeGreaterThan(0.1);
    expect(() => skinnedLocalPositions(mesh, 'dual-quaternion')).toThrow(/rigid/);
  });

  it('patches the vertex shader chunks once and keys the program', () => {
    const mat = new THREE.MeshStandardMaterial();
    useDualQuaternionSkinning(mat);
    useDualQuaternionSkinning(mat);
    const shader = { vertexShader: '#include <skinbase_vertex>\n#include <skinnormal_vertex>\n#include <skinning_vertex>', fragmentShader: '', uniforms: {} };
    mat.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader).toContain('faeDqReal');
    expect(shader.vertexShader).not.toContain('#include <skinning_vertex>');
    expect(shader.vertexShader.match(/#include <skinbase_vertex>/g)).toHaveLength(1);
    expect(mat.customProgramCacheKey()).toContain('fae-dq');
  });
});
