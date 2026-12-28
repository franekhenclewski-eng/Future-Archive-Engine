/**
 * Clothes that bend with the body (browser runtime). A piece of a procedural outfit is made in the rest pose of the rig
 * and bound to the joints by where it lies (linear blend skinning). Everything on the trunk is bound by the same rule, so
 * what is worn under a jacket stays under it however the trunk bends, and a pocket or a band stays on the cloth it is
 * sewn to. A jacket of two stiff shells opened over the waist as soon as the trunk leaned.
 */
import * as THREE from 'three';
import type { JointName } from './clips.js';
import { PROPORTIONS } from '../body-geometry.js';

/** What a point of the clothes hangs on, and by how much. */
type Hold = Array<[bone: string, share: number]>;
/** The hold of a point of the rest pose (shares of the body height, from the pelvis joint; x to the left, z forward). */
export type Rule = (x: number, y: number, z: number) => Hold;

const { spine: WAIST, chest: CHEST, hipY: HIP } = PROPORTIONS;
const smooth = (from: number, to: number, v: number) => THREE.MathUtils.smoothstep(v, from, to);

/** The trunk: the pelvis goes over into the waist, and the waist into the chest, each over 0.12 H about its joint. */
export const TRUNK: Rule = (_x, y) => {
  const waist = smooth(WAIST - 0.06, WAIST + 0.06, y);
  const chest = smooth(WAIST + CHEST - 0.06, WAIST + CHEST + 0.06, y);
  return [
    ['pelvis', 1 - waist],
    ['spine', waist * (1 - chest)],
    ['chest', waist * chest],
  ];
};

/**
 * A garment that hangs from the waist over the thighs: a thigh takes along the part that lies in its way, the front when it
 * goes forward and the back when it goes back, the more the lower it hangs.
 */
export const HANGING: Rule = (x, y, z) => {
  // (it begins where the waist has gone over into the pelvis)
  const down = 1 - smooth(HIP - 0.1, WAIST - 0.06, y);
  if (!down) return TRUNK(x, y, z);
  const left = smooth(-0.04, 0.04, x);
  const front = smooth(-0.06, 0.06, z);
  const [half, whole] = down < 0.5 ? [2 * down, 0] : [2 - 2 * down, 2 * down - 1];
  const hold: Hold = [['pelvis', 1 - half - whole]];
  for (const [side, s] of [
    ['L', left],
    ['R', 1 - left],
  ] as const)
    for (const [part, p] of [
      ['front', front],
      ['back', 1 - front],
    ] as const)
      hold.push([`${part}${side} half`, half * s * p], [`${part}${side}`, whole * s * p]);
  return hold;
};

/** How far a thigh goes before it meets what hangs over it (rad), and over what range it starts to take it along. */
const SLACK = 0.14;
const EASE = 0.1;
const taken = (angle: number) => (angle + Math.sqrt(angle * angle + EASE * EASE)) / 2;

const down = new THREE.Vector3();
const euler = new THREE.Euler();

/** A joint's place, and its turn as `turn` makes it: what clothes are bound to beside the joints themselves. */
class Follower extends THREE.Bone {
  constructor(
    name: string,
    private readonly joint: THREE.Object3D,
    private readonly turn: (of: THREE.Quaternion, out: THREE.Quaternion) => void,
  ) {
    super();
    this.name = name;
    joint.parent!.add(this);
  }
  override updateMatrix() {
    this.position.copy(this.joint.position);
    this.turn(this.joint.quaternion, this.quaternion);
    super.updateMatrix();
  }
}

/** The front (1) or the back (-1) of a hanging garment over a thigh, with `share` of the way that the thigh takes it. */
const drawnAlong = (way: 1 | -1, side: 1 | -1, share: number) => (thigh: THREE.Quaternion, out: THREE.Quaternion) => {
  down.set(0, -1, 0).applyQuaternion(thigh);
  const forward = taken(way * Math.atan2(down.z, -down.y) - SLACK) * way;
  const outward = taken(Math.atan2(side * down.x, Math.hypot(down.y, down.z))) * side;
  out.setFromEuler(euler.set(-forward * share, 0, outward * share, 'XYZ'));
};

