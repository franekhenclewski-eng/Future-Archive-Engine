/**
 * Generated artefacts, shared by every generating domain (docs/UNIVERSAL_GENERATION_ARCHITECTURE.md).
 *
 * An artefact is anything FAE generates from a specification: a body, a fitted garment, a grip, later a location, a
 * lighting rig, an animation clip, a sound. Each is recorded the same way:
 *
 *   key           `domain/id@version`
 *   generator     the code that made it, with its version (a new generator version is a new artefact)
 *   inputs        named fingerprints of what it was made from (the spec section, the request, external assets)
 *   dependencies  keys of the artefacts it was built on (a garment on a body, a grip on a hand and an object)
 *   fingerprint   hash of the generator, the inputs and the dependencies' fingerprints: a change anywhere upstream
 *                 changes it (dependency-aware)
 *   provenance    generated, imported or authored; the external assets it used, by id and licence
 *   values        physical values it relies on, each with its source (PhysicalValue): nothing is silently invented
 *   gates         the checks it was judged by, and the result
 *   lifecycle     where it stands (LIFECYCLE)
 *
 * The record is deliberately small and domain-free. A domain adds its own detail in `detail`; the shared code never
 * reads it.
 */
import crypto from 'node:crypto';

/** JSON with object keys sorted at every level (the same rule as engines/character/identity.ts; core imports no engine). */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

export const hash16 = (v: unknown) => crypto.createHash('sha256').update(stableJson(v)).digest('hex').slice(0, 16);

/** Domains that generate artefacts. Their status is in DOMAIN_AUDIT (domains.ts). */
export const DOMAINS = [
  'character-body',
  'character-appearance',
  'garment',
  'hair',
  'prop',
  'grip',
  'material',
  'geometry',
  'environment',
  'location',
  'lighting',
  'camera',
  'animation',
  'physics',
  'audio',
  'effect',
  'story',
  'post',
] as const;
export type Domain = (typeof DOMAINS)[number];

/**
 * The lifecycle every artefact goes through. Steps 1–9 make it; 10–13 keep it honest after it exists. A domain may
 * skip review/approval only where nothing a person sees depends on it (a measurement).
 */
export const LIFECYCLE = [
  'requested', // 1. something asks for it (a spec, a shot)
  'specified', // 2. the request is resolved into a complete specification
  'validated', // 3. the specification passes its schema and domain rules (or is refused with a reason)
  'resolved', // 4. its dependencies exist and are current
  'generated', // 5. the generator ran
  'measured', // 6. what was made is measured (not what was asked)
  'checked', // 7. integrity gates ran on the measurements
  'registered', // 8. recorded with fingerprints and provenance
  'reviewed', // 9. a person looked at the evidence
  'approved', // 10. a person accepted it for a purpose
  'in-use', // 11. a production uses it
  'stale', // 12. something upstream changed: it must be regenerated before further use
  'retired', // 13. superseded and kept for history only
] as const;
export type LifecycleState = (typeof LIFECYCLE)[number];

/** Where a physical value comes from. `estimate` must say from what; nothing may be used without a source. */
export type ValueSource = 'measured' | 'specified' | 'literature' | 'estimate';

export interface PhysicalValue {
  name: string;
  value: number;
  unit: string;
  source: ValueSource;
  /** measured: how; literature: the reference; estimate: the basis and the uncertainty */
  basis: string;
}

export interface GateRecord {
  id: string;
  verdict: 'pass' | 'fail' | 'warn' | 'not-run' | 'awaiting-review';
  detail?: string;
}

export interface ArtifactRecord {
  domain: Domain;
  id: string;
  version: string;
  generator: { id: string; version: string };
  inputs: Record<string, string>;
  dependencies: string[];
  fingerprint: string;
  provenance: { origin: 'generated' | 'imported' | 'authored'; assets: Array<{ id: string; licence: string }> };
  values: PhysicalValue[];
  gates: GateRecord[];
  lifecycle: LifecycleState;
  detail?: unknown;
}

export const artifactKey = (a: Pick<ArtifactRecord, 'domain' | 'id' | 'version'>) => `${a.domain}/${a.id}@${a.version}`;

/** Fingerprint from the generator, the inputs and the dependencies' fingerprints (in key order). */
export function artifactFingerprint(a: Pick<ArtifactRecord, 'generator' | 'inputs' | 'dependencies'>, depFingerprint: (key: string) => string): string {
  return hash16({ generator: a.generator, inputs: a.inputs, deps: [...a.dependencies].sort().map((k) => [k, depFingerprint(k)]) });
}

/** Problems with a record as such: unsourced or unexplained physical values, gates that failed while in use. */
export function artifactIssues(a: ArtifactRecord): string[] {
  const out: string[] = [];
  for (const v of a.values) {
    if (!Number.isFinite(v.value)) out.push(`${artifactKey(a)}: ${v.name} is not a number`);
    if (!v.unit) out.push(`${artifactKey(a)}: ${v.name} has no unit`);
    if (!v.basis.trim()) out.push(`${artifactKey(a)}: ${v.name} (${v.source}) does not say where it comes from`);
  }
  const failed = a.gates.filter((g) => g.verdict === 'fail');
  if (failed.length && (a.lifecycle === 'approved' || a.lifecycle === 'in-use')) out.push(`${artifactKey(a)} is ${a.lifecycle} but fails ${failed.map((g) => g.id).join(', ')}`);
  if (a.lifecycle === 'approved' && a.gates.some((g) => g.verdict === 'awaiting-review')) out.push(`${artifactKey(a)} is approved while a gate awaits review`);
  return out;
}

/** The estimates a record relies on, for a report ("these numbers are not measured"). */
export const estimates = (a: ArtifactRecord) => a.values.filter((v) => v.source === 'estimate');
