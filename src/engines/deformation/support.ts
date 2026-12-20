/**
 * What the deformation engine supports, and how it says so (Stage III Part IV, G3; global stage 4).
 *
 * Three checks run when a body is prepared:
 *
 * - **Hierarchy.** Parents in range, no cycle, unique names, one rest matrix per bone (`hierarchyProblems`). An invalid
 *   rig is refused: `prepareBody` throws.
 * - **Rig identity.** Every vertex label must be a bone of the MakeHuman default skeleton that the generator's bodies
 *   use, by name (`isMakeHumanBone`). The correctives scope their work by these names. `tension-relax` acts on the
 *   vertices of named bones, and `skin-contact` groups body parts by name patterns (`partOfBone`). A rig with other
 *   names would leave them with nothing to do, or would put unknown bones into the torso (`partOfBone`), without an error. A
 *   corrective that cannot run as designed on the body is therefore **refused**: `deformPose` throws with the reason
 *   (`unsupportedReason`). A required correction never silently does nothing.
 * - **Measured range.** The body's proportions are measured from its bind mesh and rest skeleton (`bodyMeasures`) and
 *   compared with the range of the sixteen bodies the engine was measured on (`MEASURED_BODY_RANGE`). Outside that
 *   range the result is not known to fail. It is NOT VERIFIED, and the run says so (`outsideMeasuredRange`). It is
 *   reported, not refused.
 *
 * Measures are geometric, from the body itself, not the generator request:
 * - height: the bind mesh's vertical extent;
 * - shoulder and hip half-widths: half the distance between the heads of `upperarm01.L/R` and `upperleg01.L/R`;
 * - upper arm and thigh: head of `upperarm01` → head of `lowerarm01`, head of `upperleg01` → head of `lowerleg01`,
 *   the mean of both sides;
 * - asymmetry: the largest relative left–right difference of the upper arm, forearm, thigh and shin.
 */
import type { DeformationBody } from './deform.js';
import { JOINT_REGIONS } from './correctives/joint-volume.js';

/** Base names (before the `.L`/`.R` side) of the MakeHuman default skeleton the generator rigs every body with. */
export const MAKEHUMAN_BONE_PATTERN =
  /^(root|pelvis|upperleg0[12]|lowerleg0[12]|foot|toe[1-5]-[1-3]|spine0[1-5]|breast|clavicle|shoulder01|upperarm0[12]|lowerarm0[12]|wrist|finger[1-5]-[1-3]|metacarpal[1-4]|neck0[1-3]|head|jaw|eye|tongue0[0-7]|oris0[1-7]|levator0[2-6]|special0[1-6]|orbicularis0[34]|temporalis0[12]|oculi0[12]|risorius0[23])$/;

export const isMakeHumanBone = (bone: string): boolean => {
  const [base, side, ...rest] = bone.split('.');
  if (rest.length || (side !== undefined && side !== 'L' && side !== 'R')) return false;
  return MAKEHUMAN_BONE_PATTERN.test(base);
};

export interface BodyMeasures {
  heightM: number;
  shoulderHalfWidthM: number;
  hipHalfWidthM: number;
  upperArmM: number;
  thighM: number;
  /** largest relative left–right difference of upper arm, forearm, thigh and shin (0 = symmetric) */
  asymmetry: number;
}

/**
 * Range of `bodyMeasures` over the sixteen generated bodies the engine was measured on (docs/deformation/MORPHOLOGY.md
 * §2: e2e-01/-02/-03, e2e-01-standard-field, bench-01…07, ctrl-*, testbed-*), from their rig exports. The bounds are
 * the measured extremes, not limits of what may work.
 */
export const MEASURED_BODY_RANGE: Readonly<Record<keyof BodyMeasures, readonly [number, number]>> = {
  heightM: [1.5223, 1.9352],
  shoulderHalfWidthM: [0.1434, 0.2378],
  hipHalfWidthM: [0.0898, 0.1229],
  upperArmM: [0.2224, 0.2932],
  thighM: [0.3505, 0.485],
  asymmetry: [0, 0.0028],
};

