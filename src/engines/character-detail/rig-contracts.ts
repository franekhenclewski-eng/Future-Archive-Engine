/**
 * Rig compatibility contracts for the face, jaw, eyes, scalp and hair (Stage III Part V, §4–§6; global stage 4).
 *
 * A contract lists the bones a region's rig needs (with their parents, and an ancestor where the chain matters, e.g.
 * eye.L under special05.L under special06.L under head), optional bones, the motion axes that must be detected per
 * rig (never assumed: `rigAxes` finds them from the rest matrices, the exporter finds them by an axis search), the
 * allowed ranges (provisional), and the deformation interface: which skin labels each region may move and whether it
 * is rigid or skinned. In Part V the head, scalp and hair are RIGID to the head bone, the eyes rigid to their eye
 * bones, the jaw skinned (lower teeth rigid to it), and no expression bone is driven.
 *
 * `checkRigContract(contract, rig)` checks a rig's bone names and hierarchy against a contract and lists every missing
 * bone and wrong parent; it repairs nothing. `checkDeformationScopes(export)` checks on exported geometry that each
 * state moves only what its scope allows.
 *
 * Exporter axis finding (head_export 1.0.0, e2e-03 'X1' vs the others 'X-1' for eyePitch): not a rest-orientation
 * difference. The axis search read its reference tails without re-evaluating the reset pose, so the eye-pitch search
 * started from the last candidate of the eye-yaw search (local Z, negative: the eyes already looking up). The true
 * pitch axis then scored −1 (no displacement) and the two X candidates (yaw) tied up to floating-point noise, which
 * decided the sign per head. Every 1.0.0 'lookUp' state was a 15° yaw. Fixed in exporter 1.1.0 (the search now reads
 * the evaluated reset pose and writes every candidate's score); all five heads give eyePitch 'Z-1', the axis the rest
 * matrices predict.
 */
import type { CheckStatus, DetailCheck, V3 } from './contracts.js';
import { followsJaw } from './face.js';
import { boneFrame, dist3, driverWeights, hasComponent, mm, positions, vertex, type HeadExport } from './head-export.js';

export const RIG_CONTRACT_VERSION = '1.0.0';

export type RigScope = 'face' | 'neck' | 'scalp' | 'jaw' | 'head' | 'eyes' | 'hair';
export type ContractId = 'facial' | 'jaw' | 'eyes' | 'scalp' | 'hair' | 'hair-strands';

export interface BoneRequirement {
  bone: string;
  /** required parent (null = root) */
  parent: string | null;
  /** an ancestor that must be on the bone's chain (besides the parent) */
  under?: string;
  why: string;
}

export interface ChainRequirement {
  /** regular expression (source) the chain bones match; capture group 1 = chain id */
  pattern: string;
  /** bone every chain root must be parented to */
  root: string;
  minChains: number;
  /** bones per chain */
  minLength: number;
  why: string;
}

export interface DeformationScope {
  scope: RigScope;
  mode: 'rigid' | 'skinned';
  /** bones that drive this scope (regular expression sources) */
  bones: string[];
  /** skin labels this scope may move (regular expression sources); [] = it moves no skin */
  labels: string[];
  /** driven by a Part V state (jaw or eye rotation) */
  driven: boolean;
  note: string;
}

export interface Range {
  min: number;
  max: number;
  unit: string;
  provisional: true;
  note: string;
}

export interface AxisRequirement {
  /** bones rotated together */
  bones: string[];
  /** world direction the bone tails must move in for a positive value (the character faces −Y, left is +X) */
  want: V3;
  note: string;
}

export interface RigContract {
  id: ContractId;
  version: string;
  required: BoneRequirement[];
  optional: BoneRequirement[];
  chains?: ChainRequirement[];
  axes: Record<string, AxisRequirement>;
  ranges: Record<string, Range>;
  deformation: DeformationScope[];
  notes: string[];
}

const sides = <T>(f: (s: 'L' | 'R') => T[]): T[] => [...f('L'), ...f('R')];

