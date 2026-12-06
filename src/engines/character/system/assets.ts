/**
 * Character asset licence and integrity policy (docs/character-system/ASSET_LIBRARY.md). Every external asset the
 * character system may use (body meshes, morph targets, rigs, textures, hair, garment patterns, motion) is recorded
 * with its source, licence, evidence, commercial-use eligibility, version and file hashes, and this policy decides
 * whether it may be used. Being publicly downloadable is never enough.
 *
 * The records follow the existing manifest (src/engines/cycles/assets.manifest.json); the policy applies to it as is.
 */

/** Licences accepted without further review (SPDX ids). Attribution licences add a credit obligation. */
export const ACCEPTED_LICENCES: Record<string, { attribution: boolean }> = {
  'CC0-1.0': { attribution: false },
  MIT: { attribution: true },
  'BSD-2-Clause': { attribution: true },
  'BSD-3-Clause': { attribution: true },
  'Apache-2.0': { attribution: true },
  'CC-BY-4.0': { attribution: true },
  'OFL-1.1': { attribution: true },
};

/** Never accepted for character assets: non-commercial, no-derivatives, share-alike on assets, unknown. */
export const REFUSED_LICENCE = /(^|-)(NC|ND)(-|$)|unknown|proprietary|all rights reserved|editorial/i;

export interface AssetFile {
  path: string;
  sha256: string;
  size?: number;
}

export interface AssetRecord {
  id: string;
  name: string;
  version: string;
  kind: string;
  source: string;
  licence: string;
  licenceEvidence?: string;
  commercialUse: string;
  files?: AssetFile[];
  dependsOn?: string[];
}

/** Kinds that are not third-party content: project code, the tools, licence texts. */
const NOT_THIRD_PARTY = new Set(['generated', 'tool', 'licence-text']);

export function assetPolicyIssues(a: AssetRecord): string[] {
  if (NOT_THIRD_PARTY.has(a.kind)) return [];
  const out: string[] = [];
  if (REFUSED_LICENCE.test(a.licence)) out.push(`${a.id}: licence "${a.licence}" is not allowed for character assets`);
  else if (!ACCEPTED_LICENCES[a.licence]) out.push(`${a.id}: licence "${a.licence}" is not on the accepted list; it needs a review and the owner's approval`);
  if (!a.licenceEvidence) out.push(`${a.id}: no licence evidence (where the licence is stated)`);
  if (!/^yes\b/.test(a.commercialUse)) out.push(`${a.id}: commercial use is not confirmed ("${a.commercialUse}")`);
  if (!a.source) out.push(`${a.id}: no source`);
  if (!a.files?.length) out.push(`${a.id}: no files listed`);
  for (const f of a.files ?? []) {
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) out.push(`${a.id}: ${f.path} has no sha256`);
    if (!f.path.startsWith('assets/cache/')) out.push(`${a.id}: ${f.path} must live under assets/cache/ (downloaded assets stay out of git)`);
  }
  return out;
}

/** The credit lines a production must carry for the assets it uses. */
export function attributions(records: AssetRecord[]): string[] {
  return records.filter((a) => ACCEPTED_LICENCES[a.licence]?.attribution).map((a) => `${a.name} (${a.source}), ${a.licence}`);
}
