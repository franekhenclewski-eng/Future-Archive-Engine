/**
 * A small skinned identity model for node tests, with the bone names of the MakeHuman asset (identity_asset.py) and a
 * boot that is not the procedural one:
 *  - the toe joints lie at five depths, 135 to 148 mm in front of the ankle (the procedural MTP of the same height is
 *    a third further forward), each with its own column of the toe sole;
 *  - the bones have rest orientations of their own (a foot bone points down its own length);
 *  - the reference pose (P0: the joint nodes as loaded) is tilted against the bind pose, in which the sole is level;
 *  - the thigh has two bones, which P0 stretches into one line: 6.7 mm longer than in the bind pose;
 *  - the knee wears trousers (skinned to thigh and shin) and over them a hard guard (a mesh on the shin bone).
 * Sole vertices belong to one bone each, so a sole that is off the floor is the runtime's doing and no skinning blend.
 */
import * as THREE from 'three';
import type { MeasuredLeg } from '../../src/engines/character/gait/index.js';
import { identitySole } from '../../src/engines/cycles/identity-sole.js';

type V = [number, number, number];
type V2 = [number, number];

const HIP: V = [0.112, 0.98764, 0];
const KNEE_Y = 0.98764 - 0.43392;
const ANKLE = 0.10359;
/** toe i + 1: joint in front of the ankle and above the sole, and the centre of its column of the sole (m; + = lateral) */
const TOES: Array<{ z: number; y: number; x: number }> = [
  { z: 0.148, y: 0.0585, x: -0.036 },
  { z: 0.1465, y: 0.058, x: -0.018 },
  { z: 0.145, y: 0.0574, x: 0 },
  { z: 0.141, y: 0.0555, x: 0.018 },
  { z: 0.135, y: 0.053, x: 0.036 },
];
/** the second thigh bone: under the hip and in front of the line from the hip to the knee (m) */
const THIGH2 = { y: 0.08, z: 0.03 };
/** the front of the knee guard and of the trousers under it: [up along the shin, forward] of the knee joint (m) */
export const KNEE_GUARD: V2[] = [
  [0.03, 0.085],
  [-0.02, 0.1],
  [-0.07, 0.09],
];
/** its curve, as the library's guards have it: at x beside the middle, this much further back (m) */
const GUARD_ACROSS: V2[] = [
  [-0.04, 0.012],
  [-0.02, 0.002],
  [0, 0],
  [0.02, 0.002],
  [0.04, 0.012],
];
/** on the thigh, on both bones, on the shin */
const TROUSERS: Array<{ at: V2; shin: number }> = [
  { at: [0.06, 0.055], shin: 0 },
  { at: [0, 0.055], shin: 0.5 },
  { at: [-0.06, 0.05], shin: 1 },
];
const HEEL = -0.073;
const TIP = 0.216;
const TOP = 0.09;

/** The measured leg, foot and knee of the model above, as the asset build records them (`measurements.json`). */
const LEG: MeasuredLeg = {
  hipHeight: HIP[1],
  thigh: HIP[1] - KNEE_Y,
  shin: KNEE_Y - ANKLE,
  ankleHeight: ANKLE,
  hipHalfWidth: HIP[0],
  foot: {
    ankle: ANKLE,
    heelPivot: [HEEL, 0],
    mtp: [TOES[2].z, TOES[2].y],
    ball: [TOES[2].z, 0],
    tip: [TIP, 0],
    halfWidth: 0.045,
    toeLimit: (55 * Math.PI) / 180,
    envelope: {
      foot: [
        [HEEL, 0],
        [TOES[2].z, 0],
        [HEEL, TOP],
        [TOES[2].z, TOP],
      ],
      toe: [
        [TOES[2].z, 0],
        [TIP, 0],
        [TOES[2].z, TOP * 0.7],
        [TIP, TOP * 0.4],
      ],
    },
  },
  knee: KNEE_GUARD,
};

const deg = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler((x * Math.PI) / 180, (y * Math.PI) / 180, (z * Math.PI) / 180, 'YXZ'));

