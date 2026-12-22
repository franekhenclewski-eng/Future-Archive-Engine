/**
 * Foot-contact samples of the drawn characters (FAE.feet v2, design §2.7): what the measurement of
 * src/engines/character/contact-metrics.ts reads, taken from the body as drawn in this frame.
 *
 * - Reference points: the heel is fixed to the drawn foot, the ball and the tip to the drawn toe segment. Procedural
 *   rig: the ankle and toe joints, whose frames are the plan's sole frame. Identity model (skinned GLB): the plan's
 *   points on the undeformed (bind) model, carried by its own foot bone and toe bone.
 * - Drawn vertices: the lowest vertex of the heel, ball and toe regions, and a few sole vertices that are the same in
 *   every sample (`SolePoints`), so the metrics see the picture of the boot and not only the skeleton under it. They
 *   are chosen on the undeformed foot, once per rig. A region that draws nothing is null and its sole group empty:
 *   nothing stands in for it, and the metrics report the foot as not measured.
 * - Plan fields (phase, active points, planned positions): the plan sample of the frame (locomotion 2.0.0), or the
 *   legacy published contact (1.0.0: a planted foot is flat on heel and ball; no leg IK, so no target and no miss).
 */
import * as THREE from 'three';
import type { ContactPoint, FootGeometry, FootPose, Side, V3 } from '../../character/gait/types.js';
import type { FootContactSample, FootSampleSide } from '../../character/contact-metrics.js';

/** What the controller publishes on the rig root (runtime/character.ts). */
interface Published {
  cast: string;
  locomotion: '2.0.0' | '1.0.0';
  footGeometry: FootGeometry;
  identityFoot?: FootGeometry;
  footPlan: Record<Side, FootPose> | null;
  identityPlan?: Record<Side, FootPose> | null;
  legs: Record<Side, { target: THREE.Vector3; achieved: THREE.Vector3; miss: number }> | null;
  identityLegs?: Record<Side, { target: THREE.Vector3; achieved: THREE.Vector3; miss: number }> | null;
  contact: Record<Side, boolean>;
}

interface RigLike {
  root: THREE.Object3D;
  joints: Record<string, THREE.Object3D>;
}

const v3 = (v: THREE.Vector3): V3 => [v.x, v.y, v.z];

/** Height above the plane an undeformed foot rests on up to which a vertex of a segment belongs to its tread (m). */
const TREAD = 1e-3;
/** The steepest resting plane looked for (rise over run): a boot that is mounted more tilted than this has no tread. */
const SLOPE = 0.35;
/** Share of a segment's weight from which a skinned vertex moves with that segment alone. */
const RIGID = 0.98;

/** One vertex of a drawn mesh. */
interface Vertex {
  mesh: THREE.Mesh;
  i: number;
}

/** A vertex of the undeformed foot. */
interface RestVertex extends Vertex {
  /** position in the sole frame: x to the character's left, y up from the sole plane, z forward from the ankle */
  p: V3;
  segment: 'foot' | 'toe';
  /** it moves with its segment alone (not blended with a neighbour) */
  rigid: boolean;
}

/** The vertices of a foot that are sampled: whole regions for their lowest point, single sole vertices for their path. */
interface DrawnFoot {
  regions: Record<'heel' | 'ball' | 'toe', Vertex[]>;
  /** each group ordered medial, lateral, the rear pair before the front pair */
  sole: Record<'heel' | 'foot' | 'toe', Vertex[]>;
}

/**
 * The plane an undeformed foot rests on when it is put down as a rigid body with its weight at (x, z): of the planes
 * below every vertex, the one that is highest there. Returned as the height of a point above it. An arched sole touches
 * it at the heel and the ball only; a boot that is built tilted or raised still lies on it with its whole tread.
 */
