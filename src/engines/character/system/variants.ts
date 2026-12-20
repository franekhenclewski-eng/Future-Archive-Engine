/**
 * Identity variants, change history, rollback and dependency-aware invalidation (internal Stage 2 Part III,
 * global stage 3; docs/character-system/CHARACTER_IDENTITY_VARIANTS.md).
 *
 * A variant (`identity.variantOf: base@version`) is the same person in another configuration. Every difference from
 * the base is classified, field by field:
 *   - variant      wardrobe, equipment, posture, motion, narrative, the variant's own version: what variants are for;
 *   - declared     an identity-level change the variant declares (`identity.variantChanges`): hair style, facial
 *                  hair, skin material (roughness, not tone), age;
 *   - drift        anything else in the body, head or generation (seed, generator): an accidental identity change.
 * A variant with drift is not a variant of that base: it is reported, never accepted silently.
 *
 * History is a list of recorded versions of one identity, each with its full spec and fingerprints. A content
 * change under an unchanged version is refused; rollback returns a recorded spec exactly. Pure.
 */
import { stableJson } from '../identity.js';
import type { CharacterSpec } from './spec.js';
import { fingerprints, hash16, LAYERS, type Fingerprints, type SpecLayer } from './fingerprint.js';

export interface FieldChange {
  path: string;
  before: unknown;
  after: unknown;
}

/** Leaf differences between two JSON values, as dotted paths (arrays compared whole). */
export function diffFields(a: unknown, b: unknown, path = ''): FieldChange[] {
  if (stableJson(a) === stableJson(b)) return [];
  const obj = (x: unknown) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    return [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort().flatMap((k) => diffFields(ra[k], rb[k], path ? `${path}.${k}` : k));
  }
  return [{ path, before: a, after: b }];
}

export type ChangeClass = 'variant' | 'declared' | 'drift';
export interface ClassifiedChange extends FieldChange {
  class: ChangeClass;
  reason: string;
}

const VARIANT_PATHS = [/^wardrobe/, /^equipment/, /^posture/, /^body\.posture$/, /^motion/, /^narrative/, /^identity\.(id|version|name|variantOf|variantChanges)$/];
const DECLARABLE: Record<NonNullable<CharacterSpec['identity']['variantChanges']>[number], RegExp> = {
  hair: /^head\.hair/,
  facialHair: /^head\.facialHair/,
  skinMaterial: /^head\.skin\.roughness$/,
  age: /^body\.age$/,
};

export function classifyChanges(base: CharacterSpec, variant: CharacterSpec): ClassifiedChange[] {
  const declared = variant.identity.variantChanges ?? [];
  return diffFields(base, variant).map((c) => {
    if (VARIANT_PATHS.some((r) => r.test(c.path))) return { ...c, class: 'variant' as const, reason: 'what a variant may change' };
    const d = declared.find((k) => DECLARABLE[k].test(c.path));
    if (d) return { ...c, class: 'declared' as const, reason: `declared by identity.variantChanges (${d})` };
    const undeclared = (Object.keys(DECLARABLE) as Array<keyof typeof DECLARABLE>).find((k) => DECLARABLE[k].test(c.path));
    return {
      ...c,
      class: 'drift' as const,
      reason: undeclared ? `identity-level change not declared (add "${undeclared}" to identity.variantChanges if intended)` : 'changes the identity of the base (body, face, skin tone or generation)',
    };
  });
}

export interface VariantReport {
  base: string;
  variant: string;
  ok: boolean;
  issues: string[];
  changes: ClassifiedChange[];
  /** fingerprint of what the variant changes on top of its base */
  variantFingerprint: string;
  changedLayers: SpecLayer[];
}

export function variantReport(base: CharacterSpec, variant: CharacterSpec): VariantReport {
  const ref = `${base.identity.id}@${base.identity.version}`;
  const issues: string[] = [];
  if (variant.identity.variantOf !== ref) issues.push(`variant names ${variant.identity.variantOf ?? 'no base'}, not ${ref}`);
  const changes = classifyChanges(base, variant);
  for (const c of changes.filter((x) => x.class === 'drift')) issues.push(`${c.path}: ${c.reason}`);
  const fb = fingerprints(base).layers;
  const fv = fingerprints(variant).layers;
  const changedLayers = LAYERS.filter((l) => fb[l] !== fv[l]);
  return {
    base: ref,
    variant: `${variant.identity.id}@${variant.identity.version}`,
    ok: issues.length === 0,
    issues,
    changes,
    variantFingerprint: hash16({ base: ref, changes: changes.filter((c) => c.class !== 'variant' || !c.path.startsWith('identity.')).map((c) => [c.path, c.after]) }),
    changedLayers,
  };
}