/** The model (as GLTFLoader returns one: a group whose bones stand in P0 and whose skins hold the bind matrices). */
export function skinnedModel(): THREE.Group {
  const model = new THREE.Group();
  const bones: THREE.Bone[] = [];
  /** a bone with its head at `at` and its own rest orientation (both relative to the model) */
  const bone = (name: string, at: V, rest: THREE.Quaternion, parent: THREE.Bone | null): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = THREE.PropertyBinding.sanitizeNodeName(name);
    (parent ?? model).add(b);
    const world = new THREE.Matrix4().compose(new THREE.Vector3(...at), rest, new THREE.Vector3(1, 1, 1));
    if (parent) world.premultiply(parent.matrixWorld.clone().invert());
    world.decompose(b.position, b.quaternion, b.scale);
    b.updateMatrixWorld(true);
    bones.push(b);
    return b;
  };
  const up = deg(0, 0, 0);
  const down = deg(180, 0, 0);
  const root = bone('root', [0, 0.99, 0], up, null);
  const spine = bone('spine04', [0, 1.05, 0], up, root);
  const chest = bone('spine02', [0, 1.25, 0], up, spine);
  const neck = bone('neck01', [0, 1.5, 0], up, chest);
  bone('head', [0, 1.58, 0.01], up, neck);
  const boot: number[] = [];
  const skinIndex: number[] = [];
  const skinWeight: number[] = [];
  const index: number[] = [];
  const vertex = (p: V, on: Array<[THREE.Bone, number]>) => {
    boot.push(...p);
    for (let c = 0; c < 4; c++) (skinIndex.push(on[c] ? bones.indexOf(on[c][0]) : 0), skinWeight.push(on[c]?.[1] ?? 0));
  };
  /** a block of the boot on one bone: its sole as a grid (vertices every 10 mm at most) and its four top corners */
  const block = (b: THREE.Bone, x0: number, x1: number, z0: number, z1: number, top: number) => {
    const first = boot.length / 3;
    const nz = Math.max(1, Math.ceil((z1 - z0) / 0.01));
    const at = (x: number, y: number, z: number) => vertex([x, y, z], [[b, 1]]);
    for (let i = 0; i <= nz; i++) for (const x of [x0, x1]) at(x, 0, z0 + ((z1 - z0) * i) / nz);
    for (const x of [x0, x1]) for (const z of [z0, z1]) at(x, top, z);
    for (let i = 0; i < nz; i++) index.push(first + 2 * i, first + 2 * i + 1, first + 2 * i + 2, first + 2 * i + 1, first + 2 * i + 3, first + 2 * i + 2);
  };
  /** the bones that P0 turns against the bind pose, parents first: by this rotation in the model's frame */
  const tilt: Array<[THREE.Bone, THREE.Quaternion]> = [];
  for (const [side, s] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    const sh = bone(`upperarm01.${side}`, [s * 0.19, 1.44, 0], deg(180, 0, s * 12), chest);
    const el = bone(`lowerarm01.${side}`, [s * 0.24, 1.16, 0], deg(175, 0, s * 8), sh);
    bone(`wrist.${side}`, [s * 0.27, 0.91, 0.02], deg(172, 0, s * 5), el);
    const hip = bone(`upperleg01.${side}`, [s * HIP[0], HIP[1], 0], down, root);
    const thigh = bone(`upperleg02.${side}`, [s * HIP[0], HIP[1] - THIGH2.y, THIGH2.z], down, hip);
    const knee = bone(`lowerleg01.${side}`, [s * HIP[0], KNEE_Y, 0], down, thigh);
    const foot = bone(`foot.${side}`, [s * HIP[0], ANKLE, 0], deg(118, s * 9, 0), knee);
    // both thigh bones hang straight down in P0, as identity_asset.py aims them
    const lean = (back: number, along: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.atan2(back, along));
    tilt.push([hip, lean(THIGH2.z, THIGH2.y)], [thigh, lean(-THIGH2.z, HIP[1] - THIGH2.y - KNEE_Y)], [knee, deg(0, 0, 0)], [foot, deg(3, s * 1, s * 3.9)]);
    for (const { at, shin } of TROUSERS) vertex([s * HIP[0], KNEE_Y + at[0], at[1]], [[knee, shin], [thigh, 1 - shin]]); // prettier-ignore
    const guard = new THREE.BufferGeometry();
    guard.setAttribute('position', new THREE.Float32BufferAttribute(KNEE_GUARD.flatMap(([y, z]) => GUARD_ACROSS.flatMap(([x, back]) => [x, y, z - back])), 3)); // prettier-ignore
    const cap = new THREE.Mesh(guard, new THREE.MeshStandardMaterial());
    cap.name = `KneeGuard${side}`;
    cap.quaternion.copy(down).invert(); // the shin bone points down
    knee.add(cap);
    TOES.forEach((t, i) => {
      const toe = bone(`toe${i + 1}-1.${side}`, [s * (HIP[0] + t.x), t.y, t.z], deg(96, s * (i - 2) * 4, 0), foot);
      block(foot, s * (HIP[0] + t.x) - 0.009, s * (HIP[0] + t.x) + 0.009, HEEL, t.z, TOP);
      block(toe, s * (HIP[0] + t.x) - 0.009, s * (HIP[0] + t.x) + 0.009, t.z, TIP, TOP * 0.4);
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(boot, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  g.setIndex(index);
  const mesh = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial());
  model.add(mesh);
  mesh.bind(new THREE.Skeleton(bones), new THREE.Matrix4()); // the bind pose: the sole level on y = 0
  // P0: the thigh in one line, the foot turned at the ankle (measured on the library's assets: 3.0, 1.0 and 3.9 degrees)
  const posed = tilt.map(([b, q]) => q.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion())));
  tilt.forEach(([b], i) => {
    b.quaternion.copy(b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(posed[i]));
    b.updateMatrixWorld(true);
  });
  model.updateMatrixWorld(true);
  return model;
}