export const JAW_CONTRACT: RigContract = {
  id: 'jaw',
  version: RIG_CONTRACT_VERSION,
  required: [
    { bone: 'head', parent: 'neck03', why: 'the jaw hinges on the head' },
    { bone: 'jaw', parent: 'head', why: 'jaw opening, lower teeth and chin skin' },
  ],
  optional: [
    { bone: 'special04', parent: 'jaw', why: 'root of the lower-lip bones' },
    { bone: 'oris02', parent: 'special04', why: 'lower lip' },
    { bone: 'oris01', parent: 'oris02', why: 'lower lip centre' },
    ...sides((s) => [
      { bone: `oris06.${s}`, parent: 'special04', why: 'lower lip side' },
      { bone: `oris07.${s}`, parent: `oris06.${s}`, why: 'lower lip side' },
    ]),
    { bone: 'tongue00', parent: 'jaw', why: 'tongue root (the tongue proxy follows the head in the exports)' },
  ],
  axes: { jaw: { bones: ['jaw'], want: [0, 0.5, -1], note: 'opening: the chin swings down and back' } },
  ranges: { jaw: { min: 0, max: 30, unit: 'deg', provisional: true, note: 'opening validated on the exported states 0/8/15/22/30°' } },
  deformation: [
    {
      scope: 'jaw',
      mode: 'skinned',
      bones: ['^jaw$', '^special04$', '^oris0[1267]', '^tongue'],
      labels: ['^jaw$', '^oris0[1267]', '^special04$'],
      driven: true,
      note: 'skin with jaw weight > 0 may also move (head/neck-dominated vertices of the chin and cheeks); the lower teeth are rigid to the jaw',
    },
  ],
  notes: ['the rotation axis is detected per rig (rigAxes / the exporter axis search); MakeHuman rigs give local Z, negative'],
};

export const EYE_CONTRACT: RigContract = {
  id: 'eyes',
  version: RIG_CONTRACT_VERSION,
  required: [
    { bone: 'head', parent: 'neck03', why: 'the eyes ride on the head' },
    ...sides((s) => [
      { bone: `special06.${s}`, parent: 'head', why: 'orbit root' },
      { bone: `special05.${s}`, parent: `special06.${s}`, why: 'orbit' },
      { bone: `eye.${s}`, parent: `special05.${s}`, under: 'head', why: 'eyeball rotation (gaze)' },
    ]),
  ],
  optional: sides((s) => [
    { bone: `orbicularis03.${s}`, parent: `special05.${s}`, why: 'upper lid (present, not driven in Part V)' },
    { bone: `orbicularis04.${s}`, parent: `special05.${s}`, why: 'lower lid (present, not driven in Part V)' },
  ]),
  axes: {
    eyeYaw: { bones: ['eye.L', 'eye.R'], want: [1, 0, 0], note: 'positive = towards the character’s left' },
    eyePitch: { bones: ['eye.L', 'eye.R'], want: [0, 0, 1], note: 'positive = up' },
  },
  ranges: {
    eyeYaw: { min: -25, max: 25, unit: 'deg', provisional: true, note: 'comfortable gaze range; the exports validate ±20°' },
    eyePitch: { min: -20, max: 20, unit: 'deg', provisional: true, note: 'the exports validate ±15°; the lids do not follow (not driven)' },
  },
  deformation: [
    {
      scope: 'eyes',
      mode: 'rigid',
      bones: ['^eye\\.[LR]$'],
      labels: ['^orbicularis0[34]\\.[LR]$', '^head$'],
      driven: true,
      note: 'the eye proxy is rigid to its eye bone; the eye bones may move only skin and lashes that carry their weight (MakeHuman: ~80 lower-lid and socket vertices, < 0.6 mm at 20°)',
    },
  ],
  notes: ['yaw and pitch axes are detected per rig; MakeHuman eye bones give yaw = local X (+), pitch = local Z (−)'],
};

