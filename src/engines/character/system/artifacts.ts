/**
 * Character results as shared artefact records (docs/UNIVERSAL_GENERATION_ARCHITECTURE.md).
 *
 * The body generator, the appearance stage and the grasp engine each keep their own report. These adapters turn a
 * report into the domain-free `ArtifactRecord` of src/core/generation, so one `ArtifactGraph` can say what a change
 * makes stale across domains: a new body makes its appearance and its grips stale, a new garment only its
 * appearance. The reports stay the source; the record is derived and carries no data the report does not have.
 *
 * Inputs are structural (the fields used), so the engine does not import the pipeline that writes the reports.
 */
import { artifactFingerprint, artifactKey, type ArtifactRecord, type GateRecord, type PhysicalValue } from '../../../core/generation/artifact.js';
import { LAYER_CLEARANCE, SKIN_OPTICS, appearanceLayers, type AppearanceCheck, type AppearanceRequest, type AppearanceResult } from './appearance.js';
import { lookArtifact } from '../../../core/look/index.js';
import type { Check } from './generation.js';
import type { GraspSolution } from './grasp.js';

/** Fingerprints of artefacts already recorded, by key: what a new record's dependencies are hashed with. */
export type KnownFingerprints = Record<string, string>;

function finish(r: Omit<ArtifactRecord, 'fingerprint'>, known: KnownFingerprints): ArtifactRecord {
  return { ...r, fingerprint: artifactFingerprint(r, (k) => known[k] ?? 'missing') };
}

const group = (id: string, checks: Array<Pick<Check, 'pass'>> | undefined): GateRecord =>
  !checks ? { id, verdict: 'not-run' } : { id, verdict: checks.every((c) => c.pass) ? 'pass' : 'fail', detail: `${checks.filter((c) => c.pass).length}/${checks.length}` };

export interface BodyReportLike {
  id: string;
  provider: { id: string; version: string; licence: string };
  request: { requestHash?: string };
  result: { geometryHash: string };
  c1: { checks: Check[] };
  c4?: { checks: Check[] };
  c10?: { checks: Check[] };
}

/** A generated body. Its version is the request hash: another request is another body. */
export function bodyArtifact(r: BodyReportLike): ArtifactRecord {
  return finish(
    {
      domain: 'character-body',
      id: r.id,
      version: r.request.requestHash ?? 'unhashed',
      generator: { id: r.provider.id, version: r.provider.version },
      inputs: { request: r.request.requestHash ?? 'unhashed', geometry: r.result.geometryHash },
      dependencies: [],
      provenance: { origin: 'generated', assets: [{ id: 'mh-base-mesh', licence: r.provider.licence }] },
      values: [],
      gates: [group('C1', r.c1.checks), group('C4', r.c4?.checks), group('C10', r.c10?.checks)],
      lifecycle: 'registered',
    },
    {},
  );
}

/** The look-library material presets a dressed body uses (its items' and its body surfaces'), as artefact records. */
export function appearanceMaterials(req: Pick<AppearanceRequest, 'items' | 'surfaces' | 'equipment'>): ArtifactRecord[] {
  const refs = new Set<string>();
  for (const e of req.equipment ?? []) {
    refs.add(e.surface.preset);
    if (e.visor) refs.add(e.visor.preset);
  }
  for (const i of req.items) if (i.surface) refs.add(i.surface.preset);
  for (const s of Object.values(req.surfaces ?? {})) if (s) refs.add(s.preset);
  return [...refs].sort().map((r) => lookArtifact(r));
}

/**
 * A dressed body: depends on the body it was fitted to and (appearance 0.3.0) on the material presets it uses. Its
 * inputs carry the geometry and look fingerprint layers, so a recolour and a refit are told apart in the index. Its
 * physical values are the layer clearances and skin optics it used.
 */
export function appearanceArtifact(
  req: AppearanceRequest,
  result: Pick<AppearanceResult, 'items'>,
  checks: AppearanceCheck[],
  bodyKey: string,
  known: KnownFingerprints,
  licences: Record<string, string> = {},
): ArtifactRecord {
  const layers = [...new Set(req.items.map((i) => (i.kind === 'hair' ? 'hair' : i.layer)))].sort() as Array<keyof typeof LAYER_CLEARANCE>;
  const values: PhysicalValue[] = [...layers.map((l) => LAYER_CLEARANCE[l]), ...(req.skin ? SKIN_OPTICS : [])];
  const failed = checks.filter((c) => !c.pass);
  const mats = appearanceMaterials(req);
  const fpLayers = appearanceLayers(req, result);
  const knownAll = { ...known, ...Object.fromEntries(mats.map((m) => [artifactKey(m), m.fingerprint])) };
  return finish(
    {
      domain: 'character-appearance',
      id: req.id,
      version: req.requestHash ?? 'unhashed',
      generator: { id: 'appearance', version: req.version },
      inputs: Object.fromEntries([
        ['request', req.requestHash ?? 'unhashed'],
        ['layer:geometry', fpLayers.geometry],
        ['layer:look', fpLayers.look],
        ...Object.entries(result.items).map(([id, it]) => [`item:${id}`, it.geometryHash]),
      ]),
      dependencies: [bodyKey, ...mats.map((m) => artifactKey(m))],
      provenance: { origin: 'generated', assets: req.items.map((i) => ({ id: `appearance/${i.id}`, licence: licences[i.id] ?? 'CC0-1.0' })) },
      values,
      gates: [{ id: 'appearance', verdict: failed.length ? 'fail' : 'pass', detail: `${checks.length - failed.length}/${checks.length}` }],
      lifecycle: 'registered',
    },
    knownAll,
  );
}

/** A solved grip. On a generated body's hand it depends on that body; the object is an input (its fingerprint). */
export function gripArtifact(sol: GraspSolution, bodyKey: string | undefined, known: KnownFingerprints): ArtifactRecord {
  return finish(
    {
      domain: 'grip',
      id: `${sol.object}:${sol.intent}`,
      version: sol.fingerprints.solution,
      generator: { id: 'grasp', version: sol.engine },
      inputs: { object: sol.fingerprints.object, hands: sol.fingerprints.hands.join(','), plan: sol.plan.hands.map((h) => `${h.side}:${h.affordance}:${h.strategy}`).join('+') },
      dependencies: bodyKey ? [bodyKey] : [],
      provenance: { origin: 'generated', assets: [] },
      values: [],
      gates: [{ id: 'grasp', verdict: sol.verdict === 'plausible' ? 'pass' : 'fail', detail: sol.verdict }],
      lifecycle: 'registered',
    },
    known,
  );
}
