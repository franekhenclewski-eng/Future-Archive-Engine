/**
 * Modular wardrobe (browser runtime). An outfit = base garment family + headgear + gear items
 * (src/engines/character/characters.ts is the contract). Garments are layered shells over the profiled body:
 * looser sleeves and legs, seams/piping, folds at elbows and knees, cuffs, straps and buckles.
 */
import * as THREE from 'three';
import type { CharacterDef } from '../characters.js';
import type { BuildContext } from '../../render/runtime/context.js';
import { labelTexture } from '../../render/runtime/textures.js';
import { PROFILES, hipsProfile, limb, mantle, outline, rows, torsoProfile, type Row } from './body.js';
import { HANGING, TRUNK, Wardrobe, type Rule } from './garment.js';
import type { JointName } from './clips.js';
import { BOOT, KNEE, LEG_FIT, PROPORTIONS, bootWidth, hipShare } from '../body-geometry.js';

/** A cloth of the trunk: its rings (heights over the pelvis joint) and how it is bound. */
interface Cloth {
  line: readonly Row[];
  rule: Rule;
}

export interface Tailor {
  ctx: BuildContext;
  def: CharacterDef;
  H: number;
  g: number;
  J: Record<JointName, THREE.Group>;
  upper: number;
  fore: number;
  thigh: number;
  shin: number;
  headR: number;
  /** What the clothes hang on. */
  wardrobe: Wardrobe;
  /** The outermost cloth of the trunk and, under an open coat, the shirt: what lies on the body lies on one of them (`dress` sets them). */
  trunk?: Cloth;
  shirt?: Cloth;
  /** Named material cache for this character. */
  mat(key: string, color: string, kind?: 'fabric' | 'coated' | 'leather' | 'rubber' | 'metal' | 'plastic' | 'glass' | 'visor'): THREE.Material;
}

/** Looseness of garment layers over the body, per outfit base. */
const FIT: Record<string, { torso: number; arm: number; leg: number; open: number }> = {
  'expedition-parka': { torso: 1.11, arm: 1.2, leg: LEG_FIT['expedition-parka'], open: 0 },
  biosuit: { torso: 1.08, arm: 1.15, leg: LEG_FIT.biosuit, open: 0 },
  'lab-coat': { torso: 1.0, arm: 1.12, leg: LEG_FIT['lab-coat'], open: 0.62 },
  'tech-uniform': { torso: 1.06, arm: 1.12, leg: LEG_FIT['tech-uniform'], open: 0 },
  civilian: { torso: 1.02, arm: 1.14, leg: LEG_FIT.civilian, open: 0.55 },
};

const darker = (c: string, k = 0.62) => new THREE.Color(c).multiplyScalar(k).getStyle();

function ring(_T: Tailor, parent: THREE.Object3D, r: number, tube: number, y: number, mat: THREE.Material, depth = 1) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 8, 40), mat);
  m.rotation.x = Math.PI / 2;
  m.scale.y = depth;
  m.position.y = y;
  parent.add(m);
  return m;
}

/** How wide and how deep a cloth is at a height over the waist joint: halves, shares of the body height. */
function girthAt({ line }: Cloth, y: number): { across: number; deep: number } {
  const h = y + PROPORTIONS.spine;
  // (from above: a hem is turned in below)
  let k = line.length - 2;
  while (k > 0 && line[k][0] > h) k--;
  const [a, b] = [line[k], line[k + 1]];
  const u = THREE.MathUtils.clamp((h - a[0]) / (b[0] - a[0]), 0, 1);
  return { across: a[1] + (b[1] - a[1]) * u, deep: a[2] + (b[2] - a[2]) * u };
}

/** A place on a cloth: how far round from the front, to the left (rad), and the height over the waist joint. */
type Place = readonly [round: number, y: number];

/** A place in the rest pose (m, from the root), and the way out of the cloth there. */
function onCloth(T: Tailor, cloth: Cloth, [round, y]: Place) {
  const at = (r: number, h: number) => {
    const { across, deep } = girthAt(cloth, h);
    return new THREE.Vector3(across * Math.sin(r), h + PROPORTIONS.pelvis + PROPORTIONS.spine, deep * Math.cos(r)).multiplyScalar(T.H);
  };
  const e = 0.004;
  const out = at(round + e, y)
    .sub(at(round - e, y))
    .cross(at(round, y + e).sub(at(round, y - e)))
    .normalize();
  return { p: at(round, y), out };
}

/** How far round the point of a cloth is that lies `x` to the left at a height; in front. */
const roundAt = (cloth: Cloth, x: number, y: number) => Math.asin(THREE.MathUtils.clamp(x / girthAt(cloth, y).across, -1, 1));

/** The way over a shoulder, `x` to the left: up from a height in front, and down to one behind. */
function overShoulder(cloth: Cloth, x: number, front: number, back: number): Place[] {
  let top = 0.27;
  while (girthAt(cloth, top).across < Math.abs(x)) top -= 0.001;
  const n = 16;
  const up = (from: number) => Array.from({ length: n + 1 }, (_, i) => from + (top - from) * Math.sin((i * Math.PI) / (2 * n)));
  const side = Math.sign(x);
  return [
    ...up(front).map((y): Place => [roundAt(cloth, x, y), y]),
    ...up(back)
      .slice(0, -1)
      .reverse()
      .map((y): Place => [side * Math.PI - roundAt(cloth, x, y), y]),
  ];
}