/** Relative slack on each bound before a measure counts as outside (rounding of the export, not extrapolation). */
export const MEASURED_RANGE_SLACK = 0.005;

function head(body: DeformationBody, bone: string): [number, number, number] | null {
  const i = body.rig.bones.indexOf(bone);
  if (i < 0) return null;
  const r = body.rig.rest;
  return [r[i * 16 + 3], r[i * 16 + 7], r[i * 16 + 11]];
}

const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Proportions of a body from its bind mesh and rest skeleton; null where the rig lacks the bones a measure needs. */
export function bodyMeasures(body: DeformationBody): { [K in keyof BodyMeasures]: number | null } {
  let zMin = Infinity,
    zMax = -Infinity;
  for (let v = 2; v < body.bind.length; v += 3) {
    zMin = Math.min(zMin, body.bind[v]);
    zMax = Math.max(zMax, body.bind[v]);
  }
  const h = (b: string) => head(body, b);
  const half = (a: string, b: string): number | null => {
    const p = h(a),
      q = h(b);
    return p && q ? dist(p, q) / 2 : null;
  };
  const seg = (a: string, b: string, side: 'L' | 'R'): number | null => {
    const p = h(`${a}.${side}`),
      q = h(`${b}.${side}`);
    return p && q ? dist(p, q) : null;
  };
  const both = (a: string, b: string): [number, number] | null => {
    const l = seg(a, b, 'L'),
      r = seg(a, b, 'R');
    return l !== null && r !== null ? [l, r] : null;
  };
  const arm = both('upperarm01', 'lowerarm01');
  const fore = both('lowerarm01', 'wrist');
  const thigh = both('upperleg01', 'lowerleg01');
  const shin = both('lowerleg01', 'foot');
  const pairs = [arm, fore, thigh, shin];
  return {
    heightM: Number.isFinite(zMax - zMin) ? zMax - zMin : null,
    shoulderHalfWidthM: half('upperarm01.L', 'upperarm01.R'),
    hipHalfWidthM: half('upperleg01.L', 'upperleg01.R'),
    upperArmM: arm ? (arm[0] + arm[1]) / 2 : null,
    thighM: thigh ? (thigh[0] + thigh[1]) / 2 : null,
    asymmetry: pairs.every(Boolean) ? Math.max(...pairs.map((p) => Math.abs(p![0] - p![1]) / ((p![0] + p![1]) / 2))) : null,
  };
}

export interface BodySupport {
  /** labels (dominant bones of vertices) that are not MakeHuman bones, with their vertex counts, largest first */
  unknownLabels: Array<{ bone: string; vertices: number }>;
  /** bones of the rig that are not MakeHuman bones (extra helpers are allowed; they are listed) */
  unknownBones: string[];
  /** vertices per dominant bone base name (`upperleg01`, …) */
  verticesByBase: Record<string, number>;
  measures: ReturnType<typeof bodyMeasures>;
  /** measures outside MEASURED_BODY_RANGE (or not measurable): the result there is NOT VERIFIED */
  outsideMeasuredRange: string[];
}

/** Problems of a rig's hierarchy: lengths, duplicate names, parents out of range or after a cycle. Empty when valid. */
export function hierarchyProblems(rig: DeformationBody['rig']): string[] {
  const n = rig.bones.length;
  const out: string[] = [];
  if (rig.parents.length !== n) out.push(`${rig.parents.length} parents for ${n} bones`);
  if (rig.rest.length !== n * 16) out.push(`${rig.rest.length / 16} rest matrices for ${n} bones`);
  const seen = new Set<string>();
  for (const b of rig.bones) {
    if (seen.has(b)) out.push(`duplicate bone name ${b}`);
    seen.add(b);
  }
  for (let i = 0; i < Math.min(n, rig.parents.length); i++) {
    const p = rig.parents[i];
    if (!Number.isInteger(p) || p < -1 || p >= n || p === i) out.push(`bone ${rig.bones[i]} has an invalid parent ${p}`);
  }
  if (!out.length)
    for (let i = 0; i < n; i++) {
      let p = rig.parents[i],
        steps = 0;
      while (p >= 0 && steps <= n) {
        p = rig.parents[p];
        steps++;
      }
      if (steps > n) {
        out.push(`bone ${rig.bones[i]} is in a parent cycle`);
        break;
      }
    }
  return out;
}

