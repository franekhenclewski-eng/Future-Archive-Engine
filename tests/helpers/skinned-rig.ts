/**
 * A small skinned identity model for node tests, with the bone names of the MakeHuman asset (identity_asset.py) and a
 * boot that is not the procedural one:
 *  - the toe joints lie at five depths, 135 to 148 mm in front of the ankle (the procedural MTP of the same height is
 *    a third further forward), each with its own column of the toe sole;
 *  - the bones have rest orientations of their own (a foot bone points down its own length);
 *  - the reference pose (P0: the joint nodes as loaded) is tilted against the bind pose, in which the sole is level.
 * Sole vertices belong to one bone each, so a sole that is off the floor is the runtime's doing and no skinning blend.
 */
import * as THREE from 'three';
import type { MeasuredLeg } from '../../src/engines/character/gait/index.js';

type V = [number, number, number];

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
const HEEL = -0.073;
const TIP = 0.216;
const TOP = 0.09;

/** The measured leg and foot of the model above, as the asset build records them (`measurements.json`). */
export const SKINNED_LEG: MeasuredLeg = {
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
};

const { ankle: ankleSole, ...sole } = SKINNED_LEG.foot!;
/** The same as `measurements` of the asset's measurements.json (identity_asset.py), as far as the plan reads it. */
export const SKINNED_MEASUREMENTS = { ...SKINNED_LEG, ankleHeight: 0.1083, foot: { ...sole, ankleSole } };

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
  const index: number[] = [];
  /** a block of the boot on one bone: its sole as a grid (vertices every 10 mm at most) and its four top corners */
  const block = (b: THREE.Bone, x0: number, x1: number, z0: number, z1: number, top: number) => {
    const first = boot.length / 3;
    const nz = Math.max(1, Math.ceil((z1 - z0) / 0.01));
    const at = (x: number, y: number, z: number) => (boot.push(x, y, z), skinIndex.push(bones.indexOf(b), 0, 0, 0));
    for (let i = 0; i <= nz; i++) for (const x of [x0, x1]) at(x, 0, z0 + ((z1 - z0) * i) / nz);
    for (const x of [x0, x1]) for (const z of [z0, z1]) at(x, top, z);
    for (let i = 0; i < nz; i++) index.push(first + 2 * i, first + 2 * i + 1, first + 2 * i + 2);
  };
  const tilt: Array<[THREE.Bone, THREE.Quaternion]> = [];
  for (const [side, s] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    const sh = bone(`upperarm01.${side}`, [s * 0.19, 1.44, 0], deg(180, 0, s * 12), chest);
    const el = bone(`lowerarm01.${side}`, [s * 0.24, 1.16, 0], deg(175, 0, s * 8), sh);
    bone(`wrist.${side}`, [s * 0.27, 0.91, 0.02], deg(172, 0, s * 5), el);
    const hip = bone(`upperleg01.${side}`, [s * HIP[0], HIP[1], 0], down, root);
    const knee = bone(`lowerleg01.${side}`, [s * HIP[0], KNEE_Y, 0], down, hip);
    const foot = bone(`foot.${side}`, [s * HIP[0], ANKLE, 0], deg(118, s * 9, 0), knee);
    tilt.push([foot, deg(3, s * 1, s * 3.9)]);
    TOES.forEach((t, i) => {
      const toe = bone(`toe${i + 1}-1.${side}`, [s * (HIP[0] + t.x), t.y, t.z], deg(96, s * (i - 2) * 4, 0), foot);
      block(foot, s * (HIP[0] + t.x) - 0.009, s * (HIP[0] + t.x) + 0.009, HEEL, t.z, TOP);
      block(toe, s * (HIP[0] + t.x) - 0.009, s * (HIP[0] + t.x) + 0.009, t.z, TIP, TOP * 0.4);
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(boot, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: skinIndex.length }, (_, i) => (i % 4 ? 0 : 1)), 4)); // prettier-ignore
  g.setIndex(index);
  const mesh = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial());
  model.add(mesh);
  mesh.bind(new THREE.Skeleton(bones), new THREE.Matrix4()); // the bind pose: the sole level on y = 0
  // P0: the foot turned at the ankle against the bind pose (measured on the library's assets: 3.0, 1.0 and 3.9 degrees)
  for (const [b, q] of tilt) {
    const world = q.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion()));
    b.quaternion.copy(b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
  }
  model.updateMatrixWorld(true);
  return model;
}