/** A flat piece of cloth or webbing (`width`, shares of the body height) that lies on another cloth along a way, `thick` over it. */
function strip(T: Tailor, way: readonly Place[], width: number, mat: THREE.Material, thick = 0.002, cloth = T.trunk!): THREE.Mesh {
  const { H } = T;
  const middle = new THREE.CatmullRomCurve3(
    way.map((w) => onCloth(T, cloth, w).p),
    false,
    'centripetal',
  );
  /** the place of the cloth that is nearest to a point beside it at the same height */
  const placeOf = (q: THREE.Vector3): Place => {
    const y = q.y / H - PROPORTIONS.pelvis - PROPORTIONS.spine;
    const { across, deep } = girthAt(cloth, y);
    return [Math.atan2(q.x / across, q.z / deep), y];
  };
  const n = Math.max(2, Math.ceil(middle.getLength() / (0.01 * H)));
  const m = Math.max(2, Math.ceil(width / 0.012));
  const line = middle.getSpacedPoints(n).map((q) => onCloth(T, cloth, placeOf(q)));
  const [position, uv, index]: number[][] = [[], [], []];
  // one row more at each end and one column more at each side go down to the cloth
  for (let i = -1; i <= n + 1; i++)
    for (let j = -1; j <= m + 1; j++) {
      const k = Math.min(n, Math.max(0, i));
      const l = Math.min(m, Math.max(0, j));
      const along = line[Math.min(n, k + 1)].p.clone().sub(line[Math.max(0, k - 1)].p);
      const aside = along.cross(line[k].out).normalize();
      const { p, out } = onCloth(T, cloth, placeOf(line[k].p.clone().addScaledVector(aside, (l / m - 0.5) * width * H)));
      position.push(...p.addScaledVector(out, i === k && j === l ? thick * H : 0));
      uv.push(l / m, k / n);
      if (i < 0 || j < 0) continue;
      const [a, b] = [(i + 1) * (m + 3) + j + 1, i * (m + 3) + j + 1];
      index.push(b - 1, b, a - 1, a - 1, b, a);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index).computeVertexNormals();
  const mesh = T.wardrobe.wear(geometry, mat, cloth.rule);
  mesh.name = 'strip';
  return mesh;
}

/** A band around the trunk, on its cloth; `open` in front as an open jacket is (rad). */
function hoop(T: Tailor, y: number, tube: number, mat: THREE.Material, lift = 0, open = 0) {
  const { across, deep } = girthAt(T.trunk!, y);
  const r = across + lift;
  const arc = 2 * Math.PI - open;
  const geometry = (open ? roll(r * T.H, tube * T.H, arc) : new THREE.TorusGeometry(r * T.H, tube * T.H, 8, 48))
    .rotateZ(Math.PI / 2 + open / 2)
    .scale(1, (deep + lift) / r, 1)
    .rotateX(Math.PI / 2)
    .translate(0, (y + PROPORTIONS.pelvis + PROPORTIONS.spine) * T.H, 0);
  return T.wardrobe.wear(geometry, mat, T.trunk!.rule);
}

/** Fasten a thing that does not bend to a place on a cloth, `lift` over it, with its front (z) out. */
function pin(T: Tailor, part: THREE.Mesh, place: Place, lift: number, cloth = T.trunk!) {
  const { p, out } = onCloth(T, cloth, place);
  const right = new THREE.Vector3(0, 1, 0).cross(out).normalize();
  const to = new THREE.Matrix4().makeBasis(right, out.clone().cross(right), out).setPosition(p.clone().addScaledVector(out, lift * T.H));
  part.updateMatrixWorld(true);
  part.traverse((o) => {
    const { geometry, material, matrixWorld } = o as THREE.Mesh;
    T.wardrobe.wear(geometry.clone().applyMatrix4(matrixWorld).applyMatrix4(to), material, cloth.rule, p);
  });
}

/** A thick arc of cloth that is rounded off at both ends: an arc of a torus ends in two open holes. */
function roll(r: number, tube: number, arc: number): THREE.BufferGeometry {
  const [around, along] = [12, 48];
  const geometry = new THREE.TorusGeometry(r, tube, around, along, arc);
  const { position } = geometry.attributes;
  const p = new THREE.Vector3();
  const middle = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    const a = ((i % (along + 1)) * arc) / along;
    const left = Math.min(1, (Math.min(a, arc - a) * r) / tube); // of the end's half ball
    middle.set(r * Math.cos(a), r * Math.sin(a), 0);
    p.fromBufferAttribute(position, i).sub(middle);
    position.setXYZ(i, ...p.multiplyScalar(Math.sqrt(left * (2 - left))).add(middle).toArray()); // prettier-ignore
  }
  geometry.computeVertexNormals();
  return geometry;
}

function box(parent: THREE.Object3D, size: [number, number, number], pos: [number, number, number], mat: THREE.Material, rot: [number, number, number] = [0, 0, 0]) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  m.position.set(...pos);
  m.rotation.set(...rot);
  parent.add(m);
  return m;
}

