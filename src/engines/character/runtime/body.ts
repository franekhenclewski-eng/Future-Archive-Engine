/**
 * Body construction helpers: anatomically profiled limbs and torso (lathe surfaces with muscle/garment
 * profiles), the head (cranium, jaw, cheekbones, nose, eyes with lids, brows, mouth, ears) and hair.
 * All dimensions are fractions of the character height H (docs/VISUAL_BIBLE.md §7, ~7.5 heads tall).
 */
import * as THREE from 'three';

/** Revolve a radius profile [[t (0 = joint, 1 = end), r]] along −Y. Closed at both ends, over the joint by a dome: it turns there, and a flat end stood open. */
export function limb(profile: Array<[number, number]>, length: number, rScale: number, mat: THREE.Material, depth = 1, segments = 20): THREE.Mesh {
  const pts = [...profile].reverse().map(([t, r]) => new THREE.Vector2(r * rScale, -t * length));
  pts.unshift(new THREE.Vector2(0, -length));
  const r = profile[0][1] * rScale;
  for (let k = 1; k <= 6; k++) pts.push(new THREE.Vector2(r * Math.cos((k * Math.PI) / 12), 0.75 * r * Math.sin((k * Math.PI) / 12)));
  const m = new THREE.Mesh(new THREE.LatheGeometry(pts, segments), mat);
  m.scale.z = depth;
  return m;
}

/** A ring of a garment: its height, half of its width and half of its depth. */
export type Row = readonly [y: number, across: number, deep: number];

/** The rings of a profile [[y, r]] whose depth is `depth` of its width. */
export const rows = (profile: ReadonlyArray<readonly [number, number]>, depth: number): Row[] => profile.map(([y, r]) => [y, r, r * depth]);

/** The rings of a garment, from the lowest to the highest, with a smooth line through them: one at least every `step`, so that the cloth can bend. */
export function outline(rings: readonly Row[], step = 0.012): Row[] {
  const line = new THREE.CatmullRomCurve3(
    rings.map(([y, across, deep]) => new THREE.Vector3(across, y, deep)),
    false,
    'centripetal',
  );
  return line.getSpacedPoints(Math.max(rings.length, Math.ceil(line.getLength() / step))).map(({ x, y, z }): Row => [y, Math.max(0, x), Math.max(0, z)]);
}