function restingPlane(rest: readonly RestVertex[], x: number, z: number): (p: V3) => number {
  const under = (a: number, b: number): number => rest.reduce((m, { p }) => Math.min(m, p[1] - a * (p[0] - x) - b * (p[2] - z)), Infinity);
  /** the maximum of a concave function over the slopes */
  const best = (f: (s: number) => number): number => {
    let [lo, hi] = [-SLOPE, SLOPE];
    for (let i = 0; i < 28; i++) {
      const third = (hi - lo) / 3;
      if (f(lo + third) < f(hi - third)) lo += third;
      else hi -= third;
    }
    return (lo + hi) / 2;
  };
  const along = (a: number) => best((b) => under(a, b));
  const a = best((s) => under(s, along(s)));
  const b = along(a);
  const y = under(a, b);
  return (p) => p[1] - a * (p[0] - x) - b * (p[2] - z) - y;
}

/**
 * Choose what to sample on an undeformed foot: every vertex of its regions (for their lowest point), and the corners of
 * the tread of its two segments. The tread is found from the plane the foot rests on, not from the sole plane of the
 * plan, so a boot that is mounted raised, tilted or pitched is sampled at the same places as a correct one and the
 * metrics see where they are drawn.
 */
export function chooseVertices(rest: readonly RestVertex[], g: Pick<FootGeometry, 'heelPivot' | 'mtp'>, side: Side): DrawnFoot {
  const [pz, py] = g.heelPivot;
  const split = (pz + g.mtp[0]) / 2;
  const foot = rest.filter((v) => v.segment === 'foot');
  const toe = rest.filter((v) => v.segment === 'toe');
  const range = (list: readonly number[]): [number, number] => [list.reduce((m, x) => Math.min(m, x), Infinity), list.reduce((m, x) => Math.max(m, x), -Infinity)];
  const [left, right] = range(rest.map((v) => v.p[0]));
  const above = restingPlane(rest, (left + right) / 2, split);
  // the left foot's medial side is −x (x points to the character's left)
  const outward = { medial: side === 'L' ? -1 : 1, lateral: side === 'L' ? 1 : -1 };
  /** The corners of a segment's tread: medial and lateral of each end; with `cost` the cheapest vertex of each half. */
  const corners = (segment: readonly RestVertex[], ends: ReadonlyArray<'rear' | 'front'>, cost?: (v: RestVertex) => number): RestVertex[] => {
    const own = segment.filter((v) => v.rigid);
    const [x0, x1] = range(own.map((v) => v.p[0]));
    const floor = range(own.map((v) => above(v.p)))[0];
    const tread = own.filter((v) => above(v.p) <= floor + TREAD);
    const [z0, z1] = range(tread.map((v) => v.p[2]));
    const out: RestVertex[] = [];
    for (const end of ends)
      for (const edge of ['medial', 'lateral'] as const) {
        const aside = (v: RestVertex) => (v.p[0] - (x0 + x1) / 2) * outward[edge];
        const half = tread.filter((v) => aside(v) > 0);
        // the corner: far out and far along, each in shares of the segment's size
        const by = cost ?? ((v: RestVertex) => -aside(v) / (x1 - x0) - ((end === 'front' ? v.p[2] - z0 : z1 - v.p[2]) / (z1 - z0 || 1)) * 0.5);
        if (half.length) out.push(half.reduce((a, b) => (by(b) < by(a) ? b : a)));
      }
    return out;
  };
  return {
    regions: { heel: foot.filter((v) => v.p[2] < split), ball: foot.filter((v) => v.p[2] >= split), toe },
    sole: {
      heel: corners(foot, ['rear'], (v) => Math.hypot(v.p[2] - pz, v.p[1] - py)),
      foot: corners(foot, ['rear', 'front']),
      toe: corners(toe, ['rear', 'front']),
    },
  };
}

/** Whether a mesh is part of the picture: under `root`, with nothing hidden on the way. */
function isDrawn(mesh: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = mesh; o; o = o.parent) {
    if (!o.visible) return false;
    if (o === root) return true;
  }
  return false;
}

const _p = new THREE.Vector3();
/** World position of a drawn vertex in the current pose (skinned on the CPU where the mesh is skinned). */
const worldOf = (v: Vertex): V3 => v3(v.mesh.getVertexPosition(v.i, _p).applyMatrix4(v.mesh.matrixWorld));

