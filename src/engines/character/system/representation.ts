/**
 * Shared character representation (docs/character-system/ARCHITECTURE.md §Renderer integration): a spec resolved
 * into one renderer-independent assembly that every backend adapter reads, so no generation logic is duplicated per
 * renderer.
 *
 *   resolve(spec) →
 *     body       skeletal form (spec, pinned foundation, or drawn from the seed), proportions in metres
 *     sockets    equipment mount points in the character frame (+Y up, +Z forward, +X the character's left;
 *                feet on y = 0, reference pose P0)
 *     items      every building block with its component record, colours, materials, parameters and socket
 *     face       the face visibility the blocks produce, per backend
 *     issues     structural problems: unknown blocks, slot/layer conflicts, socket conflicts, palette, material and
 *                parameter errors, face consistency, implausible proportions
 *     build      per backend: whether it can build the character today, and what it cannot build
 *
 * Deterministic: the same spec gives the same assembly (the seed is the only source of variation).
 * Structural checks do not prove visual quality: fit, penetration and appearance are measured on built geometry
 * and reviewed by a person (gate.ts).
 */
import { materials as materialPresets } from '../../../core/look/index.js';
import { foundationFor, proportionIssues, proportions, type Proportions } from './anthropometry.js';
import { component, LAYERS, SOCKETS, type CharacterComponent, type Region, type Socket } from './components.js';
import { fingerprints, type Fingerprints } from './fingerprint.js';
import { legacyIssues } from './legacy.js';
import type { CharacterSpec, ItemSpec } from './spec.js';

export type Backend = 'threejs' | 'cycles';
export const BACKENDS: Backend[] = ['threejs', 'cycles'];
export type Vec3 = [number, number, number];

export interface ResolvedItem {
  ref: string;
  role: 'wardrobe' | 'equipment';
  spec: ItemSpec;
  component?: CharacterComponent;
  socket?: Socket;
  backends: Backend[];
}

export interface AssemblyIssue {
  severity: 'error' | 'warning';
  area: 'component' | 'layering' | 'socket' | 'palette' | 'material' | 'param' | 'face' | 'proportions' | 'coverage';
  message: string;
}

export interface BuildReport {
  support: 'native' | 'approximate' | 'none';
  /** blocks this backend cannot build */
  missing: string[];
  /** what this backend draws differently from the representation */
  notes: string[];
}

export interface CharacterAssembly {
  identity: { id: string; name: string; version: string };
  fingerprints: Fingerprints;
  body: { skeletalForm: number; skeletalFormSource: 'spec' | 'foundation' | 'seed'; proportions: Proportions };
  sockets: Record<Socket, Vec3>;
  items: ResolvedItem[];
  face: Record<Backend, 'visible' | 'partial' | 'covered'>;
  issues: AssemblyIssue[];
  build: Record<Backend, BuildReport>;
}

/** mulberry32: a small, well-known deterministic PRNG (seed → [0, 1)). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Skeletal form left open: drawn from the seed. Human skeletal form is bimodal on this axis, so the draw picks an end
 * and a small spread towards the middle (|N(0, 0.12)|, Box–Muller), not a uniform value.
 */
export function drawSkeletalForm(seed: number): number {
  const r = rng(seed ^ 0x5eed);
  const end = r() < 0.5 ? 0 : 1;
  const n = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const d = Math.min(Math.abs(n) * 0.12, 0.45);
  return Math.round((end ? 1 - d : d) * 1000) / 1000;
}

