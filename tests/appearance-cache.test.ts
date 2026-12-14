// The appearance runner's cache (src/pipeline/appearance.ts), review of PR #1: a dressed result is reused only when the
// asset files it was built from are unchanged, not only their paths (the request hash names paths only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APPEARANCE_VERSION, type AppearanceRequest } from '../src/engines/character/system/appearance.js';
import { APPEARANCE_ASSETS_KEY_FILE, APPEARANCE_HEAD_PROXIES, appearanceAssetsKey, reusableAppearance, reuseOrBuildAppearance, type AssetProvenance } from '../src/pipeline/appearance.js';

const BLENDER_DIR = path.join(import.meta.dirname, '..', 'src', 'engines', 'character', 'generation', 'blender');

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
const write = (root: string, rel: string, text: string) => {
  const f = path.join(root, 'proxies', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
/** A MakeHuman root holding the head proxies (fitting naming its mesh, the mesh, the texture) and two eye textures. */
const headRoot = () => {
  const root = tmp();
  for (const [name, mhclo, texture] of APPEARANCE_HEAD_PROXIES) {
    write(root, mhclo, `# ${name}\nname ${name}\nobj_file ${name}.obj\nverts 0\n`);
    write(root, `${path.posix.dirname(mhclo)}/${name}.obj`, `v 0 0 0\n# ${name}\n`);
    if (texture) write(root, texture, `${name} texture`);
  }
  write(root, 'eyes/materials/blue_eye.png', 'blue');
  return root;
};

describe('appearance cache', () => {
  it('names the head proxies the appearance script builds (body_gen.py PROXIES), and the request picks none', () => {
    const py = fs.readFileSync(path.join(BLENDER_DIR, 'body_gen.py'), 'utf8');
    const block = py.slice(py.indexOf('PROXIES = ('), py.indexOf('\n)\n', py.indexOf('PROXIES = (')));
    const proxies = [...block.matchAll(/\('(\w+)', '([^']+\.mhclo)', (None|'[^']+')/g)].map((m) => [m[1], m[2], m[3] === 'None' ? null : m[3]!.slice(1, -1)]);
    expect(proxies).toEqual(APPEARANCE_HEAD_PROXIES.map((p) => [...p]));
    // every request builds all five: the script's default, and no request field narrows it
    expect(fs.readFileSync(path.join(BLENDER_DIR, 'appearance_gen.py'), 'utf8')).toContain("req.get('headProxies', [p[0] for p in bg.PROXIES])");
    const ts = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'engines', 'character', 'system', 'appearance.ts'), 'utf8');
    expect(ts).not.toContain('headProxies');
  });

  it('the asset key changes when a file changes at the same path: worn items, head proxies, the eye texture in use', () => {
    const root = headRoot();
    const key = (eyes?: string, sha = 'a'.repeat(64)) => appearanceAssetsKey(req(eyes), shirt(sha), root);
    expect(key()).toBe(key());
    expect(key()).not.toBe(key(undefined, 'b'.repeat(64)));
    // each head proxy's fitting, the mesh it names and its texture
    for (const [name, mhclo, texture] of APPEARANCE_HEAD_PROXIES) {
      for (const rel of [mhclo, `${path.posix.dirname(mhclo)}/${name}.obj`, ...(texture ? [texture] : [])]) {
        const before = key();
        fs.appendFileSync(path.join(root, 'proxies', rel), '# changed\n');
        expect(key(), rel).not.toBe(before);
      }
    }
    // with no eyes in the request the script uses the brown texture; with eyes, that colour's
    const brown = path.join(root, 'proxies', 'eyes', 'materials', 'brown_eye.png');
    const blue = path.join(root, 'proxies', 'eyes', 'materials', 'blue_eye.png');
    const noEyes = key();
    const blueEyes = key('blue');
    fs.writeFileSync(blue, 'blue, changed');
    expect(key('blue')).not.toBe(blueEyes);
    expect(key()).toBe(noEyes);
    fs.writeFileSync(brown, 'brown, changed');
    expect(key()).not.toBe(noEyes);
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

  it('builds again when the asset key changes, writes the key only after a successful build, and keeps no key after a failed one', async () => {
    const dir = tmp();
    const out = path.join(dir, 'appearance.json');
    const keyFile = path.join(dir, APPEARANCE_ASSETS_KEY_FILE);
    let builds = 0;
    const build = async () => {
      builds++;
      expect(fs.existsSync(keyFile), 'the old key is removed before a build').toBe(false);
      fs.writeFileSync(out, JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1', build: builds }));
    };
    const cache = (assetsKey: string, force = false) => ({ requestHash: 'h', blender: '5.0.1', assetsKey, force });
    // a result from before the key existed (no assets.key) is built once more
    fs.writeFileSync(out, JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1' }));
    expect(await reuseOrBuildAppearance(dir, cache('k1'), build)).toBe(false);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('k1\n');
    expect(await reuseOrBuildAppearance(dir, cache('k1'), build)).toBe(true);
    expect(builds).toBe(1);
    // an asset file replaced at the same path: same request hash, another key
    expect(await reuseOrBuildAppearance(dir, cache('k2'), build)).toBe(false);
    expect(builds).toBe(2);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('k2\n');
    expect(await reuseOrBuildAppearance(dir, cache('k2', true), build)).toBe(false);
    expect(builds).toBe(3);
    // a failed build: neither the old result nor a key is left to reuse
    await expect(
      reuseOrBuildAppearance(dir, cache('k3'), async () => {
        throw new Error('blender failed');
      }),
    ).rejects.toThrow('blender failed');
    expect(fs.existsSync(out) || fs.existsSync(keyFile)).toBe(false);
    // a build that writes no appearance.json leaves no key either
    await expect(reuseOrBuildAppearance(dir, cache('k3'), async () => {})).rejects.toThrow('wrote no');
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(await reuseOrBuildAppearance(dir, cache('k3'), build)).toBe(false);
    expect(await reuseOrBuildAppearance(dir, cache('k3'), build)).toBe(true);
    expect(builds).toBe(4);
  });
});