function badgeTexture(text: string, sub: string) {
  return labelTexture(128, 160, (c, w, h) => {
    c.fillStyle = '#e8e4d8';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#7a1f18';
    c.fillRect(0, 0, w, 34);
    c.fillStyle = '#e8e4d8';
    c.font = 'bold 18px "JetBrains Mono", monospace';
    c.fillText(text.slice(0, 10), 8, 24);
    c.fillStyle = '#555';
    c.fillRect(20, 46, 88, 70);
    c.fillStyle = '#222';
    c.font = '15px "JetBrains Mono", monospace';
    c.fillText(sub.slice(0, 11), 10, 146);
  });
}

/** Sleeves, trouser legs and torso garment for the outfit base. */
export function dress(T: Tailor) {
  const { def, H, g, J } = T;
  const o = def.outfit;
  const fit = FIT[o.base];
  const kind = o.base === 'biosuit' ? 'coated' : 'fabric';
  const main = T.mat(`main`, o.primary, kind);
  const panel = T.mat(`panel`, o.secondary, kind);
  const accent = T.mat(`accent`, o.accent, o.base === 'tech-uniform' ? 'plastic' : kind === 'coated' ? 'plastic' : 'fabric');
  const seam = T.mat(`seam`, darker(o.primary), 'fabric');
  const legs = T.mat(`legs`, o.trousers, o.base === 'biosuit' ? 'coated' : 'fabric');
  const under = o.under ? T.mat('under', o.under, 'fabric') : main;

  // ---------------- trunk. Heights are over the pelvis joint; the profiles of the body are over the waist joint
  const { wardrobe } = T;
  const cloth = (rings: readonly Row[], mat: THREE.Material, rule: Rule, open?: (y: number) => number): Cloth => {
    if (open) mat.side = THREE.DoubleSide;
    const line = outline(rings);
    const geometry = mantle(line, open).scale(H, H, H);
    wardrobe.wear(geometry.translate(0, PROPORTIONS.pelvis * H, 0), mat, rule).name = 'cloth';
    return { line, rule };
  };
  const seat = rows(hipsProfile(def.build, def.frame, fit.leg), 0.74);
  const trunk = (loose: number, depth: number) => rows(torsoProfile(def.build, def.frame, loose), depth).map(([y, x, z]): Row => [y + PROPORTIONS.spine, x, z]);
  const from = (y: number, list: readonly Row[]) => list.filter((r) => r[0] > y);
  /** a ring that has room for the thighs beside the hips */
  const hem = (y: number, x: number, z: number): Row => [y, Math.max(x * g, hipShare(def.frame, def.build) + (PROFILES.thigh[1][1] * fit.leg + 0.004) * g), z * g];
  if (fit.open > 0) {
    // trousers, a shirt or a knit in their waist, and the open coat or jacket over both
    cloth(seat, legs, TRUNK);
    T.shirt = cloth(from(-0.03, trunk(1, 0.7)), under, TRUNK);
    const coat = T.mat('coat-open', o.primary, 'fabric');
    const over = trunk(1.1, 0.74).filter(([y]) => y > 0.05 && y < 0.28);
    if (o.base === 'lab-coat') {
      // to the knee, wider towards the hem
      const skirt = [hem(-0.29, 0.135, 0.113), hem(-0.18, 0.125, 0.105), hem(-0.06, 0.117, 0.098), hem(0, 0.113, 0.093)];
      T.trunk = cloth([...skirt, ...over], coat, HANGING, (y) => fit.open + 0.15 * THREE.MathUtils.clamp(-y / 0.1, 0, 1));
    } else T.trunk = cloth([hem(-0.045, 0.105, 0.0777), hem(0.01, 0.1015, 0.0755), ...over], coat, HANGING, () => fit.open);
    for (const s of [-1, 1]) {
      const edge = fit.open / 2;
      strip(
        T,
        [
          [s * (edge + 0.12), 0.12],
          [s * (edge + 0.2), 0.19],
          [s * (edge + 0.3), 0.242],
        ],
        0.034,
        coat,
        0.0035,
      ); // lapels
    }
    if (o.base === 'lab-coat') {
      for (const s of [-1, 1])
        strip(
          T,
          [
            [s * 0.75, -0.167],
            [s * 0.75, -0.113],
          ],
          0.06,
          seam,
          0.003,
        );
      strip(
        T,
        [
          [0.65, 0.165],
          [0.65, 0.205],
        ],
        0.045,
        seam,
        0.003,
      ); // breast pocket
      pin(T, new THREE.Mesh(new THREE.CylinderGeometry(0.003 * H, 0.003 * H, 0.05 * H, 6), T.mat('pen', '#1f2a44', 'plastic')), [0.55, 0.198], 0.004);
    } else {
      hoop(T, -0.06, 0.008, panel, 0, fit.open); // jacket hem band
      strip(
        T,
        [
          [1.2, 0.236],
          [2.2, 0.24],
          [Math.PI, 0.24],
          [4.08, 0.24],
          [5.08, 0.236],
        ],
        0.03,
        panel,
        0.004,
      ); // collar
    }
  } else {
    const upper = from(0.05, trunk(fit.torso, 0.7));
    if (o.base === 'expedition-parka') {
      // the jacket is one cloth from its hem to the neck, over the trousers
      cloth(seat, legs, TRUNK);
      const skirt = [hem(-0.105, 0.118, 0.09), hem(-0.108, 0.1215, 0.0925), hem(-0.1075, 0.124, 0.094), hem(-0.065, 0.121, 0.092), hem(-0.0225, 0.1185, 0.09), hem(0.02, 0.108, 0.08)];
      main.side = THREE.DoubleSide;
      T.trunk = cloth([...skirt, ...upper], main, HANGING);
    } else T.trunk = cloth([...seat.filter(([y]) => y < 0.02), ...upper], main, TRUNK); // one piece from the crotch to the neck
    // closed garments: the zip from the belt, or from the hem of a jacket, to the neck, and the yoke
    strip(
      T,
      [
        [0, o.base === 'expedition-parka' ? -0.12 : 0.012],
        [0, 0.26],
      ],
      0.008,
      T.mat('zip', '#1d1d1d', 'metal'),
      0.0015,
    );
    strip(
      T,
      [-1.4, -0.7, 0, 0.7, 1.4].map((a): Place => [a, 0.212]),
      0.009,
      seam,
      0.002,
    );
  }

  if (o.base === 'expedition-parka') {
    hoop(T, 0.17, 0.0035, accent, 0.002); // reflective band
    for (const y of [0.06, 0.11]) hoop(T, y, 0.0016, seam); // quilting seams
    for (const s of [-1, 1]) {
      strip(
        T,
        [
          [s * 0.65, -0.03],
          [s * 0.65, 0.04],
        ],
        0.075,
        main,
        0.005,
      ).name = 'pocket';
      strip(
        T,
        [
          [s * 0.65, 0.032],
          [s * 0.65, 0.048],
        ],
        0.077,
        seam,
        0.007,
      ).name = 'pocket';
    }
    if (o.headgear !== 'hood-up') {
      const hood = new THREE.Mesh(roll(0.056 * H, 0.03 * H, Math.PI * 1.35), main);
      hood.name = 'hood';
      hood.rotation.set(Math.PI / 2, 0, Math.PI / 2 + Math.PI * 0.175 + Math.PI);
      hood.scale.set(1.0, 1.15, 0.8);
      hood.position.set(0, 0.125 * H, -0.024 * H);
      J.chest.add(hood);
    }
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.038 * H, 0.05 * H, 0.045 * H, 20, 1, true), main);
    collar.position.set(0, 0.135 * H, 0.004 * H);
    J.chest.add(collar);
  } else if (o.base === 'biosuit') {
    // reinforcement panels and seams
    for (const s of [-1, 1])
      strip(
        T,
        [
          [s * 0.36, 0.1325],
          [s * 0.36, 0.2],
        ],
        0.055 * g,
        panel,
        0.0025,
      );
    hoop(T, 0, 0.006, panel); // waist seal
    for (const s of [-1, 1])
      strip(
        T,
        [
          [s * 1.57, 0.012],
          [s * 1.57, 0.205],
        ],
        0.04,
        panel,
        0.0025,
      ); // side seams
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * H, 0.06 * H, 0.03 * H, 24), panel);
    collar.position.set(0, 0.137 * H, 0);
    J.chest.add(collar);
  } else if (o.base === 'tech-uniform') {
    hoop(T, 0.175, 0.0045, accent); // reflective chest strip
    hoop(T, 0, 0.009, T.mat('belt', '#1d1e1f', 'leather')); // belt
    pin(T, new THREE.Mesh(new THREE.BoxGeometry(0.03 * H, 0.022 * H, 0.008 * H), T.mat('buckle', '#8d9093', 'metal')), [0, 0], 0.008);
    for (const s of [-1, 1]) {
      strip(
        T,
        [
          [s * 0.52, 0.185],
          [s * 0.52, 0.235],
        ],
        0.05,
        panel,
        0.004,
      ).name = 'pocket';
      strip(
        T,
        [
          [s * 0.52, 0.228],
          [s * 0.52, 0.242],
        ],
        0.052,
        seam,
        0.006,
      ).name = 'pocket';
    }
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.036 * H, 0.046 * H, 0.03 * H, 20, 1, true), main);
    collar.position.set(0, 0.135 * H, 0.004 * H);
    J.chest.add(collar);
    if (o.insignia) {
      const tex = labelTexture(128, 48, (c, w, h) => {
        c.fillStyle = o.secondary;
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#d9d2c3';
        c.font = 'bold 22px "JetBrains Mono", monospace';
        c.fillText(o.insignia!.slice(0, 8), 8, 32);
      });
      // around the outside of the sleeve
      const r = 0.0385 * g * fit.arm;
      const patch = new THREE.Mesh(new THREE.CylinderGeometry(r * H, r * H, 0.019 * H, 12, 1, true, Math.PI / 2 - 0.025 / r, 0.05 / r), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }));
      patch.name = 'patch';
      patch.scale.z = 0.92; // as the sleeve
      patch.position.y = -0.04 * H;
      J.shoulderL.add(patch);
    }
  }

  // ---------------- sleeves
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const sh = J[`shoulder${side}`];
    const el = J[`elbow${side}`];
    const delt = new THREE.Mesh(new THREE.SphereGeometry(0.035 * H * g * Math.min(1.15, fit.arm), 16, 12), main);
    delt.scale.set(0.9, 1, 1);
    delt.position.y = -0.012 * H;
    sh.add(delt);
    const ua = limb(PROFILES.upperArm, T.upper, H * g * fit.arm, main, 0.92);
    sh.add(ua);
    const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.028 * H * g * fit.arm, 14, 10), main);
    el.add(elbowCap);
    const fa = limb(PROFILES.forearm, T.fore * 0.94, H * g * fit.arm, main, 0.92);
    el.add(fa);
    // folds bunching at the inside of the elbow, raglan seam at the shoulder, cuff
    for (const k of [0.06, 0.13]) ring(T, el, 0.0315 * H * g * fit.arm, 0.0035 * H, -k * T.fore, main, 0.92);
    ring(T, sh, 0.037 * H * g * fit.arm, 0.0028 * H, -0.02 * H, seam, 0.9);
    const cuffMat = o.base === 'biosuit' ? accent : o.base === 'expedition-parka' ? T.mat('cuff', '#1e1f20', 'fabric') : seam;
    ring(T, el, 0.021 * H * g * fit.arm, (o.base === 'biosuit' ? 0.008 : 0.0045) * H, -T.fore * 0.9, cuffMat, 0.9);
    if (o.base === 'biosuit') for (const k of [0.0, 0.03, 0.06]) ring(T, el, 0.031 * H * g * fit.arm, 0.004 * H, (0.02 - k) * H, panel, 0.9); // ribbed elbow
    if (o.base === 'tech-uniform') ring(T, sh, 0.035 * H * g * fit.arm, 0.004 * H, -T.upper * 0.55, accent, 0.9);
    if (o.base === 'expedition-parka') for (const k of [0.35, 0.65]) ring(T, sh, 0.034 * H * g * fit.arm, 0.0025 * H, -k * T.upper, seam, 0.9);
    void sx;
  }

  // ---------------- legs
  for (const side of ['L', 'R'] as const) {
    const hip = J[`hip${side}`];
    const kn = J[`knee${side}`];
    const th = limb(PROFILES.thigh, T.thigh + 0.015 * H, H * g * fit.leg, legs, 0.95);
    hip.add(th);
    const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(KNEE.cap * H * g * fit.leg, 14, 10), legs);
    kn.add(kneeCap);
    const sh = limb(PROFILES.shin, T.shin * 0.86, H * g * fit.leg, legs, 0.95);
    kn.add(sh);
    const { folds, ribs } = KNEE; // folds behind the knee; the ribs of a biosuit
    for (const k of folds.along) ring(T, kn, folds.radius * H * g * fit.leg, folds.tube * H, -k * T.shin + folds.lift * H, legs, folds.depth);
    if (o.base === 'biosuit') for (const k of ribs.below) ring(T, kn, ribs.radius * H * g * fit.leg, ribs.tube * H, (ribs.top - k) * H, panel, ribs.depth);
    if (o.base === 'tech-uniform') ring(T, kn, 0.036 * H * g * fit.leg, 0.0045 * H, -T.shin * 0.55, accent, 0.9);
    if (o.base === 'expedition-parka' || o.base === 'tech-uniform') {
      const sx = side === 'L' ? 1 : -1;
      box(hip, [0.012 * H, 0.07 * H, 0.06 * H], [sx * 0.058 * H * g * fit.leg, -T.thigh * 0.55, 0], T.mat('cargo', darker(o.trousers, 0.8), 'fabric')); // cargo pocket
    }
    if (o.base === 'civilian') ring(T, kn, 0.028 * H, 0.006 * H, -T.shin * 0.84, T.mat('hem', darker(o.trousers, 0.8), 'fabric'), 0.9); // jeans hem
  }
}

