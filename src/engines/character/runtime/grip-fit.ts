/**
 * Fitted tablet grips in the Three.js runtime (docs/TABLET_GRIP.md, Part 3). Used only when the spec names a `grip`;
 * without it the legacy placement and hand preset are drawn unchanged (ARCHIVE 001–003).
 *
 * The fit is solved once, when the character is built, against the hand that is actually drawn: the procedural
 * capsule hand, or the cinematic identity model's skinned hand (its vertices, as Three.js skins them). The board is
 * rigid to the hand, so a fit in the hand's frame holds for every frame in which the grip pose is shown.
 *
 *   read   the board is lowered along its normal onto the palm; each finger is then swept from extended
 *          upwards at its base joint and stops where its surface first touches the back face; the thumb moves
 *          the least it must to clear the board by 5 mm (the contract keeps it free)
 *   carry  the board's back face is brought against the fingers; each finger flexes at its base until it touches;
 *          the thumb (three joints, five angles) is searched until its distal pad rests on the front face inside
 *          the board, without entering it
 *
 * The same surface points measure the grip every frame (`gripProbe`, src/cli/grip.ts).
 */
import * as THREE from 'three';
import type { HandPose, HandRig } from './hand.js';
import { boneKey, fingerBone, thumbBone } from './skinned.js';
import { boxSdf, gripContacts, type Digit, type GripContacts, type GripSample, type Vec3 } from '../grip-measure.js';

/** Explicit finger and thumb rotations of a fitted hand (procedural joints; the identity model follows them). */
export interface HandFit {
  fingers: Array<{ base: Vec3; mid: number; tip: number }>;
  thumb: Vec3[];
}

export function captureFit(h: HandRig): HandFit {
  return {
    fingers: h.fingers.map((f) => ({ base: [f.base.rotation.x, f.base.rotation.y, f.base.rotation.z], mid: f.joints[1].rotation.x, tip: f.joints[2].rotation.x })),
    thumb: h.thumb.map((t) => [t.rotation.x, t.rotation.y, t.rotation.z]),
  };
}

export function applyFit(h: HandRig, fit: HandFit) {
  h.fingers.forEach((f, i) => {
    const s = fit.fingers[i];
    f.base.rotation.set(s.base[0], s.base[1], s.base[2], 'XYZ');
    f.joints[1].rotation.x = s.mid;
    f.joints[2].rotation.x = s.tip;
  });
  h.thumb.forEach((t, i) => t.rotation.set(fit.thumb[i][0], fit.thumb[i][1], fit.thumb[i][2], 'YXZ'));
}

type Key = Digit | 'thumbTip';
const FINGERS: Digit[] = ['index', 'middle', 'ring', 'little'];

/** Surface points of the drawn hand, in a board's local frame. */
export interface HandSurface {
  points(board: THREE.Mesh): Partial<Record<Key, Vec3[]>>;
}

const _v = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/** The procedural hand: vertices of its capsules and palm (every `stride`-th). */
export function proceduralSurface(h: HandRig, stride = 2): HandSurface {
  const sets: Array<{ key: Key; mesh: THREE.Mesh }> = [];
  const meshesOf = (o: THREE.Object3D, key: Key, deep: boolean) => {
    if (deep) o.traverse((m) => (m as THREE.Mesh).isMesh && sets.push({ key, mesh: m as THREE.Mesh }));
    else for (const m of o.children) if ((m as THREE.Mesh).isMesh) sets.push({ key, mesh: m as THREE.Mesh });
  };
  meshesOf(h.root, 'palm', false);
  h.fingers.forEach((f, i) => meshesOf(f.base, FINGERS[i], true));
  meshesOf(h.thumb[0], 'thumb', true);
  meshesOf(h.thumb[2], 'thumbTip', false);
  return {
    points(board) {
      board.updateWorldMatrix(true, false);
      _inv.copy(board.matrixWorld).invert();
      const out: Partial<Record<Key, Vec3[]>> = {};
      for (const { key, mesh } of sets) {
        mesh.updateWorldMatrix(true, false);
        const pos = mesh.geometry.getAttribute('position');
        const list = (out[key] ??= []);
        for (let i = 0; i < pos.count; i += stride) {
          _v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(_inv);
          list.push([_v.x, _v.y, _v.z]);
        }
      }
      return out;
    },
  };
}

/**
 * The identity model's hand: skinned vertices whose strongest bone is a finger, thumb or metacarpal bone of `side`
 * (MakeHuman: finger1 = thumb, finger2–5 = index–little, metacarpal1–4 = palm).
 */
