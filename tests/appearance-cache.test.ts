// The appearance runner's cache (src/pipeline/appearance.ts), review of PR #1: a dressed result is reused only when the
// asset files it was built from are unchanged, not only their paths (the request hash names paths only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { characterSystem } from '../src/engines/character/index.js';
import { APPEARANCE_VERSION, type AppearanceRequest, type AppearanceSpec } from '../src/engines/character/system/appearance.js';
import {
  APPEARANCE_ASSETS_KEY_FILE,
  APPEARANCE_HEAD_PROXIES,
  appearanceAssetsKey,
  dressBody,
  oneRunPerDir,
  reusableAppearance,
  reuseOrBuildAppearance,
  type AssetProvenance,
} from '../src/pipeline/appearance.js';
import { GENERATOR_SOURCE_KEY_FILE } from '../src/pipeline/body-generation.js';
import { DIR_LOCK_FILE } from '../src/pipeline/dir-lock.js';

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
/** A request naming an eye colour (or none) on a body built from targets `a` (0.5) and `b` (0, which the script skips). */
const req = (eyes?: string) => ({ ...(eyes ? { eyes } : {}), body: { request: { targetWeights: { a: 0.5, b: 0 } } } }) as unknown as AppearanceRequest;
const write = (root: string, rel: string, text: string) => {
  const f = path.join(root, 'proxies', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const writeRoot = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
/**
 * A MakeHuman root holding the head proxies (fitting naming its mesh, the mesh, the texture: brown_eye.png is the eyes
 * proxy's texture), a blue eye texture, and the body files: base mesh, skeleton, weights, targets a and b.
 */
const headRoot = () => {
  const root = tmp();
  for (const [name, mhclo, texture] of APPEARANCE_HEAD_PROXIES) {
    write(root, mhclo, `# ${name}\nname ${name}\nobj_file ${name}.obj\nverts 0\n`);
    write(root, `${path.posix.dirname(mhclo)}/${name}.obj`, `v 0 0 0\n# ${name}\n`);
    if (texture) write(root, texture, `${name} texture`);
  }
  write(root, 'eyes/materials/blue_eye.png', 'blue');
  for (const rel of BODY_FILES) writeRoot(root, rel, rel);
  writeRoot(root, 'targets/b.target', 'b');
  return root;
};
const BODY_FILES = ['base.obj', 'default.mhskel', 'default_weights.mhw', 'targets/a.target'];

describe('appearance cache', () => {
  it('names the head proxies the appearance script builds (body_gen.py PROXIES), and the request picks none', () => {
    const py = fs.readFileSync(path.join(BLENDER_DIR, 'body_gen.py'), 'utf8');
    const block = py.slice(py.indexOf('PROXIES = ('), py.indexOf('\n)\n', py.indexOf('PROXIES = (')));
    const proxies = [...block.matchAll(/\('(\w+)', '([^']+\.mhclo)', (None|'[^']+')/g)].map((m) => [m[1], m[2], m[3] === 'None' ? null : m[3]!.slice(1, -1)]);
    expect(proxies).toEqual(APPEARANCE_HEAD_PROXIES.map((p) => [...p]));
    // every entry of the tuple, whatever its form, is one the pattern read
    expect(block.split('\n').filter((l) => /^\s*\(/.test(l))).toHaveLength(APPEARANCE_HEAD_PROXIES.length);
    // every request builds all five: the script's default, and no request field narrows it
    expect(fs.readFileSync(path.join(BLENDER_DIR, 'appearance_gen.py'), 'utf8')).toContain("req.get('headProxies', [p[0] for p in bg.PROXIES])");
    const ts = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'engines', 'character', 'system', 'appearance.ts'), 'utf8');
    expect(ts).not.toContain('headProxies');
  });

  it('the asset key changes when a file changes at the same path: worn items, head proxies, eye texture, body files', () => {
    const root = headRoot();
    const key = (eyes?: string, sha = 'a'.repeat(64)) => appearanceAssetsKey(req(eyes), shirt(sha), root);
    expect(key()).toBe(key());
    expect(key()).not.toBe(key(undefined, 'b'.repeat(64)));
    // each head proxy's fitting, the mesh it names and its texture (brown_eye.png, the eyes proxy's, among them)
    for (const [name, mhclo, texture] of APPEARANCE_HEAD_PROXIES) {
      for (const rel of [mhclo, `${path.posix.dirname(mhclo)}/${name}.obj`, ...(texture ? [texture] : [])]) {
        expect(fs.existsSync(path.join(root, 'proxies', rel)), rel).toBe(true);
        const before = key();
        fs.appendFileSync(path.join(root, 'proxies', rel), '# changed\n');
        expect(key(), rel).not.toBe(before);
      }
    }
    // the body files the script rebuilds the body from; a target of weight 0 is not read
    for (const rel of BODY_FILES) {
      const before = key();
      fs.appendFileSync(path.join(root, rel), '# changed\n');
      expect(key(), rel).not.toBe(before);
    }
    const skipped = key();
    fs.appendFileSync(path.join(root, 'targets', 'b.target'), '# changed\n');
    expect(key()).toBe(skipped);
    // with no eyes in the request the script uses brown_eye.png, which exists from the start and is edited in place
    const brown = path.join(root, 'proxies', 'eyes', 'materials', 'brown_eye.png');
    const blue = path.join(root, 'proxies', 'eyes', 'materials', 'blue_eye.png');
    expect(fs.existsSync(brown)).toBe(true);
    const noEyes = key();
    const brownEyes = key('brown');
    const blueEyes = key('blue');
    fs.writeFileSync(blue, 'blue, changed');
    expect(key('blue')).not.toBe(blueEyes);
    expect(key()).toBe(noEyes);
    fs.writeFileSync(brown, 'brown, changed');
    expect(key()).not.toBe(noEyes);
    expect(key('brown')).not.toBe(brownEyes);
  });

  it('keys the targets the script reads: |weight| >= 1e-6, negative weights included (body_gen.py shaped_base)', () => {
    // the rule the script applies when it shapes the body
    expect(fs.readFileSync(path.join(BLENDER_DIR, 'body_gen.py'), 'utf8')).toContain('if abs(w) >= 1e-6}');
    const root = headRoot();
    const weights = { neg: -0.5, edge: 1e-6, tiny: 5e-7, zero: 0 };
    const r = { body: { request: { targetWeights: weights } } } as unknown as AppearanceRequest;
    for (const n of Object.keys(weights)) writeRoot(root, `targets/${n}.target`, n);
    for (const [n, read] of [
      ['neg', true],
      ['edge', true],
      ['tiny', false],
      ['zero', false],
    ] as const) {
      const before = appearanceAssetsKey(r, [], root);
      fs.appendFileSync(path.join(root, 'targets', `${n}.target`), '# changed\n');
      expect(appearanceAssetsKey(r, [], root) !== before, n).toBe(read);
    }
  });

  it('hashes the mesh a fitting names on its last obj_file line, with any line ending (body_gen.py read_mhclo)', () => {
    const root = headRoot();
    const [, mhclo] = APPEARANCE_HEAD_PROXIES[0]!;
    const dir = path.posix.dirname(mhclo);
    write(root, `${dir}/first.obj`, 'first');
    write(root, `${dir}/last.obj`, 'last');
    const key = () => appearanceAssetsKey(req(), [], root);
    for (const eol of ['\n', '\r\n', '\r']) {
      write(root, mhclo, ['# fitting', 'obj_file first.obj', 'obj_file last.obj', 'verts 0', ''].join(eol));
      const k = key();
      write(root, `${dir}/first.obj`, `first, changed ${JSON.stringify(eol)}`);
      expect(key(), JSON.stringify(eol)).toBe(k);
      write(root, `${dir}/last.obj`, `last, changed ${JSON.stringify(eol)}`);
      expect(key(), JSON.stringify(eol)).not.toBe(k);
    }
  });

  it('reuses a result only with the same request, version, Blender, asset key and generator source key', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'appearance.json'), JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1' }));
    // a result written before the key existed is built again
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k', sourceKey: 's' })).toBe(false);
    fs.writeFileSync(path.join(dir, APPEARANCE_ASSETS_KEY_FILE), 'k\n');
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k', sourceKey: 's' }), 'reused without a generator source key').toBe(false);
    fs.writeFileSync(path.join(dir, GENERATOR_SOURCE_KEY_FILE), 's\n');
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k', sourceKey: 's' })).toBe(true);
    // the generator script, or a module it imports, edited without a new version: another source key
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k', sourceKey: 's2' })).toBe(false);
    // an asset file changed at the same path: same request hash, another key
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k2', sourceKey: 's' })).toBe(false);
    expect(reusableAppearance(dir, { requestHash: 'h2', blender: '5.0.1', assetsKey: 'k', sourceKey: 's' })).toBe(false);
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '4.5.0', assetsKey: 'k', sourceKey: 's' })).toBe(false);
    expect(reusableAppearance(dir, { requestHash: undefined, blender: '5.0.1', assetsKey: 'k', sourceKey: 's' })).toBe(false);
    fs.rmSync(path.join(dir, 'appearance.json'));
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k', sourceKey: 's' })).toBe(false);
  });

  it('builds again when the asset key changes, writes the key only after a successful build, and keeps no key after a failed one', async () => {
    const dir = tmp();
    const out = path.join(dir, 'appearance.json');
    const keyFile = path.join(dir, APPEARANCE_ASSETS_KEY_FILE);
    const sourceFile = path.join(dir, GENERATOR_SOURCE_KEY_FILE);
    let builds = 0;
    const build = async () => {
      builds++;
      expect(fs.existsSync(keyFile) || fs.existsSync(sourceFile), 'the old keys are removed before a build').toBe(false);
      fs.writeFileSync(out, JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1', build: builds }));
    };
    const cache = (assetsKey: string, force = false) => ({ requestHash: 'h', blender: '5.0.1', assetsKey, sourceKey: 's', force });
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
    expect(fs.existsSync(out) || fs.existsSync(keyFile) || fs.existsSync(sourceFile)).toBe(false);
    // a build that writes appearance.json and then fails (Blender exiting non-zero after the write) leaves no key
    await expect(
      reuseOrBuildAppearance(dir, cache('k3'), async () => {
        fs.writeFileSync(out, JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1' }));
        throw new Error('blender exited 1');
      }),
    ).rejects.toThrow('blender exited 1');
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'k3', sourceKey: 's' })).toBe(false);
    // a build that writes no appearance.json leaves no key either
    await expect(reuseOrBuildAppearance(dir, cache('k3'), async () => {})).rejects.toThrow('wrote no');
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(await reuseOrBuildAppearance(dir, cache('k3'), build)).toBe(false);
    expect(await reuseOrBuildAppearance(dir, cache('k3'), build)).toBe(true);
    expect(builds).toBe(4);
  });

  it('runs one dressing at a time per directory, so a result keeps the key of the run that built it', async () => {
    const dir = tmp();
    const out = path.join(dir, 'appearance.json');
    const keyFile = path.join(dir, APPEARANCE_ASSETS_KEY_FILE);
    const cache = (assetsKey: string) => ({ requestHash: 'h', blender: '5.0.1', assetsKey, sourceKey: 's' });
    const result = (run: string) => fs.writeFileSync(out, JSON.stringify({ requestHash: 'h', version: APPEARANCE_VERSION, blender: '5.0.1', run }));
    let release!: () => void;
    const blenderA = new Promise<void>((r) => (release = r));
    const order: string[] = [];
    // run A has written its result and Blender is still running when run B, with other asset files, starts in the same
    // directory: without serialising, B's result would be kept with A's key
    const a = oneRunPerDir(dir, () =>
      reuseOrBuildAppearance(dir, cache('kA'), async () => {
        order.push('A');
        result('A');
        await blenderA;
      }),
    );
    // run B names the directory through a symbolic link
    const link = path.join(tmp(), 'link');
    fs.symlinkSync(dir, link);
    const b = oneRunPerDir(link + path.sep, () =>
      reuseOrBuildAppearance(dir, cache('kB'), async () => {
        order.push('B');
        result('B');
      }),
    );
    // another directory does not wait
    const other = tmp();
    expect(await oneRunPerDir(other, async () => 'other')).toBe('other');
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['A']);
    release();
    expect(await Promise.all([a, b])).toEqual([false, false]);
    expect(order).toEqual(['A', 'B']);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).run).toBe('B');
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('kB\n');
    expect(reusableAppearance(dir, { requestHash: 'h', blender: '5.0.1', assetsKey: 'kA', sourceKey: 's' })).toBe(false);
    // a failed run does not stop the next one in the directory, which builds (other asset files) once it has failed
    const failed = oneRunPerDir(dir, async () => {
      order.push('failed');
      throw new Error('blender failed');
    });
    const next = oneRunPerDir(dir, () =>
      reuseOrBuildAppearance(dir, cache('kC'), async () => {
        order.push('C');
        result('C');
      }),
    );
    await expect(failed).rejects.toThrow('blender failed');
    expect(await next).toBe(false);
    expect(order).toEqual(['A', 'B', 'failed', 'C']);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).run).toBe('C');
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('kC\n');
  });

  it('dressBody holds its directory for the whole run, against runs in this process and in other processes', async () => {
    const root = tmp();
    // a generated body, a MakeHuman root with only the base mesh (a request without items reads nothing else), and a
    // stand-in Blender that logs whether the directory lock is held while it runs, then writes appearance.json
    const bodyDir = path.join(root, 'body');
    fs.mkdirSync(bodyDir);
    fs.writeFileSync(path.join(bodyDir, 'result.json'), JSON.stringify({ id: 'b', generatorVersion: '1.0.0', geometryHash: 'g1', factors: {} }));
    fs.writeFileSync(path.join(bodyDir, 'request.json'), JSON.stringify({ id: 'b', targetWeights: {} }));
    const mh = path.join(root, 'mh');
    fs.mkdirSync(mh);
    fs.writeFileSync(path.join(mh, 'base.obj'), 'v 0 0 0\n');
    const log = path.join(root, 'blender.log');
    const blender = path.join(root, 'blender.sh');
    const write = `const fs=require('fs'),d=process.argv[1],r=JSON.parse(fs.readFileSync(d+'/request.json','utf8'));fs.writeFileSync(d+'/appearance.json',JSON.stringify({version:r.version,requestHash:r.requestHash,blender:'5.0.1',body:{geometryHash:r.body.geometryHash,generatorVersion:r.body.generatorVersion,unchanged:true},items:{},poses:{}}))`;
    fs.writeFileSync(
      blender,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo "Blender 5.0.1"; exit 0; fi',
        'for a; do dir="$a"; done',
        `if [ -f "$dir/${DIR_LOCK_FILE}" ]; then echo "start held" >> "${log}"; else echo "start free" >> "${log}"; fi`,
        'sleep 0.3',
        `"${process.execPath}" -e "${write}" "$dir"`,
        `echo end >> "${log}"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
    const spec = { id: 'probe', items: [] } as unknown as AppearanceSpec;
    const env = { ...process.env, FAE_BLENDER: blender };
    const outDir = path.join(root, 'out');
    const lockFile = path.join(outDir, DIR_LOCK_FILE);
    const mhBefore = process.env.FAE_MAKEHUMAN_DIR;
    process.env.FAE_MAKEHUMAN_DIR = mh;
    try {
      // two runs in this process: one Blender after the other, each with the lock held
      const runs = await Promise.all([dressBody(spec, bodyDir, { env, outDir, force: true }), dressBody(spec, bodyDir, { env, outDir, force: true })]);
      expect(runs.map((r) => r.cached)).toEqual([false, false]);
      expect(lines()).toEqual(['start held', 'end', 'start held', 'end']);
      expect(fs.existsSync(lockFile)).toBe(false);
      expect((await dressBody(spec, bodyDir, { env, outDir })).cached).toBe(true);
      // a result the generator script built before an edit (another source key beside it) is built again (W20)
      const sourceFile = path.join(outDir, GENERATOR_SOURCE_KEY_FILE);
      fs.writeFileSync(sourceFile, '0123456789abcdef\n');
      expect((await dressBody(spec, bodyDir, { env, outDir })).cached, 'reused although the generator has other sources now').toBe(false);
      const now = characterSystem.generatorSourceKey(path.join(BLENDER_DIR, 'appearance_gen.py'));
      expect(fs.readFileSync(sourceFile, 'utf8')).toBe(`${now}\n`);
      expect(characterSystem.generatorSourceFiles(path.join(BLENDER_DIR, 'appearance_gen.py')).map((f) => f.name)).toEqual(
        expect.arrayContaining(['appearance_gen.py', 'body_gen.py', 'vertex_labels.py', 'identity_asset.py']),
      );
      fs.rmSync(log);
      // another live process on this host holds the directory: the run waits for it, and its time does not count
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, host: os.hostname(), token: 'other', since: 'test' }));
      const t0 = Date.now();
      const waiting = dressBody(spec, bodyDir, { env, outDir, force: true });
      await new Promise((r) => setTimeout(r, 400));
      expect(lines()).toHaveLength(0);
      fs.rmSync(lockFile);
      const r = await waiting;
      const elapsed = Date.now() - t0;
      expect(lines()).toEqual(['start held', 'end']);
      expect(r.wallMs).toBeLessThanOrEqual(elapsed - 350);
      expect(fs.existsSync(lockFile)).toBe(false);
    } finally {
      if (mhBefore === undefined) delete process.env.FAE_MAKEHUMAN_DIR;
      else process.env.FAE_MAKEHUMAN_DIR = mhBefore;
    }
  });
});