/** Mount points from the proportions (character frame, P0). */
export function bodySockets(p: Proportions): Record<Socket, Vec3> {
  const H = p.height;
  const { eye, chin, shoulder, hip, knee } = p.heights;
  const sw = p.widths.shoulder;
  const hw = p.widths.hip;
  const depth = 0.055 * H * (1 + 0.35 * p.girth.torso);
  const chest = hip + 0.62 * (shoulder - hip);
  const waist = hip + 0.3 * (shoulder - hip);
  const wrist = shoulder - p.segments.upperArm - p.segments.forearm;
  const r = (x: number) => Math.round(x * 1e4) / 1e4;
  const v = (x: number, y: number, z: number): Vec3 => [r(x), r(y), r(z)];
  return {
    'head-top': v(0, H, 0),
    face: v(0, eye, 0.045 * H),
    neck: v(0, (chin + shoulder) / 2, 0),
    chest: v(0, chest, depth),
    back: v(0, chest, -depth),
    waist: v(0, waist, 0),
    'hip-l': v(hw, hip, 0),
    'hip-r': v(-hw, hip, 0),
    'shoulder-l': v(sw, shoulder, 0),
    'shoulder-r': v(-sw, shoulder, 0),
    'wrist-l': v(sw + 0.01 * H, wrist, 0),
    'wrist-r': v(-sw - 0.01 * H, wrist, 0),
    'knee-l': v(hw * 0.9, knee, 0.012 * H),
    'knee-r': v(-hw * 0.9, knee, 0.012 * H),
    'thigh-l': v(hw, (hip + knee) / 2, 0.02 * H),
    'thigh-r': v(-hw, (hip + knee) / 2, 0.02 * H),
  };
}

const FACE_RANK = { visible: 0, partial: 1, covered: 2 } as const;

function itemFace(c: CharacterComponent, i: ItemSpec): 'none' | 'partial' | 'covered' {
  if (typeof c.face === 'string') return c.face;
  const v = String(i.params?.[c.face.param] ?? '');
  return c.face.covered.includes(v) ? 'covered' : c.face.partial.includes(v) ? 'partial' : 'none';
}