const FACE_BONES: BoneRequirement[] = [
  { bone: 'special01', parent: 'head', why: 'root of the upper-lip bones' },
  { bone: 'special03', parent: 'head', why: 'root of the nose-wing bones' },
  { bone: 'oris06', parent: 'special01', why: 'upper lip centre root' },
  { bone: 'oris05', parent: 'oris06', why: 'upper lip centre' },
  ...sides((s) => [
    { bone: `oris04.${s}`, parent: 'special01', why: 'upper lip side root' },
    { bone: `oris03.${s}`, parent: `oris04.${s}`, why: 'upper lip side' },
    { bone: `levator02.${s}`, parent: 'head', why: 'nasolabial chain' },
    { bone: `levator03.${s}`, parent: `levator02.${s}`, why: 'nasolabial chain' },
    { bone: `levator04.${s}`, parent: `levator03.${s}`, why: 'nasolabial chain' },
    { bone: `levator05.${s}`, parent: `levator04.${s}`, why: 'cheek at the upper lip' },
    { bone: `levator06.${s}`, parent: 'special03', why: 'nose wing' },
    { bone: `orbicularis03.${s}`, parent: `special05.${s}`, why: 'upper lid' },
    { bone: `orbicularis04.${s}`, parent: `special05.${s}`, why: 'lower lid' },
    { bone: `temporalis01.${s}`, parent: 'head', why: 'brow chain root' },
    { bone: `oculi02.${s}`, parent: `temporalis01.${s}`, why: 'brow' },
    { bone: `oculi01.${s}`, parent: `oculi02.${s}`, why: 'brow' },
    { bone: `temporalis02.${s}`, parent: 'head', why: 'cheek chain root' },
    { bone: `risorius02.${s}`, parent: `temporalis02.${s}`, why: 'cheek' },
    { bone: `risorius03.${s}`, parent: `risorius02.${s}`, why: 'mouth corner' },
  ]),
];

export const FACIAL_CONTRACT: RigContract = {
  id: 'facial',
  version: RIG_CONTRACT_VERSION,
  required: [{ bone: 'head', parent: 'neck03', why: 'every face bone hangs from the head' }, ...FACE_BONES],
  optional: [],
  axes: {},
  ranges: {},
  deformation: [
    {
      scope: 'face',
      mode: 'skinned',
      bones: ['^(oris|levator|orbicularis|oculi|risorius|temporalis|special0[1356])'],
      labels: ['^(oris|levator|orbicularis|oculi|risorius)'],
      driven: false,
      note: 'expression bones exist and weight the face skin, but no expression is driven in Part V (no shapes, no face poses)',
    },
    { scope: 'neck', mode: 'skinned', bones: ['^neck0[123]$'], labels: ['^neck'], driven: false, note: 'neck skin follows the neck bones (body motion, not a face state)' },
  ],
  notes: ['the MakeHuman default skeleton; another face rig needs its own contract and a label mapping'],
};

export const SCALP_CONTRACT: RigContract = {
  id: 'scalp',
  version: RIG_CONTRACT_VERSION,
  required: [{ bone: 'head', parent: 'neck03', why: 'the scalp is rigid to the head' }],
  optional: [],
  axes: {},
  ranges: {},
  deformation: [
    { scope: 'head', mode: 'rigid', bones: ['^head$'], labels: ['^head$'], driven: false, note: "'head'-dominated skin moves only with the head (and, where it has jaw weight, with the jaw)" },
    { scope: 'scalp', mode: 'rigid', bones: ['^head$'], labels: ['^head$'], driven: false, note: 'no scalp bones; the scalp is rigid to the head in Part V' },
  ],
  notes: [],
};

export const HAIR_CONTRACT: RigContract = {
  id: 'hair',
  version: RIG_CONTRACT_VERSION,
  required: [{ bone: 'head', parent: 'neck03', why: 'card hair is attached rigidly to the head bone' }],
  optional: [],
  axes: {},
  ranges: {},
  deformation: [{ scope: 'hair', mode: 'rigid', bones: ['^head$'], labels: [], driven: false, note: 'the hair mesh follows the head bone rigidly; it moves no skin' }],
  notes: ['MakeHuman has no hair bones: hair is rigid to the head in Part V; secondary motion is the hair system’s approximate dynamics (no physical simulation)'],
};

/**
 * What a strand-bone hair rig would need (no rig has it yet): linear chains `hair.<chain>.<segment>` whose roots are
 * parented to the head, at least 8 chains of at least 3 bones; rest lengths matching the guide strand segments
 * (GroomSpec.points − 1 per strand); card or guide weights to the chain bones; collision proxies for the head, neck
 * and shoulders (contracts.ts Collider) and the helmet/hood container when equipped; the dynamics writes the chain
 * bones' pose and nothing else.
 */