/** Boots/shoes. Heel + midfoot on the ankle, toe box on the toe joint (so the foot rolls at push-off), shaft on the shin. */
export function shoe(T: Tailor, side: 'L' | 'R', ankleH: number) {
  const { H, def, J } = T;
  const o = def.outfit;
  const tall = o.base === 'biosuit' || o.base === 'expedition-parka' || o.base === 'tech-uniform';
  const leather = T.mat('boot', o.boots, o.base === 'biosuit' ? 'rubber' : 'leather');
  const sole = T.mat('sole', '#0e0e0e', 'rubber');
  const an = J[`ankle${side}`];
  const toe = J[`toe${side}`];
  // dimensions: character/body-geometry.ts BOOT (the locomotion planner's foot geometry reads the same numbers)
  const B = BOOT;
  const w = bootWidth(H, o.base);
  const heel = new THREE.Mesh(new THREE.CapsuleGeometry(w * B.heel.radius, B.heel.length * H, 6, 12), leather);
  heel.rotation.x = Math.PI / 2;
  heel.scale.set(1, 1, B.heel.squash);
  heel.position.set(0, ankleH * B.heel.yOfAnkle, B.heel.z * H);
  an.add(heel);
  box(an, [w * B.sole.wScale, B.sole.h * H, B.sole.d * H], [0, -ankleH + B.sole.y * H, B.sole.z * H], sole);
  // the shaft goes with the shin, and a ball on the ankle joint closes it below at every angle of the foot
  const kn = J[`knee${side}`];
  const shaftH = tall ? B.shaft.tall * H : B.shaft.short * H;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(B.shaft.rTop * H, B.shaft.rBottom * H, shaftH, 24), leather);
  shaft.position.y = -T.shin + shaftH / 2;
  kn.add(shaft);
  an.add(new THREE.Mesh(new THREE.SphereGeometry(B.shaft.rBottom * H, 24, 16), leather));
  const tb = new THREE.Mesh(new THREE.SphereGeometry(w * B.toeCap.radius, 14, 10), leather);
  tb.scale.set(...B.toeCap.scale);
  tb.position.set(0, B.toeCap.y * H, B.toeCap.z * H);
  toe.add(tb);
  box(toe, [w * B.toeSole.wScale, B.toeSole.h * H, B.toeSole.d * H], [0, B.toeSole.y * H, B.toeSole.z * H], sole);
  if (o.base === 'biosuit') ring(T, kn, 0.032 * H, 0.008 * H, -T.shin + 0.08 * H, T.mat('accent', o.accent, 'plastic'), 0.9); // taped overboot
  if (tall && o.base !== 'biosuit') ring(T, kn, 0.032 * H, 0.0035 * H, -T.shin + shaftH, T.mat('bootcuff', darker(o.boots, 1.6), 'leather'), 0.95);
}

