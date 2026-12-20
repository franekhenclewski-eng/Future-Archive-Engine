/**
 * Asset registry (internal Stage 2 Part III, global stage 3; docs/character-system/ASSET_ADAPTER_ARCHITECTURE.md,
 * ASSET_VALIDATION.md, ASSET_PROVENANCE.md).
 *
 * One record per external or generated resource the character system may use: what it is (category, type, format),
 * where it comes from (source, licence, provider adapter and its settings), what it consists of (files with sha256),
 * what it needs (dependencies), where it stands (lifecycle status) and a fingerprint of all of that. The registry is
 * built from the committed manifest (src/engines/cycles/assets.manifest.json) and the catalogs that point into it
 * (the appearance catalog); nothing in it is downloaded or executed.
 *
 * Providers are adapters: an external library is reached only through its adapter (provider id + version), which
 * converts it into FAE's own schemas. Replacing a provider makes a new record that must be validated again; nothing
 * outside the adapter knows the provider's formats.
 */
import { hash16 } from '../../../core/generation/artifact.js';
import { ACCEPTED_LICENCES, assetPolicyIssues, type AssetRecord } from './assets.js';
import { APPEARANCE_CATALOG, type CatalogItem } from './appearance.js';

export const ASSET_CATEGORIES = ['anatomy', 'morph', 'rig', 'clothing', 'footwear', 'headwear', 'hair', 'face-part', 'skin', 'material', 'prop', 'tool', 'procedural', 'licence-text'] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

/**
 * Lifecycle, in order. A record moves forward one step at a time (or to `rejected`/`deprecated`); only `integrated`
 * and `approved` records are available to a production, and only if the registry has no error about them.
 */
export const ASSET_STATUS = ['catalogued', 'licence-verified', 'acquired', 'validated', 'integrated', 'approved', 'deprecated', 'rejected'] as const;
export type AssetStatus = (typeof ASSET_STATUS)[number];
const ORDER: Record<AssetStatus, number> = Object.fromEntries(ASSET_STATUS.map((s, i) => [s, i])) as Record<AssetStatus, number>;

/** A provider adapter: the only code that knows an external format. */
export interface ProviderAdapter {
  id: string;
  version: string;
  categories: AssetCategory[];
  formats: string[];
  /** where the conversion into FAE's schema lives */
  code: string;
  /** what the adapter reads and what it refuses to execute */
  reads: string;
  ignores: string;
}

export const PROVIDERS: Record<string, ProviderAdapter> = {
  'makehuman-mesh': {
    id: 'makehuman-mesh',
    version: '1.5.0',
    categories: ['anatomy', 'rig', 'morph'],
    formats: ['obj', 'target', 'mhskel', 'mhw'],
    code: 'src/engines/character/generation/blender/body_gen.py (mh-skeletal provider)',
    reads: 'vertex positions, faces, UVs, groups; target offsets; joint vertex sets; vertex weights',
    ignores: 'nothing executable exists in these formats; unknown lines are an error',
  },
  'makehuman-proxy': {
    id: 'makehuman-proxy',
    version: '0.1.0',
    categories: ['clothing', 'footwear', 'headwear', 'hair', 'face-part', 'skin'],
    formats: ['mhclo', 'mhmat', 'obj', 'png'],
    code: 'src/engines/character/system/asset-import.ts (validation), appearance_gen.py (fitting)',
    reads: 'fitting references, weights and offsets; delete_verts as a render mask; diffuse/normal texture names',
    ignores: 'shader, shaderParam, shaderConfig, mtllib, vertexboneweights_file (listed per asset as ignored)',
  },
  'fae-procedural': {
    id: 'fae-procedural',
    version: '1.0.0',
    categories: ['procedural', 'material', 'prop', 'clothing'],
    formats: ['code'],
    code: 'src/engines/render (Three.js builders), src/engines/cycles (Blender builders)',
    reads: 'FAE specs only',
    ignores: '—',
  },
  'reference-document': {
    id: 'reference-document',
    version: '1.0.0',
    categories: ['licence-text'],
    formats: ['md', 'txt'],
    code: 'none: kept as evidence, never parsed',
    reads: 'nothing',
    ignores: 'everything (a document, not content)',
  },
  'blender-tool': {
    id: 'blender-tool',
    version: '5.0.1',
    categories: ['tool'],
    formats: ['binary'],
    code: 'config/blender.json (roles), scripts/setup-blender.sh',
    reads: 'runs FAE scripts with --factory-startup; no add-ons, no autoexec scripts',
    ignores: 'scripts embedded in .blend files (never opened)',
  },
};