export const HAIR_STRAND_CONTRACT: RigContract = {
  id: 'hair-strands',
  version: RIG_CONTRACT_VERSION,
  required: [{ bone: 'head', parent: 'neck03', why: 'strand chains are rooted on the head' }],
  optional: [],
  chains: [{ pattern: '^hair\\.(\\d+)\\.(\\d+)$', root: 'head', minChains: 8, minLength: 3, why: 'one linear chain per guide strand (or clump)' }],
  axes: {},
  ranges: { segments: { min: 3, max: 47, unit: 'bones per chain', provisional: true, note: 'GroomSpec.points − 1' } },
  deformation: [{ scope: 'hair', mode: 'skinned', bones: ['^hair\\.'], labels: [], driven: true, note: 'cards or guides weighted to the chains; the head/neck/shoulder colliders constrain them' }],
  notes: ['not present on the MakeHuman rig: checking it there fails with the missing chains listed', 'rest lengths must match the guide strands; the dynamics writes chain poses only'],
};

export const RIG_CONTRACTS: readonly RigContract[] = [FACIAL_CONTRACT, JAW_CONTRACT, EYE_CONTRACT, SCALP_CONTRACT, HAIR_CONTRACT, HAIR_STRAND_CONTRACT];

// ---------------------------------------------------------------------------------------------------------------
// Checking a rig

/** Bone names with parents as indices (the motion rig) or as names (the head export). */
export interface RigLike {
  bones: readonly string[];
  parents: ArrayLike<number> | readonly (string | null)[];
  /** rest matrices, 16 per bone, row-major (optional: used for the axes) */
  rest?: ArrayLike<number>;
}

export interface RigContractResult {
  contract: ContractId;
  version: string;
  status: 'PASS' | 'FAIL';
  missing: string[];
  wrongParents: Array<{ bone: string; expected: string | null; actual: string | null }>;
  /** every problem as a sentence (missing bones, wrong parents, chain problems) */
  problems: string[];
  /** optional bones absent (informational) */
  optionalMissing: string[];
}

function parentOf(rig: RigLike): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < rig.bones.length; i++) {
    const p = rig.parents[i];
    out.set(rig.bones[i], typeof p === 'number' ? (p >= 0 ? rig.bones[p] : null) : (p ?? null));
  }
  return out;
}

/** Check a rig against a contract. */
export function checkRigContract(contract: RigContract, rig: RigLike): RigContractResult {
  const parent = parentOf(rig);
  const missing: string[] = [];
  const wrongParents: RigContractResult['wrongParents'] = [];
  const problems: string[] = [];
  const chainOf = (b: string): string[] => {
    const out: string[] = [];
    let p = parent.get(b) ?? null;
    while (p !== null && out.length < 1000) {
      out.push(p);
      p = parent.get(p) ?? null;
    }
    return out;
  };
  for (const r of contract.required) {
    if (!parent.has(r.bone)) {
      missing.push(r.bone);
      problems.push(`${contract.id}: required bone "${r.bone}" is missing (${r.why})`);
      continue;
    }
    const actual = parent.get(r.bone) ?? null;
    if (actual !== r.parent) {
      wrongParents.push({ bone: r.bone, expected: r.parent, actual });
      problems.push(`${contract.id}: bone "${r.bone}" has parent ${actual === null ? 'none' : `"${actual}"`}, the contract needs "${r.parent}"`);
    }
    if (r.under && !chainOf(r.bone).includes(r.under)) problems.push(`${contract.id}: bone "${r.bone}" is not under "${r.under}" (chain: ${chainOf(r.bone).join(' < ') || 'root'})`);
  }
  const optionalMissing = contract.optional.filter((r) => !parent.has(r.bone)).map((r) => r.bone);
  for (const r of contract.optional) {
    if (!parent.has(r.bone)) continue;
    const actual = parent.get(r.bone) ?? null;
    if (actual !== r.parent) {
      wrongParents.push({ bone: r.bone, expected: r.parent, actual });
      problems.push(`${contract.id}: optional bone "${r.bone}" is present with parent ${actual === null ? 'none' : `"${actual}"`}, the contract needs "${r.parent}"`);
    }
  }
  for (const ch of contract.chains ?? []) {
    const re = new RegExp(ch.pattern);
    const byChain = new Map<string, string[]>();
    for (const b of rig.bones) {
      const m = re.exec(b);
      if (!m) continue;
      const id = m[1] ?? b;
      const l = byChain.get(id);
      if (l) l.push(b);
      else byChain.set(id, [b]);
    }
    if (byChain.size < ch.minChains) {
      missing.push(`${ch.pattern} ×${ch.minChains}`);
      problems.push(`${contract.id}: ${byChain.size} bone chain(s) match ${ch.pattern}, the contract needs at least ${ch.minChains} (${ch.why})`);
    }
    for (const [id, bones] of byChain) {
      const set = new Set(bones);
      const roots = bones.filter((b) => !set.has(parent.get(b) ?? ''));
      if (roots.length !== 1) problems.push(`${contract.id}: chain ${id} has ${roots.length} roots (a linear chain has 1)`);
      for (const r of roots) if (parent.get(r) !== ch.root) problems.push(`${contract.id}: chain ${id} root "${r}" has parent "${parent.get(r)}", the contract needs "${ch.root}"`);
      const children = new Map<string, number>();
      for (const b of bones) {
        const p = parent.get(b);
        if (p && set.has(p)) children.set(p, (children.get(p) ?? 0) + 1);
      }
      if ([...children.values()].some((n) => n > 1)) problems.push(`${contract.id}: chain ${id} branches (a strand chain is linear)`);
      if (bones.length < ch.minLength) problems.push(`${contract.id}: chain ${id} has ${bones.length} bones, the contract needs at least ${ch.minLength}`);
    }
  }
  return { contract: contract.id, version: contract.version, status: problems.length ? 'FAIL' : 'PASS', missing, wrongParents, problems, optionalMissing };
}