export function resolve(spec: CharacterSpec): CharacterAssembly {
  const issues: AssemblyIssue[] = [];
  const err = (area: AssemblyIssue['area'], message: string) => issues.push({ severity: 'error', area, message });
  const warn = (area: AssemblyIssue['area'], message: string) => issues.push({ severity: 'warning', area, message });

  // body
  const pinned = spec.body.foundation?.params.gender;
  const skeletalForm = spec.body.skeletalForm ?? pinned ?? drawSkeletalForm(spec.generation.seed);
  const source = spec.body.skeletalForm !== undefined ? 'spec' : pinned !== undefined ? 'foundation' : 'seed';
  const prop = proportions({ ...spec.body, skeletalForm }, foundationFor(spec.generation.generator));
  for (const p of proportionIssues(prop, spec.body.variation)) issues.push({ severity: p.severity, area: 'proportions', message: p.message });

  // items
  const items: ResolvedItem[] = [];
  const add = (role: ResolvedItem['role'], i: ItemSpec) => {
    const c = component(i.component);
    const backends = (i.renderers ?? ['threejs', 'cycles']) as Backend[];
    if (!c) {
      err('component', `unknown building block ${i.component}`);
      items.push({ ref: i.component, role, spec: i, backends });
      return;
    }
    if (role === 'wardrobe' && c.kind === 'equipment') err('component', `${i.component} is equipment, listed under wardrobe`);
    if (role === 'equipment' && c.kind !== 'equipment') err('component', `${i.component} is a ${c.kind}, listed under equipment`);
    for (const k of Object.keys(i.colors ?? {})) if (!c.palette.includes(k)) err('palette', `${i.component} has no colour slot "${k}" (slots: ${c.palette.join(', ') || 'none'})`);
    if (c.palette.length && !i.colors?.[c.palette[0]]) err('palette', `${i.component} needs the colour "${c.palette[0]}"`);
    for (const [slot, ref] of Object.entries(i.materials ?? {})) {
      if (!c.materialSlots.includes(slot)) err('material', `${i.component} has no material slot "${slot}"`);
      if (!materialPresets.get(ref)) err('material', `${i.component}: unknown material preset ${ref}`);
    }
    for (const [k, v] of Object.entries(i.params ?? {})) {
      const d = c.params[k];
      if (!d) err('param', `${i.component} has no parameter "${k}"`);
      else if (d.type === 'enum' && !d.values!.includes(String(v))) err('param', `${i.component}: ${k} = ${v} is not one of ${d.values!.join(', ')}`);
      else if (d.type === 'number' && (typeof v !== 'number' || v < d.range![0] || v > d.range![1])) err('param', `${i.component}: ${k} = ${v} is outside ${d.range!.join('–')}`);
      else if (d.type === 'boolean' && typeof v !== 'boolean') err('param', `${i.component}: ${k} must be true or false`);
    }
    let socket: Socket | undefined;
    if (c.kind === 'equipment') {
      socket = (i.mount ?? c.socket?.default) as Socket | undefined;
      if (i.mount && !(SOCKETS as readonly string[]).includes(i.mount)) err('socket', `${i.component}: unknown socket ${i.mount}`);
    } else if (i.mount) err('socket', `${i.component} is not mounted equipment`);
    items.push({ ref: i.component, role, spec: i, component: c, socket, backends });
  };
  spec.wardrobe.forEach((i) => add('wardrobe', i));
  spec.equipment.forEach((i) => add('equipment', i));

  const face = {} as Record<Backend, 'visible' | 'partial' | 'covered'>;
  for (const b of ['threejs', 'cycles'] as Backend[]) {
    const mine = items.filter((x) => x.component && x.backends.includes(b));
    // layering: two blocks may share a region only on different layers
    const taken = new Map<string, string>();
    for (const x of mine.filter((m) => m.component!.layer)) {
      for (const r of x.component!.covers) {
        const key = `${r}/${x.component!.layer}`;
        const prev = taken.get(key);
        if (prev && prev !== x.ref) err('layering', `${b}: ${x.ref} and ${prev} both occupy ${r} on the ${x.component!.layer} layer`);
        else taken.set(key, x.ref);
      }
    }
    // sockets
    const mounted = new Map<string, ResolvedItem[]>();
    for (const x of mine.filter((m) => m.socket)) mounted.set(x.socket!, [...(mounted.get(x.socket!) ?? []), x]);
    for (const [s, xs] of mounted)
      if (xs.length > 1 && xs.some((x) => x.component!.socket?.exclusive)) err('socket', `${b}: ${xs.map((x) => x.ref).join(' and ')} share the ${s} socket, which one of them needs alone`);
    // coverage
    const covered = new Set<Region>(mine.flatMap((x) => (x.component!.kind === 'equipment' ? [] : x.component!.covers)));
    if (mine.length) for (const r of ['torso', 'pelvis'] as Region[]) if (!covered.has(r)) warn('coverage', `${b}: nothing covers the ${r}`);
    // face
    const rank = Math.max(0, ...mine.map((x) => FACE_RANK[itemFace(x.component!, x.spec) === 'none' ? 'visible' : (itemFace(x.component!, x.spec) as 'partial' | 'covered')]));
    face[b] = (['visible', 'partial', 'covered'] as const)[rank];
    if (mine.length && FACE_RANK[face[b]] > FACE_RANK[spec.head.face]) err('face', `${b}: the head is specified as ${spec.head.face} but the blocks make it ${face[b]}`);
    if (mine.length && spec.head.face === 'covered' && face[b] !== 'covered') warn('face', `${b}: the head is specified as covered but no block covers the face`);
  }

  // build reports: what each backend can make of this character today
  const build = {} as Record<Backend, BuildReport>;
  for (const b of BACKENDS) {
    const mine = items.filter((x) => x.backends.includes(b));
    const missing = mine.filter((x) => !x.component || x.component.build[b] === 'none').map((x) => x.ref);
    const approx = mine.filter((x) => x.component?.build[b] === 'approximate').map((x) => x.ref);
    const notes: string[] = [];
    if (b === 'threejs') {
      notes.push('procedural body from height, build and frame: skeletal form, muscularity and segment variation are not drawn yet');
      for (const l of legacyIssues(spec)) if (!missing.length) notes.push(l);
    } else {
      notes.push(spec.body.foundation ? 'MakeHuman body from the pinned macro parameters' : 'MakeHuman body mapped from skeletal form, muscularity and build; segment variation is not applied yet');
    }
    const drawable = b === 'threejs' ? legacyIssues(spec).length === 0 : mine.some((x) => x.component?.id === 'sealed-suit');
    build[b] = { support: missing.length || !drawable ? 'none' : 'approximate', missing, notes: [...notes, ...approx.map((r) => `${r} is approximate`)] };
  }

  return {
    identity: { id: spec.identity.id, name: spec.identity.name, version: spec.identity.version },
    fingerprints: fingerprints(spec),
    body: { skeletalForm, skeletalFormSource: source, proportions: prop },
    sockets: bodySockets(prop),
    items,
    face,
    issues,
    build,
  };
}

export { LAYERS };