/** Headgear. Returns true when the face and hair must not be built (fully covered). */
export function headgear(T: Tailor, head: THREE.Group): { coversHair: boolean; coversFace: boolean } {
  const { def, headR: R } = T;
  const o = def.outfit;
  const panel = T.mat('panel', o.secondary, 'coated');
  switch (o.headgear) {
    case 'helmet-visor': {
      const shellM = T.mat('helmet', o.primary, 'plastic');
      const helmet = new THREE.Mesh(new THREE.SphereGeometry(R * 1.62, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.82), shellM);
      helmet.position.set(0, R * 1.08, -R * 0.02);
      helmet.scale.set(1, 1.02, 1.05);
      head.add(helmet);
      const visorMat = T.mat('visor', o.visor === 'clear' ? '#c8d4d8' : o.visor === 'mirrored' ? '#9aa3a8' : '#1a2228', o.visor === 'clear' ? 'glass' : 'visor');
      const visor = new THREE.Mesh(new THREE.SphereGeometry(R * 1.66, 32, 20, Math.PI / 2 - 0.95, 1.9, Math.PI * 0.3, Math.PI * 0.42), visorMat);
      visor.position.copy(helmet.position);
      visor.scale.copy(helmet.scale);
      head.add(visor);
      // visor frame: a band across the brow line of the helmet
      const th = Math.PI * 0.3;
      const frame = new THREE.Mesh(new THREE.TorusGeometry(R * 1.67 * Math.sin(th), R * 0.07, 6, 32, 2.1), panel);
      frame.rotation.set(Math.PI / 2, 0, Math.PI / 2 - 1.05);
      frame.position.set(0, R * 1.08 + R * 1.67 * Math.cos(th) * 1.02, -R * 0.02);
      frame.scale.set(1, 1.05, 1);
      head.add(frame);
      const neckRing = new THREE.Mesh(new THREE.TorusGeometry(R * 1.12, R * 0.16, 10, 32), panel);
      neckRing.rotation.x = Math.PI / 2;
      neckRing.position.y = -R * 0.3;
      head.add(neckRing);
      // side valves
      for (const s of [-1, 1]) {
        const v = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.22, R * 0.22, R * 0.14, 14), panel);
        v.rotation.z = Math.PI / 2;
        v.position.set(s * R * 1.58, R * 0.95, -R * 0.05);
        head.add(v);
      }
      return { coversHair: true, coversFace: o.visor !== 'clear' };
    }
    case 'hard-hat': {
      const hat = T.mat('hat', '#cfc8b4', 'plastic');
      const dome = new THREE.Mesh(new THREE.SphereGeometry(R * 1.2, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.5), hat);
      dome.scale.set(0.95, 0.9, 1.05);
      dome.position.set(0, R * 1.42, -R * 0.06);
      head.add(dome);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.32, R * 1.34, R * 0.06, 28), hat);
      brim.scale.set(0.95, 1, 1.12);
      brim.position.set(0, R * 1.42, R * 0.05);
      head.add(brim);
      box(head, [R * 0.22, R * 0.14, R * 2.1], [0, R * 2.48, -R * 0.06], hat);
      return { coversHair: true, coversFace: false };
    }
    case 'hood-up': {
      const hood = new THREE.Mesh(new THREE.SphereGeometry(R * 1.45, 24, 16, Math.PI / 2 + 0.75, Math.PI * 2 - 1.5, 0, Math.PI * 0.75), T.mat('main', o.primary, 'fabric'));
      hood.position.set(0, R * 1.12, -R * 0.12);
      (hood.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      head.add(hood);
      return { coversHair: true, coversFace: false };
    }
    case 'beanie': {
      const b = new THREE.Mesh(new THREE.SphereGeometry(R * 1.08, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), T.mat('beanie', o.secondary, 'fabric'));
      b.scale.set(0.92, 1.05, 1.05);
      b.position.set(0, R * 1.32, -R * 0.07);
      head.add(b);
      ring(T, head, R * 0.98, R * 0.1, R * 1.35, T.mat('beanie', o.secondary, 'fabric'), 1.1);
      return { coversHair: true, coversFace: false };
    }
    case 'headset': {
      const dark = T.mat('headset', '#1e1f21', 'plastic');
      const band = new THREE.Mesh(new THREE.TorusGeometry(R * 1.02, R * 0.06, 6, 24, Math.PI), dark);
      band.position.set(0, R * 1.2, -R * 0.05);
      head.add(band);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.32, R * 0.32, R * 0.18, 16), dark);
      cup.rotation.z = Math.PI / 2;
      cup.position.set(-R * 0.95, R * 1.08, -R * 0.05);
      head.add(cup);
      const boom = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.025, R * 0.025, R * 1.1, 6), dark);
      boom.rotation.set(Math.PI / 2 - 0.3, 0, 0);
      boom.position.set(-R * 0.82, R * 0.75, R * 0.45);
      boom.rotation.y = 0.45;
      head.add(boom);
      const mic = new THREE.Mesh(new THREE.SphereGeometry(R * 0.07, 8, 6), dark);
      mic.position.set(-R * 0.45, R * 0.55, R * 0.92);
      head.add(mic);
      return { coversHair: false, coversFace: false };
    }
    case 'respirator': {
      const dark = T.mat('resp', '#24272a', 'rubber');
      const mask = new THREE.Mesh(new THREE.SphereGeometry(R * 0.78, 20, 12, Math.PI / 2 - 0.95, 1.9, Math.PI * 0.35, Math.PI * 0.4), dark);
      mask.position.set(0, R * 0.95, R * 0.25);
      head.add(mask);
      for (const s of [-1, 1]) {
        const can = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.24, R * 0.24, R * 0.2, 16), T.mat('canister', '#6e6a5e', 'plastic'));
        can.rotation.set(Math.PI / 2, 0, s * 0.7);
        can.position.set(s * R * 0.5, R * 0.62, R * 0.82);
        head.add(can);
      }
      return { coversHair: false, coversFace: false };
    }
    default:
      return { coversHair: false, coversFace: false };
  }
}