/** A rig built from a head export's bone list. */
export function rigOfExport(ex: HeadExport): RigLike {
  return { bones: ex.doc.bones.present, parents: ex.doc.bones.parents, rest: ex.doc.bones.rest };
}

// ---------------------------------------------------------------------------------------------------------------
// Axes, per rig

export interface AxisSpec {
  axis: 'X' | 'Y' | 'Z';
  sign: 1 | -1;
}

/** '<axis><sign>' as the exporter writes it ('Z-1', 'X1'). */
export function parseAxis(s: string | null): AxisSpec | null {
  if (s === null) return null;
  const m = /^([XYZ])(1|-1)$/.exec(s);
  if (!m) throw new Error(`rig axis: cannot read "${s}" (expected e.g. X1 or Z-1)`);
  return { axis: m[1] as AxisSpec['axis'], sign: m[2] === '1' ? 1 : -1 };
}

export const formatAxis = (a: AxisSpec | null): string | null => (a ? `${a.axis}${a.sign}` : null);

export interface AxisDetection extends AxisSpec {
  score: number;
  /** every candidate (local X and Z, both signs; Y is the bone's own axis and moves no tail) */
  scores: Array<AxisSpec & { score: number }>;
  /** best and second-best are within 1e-3: the choice is not determined */
  tie: boolean;
}

/**
 * The local axis and sign whose small rotation moves the tails of `bones` most along `want`, from rest matrices (row
 * major 4 × 4; columns are the local axes in world). A rotation about local X moves the bone's +Y towards local +Z, a
 * rotation about local Z moves it towards local −X; the score is the cosine with `want`, averaged over the bones.
 */
export function detectAxis(rests: ArrayLike<number>[], want: V3): AxisDetection {
  const w = norm(want);
  const col = (m: ArrayLike<number>, c: number): V3 => [m[c], m[4 + c], m[8 + c]];
  const cands: Array<AxisSpec & { score: number }> = [];
  for (const axis of ['X', 'Z'] as const)
    for (const sign of [1, -1] as const) {
      let s = 0;
      for (const m of rests) {
        const d = axis === 'X' ? col(m, 2) : neg(col(m, 0));
        const dn = norm(d);
        s += sign * (dn[0] * w[0] + dn[1] * w[1] + dn[2] * w[2]);
      }
      cands.push({ axis, sign, score: s / rests.length });
    }
  const sorted = [...cands].sort((a, b) => b.score - a.score);
  return { axis: sorted[0].axis, sign: sorted[0].sign, score: sorted[0].score, scores: cands, tie: sorted[0].score - sorted[1].score < 1e-3 };
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];

export interface RigAxes {
  jaw: AxisDetection | null;
  eyeYaw: AxisDetection | null;
  eyePitch: AxisDetection | null;
}

/** The jaw and eye axes of a rig from its rest matrices (null where the bones or the rest matrices are absent). */
export function rigAxes(rig: RigLike): RigAxes {
  const rest = rig.rest;
  const m = (b: string): number[] | null => {
    const i = rig.bones.indexOf(b);
    return rest && i >= 0 ? Array.from({ length: 16 }, (_, k) => rest[16 * i + k]) : null;
  };
  const pick = (req: AxisRequirement): AxisDetection | null => {
    const ms = req.bones.map(m);
    if (ms.some((x) => x === null)) return null;
    return detectAxis(ms as number[][], req.want);
  };
  return { jaw: pick(JAW_CONTRACT.axes.jaw), eyeYaw: pick(EYE_CONTRACT.axes.eyeYaw), eyePitch: pick(EYE_CONTRACT.axes.eyePitch) };
}