/** The cloth over the rings of a garment. `open`: how far it is open in front at a height (rad); such a garment is seen from inside too. */
export function mantle(along: readonly Row[], open?: (y: number) => number, segments = 40): THREE.BufferGeometry {
  const at = (j: number, i: number) => {
    const [y, across, deep] = along[Math.min(along.length - 1, Math.max(0, j))];
    const gap = open?.(y) ?? 0;
    const a = gap / 2 + ((2 * Math.PI - gap) * (open ? Math.min(segments, Math.max(0, i)) : i)) / segments;
    return new THREE.Vector3(across * Math.sin(a), y, deep * Math.cos(a));
  };
  const [position, normal, uv, index]: number[][] = [[], [], [], []];
  for (let j = 0; j < along.length; j++)
    for (let i = 0; i <= segments; i++) {
      position.push(...at(j, i));
      const n = at(j, i + 1)
        .sub(at(j, i - 1))
        .cross(at(j + 1, i).sub(at(j - 1, i)));
      // (where a ring closes to a point, the cloth lies level)
      normal.push(...(n.length() > 1e-9 ? n.normalize() : n.set(0, j ? 1 : -1, 0)));
      uv.push(i / segments, j / (along.length - 1));
      if (j && i) {
        const [a, b] = [(j - 1) * (segments + 1) + i - 1, j * (segments + 1) + i - 1];
        index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geometry.setIndex(index);
}

export const PROFILES = {
  upperArm: [
    [0, 0.036],
    [0.18, 0.038],
    [0.45, 0.034],
    [0.78, 0.029],
    [1, 0.027],
  ] as Array<[number, number]>,
  forearm: [
    [0, 0.028],
    [0.2, 0.03],
    [0.55, 0.025],
    [0.85, 0.02],
    [1, 0.019],
  ] as Array<[number, number]>,
  thigh: [
    [0, 0.058],
    [0.15, 0.06],
    [0.5, 0.052],
    [0.85, 0.042],
    [1, 0.038],
  ] as Array<[number, number]>,
  shin: [
    [0, 0.038],
    [0.22, 0.041],
    [0.55, 0.033],
    [0.85, 0.026],
    [1, 0.025],
  ] as Array<[number, number]>,
};

/** Hip/seat volume on the pelvis joint: closes the gap between torso and thighs in any pose. */
export function hipsProfile(build: number, frame: number, loose: number): Array<[number, number]> {
  const g = 1 + build * 0.18;
  const hip = (0.088 + 0.012 * (1 - frame)) * g * Math.min(loose, 1.06) * 1.03;
  return [
    [-0.115, 0],
    [-0.112, hip * 0.62],
    [-0.09, hip * 0.9],
    [-0.05, hip],
    [0.0, hip * 0.97],
    [0.05, hip * 0.86],
    [0.07, 0],
  ];
}

/** Torso profile (relative to the spine joint) for a given build/frame and garment looseness. */
export function torsoProfile(build: number, frame: number, loose: number): Array<[number, number]> {
  const g = 1 + build * 0.18;
  const hip = (0.088 + 0.012 * (1 - frame)) * g * Math.min(loose, 1.06);
  const waist = (0.083 + 0.004 * frame) * g * loose;
  const chest = (0.097 + 0.015 * frame) * g * loose;
  return [
    [-0.07, 0],
    [-0.07, hip * 0.8],
    [-0.04, hip * 0.93],
    [-0.01, hip * 0.95],
    [0.05, waist],
    [0.11, (waist + chest) / 2],
    [0.17, chest],
    [0.205, chest * 0.97],
    [0.228, chest * 0.86],
    [0.246, chest * 0.62],
    [0.26, 0.05 * loose],
    [0.27, 0.034],
    [0.274, 0],
  ];
}

export interface Face {
  group: THREE.Group;
  browL: THREE.Object3D;
  browR: THREE.Object3D;
  lidL: THREE.Object3D;
  lidR: THREE.Object3D;
  jaw: THREE.Object3D;
}

/** Head parts parented to the head joint. Returns the face controls (expressions, blinks). */
export function buildHead(
  head: THREE.Group,
  H: number,
  skin: THREE.Material,
  hairMat: THREE.Material,
  eyeMat: THREE.Material,
  scleraMat: THREE.Material,
  lipMat: THREE.Material,
): { R: number; face: Face; skull: THREE.Mesh } {
  const R = 0.059 * H;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.024 * H, 0.028 * H, 0.075 * H, 16), skin);
  neck.position.y = -0.008 * H;
  head.add(neck);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 24), skin);
  skull.scale.set(0.86, 0.98, 1.0);
  skull.position.set(0, R * 1.18, -R * 0.06);
  head.add(skull);
  const group = new THREE.Group();
  group.position.set(0, 0, 0);
  head.add(group);
  // jaw / lower face: narrower, forward
  const jawMass = new THREE.Mesh(new THREE.SphereGeometry(R * 0.74, 24, 16), skin);
  jawMass.scale.set(0.9, 1.0, 0.98);
  jawMass.position.set(0, R * 0.72, R * 0.2);
  group.add(jawMass);
  for (const s of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(R * 0.24, 12, 10), skin);
    cheek.position.set(s * R * 0.42, R * 0.93, R * 0.52);
    group.add(cheek);
    const ear = new THREE.Mesh(new THREE.SphereGeometry(R * 0.2, 10, 8), skin);
    ear.scale.set(0.38, 1, 0.75);
    ear.position.set(s * R * 0.87, R * 1.06, -R * 0.05);
    group.add(ear);
  }
  const brow = new THREE.Mesh(new THREE.CapsuleGeometry(R * 0.11, R * 0.62, 4, 10), skin);
  brow.rotation.z = Math.PI / 2;
  brow.position.set(0, R * 1.3, R * 0.78);
  group.add(brow);
  // nose: bridge + tip
  const bridge = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.05, R * 0.11, R * 0.42, 4), skin);
  bridge.rotation.y = Math.PI / 4;
  bridge.scale.set(1, 1, 0.9);
  bridge.position.set(0, R * 1.0, R * 0.9);
  bridge.rotation.x = -0.32;
  group.add(bridge);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(R * 0.1, 10, 8), skin);
  tip.scale.set(1.2, 0.9, 1);
  tip.position.set(0, R * 0.83, R * 0.98);
  group.add(tip);
  // eyes, lids, brows
  const mkEye = (s: number) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(R * 0.085, 12, 10), scleraMat);
    e.position.set(s * R * 0.31, R * 1.12, R * 0.74);
    e.scale.set(1.15, 0.8, 0.6);
    group.add(e);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(R * 0.05, 10, 8), eyeMat);
    iris.position.set(s * R * 0.31, R * 1.12, R * 0.78);
    group.add(iris);
    const lid = new THREE.Group();
    lid.position.set(s * R * 0.31, R * 1.12, R * 0.74);
    const lidMesh = new THREE.Mesh(new THREE.SphereGeometry(R * 0.1, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), skin);
    lidMesh.scale.set(1.2, 1, 0.68);
    lid.add(lidMesh);
    group.add(lid);
    // a thin rounded stroke, slightly arched (a box read as a block in close-ups); the geometry is turned, not the
    // mesh, so expressions keep rotating/raising the mesh as before
    const browGeo = new THREE.CapsuleGeometry(R * 0.02, R * 0.22, 4, 8);
    browGeo.rotateZ(Math.PI / 2);
    browGeo.scale(1, 1, 0.7);
    const b = new THREE.Mesh(browGeo, hairMat);
    b.position.set(s * R * 0.31, R * 1.3, R * 0.87);
    group.add(b);
    return { lid, brow: b };
  };
  const L = mkEye(1);
  const Rr = mkEye(-1);
  // mouth and jaw (lower lip + chin rotate open)
  const upperLip = new THREE.Mesh(new THREE.CapsuleGeometry(R * 0.045, R * 0.3, 4, 8), lipMat);
  upperLip.rotation.z = Math.PI / 2;
  upperLip.position.set(0, R * 0.58, R * 0.86);
  group.add(upperLip);
  const jaw = new THREE.Group();
  jaw.position.set(0, R * 0.7, R * 0.1);
  group.add(jaw);
  const lowerLip = new THREE.Mesh(new THREE.CapsuleGeometry(R * 0.05, R * 0.26, 4, 8), lipMat);
  lowerLip.rotation.z = Math.PI / 2;
  lowerLip.position.set(0, -R * 0.2, R * 0.74);
  jaw.add(lowerLip);
  const chin = new THREE.Mesh(new THREE.SphereGeometry(R * 0.3, 14, 10), skin);
  chin.scale.set(1.05, 0.8, 0.9);
  chin.position.set(0, -R * 0.42, R * 0.52);
  jaw.add(chin);
  return { R, skull, face: { group, browL: L.brow, browR: Rr.brow, lidL: L.lid, lidR: Rr.lid, jaw } };
}

