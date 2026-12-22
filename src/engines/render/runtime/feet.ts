/**
 * Foot-contact samples of the drawn characters (FAE.feet v2, design §2.7): what the measurement of
 * src/engines/character/contact-metrics.ts reads, taken from the body as drawn in this frame.
 *
 * - Reference points: the heel is fixed to the drawn foot, the ball and the tip to the drawn toe segment. Procedural
 *   rig: the ankle and toe joints, whose frames are the plan's sole frame. Identity model (skinned GLB): the plan's
 *   points on the undeformed (bind) model, carried by its own foot bone and toe bone.
 * - Drawn vertices: the lowest vertex of the heel, ball and toe regions, and a few sole vertices that are the same in
 *   every sample (`SolePoints`), so the metrics see the picture of the boot and not only the skeleton under it. They
 *   are chosen on the undeformed foot, once per rig. "Drawn" is what the renderer puts into the picture (`inPicture`). A
 *   region that is not drawn is null and its sole group empty: nothing stands in for it, and the metrics report the foot
 *   as not measured.
 * - Plan fields (phase, active points, planned positions): the plan sample of the frame (locomotion 2.0.0), or the
 *   legacy published contact (1.0.0: a planted foot is flat on heel and ball; no leg IK, so no target and no miss).
 */
import * as THREE from 'three';
import { chooseVertices, RIGID, type ChosenVertices, type RestVertex } from '../../character/gait/sole.js';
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

/** One vertex of a drawn mesh. */
interface Vertex {
  mesh: THREE.Mesh;
  i: number;
}

type RestPoint = RestVertex & Vertex;
type DrawnFoot = ChosenVertices<Vertex>;

/** Whether a material puts anything into the picture (less than one step of 8 bits is nothing). */
const paints = (m: THREE.Material | undefined): boolean => !!m && m.visible && m.colorWrite && !(m.transparent && m.opacity < 1 / 255) && !(m.alphaTest > 0 && m.opacity < m.alphaTest);

/** The vertices of a mesh that the camera's picture has, by index; null: none of them. */
type InPicture = Uint8Array | null;
const used = new WeakMap<THREE.Mesh, { key: string; in: InPicture }>();

/**
 * What the renderer draws of a mesh now: nothing when it or anything above it is hidden, when no layer of the camera has it,
 * when it is scaled to nothing or when its material does not paint; else the vertices of the triangles in its draw range
 * and, with a list of materials, in the groups whose material paints. (Whether the boot is inside the frame and in front of
 * everything else is the shot's matter: its feet are measured all the same.)
 */
function inPicture(mesh: THREE.Mesh, layers: THREE.Layers): InPicture {
  if (!mesh.layers.test(layers) || Math.abs(mesh.matrixWorld.determinant()) < 1e-12) return null;
  for (let o: THREE.Object3D | null = mesh; o; o = o.parent) if (!o.visible) return null;
  const { index, attributes, drawRange, groups } = mesh.geometry;
  const count = (index ?? attributes.position).count;
  const range = [drawRange.start, Math.min(count, drawRange.start + drawRange.count)];
  const { material } = mesh;
  const parts = Array.isArray(material)
    ? groups.filter((g) => paints(material[g.materialIndex ?? 0])).map((g) => [Math.max(range[0], g.start), Math.min(range[1], g.start + g.count)])
    : paints(material)
      ? [range]
      : [];
  const key = `${count};${index?.version};${parts.join(';')}`;
  const known = used.get(mesh);
  if (known?.key === key) return known.in;
  const seen = new Uint8Array(attributes.position.count);
  let any = false;
  for (const [from, to] of parts) {
    const whole = to - ((to - from) % 3); // (of the triangles that are there as a whole)
    for (let k = from; k < whole; k++) ((seen[index ? index.getX(k) : k] = 1), (any = true));
  }
  used.set(mesh, { key, in: any ? seen : null });
  return any ? seen : null;
}

const _p = new THREE.Vector3();
/** World position of a drawn vertex in the current pose (skinned on the CPU where the mesh is skinned). */
const worldOf = (v: Vertex): V3 => v3(v.mesh.getVertexPosition(v.i, _p).applyMatrix4(v.mesh.matrixWorld));

/** The vertex fields of a sample, from the meshes that are drawn now. */
function drawnFields(foot: DrawnFoot, layers: THREE.Layers): Pick<FootSampleSide, 'regionMin' | 'meshMin' | 'sole' | 'edges'> {
  const seen = new Map<THREE.Mesh, InPicture>();
  const of = (mesh: THREE.Mesh) => (seen.has(mesh) ? seen.get(mesh)! : seen.set(mesh, inPicture(mesh, layers)).get(mesh)!);
  const drawn = (v: Vertex) => !!of(v.mesh)?.[v.i];
  /** the lowest vertex of a region; null when one of the meshes it is made of is not in the picture: half a boot is no boot */
  const lowest = (list: readonly Vertex[]): V3 | null => {
    let low: V3 | null = null;
    const parts = new Map<THREE.Mesh, boolean>();
    for (const v of list) {
      const shown = drawn(v);
      if (!parts.get(v.mesh)) parts.set(v.mesh, shown);
      if (!shown) continue;
      const w = worldOf(v);
      if (!low || w[1] < low[1]) low = w;
    }
    return [...parts.values()].every(Boolean) ? low : null;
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
  const rest: RestPoint[] = [];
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
function proceduralSamples(rig: RigLike, u: Published, frame: number, t: number, layers: THREE.Layers): FootContactSample {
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
      ...drawnFields(drawn[side], layers),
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
  const rest: RestPoint[] = [];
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
function identitySamples(rig: RigLike, u: Published, idf: IdentityFeet, frame: number, t: number, layers: THREE.Layers): FootContactSample | null {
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
      ...drawnFields(drawn[side], layers),
      joints: { hip: at(b.hip), knee: at(b.knee), ankle: at(b.foot), toe: at(b.toe) },
      plan: planFields(u.identityPlan?.[side], u.contact?.[side] ?? false),
    };
  }
  const r = rig.root.getWorldPosition(new THREE.Vector3());
  return { frame, t, cast: u.cast, drawer: 'identity', backend: 'threejs', locomotion: u.locomotion, root: v3(r), heading: rig.root.rotation.y, feet };
}

/**
 * The samples of every character of the scene in its current (posed) state: the drawn body (the identity model when
 * the character has one, else the procedural rig). `geometry`: foot geometry by cast for a rig that publishes none;
 * `layers`: those of the shot's camera (default: a camera's own, layer 0).
 */
export function footSamplesOf(rigs: RigLike[], frame: number, t: number, geometry: Record<string, FootGeometry> = {}, layers: THREE.Layers = new THREE.Layers()): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (const rig of rigs) {
    rig.root.updateMatrixWorld(true);
    const u = rig.root.userData as Published & { skinned?: IdentityFeet };
    // a rig that publishes no foot geometry (a controller older than locomotion 2.0.0): the caller's
    u.footGeometry ??= geometry[u.cast];
    u.locomotion ??= '1.0.0';
    u.footPlan ??= null;
    u.legs ??= null;
    const s = u.skinned ? identitySamples(rig, u, u.skinned, frame, t, layers) : proceduralSamples(rig, u, frame, t, layers);
    if (s) out.push(s);
  }
  return out;
}
