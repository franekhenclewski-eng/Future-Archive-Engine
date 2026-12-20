/**
 * Browser-side renderer for grasp visualization (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/GRASP_VISUALIZATION.md): the primitives of a solved grasp (system/grasp-scene.ts, already in
 * Blender coordinates) drawn with the stage of view-stage.ts. The Cycles side is grasp_views.py. Bundled on demand by
 * src/pipeline/grasp-render.ts.
 */
import * as THREE from 'three';
import { renderViews, toThree, type LightSpec, type ViewResult, type ViewSpec } from './view-stage.js';
import type { GraspPrim } from '../system/grasp-scene.js';

function material(p: GraspPrim) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(p.colour), roughness: 0.6, metalness: 0 });
  if (p.opacity < 1) {
    m.transparent = true;
    m.opacity = p.opacity;
    m.depthWrite = false;
  }
  return m;
}

export function buildGraspMeshes(prims: GraspPrim[]): THREE.Group {
  const g = new THREE.Group();
  for (const p of prims) {
    let mesh: THREE.Mesh;
    if (p.kind === 'sphere') {
      mesh = new THREE.Mesh(new THREE.SphereGeometry(p.radius, 24, 16), material(p));
      mesh.position.copy(toThree(p.centre));
    } else if (p.kind === 'cyl') {
      const a = toThree(p.a);
      const b = toThree(p.b);
      const h = a.distanceTo(b);
      mesh = new THREE.Mesh(new THREE.CylinderGeometry(p.radius, p.radius, h, 24, 1), material(p));
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(p.half[0] * 2, p.half[1] * 2, p.half[2] * 2), material(p));
      const [u, v, w] = p.axes.map((x) => toThree(x));
      mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u!, v!, w!));
      mesh.position.copy(toThree(p.centre));
    }
    mesh.castShadow = p.opacity === 1;
    mesh.receiveShadow = true;
    mesh.renderOrder = p.opacity < 1 ? 1 : 0;
    g.add(mesh);
  }
  return g;
}

export function renderGrasp(prims: GraspPrim[], views: ViewSpec[], light: LightSpec): { views: ViewResult[] } {
  const scene = new THREE.Scene();
  const model = buildGraspMeshes(prims);
  scene.add(model);
  return { views: renderViews(scene, model, views, light) };
}

(globalThis as unknown as { faeGraspView: typeof renderGrasp }).faeGraspView = renderGrasp;