export interface AxisComparison {
  /** axes as the export recorded them */
  exported: Record<keyof RigAxes, string | null>;
  /** axes the rest matrices give (from the export's own rest matrices, else the rig passed in) */
  geometric: Record<keyof RigAxes, string | null>;
  /** exporter ≥ 1.1.0: candidates within 1e-3 of the best */
  ties: string[];
  problems: string[];
  status: CheckStatus;
}

/** Compare the axes an export used with the axes its rest matrices give; flag search ties. */
export function compareExportAxes(ex: HeadExport, fallbackRig?: RigLike): AxisComparison {
  const rig = ex.doc.bones.rest ? rigOfExport(ex) : fallbackRig;
  const geo = rig ? rigAxes(rig) : { jaw: null, eyeYaw: null, eyePitch: null };
  const keys = ['jaw', 'eyeYaw', 'eyePitch'] as const;
  const exported = Object.fromEntries(keys.map((k) => [k, ex.doc.axes[k]])) as AxisComparison['exported'];
  const geometric = Object.fromEntries(keys.map((k) => [k, formatAxis(geo[k])])) as AxisComparison['geometric'];
  const problems: string[] = [];
  const ties: string[] = [];
  for (const k of keys) {
    if (exported[k] && geometric[k] && exported[k] !== geometric[k]) problems.push(`${k}: the export used ${exported[k]}, the rest matrices give ${geometric[k]}`);
    const sc = ex.doc.axisSearch?.[k];
    if (sc && sc.length > 1) {
      const s = [...sc].sort((a, b) => b.score - a.score);
      if (s[0].score - s[1].score < 1e-3) ties.push(`${k}: ${s[0].axis}${s[0].sign} ${s[0].score} vs ${s[1].axis}${s[1].sign} ${s[1].score}`);
    }
  }
  for (const t of ties) problems.push(`axis search tie ${t}`);
  // a comparison needs both sides of at least one axis: none compared is NOT TESTED, not PASS (engine 0.1.0 passed it)
  const compared = keys.filter((k) => exported[k] && geometric[k]).length;
  return { exported, geometric, ties, problems, status: !rig ? 'NOT TESTED' : problems.length ? 'FAIL' : compared === 0 ? 'NOT TESTED' : 'PASS' };
}

// ---------------------------------------------------------------------------------------------------------------
// Deformation scopes on exported geometry

const MOVE_EPS = 0.00001; // 0.01 mm: above the exporter's 1 µm rounding

/** Transform p by B·A⁻¹ for rigid 4 × 4 row-major matrices A (from) and B (to). */
export function rigidCarry(A: ArrayLike<number>, B: ArrayLike<number>, p: V3): V3 {
  // A⁻¹ for a rigid matrix (rotation may carry Blender's ~1e-6 scale noise): R^T (p − t)
  const q: V3 = [p[0] - A[3], p[1] - A[7], p[2] - A[11]];
  const l: V3 = [A[0] * q[0] + A[4] * q[1] + A[8] * q[2], A[1] * q[0] + A[5] * q[1] + A[9] * q[2], A[2] * q[0] + A[6] * q[1] + A[10] * q[2]];
  const c = (k: number) => A[k] * A[k] + A[4 + k] * A[4 + k] + A[8 + k] * A[8 + k];
  const lx: V3 = [l[0] / c(0), l[1] / c(1), l[2] / c(2)];
  return [B[0] * lx[0] + B[1] * lx[1] + B[2] * lx[2] + B[3], B[4] * lx[0] + B[5] * lx[1] + B[6] * lx[2] + B[7], B[8] * lx[0] + B[9] * lx[1] + B[10] * lx[2] + B[11]];
}