export function buildHair(head: THREE.Group, R: number, style: string, mat: THREE.Material) {
  if (style === 'shaved') {
    const s = new THREE.Mesh(new THREE.SphereGeometry(R * 1.005, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.42), mat);
    s.scale.set(0.87, 0.99, 1.01);
    s.position.set(0, R * 1.2, -R * 0.08);
    s.rotation.x = -0.45;
    head.add(s);
    return;
  }
  const thick = style === 'cropped' ? 1.02 : 1.05;
  // fine tessellation: where the cap's edge meets the skull, coarse triangles drew a saw-toothed hairline
  const cap = new THREE.Mesh(new THREE.SphereGeometry(R * thick, 56, 32, 0, Math.PI * 2, 0, Math.PI * 0.5), mat);
  cap.scale.set(0.9, 1.02, 1.04);
  cap.position.set(0, R * 1.2, -R * 0.08);
  cap.rotation.x = -0.42;
  head.add(cap);
  // back of the head, over the nape. In SphereGeometry φ = 0 is the −x side and the face (+z) is at φ = π/2, so the
  // band is centred on φ = 3π/2 (the back) and ends at the ears; it used to wrap across the cheeks.
  const back = new THREE.Mesh(new THREE.SphereGeometry(R * thick * 0.97, 40, 24, Math.PI * 0.95, Math.PI * 1.1, Math.PI * 0.35, Math.PI * 0.35), mat);
  back.scale.set(0.9, 1.0, 1.02);
  back.position.set(0, R * 1.12, -R * 0.1);
  head.add(back);
  if (style === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(R * 0.36, 14, 10), mat);
    bun.position.set(0, R * 1.6, -R * 0.85);
    head.add(bun);
  } else if (style === 'ponytail') {
    const tie = new THREE.Mesh(new THREE.SphereGeometry(R * 0.2, 10, 8), mat);
    tie.position.set(0, R * 1.3, -R * 0.98);
    head.add(tie);
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(R * 0.14, R * 0.9, 4, 10), mat);
    tail.position.set(0, R * 0.75, -R * 1.08);
    tail.rotation.x = 0.18;
    head.add(tail);
  } else if (style === 'swept') {
    const quiff = new THREE.Mesh(new THREE.SphereGeometry(R * 0.5, 14, 10), mat);
    quiff.scale.set(1.5, 0.45, 0.9);
    quiff.position.set(R * 0.1, R * 1.95, R * 0.25);
    quiff.rotation.z = -0.15;
    head.add(quiff);
  }
}