export interface RegistryFile {
  path: string;
  sha256: string;
  size?: number;
}

export interface RegistryEntry {
  id: string;
  name: string;
  category: AssetCategory;
  type: string;
  format: string[];
  version: string;
  status: AssetStatus;
  source: { url: string; package?: string; author?: string };
  licence: { spdx: string; commercialUse: string; evidence?: string; attribution: boolean };
  provider: { id: string; version: string; settings?: Record<string, unknown> };
  /** the record this one is a part of (an item in a pack): its files are a subset of the pack's */
  partOf?: string;
  files: RegistryFile[];
  dependsOn: string[];
  /** how it enters a character: fitted proxy, morph target, rig, render material, prop builder... */
  integration: string;
  fingerprint: string;
}

/** Fingerprint of a record: its content (file hashes), version and the adapter that converts it, with its settings. */
export function entryFingerprint(e: Omit<RegistryEntry, 'fingerprint'>): string {
  return hash16({
    id: e.id,
    version: e.version,
    provider: e.provider,
    files: [...e.files].sort((a, b) => a.path.localeCompare(b.path)).map((f) => [f.path, f.sha256]),
    dependsOn: [...e.dependsOn].sort(),
  });
}

const KIND_CATEGORY: Record<string, AssetCategory> = {
  mesh: 'anatomy',
  'skeleton+weights': 'rig',
  'morph-targets': 'morph',
  'licence-text': 'licence-text',
  tool: 'tool',
  generated: 'procedural',
  'proxy-meshes': 'face-part',
  'proxy-meshes+textures': 'clothing',
};

const KIND_PROVIDER: Record<string, string> = {
  mesh: 'makehuman-mesh',
  'skeleton+weights': 'makehuman-mesh',
  'morph-targets': 'makehuman-mesh',
  'proxy-meshes': 'makehuman-proxy',
  'proxy-meshes+textures': 'makehuman-proxy',
  tool: 'blender-tool',
  'licence-text': 'reference-document',
  generated: 'fae-procedural',
};

const CATALOG_CATEGORY: Record<CatalogItem['kind'], AssetCategory> = { garment: 'clothing', shoes: 'footwear', headwear: 'headwear', hair: 'hair' };

export interface ManifestFile {
  path: string;
  sha256: string;
  size?: number;
}
export interface ManifestAsset extends AssetRecord {
  files?: ManifestFile[];
}

/**
 * The status a manifest record has earned: a pinned, policy-clean third-party record is integrated (it is used). A
 * pack whose items are catalogued separately (the appearance pack) is only validated: its items are opt-in and no
 * production uses them, so the pack is not available to productions either.
 */
function manifestStatus(a: ManifestAsset, catalogPack: boolean): AssetStatus {
  if (a.kind === 'licence-text') return 'integrated';
  if (assetPolicyIssues(a).length) return 'catalogued';
  return catalogPack ? 'validated' : 'integrated';
}

/**
 * Build the registry from the manifest and the appearance catalog. Appearance items become records of their own,
 * `partOf` the pack they were acquired in, with the pack files under their directory; they are `validated` (the
 * asset-import checks pass for them, tests/appearance.test.ts) but not `integrated`: no production uses them.
 */
