/**
 * The drawn feet of a rig as vertices, measured without the points and joints that FAE.feet reports (render/runtime/
 * feet.ts): a boot that is off its joints, or a model whose foot is off its bones, shows here and not there.
 *
 * Every vertex keeps its place in the list, so a vertex can be followed from frame to frame. A foot segment is what
 * hangs on the ankle joint (the bones foot.<side>), the toe segment what hangs on the toe joint (toe1-1 … toe5-3).
 */
import * as THREE from 'three';
import type { Side, V3 } from '../../src/engines/character/gait/index.js';

export interface DrawnFoot {
  foot: V3[];
  toe: V3[];
}

interface RigLike {
  root: THREE.Object3D;
  joints: Record<string, THREE.Object3D>;
}

/** World positions of the vertices of the meshes on `joint`, or (`local`) their positions in the frame of the joint. */
function meshVertices(joint: THREE.Object3D, local = false): V3[] {
  const out: V3[] = [];
  const p = new THREE.Vector3();
  for (const c of joint.children) {
    const m = c as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes?.position) continue;
    m.updateWorldMatrix(true, false);
    m.updateMatrix();
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(local ? m.matrix : m.matrixWorld);
      out.push([p.x, p.y, p.z]);
    }
  }
  return out;
}

const ofBones = new WeakMap<THREE.SkinnedMesh, Map<string, number[]>>();

/** The vertices of a skin that belong to the bones `wanted` (the bone with most of their weight), in mesh order. */
function verticesOf(m: THREE.SkinnedMesh, wanted: RegExp): number[] {
  const known = ofBones.get(m) ?? new Map<string, number[]>();
  ofBones.set(m, known);
  let list = known.get(wanted.source);
  if (!list) {
    const { skinIndex, skinWeight } = m.geometry.attributes;
    list = [];
    for (let i = 0; i < skinIndex.count; i++) {
      let best = 0;
      for (let c = 1; c < 4; c++) if (skinWeight.getComponent(i, c) > skinWeight.getComponent(i, best)) best = c;
      if (wanted.test(m.skeleton.bones[skinIndex.getComponent(i, best)].name)) list.push(i);
    }
    known.set(wanted.source, list);
  }
  return list;
}

/** World positions of the skinned vertices that belong to the bones `wanted`, or (`bind`) their positions in the bind pose. */
function skinnedVertices(model: THREE.Object3D, wanted: RegExp, bind = false): V3[] {
  const out: V3[] = [];
  const v = new THREE.Vector3();
  model.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    m.updateWorldMatrix(true, false);
    for (const i of verticesOf(m, wanted)) {
      if (bind) v.fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.bindMatrix);
      else m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
      out.push([v.x, v.y, v.z]);
    }
  });
  return out;
}

const skinnedOf = (rig: RigLike) => rig.root.userData.skinned as { model: THREE.Object3D } | undefined;
// (GLTFLoader and THREE.PropertyBinding strip the '.' of a bone name)
const footBone = (side: Side) => new RegExp(`^foot\\.?${side}$`);
const toeBones = (side: Side) => new RegExp(`^toe\\d-\\d\\.?${side}$`);

/** The world vertices of one drawn foot: of the identity model when the rig draws one, else of the procedural boot. */
export function drawnFoot(rig: RigLike, side: Side): DrawnFoot {
  rig.root.updateMatrixWorld(true);
  const skinned = skinnedOf(rig);
  if (skinned) return { foot: skinnedVertices(skinned.model, footBone(side)), toe: skinnedVertices(skinned.model, toeBones(side)) };
  return { foot: meshVertices(rig.joints[`ankle${side}`]), toe: meshVertices(rig.joints[`toe${side}`]) };
}

/**
 * The same vertices with the foot at rest, relative to its ankle joint and level: in the bind pose of an identity model,
 * or on the straight joints of the procedural rig. How the foot is built, whatever the pose draws.
 */
export function restFoot(rig: RigLike, side: Side): DrawnFoot {
  const skinned = skinnedOf(rig);
  if (skinned) return { foot: skinnedVertices(skinned.model, footBone(side), true), toe: skinnedVertices(skinned.model, toeBones(side), true) };
  const at = rig.joints[`toe${side}`].position;
  return { foot: meshVertices(rig.joints[`ankle${side}`], true), toe: meshVertices(rig.joints[`toe${side}`], true).map((v) => [v[0] + at.x, v[1] + at.y, v[2] + at.z]) };
}

/** Which vertices of a drawn foot are its sole: within `tol` (m) of the lowest one of the foot at rest. */
export function soleOf(rig: RigLike, side: Side, tol = 1e-3): Record<keyof DrawnFoot, boolean[]> {
  const rest = restFoot(rig, side);
  const low = lowestY([...rest.foot, ...rest.toe]);
  return { foot: rest.foot.map((v) => v[1] - low < tol), toe: rest.toe.map((v) => v[1] - low < tol) };
}

/** The world vertices of one drawn leg without its foot: the trousers, the cap, folds, ribs and pads of the knee, or an identity's suit and guards. */
export function drawnLeg(rig: RigLike, side: Side): V3[] {
  rig.root.updateMatrixWorld(true);
  const skinned = skinnedOf(rig);
  if (!skinned) return [...meshVertices(rig.joints[`hip${side}`]), ...meshVertices(rig.joints[`knee${side}`])];
  const leg = new RegExp(`^(upper|lower)leg0\\d\\.?${side}$`);
  const out = skinnedVertices(skinned.model, leg);
  skinned.model.traverse((o) => void (leg.test(o.name) && out.push(...meshVertices(o))));
  return out;
}

/** Lowest height of a set of vertices (m). */
export const lowestY = (vs: readonly V3[]): number => vs.reduce((m, v) => Math.min(m, v[1]), Infinity);