export function skinnedSurface(model: THREE.Object3D, side: 'L' | 'R'): HandSurface {
  const keyOf = new Map<string, Key>();
  for (let j = 0; j < 3; j++) {
    FINGERS.forEach((d, i) => keyOf.set(boneKey(fingerBone(side, i, j)), d));
    keyOf.set(boneKey(thumbBone(side, j)), 'thumb');
  }
  for (let k = 1; k <= 4; k++) keyOf.set(boneKey(`metacarpal${k}.${side}`), 'palm');
  const tipBone = boneKey(thumbBone(side, 2));
  const sets: Array<{ mesh: THREE.SkinnedMesh; idx: number[]; key: Key[] }> = [];
  model.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh || !m.visible) return;
    const si = m.geometry.getAttribute('skinIndex');
    const sw = m.geometry.getAttribute('skinWeight');
    if (!si || !sw) return;
    const idx: number[] = [];
    const key: Key[] = [];
    for (let i = 0; i < si.count; i++) {
      let best = 0;
      let bone = -1;
      for (let c = 0; c < 4; c++) {
        const w = sw.getComponent(i, c);
        if (w > best) {
          best = w;
          bone = si.getComponent(i, c);
        }
      }
      const name = bone >= 0 ? m.skeleton.bones[bone]?.name : undefined;
      const k = name ? keyOf.get(name) : undefined;
      if (!k) continue;
      idx.push(i);
      key.push(k);
      if (name === tipBone) {
        idx.push(i);
        key.push('thumbTip');
      }
    }
    if (idx.length) sets.push({ mesh: m, idx, key });
  });
  if (!sets.length) throw new Error(`identity model has no skinned vertices on the ${side} hand`);
  return {
    points(board) {
      board.updateWorldMatrix(true, false);
      _inv.copy(board.matrixWorld).invert();
      const out: Partial<Record<Key, Vec3[]>> = {};
      for (const { mesh, idx, key } of sets) {
        mesh.updateWorldMatrix(true, false);
        idx.forEach((i, n) => {
          mesh.getVertexPosition(i, _v);
          _v.applyMatrix4(mesh.matrixWorld).applyMatrix4(_inv);
          (out[key[n]] ??= []).push([_v.x, _v.y, _v.z]);
        });
      }
      return out;
    },
  };
}

/** Half extents of a board mesh (BoxGeometry, centred). */
export function boardHalf(board: THREE.Mesh): Vec3 {
  const p = (board.geometry as THREE.BoxGeometry).parameters;
  return [p.width / 2, p.height / 2, p.depth / 2];
}

const minSdf = (pts: Vec3[] | undefined, h: Vec3) => (pts ?? []).reduce((m, p) => Math.min(m, boxSdf(p, h)), Infinity);

export interface FitInput {
  grip: 'read' | 'carry';
  hand: HandRig;
  /** the hand preset the fit starts from */
  start: HandPose;
  surface: HandSurface;
  board: THREE.Mesh;
  /** re-pose the drawn hand after the procedural joints changed */
  pose(): void;
  /** move the board along its own normal (m, +z = towards the screen side) */
  moveBoard(dz: number): void;
}

export interface FitResult {
  fit: HandFit;
  boardDz: number;
  contacts: GripContacts;
  /** number of surface evaluations */
  evaluations: number;
}

/** Solve the fitted grip (see the module comment). Leaves the hand in the fitted pose. */
export function fitTabletGrip(inp: FitInput): FitResult {
  const { hand, board, surface } = inp;
  const h = boardHalf(board);
  let evaluations = 0;
  const pts = () => {
    inp.pose();
    evaluations++;
    return surface.points(board);
  };
  let boardDz = 0;
  const drop = (keys: Key[]) => {
    for (let k = 0; k < 8; k++) {
      const p = pts();
      const m = Math.min(...keys.map((key) => minSdf(p[key], h)));
      if (!Number.isFinite(m) || Math.abs(m) < 0.0002) break;
      inp.moveBoard(-m);
      boardDz -= m;
    }
  };
  /** flex each finger at its base until its surface first touches the board */
  const fitFingers = () => {
    hand.fingers.forEach((f, i) => {
      const b0 = f.base.rotation.x;
      const d = (delta: number) => {
        f.base.rotation.x = b0 - delta;
        return minSdf(pts()[FINGERS[i]], h);
      };
      let prev = -0.5;
      let best = { delta: prev, sdf: d(prev) };
      let hit: number | undefined = best.sdf <= 0 ? prev : undefined;
      for (let delta = -0.475; hit === undefined && delta <= 1.4; delta += 0.025) {
        const s = d(delta);
        if (s < best.sdf) best = { delta, sdf: s };
        if (s <= 0) {
          let lo = prev;
          let hi = delta;
          for (let k = 0; k < 10; k++) {
            const mid = (lo + hi) / 2;
            if (d(mid) <= 0) hi = mid;
            else lo = mid;
          }
          hit = hi;
        }
        prev = delta;
      }
      f.base.rotation.x = b0 - (hit ?? best.delta);
    });
  };

  if (inp.grip === 'read') {
    hand.apply(inp.start);
    drop(['palm']);
    fitFingers();
    fitThumb(hand, h, pts, 'clear');
  } else {
    hand.apply(inp.start);
    drop(FINGERS);
    fitFingers();
    fitThumb(hand, h, pts, 'front');
  }
  const fit = captureFit(hand);
  const p = pts();
  return { fit, boardDz, contacts: gripContacts(p, h), evaluations };
}