/**
 * A variant keeps its base identity's body and head; wardrobe, equipment, posture, motion and narrative may differ,
 * and the identity-level changes the variant declares. Returns the problems (empty: a valid variant).
 */
export function variantIssues(base: CharacterSpec, variant: CharacterSpec): string[] {
  return variantReport(base, variant).issues;
}

// --- history and rollback -------------------------------------------------------------------------------------------

export interface HistoryEntry {
  version: string;
  recorded: string;
  note: string;
  specHash: string;
  fingerprints: Fingerprints;
  /** layers changed from the previous entry */
  changedLayers: SpecLayer[];
  spec: CharacterSpec;
}

export interface CharacterHistory {
  schema: '0.1.0';
  identity: string;
  entries: HistoryEntry[];
}

export function emptyHistory(id: string): CharacterHistory {
  return { schema: '0.1.0', identity: id, entries: [] };
}

/**
 * Record a spec. The same version with the same content is a no-op; the same version with different content is
 * refused (bump the version); another identity is refused.
 */
export function recordVersion(h: CharacterHistory, spec: CharacterSpec, note: string, date: string): { history: CharacterHistory; recorded: boolean } {
  if (spec.identity.id !== h.identity) throw new Error(`history of ${h.identity} cannot record ${spec.identity.id}`);
  const specHash = hash16(spec);
  const same = h.entries.find((e) => e.version === spec.identity.version);
  if (same) {
    if (same.specHash === specHash) return { history: h, recorded: false };
    throw new Error(`${spec.identity.id}@${spec.identity.version} is already recorded with other content (${same.specHash}): bump identity.version`);
  }
  const prev = h.entries[h.entries.length - 1];
  const f = fingerprints(spec);
  const changedLayers = prev ? LAYERS.filter((l) => prev.fingerprints.layers[l] !== f.layers[l]) : [...LAYERS];
  const entry: HistoryEntry = { version: spec.identity.version, recorded: date, note, specHash, fingerprints: f, changedLayers, spec: JSON.parse(JSON.stringify(spec)) };
  return { history: { ...h, entries: [...h.entries, entry] }, recorded: true };
}

/** The spec recorded for a version, exactly as it was. */
export function rollback(h: CharacterHistory, version: string): CharacterSpec {
  const e = h.entries.find((x) => x.version === version);
  if (!e) throw new Error(`${h.identity}: no recorded version ${version} (recorded: ${h.entries.map((x) => x.version).join(', ') || 'none'})`);
  if (hash16(e.spec) !== e.specHash) throw new Error(`${h.identity}@${version}: recorded spec does not match its hash (the history file was edited)`);
  return JSON.parse(JSON.stringify(e.spec));
}

// --- dependency-aware invalidation ----------------------------------------------------------------------------------

/** What depends on each spec layer (docs/GENERATION_INTEGRITY_ADAPTATION.md, artefact records). */
export const LAYER_DEPENDENTS: Record<SpecLayer, string[]> = {
  body: ['character-body (generated geometry)', 'character-appearance (fitted on the body)', 'character-grip (hand dimensions)', 'visual benchmark renders', 'approval'],
  head: ['character-body (face targets, head proxies)', 'character-appearance (hair, skin)', 'visual benchmark renders', 'approval'],
  wardrobe: ['character-appearance', 'visual benchmark renders', 'approval'],
  equipment: ['character-appearance (sockets)', 'visual benchmark renders', 'approval'],
  posture: ['shot staging (eyelines, seat heights)'],
  motion: ['shot animation (global stage 4)'],
  narrative: [],
};

export function invalidatedBy(layers: SpecLayer[]): string[] {
  return [...new Set(layers.flatMap((l) => LAYER_DEPENDENTS[l]))];
}

// --- drift between repeated generation runs -------------------------------------------------------------------------

export interface RunIdentity {
  geometryHash: string;
  proxyHash?: string;
  items?: Record<string, string>;
}

/** Repeated generation of the same request must give identical geometry; any difference is drift. */
export function generationDrift(a: RunIdentity, b: RunIdentity): string[] {
  const out: string[] = [];
  if (a.geometryHash !== b.geometryHash) out.push(`body geometry ${a.geometryHash} → ${b.geometryHash}`);
  if ((a.proxyHash ?? null) !== (b.proxyHash ?? null)) out.push(`head proxies ${a.proxyHash} → ${b.proxyHash}`);
  for (const k of new Set([...Object.keys(a.items ?? {}), ...Object.keys(b.items ?? {})]))
    if (a.items?.[k] !== b.items?.[k]) out.push(`${k} geometry ${a.items?.[k] ?? 'absent'} → ${b.items?.[k] ?? 'absent'}`);
  return out;
}