/** Largest distance (m) between a component's vertices in `state` and where `bone` carries them rigidly from `from`. */
export function rigidError(ex: HeadExport, comp: Parameters<typeof positions>[2], bone: string, from: string, state: string, idx?: readonly number[]): number {
  const A = boneFrame(ex, from, bone).matrix,
    B = boneFrame(ex, state, bone).matrix;
  const P0 = positions(ex, from, comp),
    P1 = positions(ex, state, comp);
  let worst = 0;
  const n = idx ? idx.length : P0.length / 3;
  for (let k = 0; k < n; k++) {
    const i = idx ? idx[k] : k;
    worst = Math.max(worst, dist3(rigidCarry(A, B, vertex(P0, i)), vertex(P1, i)));
  }
  return worst;
}

/** Rigid-part limits (mm): PASS ≤ pass, PARTIAL ≤ partial (provisional). */
export const RIGID_LIMITS = { pass: 0.05, partial: 0.5 } as const;

/**
 * Per state against neutral: skin that moved must carry the weight of what the state drives (exporter ≥ 1.2.0 driver
 * weights: jaw states the jaw chain, eye states the eye bones; older exports fall back to the jaw-chain labels and the
 * jaw group), the eyes must be rigid to their eye bones, hair and brows rigid to the head (HAIR_CONTRACT, SCALP),
 * the lashes may follow the eye bones only where they carry their weight.
 */
export function checkDeformationScopes(ex: HeadExport, neutral = 'neutral'): DetailCheck[] {
  const out: DetailCheck[] = [];
  const labels = ex.doc.static.skin.labels;
  const jw = ex.doc.static.skin.jaw;
  const dJaw = driverWeights(ex, 'skin', 'jawChain');
  const dEye = driverWeights(ex, 'skin', 'eyes');
  const P0 = positions(ex, neutral, 'skin');
  const jawChain = new Map<string, boolean>();
  const inJaw = (l: string) => {
    let v = jawChain.get(l);
    if (v === undefined) {
      v = followsJaw(ex, l);
      jawChain.set(l, v);
    }
    return v;
  };
  const rigidStatus = (e: number): CheckStatus => (e <= RIGID_LIMITS.pass / 1000 ? 'PASS' : e <= RIGID_LIMITS.partial / 1000 ? 'PARTIAL' : 'FAIL');
  for (const st of ex.doc.states) {
    if (st.name === neutral) continue;
    const P1 = positions(ex, st.name, 'skin');
    let moved = 0,
      outside = 0,
      worst = 0;
    const outLabels = new Map<string, number>();
    for (let i = 0; i < labels.length; i++) {
      const d = dist3(vertex(P0, i), vertex(P1, i));
      if (d <= MOVE_EPS) continue;
      moved++;
      const byJaw = st.jaw !== 0 && (dJaw ? dJaw[i] > 0 : inJaw(labels[i]) || jw[i] > 0);
      const byEye = (st.eyeYaw !== 0 || st.eyePitch !== 0) && (dEye ? dEye[i] > 0 : false);
      if (!byJaw && !byEye) {
        outside++;
        worst = Math.max(worst, d);
        outLabels.set(labels[i], (outLabels.get(labels[i]) ?? 0) + 1);
      }
    }
    const statuses: CheckStatus[] = [outside === 0 ? 'PASS' : 'FAIL'];
    const parts: string[] = [];
    if (hasComponent(ex, 'eyes') && st.bones['eye.L'] && st.bones['eye.R']) {
      const side = (ex.doc.static.eyes as { side?: string[] }).side ?? [];
      for (const s of ['L', 'R']) {
        const e = rigidError(
          ex,
          'eyes',
          `eye.${s}`,
          neutral,
          st.name,
          side.flatMap((x, i) => (x === s ? [i] : [])),
        );
        statuses.push(rigidStatus(e));
        parts.push(`eyes.${s} vs eye bone ${mm(e)} mm (${rigidStatus(e)})`);
      }
    }
    for (const c of ['hair', 'brows'] as const) {
      if (!hasComponent(ex, c)) continue;
      const e = rigidError(ex, c, 'head', neutral, st.name);
      const w = driverWeights(ex, c, 'jawChain');
      const weighted = w ? w.filter((x) => x > 0).length : null;
      statuses.push(rigidStatus(e));
      parts.push(`${c} vs head ${mm(e)} mm (${rigidStatus(e)}${weighted ? `; ${weighted} vertices carry jaw-chain weight` : ''})`);
    }
    if (hasComponent(ex, 'lashes')) {
      const L0 = positions(ex, neutral, 'lashes'),
        L1 = positions(ex, st.name, 'lashes');
      const we = driverWeights(ex, 'lashes', 'eyes');
      let bad = 0,
        mx = 0;
      for (let i = 0; i < L0.length / 3; i++) {
        const d = dist3(vertex(L0, i), vertex(L1, i));
        if (d <= MOVE_EPS) continue;
        const allowed = (st.eyeYaw !== 0 || st.eyePitch !== 0) && (we ? we[i] > 0 : true);
        if (!allowed) {
          bad++;
          mx = Math.max(mx, d);
        }
      }
      statuses.push(bad ? 'FAIL' : 'PASS');
      parts.push(`lashes moved outside the eye bones' weight ${bad}${bad ? ` (≤ ${mm(mx)} mm)` : ''}`);
    }
    const status: CheckStatus = statuses.includes('FAIL') ? 'FAIL' : statuses.includes('PARTIAL') ? 'PARTIAL' : 'PASS';
    out.push({
      id: `rig.scope.${st.name}`,
      status,
      value: outside,
      limit: 0,
      unit: 'skin vertices moved outside the scope',
      detail: `${st.name} (jaw ${st.jaw}°, eye yaw ${st.eyeYaw}°, pitch ${st.eyePitch}°): ${moved} skin vertices moved > 0.01 mm, ${outside} without the driven bones' weight${dJaw ? '' : ' (no driver weights in this export: jaw-chain labels and the jaw group used)'}${outside ? ` (labels ${[...outLabels].map(([l, n]) => `${l}×${n}`).join(', ')}; up to ${mm(worst)} mm)` : ''}; rigid parts: ${parts.join(', ') || 'none'} (PASS ≤ ${RIGID_LIMITS.pass} mm, PARTIAL ≤ ${RIGID_LIMITS.partial} mm)`,
    });
  }
  return out;
}