/** The model as an identity asset stores it (model.glb: joint nodes in P0, one skin, the rigid parts on their bones). */
export function skinnedGlb(model: THREE.Group): Buffer {
  const parts: Buffer[] = [];
  const views: object[] = [];
  const accessors: object[] = [];
  let bytes = 0;
  const add = (data: Buffer, type: string, componentType: number, count: number) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    parts.push(padded);
    views.push({ buffer: 0, byteOffset: bytes, byteLength: data.length });
    bytes += padded.length;
    return accessors.push({ bufferView: views.length - 1, componentType, count, type }) - 1;
  };
  const floats = (a: ArrayLike<number>, type: string, size: number) => add(Buffer.from(Float32Array.from(a).buffer), type, 5126, a.length / size);
  const nodes: object[] = [];
  const meshes: object[] = [];
  const skins: object[] = [];
  const ids = new Map<THREE.Object3D, number>();
  const visit = (o: THREE.Object3D): number => {
    const node: Record<string, unknown> = {
      name: (o as THREE.Bone).isBone ? o.name.replace(/(\d|wrist|foot)([LR])$/, '$1.$2') : o.name,
      translation: o.position.toArray(),
      rotation: o.quaternion.toArray(),
    };
    const id = nodes.push(node) - 1;
    ids.set(o, id);
    if ((o as THREE.Mesh).isMesh) {
      const a = (o as THREE.Mesh).geometry.attributes;
      const skinned = (o as THREE.SkinnedMesh).isSkinnedMesh;
      const attributes = {
        POSITION: floats(a.position.array, 'VEC3', 3),
        ...(skinned ? { JOINTS_0: add(Buffer.from(Uint16Array.from(a.skinIndex.array).buffer), 'VEC4', 5123, a.skinIndex.count), WEIGHTS_0: floats(a.skinWeight.array, 'VEC4', 4) } : {}),
      };
      node.mesh = meshes.push({ primitives: [{ attributes }] }) - 1;
      if (skinned) node.skin = 0;
    }
    if (o.children.length) node.children = o.children.map(visit);
    return id;
  };
  const top = visit(model);
  model.traverse((o) => {
    const { skeleton } = o as THREE.SkinnedMesh;
    if (skeleton) skins.push({ joints: skeleton.bones.map((b) => ids.get(b)), inverseBindMatrices: floats(skeleton.boneInverses.flatMap((m) => [...m.elements]), 'MAT4', 16) }); // prettier-ignore
  });
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [top] }], nodes, meshes, skins, accessors, bufferViews: views, buffers: [{ byteLength: bytes }] }));
  const text = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const u32 = (...v: number[]) => Buffer.from(Uint32Array.from(v).buffer);
  return Buffer.concat([u32(0x46546c67, 2, 28 + text.length + bytes, text.length, 0x4e4f534a), text, u32(bytes, 0x004e4942), ...parts]);
}

const read = identitySole('model.glb', skinnedGlb(skinnedModel()), { ...LEG.foot!, ankleSole: ANKLE });
/** The measured leg with what is read from the finished model (identity-sole.ts). */
export const SKINNED_LEG: MeasuredLeg = {
  ...LEG,
  foot: { ...LEG.foot!, sole: read.sole },
  kneeOut: { L: (read.kneeOut.L * Math.PI) / 180, R: (read.kneeOut.R * Math.PI) / 180 },
};

const { ankleHeight: _ankle, foot: { ankle: ankleSole, ...foot } = {} as never, knee, kneeOut: _out, ...restLeg } = LEG;
/** The same as `measurements` of the asset's measurements.json (identity_asset.py), as far as the plan reads it. */
export const SKINNED_MEASUREMENTS = { hipHeight: 1, thigh: 0.44, ankleHeight: 0.1083, foot: { ...foot, ankleSole }, restLeg, knee, ...read };