export function bodySupport(body: DeformationBody): BodySupport {
  const problems = hierarchyProblems(body.rig);
  if (problems.length) throw new Error(`deformation: invalid rig hierarchy: ${problems.join('; ')}`);
  const unknown = new Map<string, number>();
  const byBase: Record<string, number> = {};
  for (const l of body.labels) {
    if (!isMakeHumanBone(l)) unknown.set(l, (unknown.get(l) ?? 0) + 1);
    const base = l.split('.')[0];
    byBase[base] = (byBase[base] ?? 0) + 1;
  }
  const measures = bodyMeasures(body);
  const outside: string[] = [];
  for (const k of Object.keys(MEASURED_BODY_RANGE) as Array<keyof BodyMeasures>) {
    const v = measures[k];
    const [lo, hi] = MEASURED_BODY_RANGE[k];
    if (v === null) outside.push(`${k}: not measurable (the rig lacks the bones it needs)`);
    else if (v < lo * (1 - MEASURED_RANGE_SLACK) || v > hi * (1 + MEASURED_RANGE_SLACK) + (k === 'asymmetry' ? 1e-3 : 0)) outside.push(`${k} ${v.toFixed(4)} outside the measured ${lo}–${hi}`);
  }
  return {
    unknownLabels: [...unknown].map(([bone, vertices]) => ({ bone, vertices })).sort((a, b) => b.vertices - a.vertices || (a.bone < b.bone ? -1 : 1)),
    unknownBones: body.rig.bones.filter((b) => !isMakeHumanBone(b)),
    verticesByBase: byBase,
    measures,
    outsideMeasuredRange: outside,
  };
}

/**
 * Why a corrective cannot run as designed on this body, or null when it can. Ids are the corrective ids of deform.ts;
 * an id without requirements (pose-space, which checks its own model against the body) returns null.
 */
export function unsupportedReason(support: BodySupport, id: string, options: Record<string, unknown>): string | null {
  const unknownList = () =>
    support.unknownLabels
      .slice(0, 5)
      .map((u) => `${u.bone} (${u.vertices})`)
      .join(', ') + (support.unknownLabels.length > 5 ? ', …' : '');
  if (id === 'tension-relax') {
    const bones = (options.bones as readonly string[] | undefined) ?? [];
    const present = bones.filter((b) => (support.verticesByBase[b] ?? 0) > 0);
    if (!present.length) return `none of its bones (${bones.join(', ')}) dominates any vertex of this body: it would do nothing`;
    return null;
  }
  if (id === 'skin-contact') {
    // a part of the body may be absent (a cropped region is a valid body); an unknown name would be put into the torso
    if (support.unknownLabels.length) return `it groups body parts by MakeHuman bone names, and vertices are labelled with other bones: ${unknownList()}`;
    return null;
  }
  if (id === 'joint-volume') {
    const joints = ((options.joints as readonly string[] | undefined) ?? []).flatMap((j) => (j === 'fingers' ? ['finger1', 'finger2', 'finger3', 'finger4', 'finger5'] : [j]));
    const present = joints.filter((j) => JOINT_REGIONS.find((r) => r.joint === j)?.bones.some((b) => (support.verticesByBase[b] ?? 0) > 0));
    if (!present.length) return `none of its joints (${joints.join(', ')}) has skin on this body`;
    return null;
  }
  return null;
}