/** The vertex fields of a sample, from the meshes that are drawn now. */
function drawnFields(foot: DrawnFoot, root: THREE.Object3D): Pick<FootSampleSide, 'regionMin' | 'meshMin' | 'sole' | 'edges'> {
  const seen = new Map<THREE.Object3D, boolean>();
  const drawn = (v: Vertex) => seen.get(v.mesh) ?? seen.set(v.mesh, isDrawn(v.mesh, root)).get(v.mesh)!;
  const lowest = (list: readonly Vertex[]): V3 | null => {
    let low: V3 | null = null;
    for (const v of list) {
      if (!drawn(v)) continue;
      const w = worldOf(v);
      if (!low || w[1] < low[1]) low = w;
    }
    return low;
  };
  const regionMin = { heel: lowest(foot.regions.heel), ball: lowest(foot.regions.ball), toe: lowest(foot.regions.toe) };
  const lows = Object.values(regionMin).filter((p): p is V3 => !!p);
  // a group is there as a whole (both edges, both ends) or not at all: its points keep their places in the list
  const group = (list: readonly Vertex[], size: number): V3[] => (list.length === size && list.every(drawn) ? list.map(worldOf) : []);
  const sole = { heel: group(foot.sole.heel, 2), foot: group(foot.sole.foot, 4), toe: group(foot.sole.toe, 4) };
  return {
    regionMin,
    meshMin: lows.length ? lows.reduce((a, b) => (b[1] < a[1] ? b : a)) : null,
    sole,
    edges: sole.toe.length ? { medial: sole.toe[0], lateral: sole.toe[1] } : null,
  };
}

/** The chosen vertices per rig (the choice reads the undeformed geometry, so it does not depend on the frame). */
const chosen = new WeakMap<object, Record<Side, DrawnFoot>>();
function drawnFeet(key: object, make: (side: Side) => DrawnFoot): Record<Side, DrawnFoot> {
  let feet = chosen.get(key);
  if (!feet) chosen.set(key, (feet = { L: make('L'), R: make('R') }));
  return feet;
}

/** The procedural boot of one side, undeformed: the meshes on the ankle joint and on the toe joint. */
function proceduralFoot(rig: RigLike, g: FootGeometry, side: Side): DrawnFoot {
  const [ankleJ, toeJ] = [rig.joints[`ankle${side}`], rig.joints[`toe${side}`]];
  const rest: RestVertex[] = [];
  const collect = (joint: THREE.Object3D, segment: RestVertex['segment'], origin: THREE.Vector3) => {
    const inv = joint.matrixWorld.clone().invert();
    const visit = (o: THREE.Object3D) => {
      if (o !== joint && (o === toeJ || o === ankleJ)) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry?.attributes?.position) {
        const m = inv.clone().multiply(mesh.matrixWorld);
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) rest.push({ mesh, i, p: v3(mesh.getVertexPosition(i, _p).applyMatrix4(m).add(origin)), segment, rigid: true });
      }
      o.children.forEach(visit);
    };
    visit(joint);
  };
  collect(ankleJ, 'foot', new THREE.Vector3(0, g.ankle, 0));
  collect(toeJ, 'toe', new THREE.Vector3(0, g.mtp[1], g.mtp[0]));
  return chooseVertices(rest, g, side);
}

/** Points of a foot from its ankle position, sole-frame rotation and toe rotation (both world). */
function pointsOf(ankle: THREE.Vector3, sole: THREE.Quaternion, toeQ: THREE.Quaternion, g: FootGeometry) {
  const onFoot = (z: number, y: number) => new THREE.Vector3(0, y - g.ankle, z).applyQuaternion(sole).add(ankle);
  const mtp = onFoot(g.mtp[0], g.mtp[1]);
  const onToe = (z: number, y: number) => new THREE.Vector3(0, y - g.mtp[1], z - g.mtp[0]).applyQuaternion(toeQ).add(mtp);
  return { heel: onFoot(g.heelPivot[0], g.heelPivot[1]), ball: onToe(g.ball[0], g.ball[1]), tip: onToe(g.tip[0], g.tip[1]), mtp };
}