export function buildRegistry(manifest: { assets: ManifestAsset[] }, catalog: CatalogItem[] = APPEARANCE_CATALOG): RegistryEntry[] {
  const out: RegistryEntry[] = [];
  for (const a of manifest.assets) {
    const provider = KIND_PROVIDER[a.kind] ?? 'unknown';
    const e: Omit<RegistryEntry, 'fingerprint'> = {
      id: a.id,
      name: a.name,
      category: KIND_CATEGORY[a.kind] ?? 'procedural',
      type: a.kind,
      format: [...new Set((a.files ?? []).map((f) => f.path.split('.').pop()!.toLowerCase()))].sort(),
      version: a.version,
      status: manifestStatus(a, a.id === 'mh-appearance-pack' && catalog.length > 0),
      source: { url: a.source },
      licence: { spdx: a.licence, commercialUse: a.commercialUse, ...(a.licenceEvidence ? { evidence: a.licenceEvidence } : {}), attribution: ACCEPTED_LICENCES[a.licence]?.attribution ?? false },
      provider: { id: provider, version: PROVIDERS[provider]?.version ?? 'n/a' },
      files: (a.files ?? []).map((f) => ({ path: f.path, sha256: f.sha256, ...(f.size !== undefined ? { size: f.size } : {}) })),
      dependsOn: a.dependsOn ?? [],
      integration: a.kind === 'tool' ? 'build tool' : a.kind === 'generated' ? 'FAE code' : 'pinned file under assets/cache',
    };
    out.push({ ...e, fingerprint: entryFingerprint(e) });
  }
  const pack = manifest.assets.find((a) => a.id === 'mh-appearance-pack');
  for (const c of catalog) {
    const dir = `assets/cache/makehuman/proxies/${c.mhclo.split('/').slice(0, -1).join('/')}/`;
    const e: Omit<RegistryEntry, 'fingerprint'> = {
      id: `appearance/${c.id}`,
      name: `${c.id} (${c.kind}, layer ${c.layer})`,
      category: CATALOG_CATEGORY[c.kind],
      type: c.kind,
      format: ['mhclo', 'mhmat', 'obj', 'png'],
      version: pack?.version ?? 'unpinned',
      status: pack ? 'validated' : 'catalogued',
      source: { url: c.source },
      licence: { spdx: c.licence, commercialUse: pack?.commercialUse ?? 'unconfirmed', ...(pack?.licenceEvidence ? { evidence: pack.licenceEvidence } : {}), attribution: false },
      provider: { id: 'makehuman-proxy', version: PROVIDERS['makehuman-proxy']!.version, settings: { layer: c.layer } },
      ...(pack ? { partOf: pack.id } : {}),
      files: (pack?.files ?? []).filter((f) => f.path.startsWith(dir)).map((f) => ({ path: f.path, sha256: f.sha256, ...(f.size !== undefined ? { size: f.size } : {}) })),
      dependsOn: ['mh-base-mesh'],
      integration: 'fitted proxy (appearance stage, opt-in)',
    };
    out.push({ ...e, fingerprint: entryFingerprint(e) });
  }
  return out;
}

export interface RegistryIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

/**
 * Integrity of the registry: identifiers, providers, dependencies, licences, lifecycle, files and duplicate content.
 * Identical files in two records that are not a pack and its part are reported (info): two catalog items sharing
 * geometry are one asset with two materials.
 */
export function registryIssues(entries: RegistryEntry[], manifest?: { assets: ManifestAsset[] }): RegistryIssue[] {
  const out: RegistryIssue[] = [];
  const byId = new Map<string, RegistryEntry>();
  for (const e of entries) {
    if (byId.has(e.id)) out.push({ id: e.id, severity: 'error', message: 'identifier used twice' });
    byId.set(e.id, e);
  }
  for (const e of entries) {
    if (!ASSET_CATEGORIES.includes(e.category)) out.push({ id: e.id, severity: 'error', message: `unknown category ${e.category}` });
    if (!PROVIDERS[e.provider.id]) out.push({ id: e.id, severity: 'error', message: `no adapter for provider ${e.provider.id}` });
    else if (!PROVIDERS[e.provider.id]!.categories.includes(e.category) && e.category !== 'licence-text')
      out.push({ id: e.id, severity: 'error', message: `provider ${e.provider.id} does not handle ${e.category}` });
    for (const d of e.dependsOn) {
      const dep = byId.get(d);
      if (!dep) out.push({ id: e.id, severity: 'error', message: `depends on ${d}, which is not registered` });
      else if ((dep.status === 'rejected' || dep.status === 'deprecated') && ORDER[e.status] >= ORDER.integrated && ORDER[e.status] < ORDER.deprecated)
        out.push({ id: e.id, severity: 'error', message: `available, but depends on ${d}, which is ${dep.status}` });
    }
    if (e.partOf && !byId.has(e.partOf)) out.push({ id: e.id, severity: 'error', message: `part of ${e.partOf}, which is not registered` });
    if (e.fingerprint !== entryFingerprint(e)) out.push({ id: e.id, severity: 'error', message: 'fingerprint does not match the record (changed without re-registering)' });
    const third = !['tool', 'generated', 'licence-text'].includes(e.type);
    if (third && ORDER[e.status] >= ORDER['licence-verified'] && ORDER[e.status] < ORDER.deprecated) {
      const rec = manifest?.assets.find((a) => a.id === (e.partOf ?? e.id));
      if (rec) for (const m of assetPolicyIssues(rec)) out.push({ id: e.id, severity: 'error', message: m });
      if (!e.files.length) out.push({ id: e.id, severity: 'error', message: `status ${e.status} without pinned files` });
      for (const f of e.files) if (!/^[0-9a-f]{64}$/.test(f.sha256)) out.push({ id: e.id, severity: 'error', message: `${f.path}: no sha256` });
    }
  }
  // duplicate content
  const seen = new Map<string, Array<{ id: string; path: string }>>();
  for (const e of entries) for (const f of e.files) seen.set(f.sha256, [...(seen.get(f.sha256) ?? []), { id: e.id, path: f.path }]);
  for (const list of seen.values()) {
    const owners = [...new Set(list.map((x) => x.id))];
    const related = (a: string, b: string) => byId.get(a)?.partOf === b || byId.get(b)?.partOf === a;
    const paths = [...new Set(list.map((x) => x.path))];
    if (paths.length < 2) {
      // one file in a pack and in its part: expected
      if (owners.length > 1 && !owners.every((a) => owners.every((b) => a === b || related(a, b))))
        out.push({ id: owners.join(', '), severity: 'warning', message: `${paths[0]} registered by unrelated records` });
      continue;
    }
    out.push({ id: owners.join(', '), severity: 'info', message: `identical content: ${paths.join(' = ')}` });
  }
  return out;
}