/** Contracts, axes and scopes of one export in one list of checks. */
export function rigChecks(ex: HeadExport, fallbackRig?: RigLike): DetailCheck[] {
  const rig = rigOfExport(ex);
  const out: DetailCheck[] = RIG_CONTRACTS.map((c) => {
    const r = checkRigContract(c, rig);
    const expectedAbsent = c.id === 'hair-strands';
    return {
      id: `rig.contract.${c.id}`,
      status: expectedAbsent && r.status === 'FAIL' ? 'NOT TESTED' : r.status,
      value: r.problems.length,
      limit: 0,
      unit: 'problems',
      detail: expectedAbsent
        ? `strand-bone hair rig: ${r.problems.join('; ') || 'present'} (not expected on a MakeHuman rig: hair is rigid to the head in Part V)`
        : r.problems.length
          ? r.problems.join('; ')
          : `${c.required.length} required bones present with their parents${r.optionalMissing.length ? `; optional absent: ${r.optionalMissing.join(', ')}` : ''}`,
    };
  });
  const ax = compareExportAxes(ex, fallbackRig);
  out.push({
    id: 'rig.axes',
    status: ax.status,
    value: ax.problems.length,
    limit: 0,
    unit: 'problems',
    detail: `export axes jaw ${ax.exported.jaw}, eyeYaw ${ax.exported.eyeYaw}, eyePitch ${ax.exported.eyePitch}; rest-matrix axes jaw ${ax.geometric.jaw}, eyeYaw ${ax.geometric.eyeYaw}, eyePitch ${ax.geometric.eyePitch}${ax.problems.length ? `; ${ax.problems.join('; ')}` : ''}`,
  });
  // the jaw and eye ranges of the contracts against the states the export holds
  for (const st of ex.doc.states) {
    const bad: string[] = [];
    const r = JAW_CONTRACT.ranges.jaw;
    if (st.jaw < r.min || st.jaw > r.max) bad.push(`jaw ${st.jaw}° outside ${r.min}–${r.max}`);
    const y = EYE_CONTRACT.ranges.eyeYaw,
      p = EYE_CONTRACT.ranges.eyePitch;
    if (st.eyeYaw < y.min || st.eyeYaw > y.max) bad.push(`eye yaw ${st.eyeYaw}° outside ${y.min}–${y.max}`);
    if (st.eyePitch < p.min || st.eyePitch > p.max) bad.push(`eye pitch ${st.eyePitch}° outside ${p.min}–${p.max}`);
    if (bad.length) out.push({ id: `rig.range.${st.name}`, status: 'FAIL', detail: bad.join('; ') + ' (provisional ranges)' });
  }
  out.push(...checkDeformationScopes(ex));
  return out;
}
