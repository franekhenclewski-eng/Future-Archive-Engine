/**
 * Articulated hand: palm + four fingers × 3 phalanges + thumb × 3, all real joints.
 *
 * Local frame of a hand (child of the wrist): fingers point −Y, the palm faces +Z, the thumb sits on the
 * +X side for the left hand and −X for the right. The wrist mounts the hand so that, at zero wrist rotation,
 * the palm faces the thigh (anatomical "neutral" arm). Proportions follow adult hand anthropometry:
 * hand length ≈ 0.108 H, palm ≈ 0.6 of it, middle finger longest, little finger ≈ 0.74 of middle.
 */
import * as THREE from 'three';

/** [curl 0..1 (all fingers), index curl override 0..1, thumb 0..1 (opposition/curl), spread 0..1]. */
export type HandPose = [number, number, number, number];

export const GRIPS: Record<string, HandPose> = {
  relaxed: [0.32, 0.26, 0.25, 0.15],
  fist: [1, 1, 0.9, 0],
  hold: [0.78, 0.74, 0.75, 0.05], // cylinder grip (flashlight, tool, handle)
  flat: [0.18, 0.15, 0.35, 0.05], // supporting a tablet / clipboard from below
  pinch: [0.85, 0.48, 0.62, 0], // small object between thumb and index
  edge: [0.5, 0.35, 0.95, 0], // the edge of a board between the fingers and the thumb (tablet carried at the side)
  point: [0.95, 0, 0.75, 0],
  spread: [0.05, 0.05, 0.1, 1],
  hover: [0.4, 0.15, 0.4, 0.2], // over a keyboard / panel
};

interface Finger {
  base: THREE.Group;
  joints: THREE.Group[];
  cascade: number; // the little finger curls more than the index at the same input
}

export interface HandRig {
  root: THREE.Group;
  fingers: Finger[]; // index, middle, ring, little
  thumb: THREE.Group[];
  length: number;
  /** Fingertip reach from the wrist (for IK targets). */
  reach: number;
  apply(p: HandPose): void;
}

export function buildHand(H: number, side: 1 | -1, mat: THREE.Material, gloved: boolean, nailMat?: THREE.Material): HandRig {
  const root = new THREE.Group();
  root.name = 'hand';
  const len = 0.108 * H;
  const palmL = 0.56 * len;
  const palmW = 0.44 * len * (gloved ? 1.08 : 1);
  const palmT = 0.155 * len * (gloved ? 1.15 : 1);
  const fat = gloved ? 1.18 : 1;
  // palm: slightly tapered, rounded block (wider at the knuckles)
  const palmGeo = new THREE.CylinderGeometry(0.5, 0.44, 1, 12, 2);
  palmGeo.translate(0, -0.5, 0);
  const palm = new THREE.Mesh(palmGeo, mat);
  palm.scale.set(palmW, palmL, palmT * 1.25);
  palm.position.y = -0.015 * len;
  root.add(palm);
  // thenar pad (base of the thumb)
  const pad = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), mat);
  pad.scale.set(palmW * 0.26, palmL * 0.32, palmT * 0.62);
  pad.position.set(side * palmW * 0.24, -palmL * 0.38, palmT * 0.28);
  root.add(pad);
  // knuckle ridge
  const ridge = new THREE.Mesh(new THREE.CapsuleGeometry(palmT * 0.5, palmW * 0.82, 4, 10), mat);
  ridge.rotation.z = Math.PI / 2;
  ridge.position.set(0, -palmL * 0.97, -palmT * 0.05);
  root.add(ridge);

  // fingers: x across the knuckles (index on the thumb side), length relative to the middle finger
  const spec = [
    { x: 0.36, l: 0.92, r: 0.105, cascade: 0 },
    { x: 0.12, l: 1.0, r: 0.108, cascade: 0.04 },
    { x: -0.12, l: 0.95, r: 0.102, cascade: 0.08 },
    { x: -0.34, l: 0.76, r: 0.09, cascade: 0.14 },
  ];
  const fingerLen = 0.4 * len;
  const fingers: Finger[] = [];
  for (const f of spec) {
    const base = new THREE.Group();
    base.position.set(side * f.x * palmW, -palmL * 0.98, 0);
    root.add(base);
    const joints: THREE.Group[] = [];
    let parent: THREE.Object3D = base;
    const segs = [0.46, 0.3, 0.24];
    segs.forEach((k, i) => {
      const j = new THREE.Group();
      if (i > 0) j.position.y = -segs[i - 1] * f.l * fingerLen;
      parent.add(j);
      const L = k * f.l * fingerLen;
      const r = f.r * palmW * fat * 1.12 * (1 - i * 0.1);
      const bone = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.0005, L - r * 0.6), 4, 8), mat);
      bone.position.y = -L / 2;
      bone.scale.z = 0.88;
      j.add(bone);
      if (i === 2 && nailMat && !gloved) {
        const nail = new THREE.Mesh(new THREE.BoxGeometry(r * 1.3, L * 0.45, r * 0.25), nailMat);
        nail.position.set(0, -L * 0.62, -r * 0.82);
        j.add(nail);
      }
      joints.push(j);
      parent = j;
    });
    fingers.push({ base, joints, cascade: f.cascade });
  }
  // thumb: metacarpal from the thenar pad, rotated out of the palm plane
  const thumb: THREE.Group[] = [];
  const t0 = new THREE.Group();
  t0.position.set(side * palmW * 0.42, -palmL * 0.18, palmT * 0.3);
  root.add(t0);
  let tp: THREE.Object3D = t0;
  const tl = [0.36, 0.3, 0.26].map((k) => k * len);
  tl.forEach((L, i) => {
    const j = i === 0 ? t0 : new THREE.Group();
    if (i > 0) {
      j.position.y = -tl[i - 1];
      tp.add(j);
    }
    const r = palmW * 0.13 * fat * (1 - i * 0.08);
    const bone = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.0005, L - r * 0.6), 4, 8), mat);
    bone.position.y = -L / 2;
    j.add(bone);
    thumb.push(j);
    tp = j;
  });

  const apply = (p: HandPose) => {
    const [curl, index, th, spread] = p;
    fingers.forEach((f, i) => {
      const c = Math.min(1, (i === 0 ? index : curl) + f.cascade * curl);
      const s = (i - 1.5) * 0.11 * spread;
      f.base.rotation.set(-c * 1.5 - 0.06, 0, side * -s, 'XYZ');
      f.joints[1].rotation.x = -c * 1.65 - 0.08;
      f.joints[2].rotation.x = -c * 1.05 - 0.06;
    });
    // thumb: opposition swings it across the palm (about Y/Z), curl bends its distal joints
    thumb[0].rotation.set(-0.35 - th * 0.55, side * (0.2 + th * 0.7), side * (0.75 - th * 0.55), 'YXZ');
    thumb[1].rotation.x = -th * 0.6;
    thumb[2].rotation.x = -th * 0.75;
  };
  apply([0.3, 0.25, 0.25, 0.15]);
  return { root, fingers, thumb, length: len, reach: 0.88 * len, apply };
}

export function blendHand(a: HandPose, b: HandPose, w: number): HandPose {
  if (w <= 0) return a;
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w, a[3] + (b[3] - a[3]) * w];
}