function planFields(pose: FootPose | null | undefined, legacyContact: boolean): FootSampleSide['plan'] {
  if (pose) return { phase: pose.phase, contact: [...pose.contact], ...(pose.reason ? { reason: pose.reason } : {}), ...pose.planned };
  const contact: ContactPoint[] = legacyContact ? ['heel', 'ball'] : [];
  return { phase: legacyContact ? 'FF' : 'swing', contact };
}

/** Samples of the procedural rig (drawer `procedural`). */
function proceduralSamples(rig: RigLike, u: Published, frame: number, t: number): FootContactSample {
  const g = u.footGeometry;
  const drawn = drawnFeet(rig.root, (side) => proceduralFoot(rig, g, side));
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const ankleJ = rig.joints[`ankle${side}`];
    const toeJ = rig.joints[`toe${side}`];
    const ankle = ankleJ.getWorldPosition(new THREE.Vector3());
    const p = pointsOf(ankle, ankleJ.getWorldQuaternion(new THREE.Quaternion()), toeJ.getWorldQuaternion(new THREE.Quaternion()), g);
    const leg = u.legs?.[side];
    feet[side] = {
      heel: v3(p.heel),
      ball: v3(p.ball),
      tip: v3(p.tip),
      ankle: v3(ankle),
      ankleTarget: leg ? v3(leg.target) : null,
      miss: leg ? leg.miss : null,
      ...drawnFields(drawn[side], rig.root),
      joints: {
        hip: v3(rig.joints[`hip${side}`].getWorldPosition(new THREE.Vector3())),
        knee: v3(rig.joints[`knee${side}`].getWorldPosition(new THREE.Vector3())),
        ankle: v3(ankle),
        toe: v3(toeJ.getWorldPosition(new THREE.Vector3())),
      },
      plan: planFields(u.footPlan?.[side], u.contact?.[side] ?? false),
    };
  }
  const r = rig.root.getWorldPosition(new THREE.Vector3());
  return { frame, t, cast: u.cast, drawer: 'procedural', backend: 'threejs', locomotion: u.locomotion, root: v3(r), heading: rig.root.rotation.y, feet };
}

/** What the sampling reads of a skinned identity model (character/runtime/skinned.ts SkinnedIdentity). */
export interface IdentityFeet {
  readonly model: THREE.Object3D;
  /** a bone by its Blender name (its world position is the bone's head) */
  bone(name: string): THREE.Object3D | undefined;
}

/** The toe bone that carries the ball and the tip: its head lies on the MTP line that the foot was measured at (legs.py). */
const MTP_TOE = 'toe3-1';
const TOES = (side: Side) => [1, 2, 3, 4, 5].flatMap((i) => [1, 2, 3].map((k) => `toe${i}-${k}.${side}`));

/** The matrix that takes a point of the undeformed (bind) model into `bone`'s frame (null: no mesh is bound to it). */
function bindInverse(model: THREE.Object3D, bone: THREE.Object3D): THREE.Matrix4 | null {
  let found: THREE.Matrix4 | null = null;
  model.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    const i = !found && m.isSkinnedMesh ? m.skeleton.bones.indexOf(bone as THREE.Bone) : -1;
    if (i >= 0) found = m.skeleton.boneInverses[i];
  });
  return found;
}

/** The identity model's foot of one side, undeformed: every vertex bound mostly to the foot bone and the toe bones. */
function identityFoot(idf: IdentityFeet, g: FootGeometry, side: Side, origin: THREE.Vector3): DrawnFoot {
  const foot = idf.bone(`foot.${side}`);
  const toes = new Set(TOES(side).map((n) => idf.bone(n)));
  const rest: RestVertex[] = [];
  idf.model.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const part = mesh.skeleton.bones.map((b) => (b === foot ? 1 : toes.has(b) ? 2 : 0));
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      const w = [0, 0, 0];
      for (let c = 0; c < 4; c++) w[part[skinIndex.getComponent(i, c)] ?? 0] += skinWeight.getComponent(i, c);
      if (w[1] + w[2] < 0.5) continue;
      const segment = w[2] > w[1] ? 'toe' : 'foot';
      rest.push({ mesh, i, p: v3(_p.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix).sub(origin)), segment, rigid: Math.max(w[1], w[2]) >= RIGID });
    }
  });
  return chooseVertices(rest, g, side);
}

