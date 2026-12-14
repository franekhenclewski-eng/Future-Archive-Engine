// The appearance runner's cache (src/pipeline/appearance.ts), review of PR #1: a dressed result is reused only when the
// asset files it was built from are unchanged, not only their paths (the request hash names paths only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APPEARANCE_VERSION, type AppearanceRequest } from '../src/engines/character/system/appearance.js';
import { APPEARANCE_ASSETS_KEY_FILE, appearanceAssetsKey, reusableAppearance, type AssetProvenance } from '../src/pipeline/appearance.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-appearance-cache-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const shirt = (sha: string): AssetProvenance[] => [{ item: 'shirt', files: [{ path: 'clothes/shirt/shirt.mhclo', sha256: sha }], licence: 'CC0-1.0', ignored: [] }];
const req = (eyes?: string) => ({ ...(eyes ? { eyes } : {}) }) as unknown as AppearanceRequest;

describe('appearance cache', () => {
  it('the asset key changes when a file changes at the same path, the eye texture included', () => {
    const root = tmp();
    expect(appearanceAssetsKey(req(), shirt('a'.repeat(64)), root)).toBe(appearanceAssetsKey(req(), shirt('a'.repeat(64)), root));
    expect(appearanceAssetsKey(req(), shirt('a'.repeat(64)), root)).not.toBe(appearanceAssetsKey(req(), shirt('b'.repeat(64)), root));
    const eye = path.join(root, 'proxies', 'eyes', 'materials', 'brown_eye.png');
    fs.mkdirSync(path.dirname(eye), { recursive: true });
    fs.writeFileSync(eye, 'first');
    const k1 = appearanceAssetsKey(req('brown'), shirt('a'.repeat(64)), root);
    fs.writeFileSync(eye, 'second');
    expect(appearanceAssetsKey(req('brown'), shirt('a'.repeat(64)), root)).not.toBe(k1);
  });

  it('reuses a result only with the same request, version, Blender and asset key', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'appearance.json'), JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1' }));
    // a result written before the key existed is built again
    expect(reusableAppearance(dir, 'h', '5.0.1', 'k')).toBe(false);
    fs.writeFileSync(path.join(dir, APPEARANCE_ASSETS_KEY_FILE), 'k\n');
    expect(reusableAppearance(dir, 'h', '5.0.1', 'k')).toBe(true);
    // an asset file changed at the same path: same request hash, another key
    expect(reusableAppearance(dir, 'h', '5.0.1', 'k2')).toBe(false);
    expect(reusableAppearance(dir, 'h2', '5.0.1', 'k')).toBe(false);
    expect(reusableAppearance(dir, 'h', '4.5.0', 'k')).toBe(false);
    expect(reusableAppearance(dir, undefined, '5.0.1', 'k')).toBe(false);
    fs.rmSync(path.join(dir, 'appearance.json'));
    expect(reusableAppearance(dir, 'h', '5.0.1', 'k')).toBe(false);
  });
});