/** Gear items (straps, packs, badges, lights…). Returns an optional headlamp group. */
export function gear(T: Tailor, head: THREE.Group) {
  const { H, g, def, J, headR: R } = T;
  const o = def.outfit;
  const strapMat = T.mat('strap', '#1c1d1e', 'fabric');
  const metal = T.mat('buckle', '#8d9093', 'metal');
  const torsoR = 0.1 * H * g * (o.base === 'expedition-parka' ? 1.17 : 1.1);
  for (const item of o.gear) {
    switch (item) {
      case 'goggles': {
        const strap = new THREE.Mesh(new THREE.TorusGeometry(R * 0.98, R * 0.06, 6, 30), strapMat);
        strap.rotation.x = Math.PI / 2 - 0.35;
        strap.scale.set(0.93, 1.03, 1);
        strap.position.y = R * 1.55;
        head.add(strap);
        for (const s of [-1, 1]) {
          const lens = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.2, R * 0.22, R * 0.12, 16), T.mat('goggleLens', '#6b6250', 'visor'));
          lens.rotation.x = Math.PI / 2 - 0.95;
          lens.position.set(s * R * 0.29, R * 1.92, R * 0.58);
          head.add(lens);
        }
        break;
      }
      case 'glasses': {
        const rim = T.mat('glasses', '#2a2622', 'metal');
        for (const s of [-1, 1]) {
          const r = new THREE.Mesh(new THREE.TorusGeometry(R * 0.17, R * 0.018, 6, 20), rim);
          r.position.set(s * R * 0.31, R * 1.12, R * 0.93);
          r.scale.y = 0.75;
          head.add(r);
          const temple = new THREE.Mesh(new THREE.BoxGeometry(R * 0.02, R * 0.02, R * 0.95), rim);
          temple.position.set(s * R * 0.5, R * 1.15, R * 0.48);
          head.add(temple);
        }
        box(head, [R * 0.18, R * 0.02, R * 0.02], [0, R * 1.15, R * 0.95], rim);
        break;
      }
      case 'headlamp': {
        const strap = new THREE.Mesh(new THREE.TorusGeometry(R * 0.98, R * 0.05, 6, 30), strapMat);
        strap.rotation.x = Math.PI / 2;
        strap.scale.set(0.93, 1.03, 1);
        strap.position.y = R * 1.4;
        head.add(strap);
        box(head, [R * 0.4, R * 0.28, R * 0.2], [0, R * 1.42, R * 0.96], T.mat('lampBody', '#2b2b2b', 'plastic'));
        break;
      }
      case 'scarf': {
        const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.045 * H, 0.017 * H, 8, 20), T.mat('scarf', '#6d2a20', 'fabric'));
        scarf.rotation.x = Math.PI / 2;
        scarf.position.set(0, 0.135 * H, 0.005 * H);
        J.chest.add(scarf);
        strip(
          T,
          [
            [0.38, 0.15],
            [0.42, 0.2],
            [0.52, 0.25],
          ],
          0.035,
          T.mat('scarf', '#6d2a20', 'fabric'),
          0.006,
        ).name = 'tail';
        break;
      }
      case 'badge': {
        const badge = new THREE.Mesh(
          new THREE.PlaneGeometry(0.035 * H, 0.044 * H),
          new THREE.MeshStandardMaterial({ map: badgeTexture(o.insignia ?? 'ARCHIVE', def.name.split(' ').pop() ?? ''), roughness: 0.4 }),
        );
        pin(T, badge, [0.52, 0.17], 0.0045);
        break;
      }
      case 'lanyard': {
        const on = T.shirt ?? T.trunk!;
        for (const s of [-1, 1]) {
          const cord = [0.15, 0.18, 0.21, 0.235, 0.252].map((y, k): Place => [s * roundAt(on, 0.007 + 0.007 * k, y), y]);
          strip(T, cord, 0.005, T.mat('lanyard', '#7a1f18', 'fabric'), 0.001, on);
        }
        const card = new THREE.Mesh(
          new THREE.PlaneGeometry(0.035 * H, 0.05 * H),
          new THREE.MeshStandardMaterial({ map: badgeTexture(o.insignia ?? 'ARCHIVE', def.name.split(' ').pop() ?? ''), roughness: 0.35 }),
        );
        pin(T, card, [0, 0.125], 0.003, on);
        break;
      }
      case 'harness': {
        const x = 0.05 * g;
        for (const s of [-1, 1]) {
          strip(T, overShoulder(T.trunk!, s * x, 0.055, 0.06), 0.018, strapMat, 0.0022);
          pin(T, new THREE.Mesh(new THREE.TorusGeometry(0.012 * H, 0.003 * H, 6, 12), metal), [s * roundAt(T.trunk!, x, 0.215), 0.215], 0.003);
        }
        const chest = roundAt(T.trunk!, 0.065 * g, 0.18);
        strip(
          T,
          [-1, -0.5, 0, 0.5, 1].map((k): Place => [k * chest, 0.18]),
          0.016,
          strapMat,
          0.0022,
        );
        pin(T, new THREE.Mesh(new THREE.BoxGeometry(0.026 * H, 0.02 * H, 0.006 * H), metal), [0, 0.18], 0.004);
        hoop(T, 0.022, 0.007, strapMat);
        break;
      }
      case 'backpack':
      case 'oxygen-pack': {
        const packMat = T.mat('pack', item === 'oxygen-pack' ? o.secondary : '#2e3132', 'plastic');
        const pack = box(J.chest, [0.13 * H * g, 0.17 * H, 0.05 * H], [0, 0.08 * H, -torsoR * 0.72 - 0.024 * H], packMat);
        pack.name = 'pack';
        if (item === 'oxygen-pack') {
          for (const s of [-1, 1]) {
            const tank = new THREE.Mesh(new THREE.CapsuleGeometry(0.022 * H, 0.15 * H, 6, 16), T.mat('tank', '#8f9496', 'metal'));
            tank.position.set(s * 0.033 * H, 0.09 * H, -torsoR * 0.72 - 0.065 * H);
            J.chest.add(tank);
          }
          // hose from the pack over the shoulder to the helmet valve
          const curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(0.05 * H, 0.165 * H, -torsoR * 0.72 - 0.03 * H),
            new THREE.Vector3(0.085 * H, 0.2 * H, -torsoR * 0.5),
            new THREE.Vector3(0.095 * H, 0.215 * H, -0.01 * H),
          ]);
          const hose = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.008 * H, 8), T.mat('hose', '#2a2d2f', 'rubber'));
          J.chest.add(hose);
          // status light on the pack (dim amber)
          const led = new THREE.Mesh(new THREE.SphereGeometry(0.005 * H, 8, 6), T.ctx.materials.emissive('packLed', '#ffb35c', 2.5));
          led.position.set(0.06 * H, 0.15 * H, -torsoR * 0.72 + 0.002 * H);
          J.chest.add(led);
        } else {
          for (const s of [-1, 1]) strip(T, overShoulder(T.trunk!, s * 0.05, 0.09, 0.2), 0.02, strapMat, 0.0022);
        }
        break;
      }
      case 'tool-belt': {
        hoop(T, -0.02, 0.01, T.mat('toolbelt', '#3a2f25', 'leather'), 0.004);
        const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.035 * H, 0.05 * H, 0.025 * H), T.mat('pouch', '#3a2f25', 'leather'));
        for (const round of [1.25, -1.25, -2.3]) pin(T, pouch, [round, -0.045], 0.0125);
        pin(T, new THREE.Mesh(new THREE.CylinderGeometry(0.006 * H, 0.006 * H, 0.09 * H, 8), metal), [1.75, -0.07], 0.012);
        break;
      }
      case 'radio': {
        const radio = T.mat('radio', '#1b1c1d', 'plastic');
        const r = new THREE.Mesh(new THREE.BoxGeometry(0.03 * H, 0.05 * H, 0.016 * H), radio);
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.0025 * H, 0.0025 * H, 0.06 * H, 6), radio);
        ant.position.set(0.008 * H, 0.05 * H, 0);
        r.add(ant);
        pin(T, r, [-0.75, 0.185], 0.008);
        break;
      }
      case 'knee-pads': {
        for (const side of ['L', 'R'] as const) {
          const pad = new THREE.Mesh(new THREE.SphereGeometry(KNEE.pad.radius * H, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), T.mat('kneepad', '#222426', 'plastic'));
          pad.rotation.x = Math.PI / 2;
          pad.scale.set(...KNEE.pad.scale);
          pad.position.set(0, KNEE.pad.y * H, KNEE.pad.z * H);
          J[`knee${side}`].add(pad);
        }
        break;
      }
    }
  }
}