/** Records a production may use: integrated or approved, with no error in the registry. */
export function availableForProduction(entries: RegistryEntry[], issues = registryIssues(entries)): RegistryEntry[] {
  const bad = new Set(issues.filter((i) => i.severity === 'error').flatMap((i) => i.id.split(', ')));
  return entries.filter((e) => (e.status === 'integrated' || e.status === 'approved') && !bad.has(e.id));
}

/** Move a record one lifecycle step (or to rejected/deprecated); anything else is refused. */
export function transition(e: RegistryEntry, to: AssetStatus, issues: RegistryIssue[] = []): RegistryEntry {
  if (to !== 'rejected' && to !== 'deprecated') {
    if (ORDER[to] !== ORDER[e.status] + 1) throw new Error(`${e.id}: ${e.status} → ${to} skips or reverses a step`);
    if (ORDER[to] >= ORDER.validated && issues.some((i) => i.severity === 'error' && i.id.split(', ').includes(e.id))) throw new Error(`${e.id}: cannot become ${to} with open errors`);
  }
  return { ...e, status: to };
}

/** Every record that depends on `id`, directly or not: what a change of `id` makes stale. */
export function dependentsOf(entries: RegistryEntry[], id: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => {
    for (const e of entries) if ((e.dependsOn.includes(x) || e.partOf === x) && !out.has(e.id)) (out.add(e.id), walk(e.id));
  };
  walk(id);
  return [...out].sort();
}

/**
 * Cache invalidation between two registry states: records whose fingerprint changed (content, version, adapter or
 * settings), records that disappeared, and everything that depends on them. A changed fingerprint under the same
 * version is reported separately: content must not change without a new version.
 */
export function staleAssets(previous: RegistryEntry[], current: RegistryEntry[]): { changed: string[]; silentlyChanged: string[]; removed: string[]; stale: string[] } {
  const cur = new Map(current.map((e) => [e.id, e]));
  const changed: string[] = [];
  const silentlyChanged: string[] = [];
  const removed: string[] = [];
  for (const p of previous) {
    const c = cur.get(p.id);
    if (!c) removed.push(p.id);
    else if (c.fingerprint !== p.fingerprint) {
      changed.push(p.id);
      if (c.version === p.version && c.provider.version === p.provider.version && JSON.stringify(c.provider.settings ?? {}) === JSON.stringify(p.provider.settings ?? {})) silentlyChanged.push(p.id);
    }
  }
  const stale = new Set<string>([...changed, ...removed]);
  for (const id of [...stale]) for (const d of dependentsOf(previous, id)) stale.add(d);
  return { changed: changed.sort(), silentlyChanged: silentlyChanged.sort(), removed: removed.sort(), stale: [...stale].sort() };
}

/**
 * Swap the provider adapter of a record (another library for the same asset role). The result is a new record at
 * status `acquired`: it has to be validated again before anything may use it.
 */
export function replaceProvider(e: RegistryEntry, provider: { id: string; version: string; settings?: Record<string, unknown> }, files: RegistryFile[]): RegistryEntry {
  if (!PROVIDERS[provider.id]) throw new Error(`no adapter for provider ${provider.id}`);
  const n: Omit<RegistryEntry, 'fingerprint'> = { ...e, provider, files, status: 'acquired' };
  delete (n as Partial<RegistryEntry>).fingerprint;
  return { ...n, fingerprint: entryFingerprint(n) };
}