/**
 * Coordinate descent over the thumb's five angles.
 *   front  distal pad on the front face, inside the board's outline, nothing of the thumb inside the board
 *   clear  the whole thumb at least CLEARANCE (5 mm) outside the board, as close to its preset pose as possible
 */
const CLEARANCE = 0.005;
function fitThumb(hand: HandRig, h: Vec3, pts: () => Partial<Record<Key, Vec3[]>>, goal: 'front' | 'clear') {
  const [t0, t1, t2] = hand.thumb;
  const get = (): number[] => [t0.rotation.x, t0.rotation.y, t0.rotation.z, t1.rotation.x, t2.rotation.x];
  const set = (q: number[]) => {
    t0.rotation.set(q[0], q[1], q[2], 'YXZ');
    t1.rotation.x = q[3];
    t2.rotation.x = q[4];
  };
  const lim: Array<[number, number]> = [
    [-2.2, 0.6],
    [-2.2, 2.2],
    [-2.2, 2.2],
    [-1.4, 0.2],
    [-1.4, 0.2],
  ];
  const q0 = get();
  const cost = (q: number[]) => {
    set(q);
    const p = pts();
    if (goal === 'clear') {
      const deviation = q.reduce((a, v, i) => a + (v - q0[i]) ** 2, 0);
      return 10 * Math.max(0, CLEARANCE - minSdf(p.thumb, h)) + 0.001 * deviation;
    }
    const tip = p.thumbTip ?? [];
    let face = Infinity;
    let outside = Infinity;
    for (const v of tip) {
      const ox = Math.max(0, Math.abs(v[0]) - h[0]);
      const oy = Math.max(0, Math.abs(v[1]) - h[1]);
      if (ox === 0 && oy === 0 && v[2] > 0) face = Math.min(face, v[2] - h[2]);
      outside = Math.min(outside, Math.hypot(ox, oy) + (v[2] > 0 ? 0 : 0.05));
    }
    const pen = Math.max(0, -minSdf(p.thumb, h));
    return (Number.isFinite(face) ? Math.abs(face) : 0.02 + outside) + 10 * pen;
  };
  const starts = [get(), [get()[0] - 0.4, get()[1], get()[2], -0.6, -0.8], [get()[0], get()[1] + 0.5, get()[2] - 0.4, -0.9, -0.9]];
  let best = { q: starts[0], c: cost(starts[0]) };
  for (const s of starts) {
    let q = s.map((v, i) => Math.min(lim[i][1], Math.max(lim[i][0], v)));
    let c = cost(q);
    for (const step of [0.3, 0.15, 0.08, 0.04, 0.02, 0.01]) {
      for (let pass = 0, improved = true; improved && pass < 8; pass++) {
        improved = false;
        for (let i = 0; i < 5; i++)
          for (const sgn of [1, -1]) {
            const r = q.slice();
            r[i] = Math.min(lim[i][1], Math.max(lim[i][0], r[i] + sgn * step));
            const cr = cost(r);
            if (cr < c - 1e-6) {
              q = r;
              c = cr;
              improved = true;
            }
          }
      }
    }
    if (c < best.c) best = { q, c };
  }
  set(best.q);
}

/** Per-frame grip measurement of a character (FAE.grip). */
export function gripProbe(opts: {
  grip: 'read' | 'carry';
  fitted: boolean;
  surface: HandSurface;
  board: THREE.Mesh;
  /** shoulder, elbow, wrist of the holding arm as drawn (world) */
  arm(): [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** the character's ground point (world) */
  root(): THREE.Vector3;
}): (frame: number) => GripSample {
  const h = boardHalf(opts.board);
  return (frame) => {
    const contacts = gripContacts(opts.surface.points(opts.board), h);
    const [a, b, c] = opts.arm();
    const angle = a.clone().sub(b).angleTo(c.clone().sub(b));
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(opts.board.matrixWorld);
    const centre = new THREE.Vector3().setFromMatrixPosition(opts.board.matrixWorld);
    const inward = opts.root().sub(centre).setY(0).normalize();
    const r = (x: number, k = 1000) => Math.round(x * k) / k;
    for (const d of Object.values(contacts)) {
      d.gap = r(d.gap, 1e5);
      d.pen = r(d.pen, 1e5);
    }
    return {
      frame,
      grip: opts.grip,
      fitted: opts.fitted,
      contacts,
      board: { centre: [r(centre.x), r(centre.y), r(centre.z)], normal: [r(normal.x), r(normal.y), r(normal.z)] },
      elbowFlexDeg: r(180 - (angle * 180) / Math.PI, 10),
      screenUp: r(normal.y),
      screenInward: r(normal.dot(inward)),
    };
  };
}
