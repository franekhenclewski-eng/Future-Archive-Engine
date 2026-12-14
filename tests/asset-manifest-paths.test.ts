import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Licence provenance ("Licences must be verifiable", CLAUDE.md): the Cycles asset manifest names, for every asset,
 * the script that fetches its third-party files (`fetch`) or the project code that generates it (`source`). A path
 * that no longer exists makes the record unverifiable, as the PoC paths left behind by the move to src/engines/cycles
 * and scripts/ did. Every `fetch` value and every `source` value that is not a URL must start with a tracked file
 * (`fetch` may carry arguments after the script, e.g. `scripts/fetch-makehuman.sh --appearance`).
 */
const MANIFEST = 'src/engines/cycles/assets.manifest.json';

interface Asset {
  id: string;
  kind?: string;
  source?: string;
  fetch?: string;
  files?: { path: string }[];
}

const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean));
const assets = (JSON.parse(readFileSync(MANIFEST, 'utf8')) as { assets: Asset[] }).assets;

const IS_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Every `fetch` / non-URL `source` whose first word is not a tracked file, as `id.field: value`. */
function untrackedReferences(list: Asset[], files: Set<string>): string[] {
  const out: string[] = [];
  for (const a of list)
    for (const field of ['fetch', 'source'] as const) {
      const value = a[field];
      if (value === undefined || (field === 'source' && IS_URL.test(value))) continue;
      const file = value.trim().split(/\s+/)[0];
      if (!files.has(file)) out.push(`${a.id}.${field}: ${value}`);
    }
  return out;
}

/** Assets with third-party files but no fetch script: their files could not be reproduced or checked. */
const unfetchable = (list: Asset[]): string[] => list.filter((a) => (a.files ?? []).length > 0 && !a.fetch).map((a) => a.id);

describe('asset manifest provenance paths', () => {
  it('the manifest lists assets', () => {
    expect(assets.length).toBeGreaterThan(0);
  });

  it('every fetch script and every non-URL source is a tracked file', () => {
    expect(untrackedReferences(assets, tracked)).toEqual([]);
  });

  it('every asset with third-party files names the script that fetches them', () => {
    expect(unfetchable(assets)).toEqual([]);
  });

  it('negative control: a moved script or source file is reported, URLs and script arguments are not', () => {
    const files = new Set(['scripts/fetch-makehuman.sh', 'src/engines/cycles/blender/costume.py']);
    const fake: Asset[] = [
      { id: 'ok-url', source: 'https://example.com/pack.zip', fetch: 'scripts/fetch-makehuman.sh --appearance', files: [{ path: 'a' }] },
      { id: 'ok-code', kind: 'generated', source: 'src/engines/cycles/blender/costume.py' },
      { id: 'moved-fetch', source: 'https://example.com/x', fetch: 'poc/character-visual/fetch_assets.sh', files: [{ path: 'b' }] },
      { id: 'moved-source', kind: 'generated', source: 'poc/character-visual/blender/costume.py' },
      { id: 'moved-fetch-args', fetch: 'scripts/fetch_missing.sh --appearance' },
      { id: 'no-fetch', source: 'https://example.com/y', files: [{ path: 'c' }] },
    ];
    expect(untrackedReferences(fake, files)).toEqual([
      'moved-fetch.fetch: poc/character-visual/fetch_assets.sh',
      'moved-source.source: poc/character-visual/blender/costume.py',
      'moved-fetch-args.fetch: scripts/fetch_missing.sh --appearance',
    ]);
    expect(unfetchable(fake)).toEqual(['no-fetch']);
  });
});