/** The clothes of one figure: what they are bound to, and how a piece is put on. */
export class Wardrobe {
  private readonly skeleton: THREE.Skeleton;
  private readonly bones: string[] = [];
  /** Around the pelvis: no part of a figure is further from it in any pose. */
  private readonly reach: THREE.Sphere;

  /** `J` in the rest pose, with the pelvis' parent at the origin. */
  constructor(
    private readonly J: Record<JointName, THREE.Group>,
    private readonly H: number,
  ) {
    // Named as the bones of the identity model that have the same part of the body: what measures the drawn body finds the
    // trunk, the thighs and the arms of either figure by them (carry-fit.ts).
    const all: THREE.Bone[] = [];
    const bone = (key: string, name: string, joint: JointName, turn: ConstructorParameters<typeof Follower>[2]) => {
      this.bones.push(key);
      all.push(new Follower(name, J[joint], turn));
    };
    const whole = (of: THREE.Quaternion, out: THREE.Quaternion) => void out.copy(of);
    bone('pelvis', 'pelvis', 'pelvis', whole);
    bone('spine', 'spine04', 'spine', whole);
    bone('chest', 'spine02', 'chest', whole);
    for (const side of ['L', 'R'] as const)
      for (const [part, way] of [
        ['front', 1],
        ['back', -1],
      ] as const)
        for (const [step, share] of [
          [' half', 0.5],
          ['', 1],
        ] as const)
          bone(`${part}${side}${step}`, `upperleg01.${side}`, `hip${side}`, drawnAlong(way, side === 'L' ? 1 : -1, share));
    J.pelvis.parent!.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(all);
    this.reach = new THREE.Sphere(new THREE.Vector3(), 0.8 * H);
  }

  /** Put on a piece that is made in the rest pose (m, from the root), bound by `rule`; a `stiff` one goes by its middle as a whole. */
  wear(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], rule: Rule, stiff = false): THREE.SkinnedMesh {
    const { position } = geometry.attributes;
    const index = new Uint16Array(position.count * 4);
    const weight = new Float32Array(position.count * 4);
    const middle = new THREE.Vector3();
    if (stiff) new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute).getCenter(middle);
    const p = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      if (stiff) p.copy(middle);
      else p.fromBufferAttribute(position, i);
      const hold = rule(p.x / this.H, p.y / this.H - PROPORTIONS.pelvis, p.z / this.H)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4);
      const sum = hold.reduce((n, [, w]) => n + w, 0);
      hold.forEach(([bone, w], k) => {
        index[i * 4 + k] = this.bones.indexOf(bone);
        weight[i * 4 + k] = w / sum;
      });
    }
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.bind(this.skeleton, new THREE.Matrix4());
    mesh.boundingSphere = this.reach; // (its own would be that of the pose in which it is asked for first)
    this.J.pelvis.add(mesh);
    return mesh;
  }

  /** Sew on what was put on the pelvis, the waist and the chest as a stiff part of the joint. */
  sew() {
    const { pelvis, spine, chest } = this.J;
    pelvis.parent!.updateMatrixWorld(true);
    for (const joint of [pelvis, spine, chest])
      for (const part of [...joint.children]) {
        if (!(part as THREE.Mesh).isMesh || (part as THREE.SkinnedMesh).isSkinnedMesh) continue;
        joint.remove(part);
        part.traverse((o) => {
          const { isMesh, geometry, material, matrixWorld, name } = o as THREE.Mesh;
          if (isMesh) this.wear(geometry.clone().applyMatrix4(matrixWorld), material, joint === pelvis ? HANGING : TRUNK, !!part.userData.stiff).name = name;
        });
      }
  }
}