/** Samples of the skinned identity model (drawer `identity`); null when it lacks a leg bone (the character is then not measured). */
function identitySamples(rig: RigLike, u: Published, idf: IdentityFeet, frame: number, t: number): FootContactSample | null {
  const g = u.identityFoot;
  if (!g) return null;
  const bones = {} as Record<Side, { foot: THREE.Object3D; toe: THREE.Object3D; hip: THREE.Object3D; knee: THREE.Object3D; footInv: THREE.Matrix4; toeInv: THREE.Matrix4; origin: THREE.Vector3 }>;
  for (const side of ['L', 'R'] as const) {
    const [foot, toe, hip, knee] = [`foot.${side}`, `${MTP_TOE}.${side}`, `upperleg01.${side}`, `lowerleg01.${side}`].map((n) => idf.bone(n));
    const footInv = foot && bindInverse(idf.model, foot);
    const toeInv = toe && bindInverse(idf.model, toe);
    if (!foot || !toe || !hip || !knee || !footInv || !toeInv) return null;
    // the sole frame on the bind model: under the ankle (the foot bone's head) by the ankle height, axes of the model
    const origin = new THREE.Vector3().setFromMatrixPosition(footInv.clone().invert()).sub(new THREE.Vector3(0, g.ankle, 0));
    bones[side] = { foot, toe, hip, knee, footInv, toeInv, origin };
  }
  const drawn = drawnFeet(idf, (side) => identityFoot(idf, g, side, bones[side].origin));
  const feet = {} as FootContactSample['feet'];
  const at = (o: THREE.Object3D) => v3(o.getWorldPosition(new THREE.Vector3()));
  for (const side of ['L', 'R'] as const) {
    const b = bones[side];
    const on = (bone: THREE.Object3D, inv: THREE.Matrix4, [z, y]: readonly [number, number]) => v3(new THREE.Vector3(0, y, z).add(b.origin).applyMatrix4(inv).applyMatrix4(bone.matrixWorld));
    const leg = u.identityLegs?.[side];
    feet[side] = {
      heel: on(b.foot, b.footInv, g.heelPivot),
      ball: on(b.toe, b.toeInv, g.ball),
      tip: on(b.toe, b.toeInv, g.tip),
      ankle: at(b.foot),
      ankleTarget: leg ? v3(leg.target) : null,
      miss: leg ? leg.miss : null,
      ...drawnFields(drawn[side], rig.root),
      joints: { hip: at(b.hip), knee: at(b.knee), ankle: at(b.foot), toe: at(b.toe) },
      plan: planFields(u.identityPlan?.[side], u.contact?.[side] ?? false),
    };
  }
  const r = rig.root.getWorldPosition(new THREE.Vector3());
  return { frame, t, cast: u.cast, drawer: 'identity', backend: 'threejs', locomotion: u.locomotion, root: v3(r), heading: rig.root.rotation.y, feet };
}

/**
 * The samples of every character of the scene in its current (posed) state: the drawn body (the identity model when
 * the character has one, else the procedural rig). `geometry`: foot geometry by cast for a rig that publishes none.
 */
export function footSamplesOf(rigs: RigLike[], frame: number, t: number, geometry: Record<string, FootGeometry> = {}): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (const rig of rigs) {
    rig.root.updateMatrixWorld(true);
    const u = rig.root.userData as Published & { skinned?: IdentityFeet };
    // a rig that publishes no foot geometry (a controller older than locomotion 2.0.0): the caller's
    u.footGeometry ??= geometry[u.cast];
    u.locomotion ??= '1.0.0';
    u.footPlan ??= null;
    u.legs ??= null;
    const s = u.skinned ? identitySamples(rig, u, u.skinned, frame, t) : proceduralSamples(rig, u, frame, t);
    if (s) out.push(s);
  }
  return out;
}
