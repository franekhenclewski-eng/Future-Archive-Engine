/**
 * What a generated body is built from besides its request (generation.ts): the sources its provider's script runs and
 * the asset files the script reads. Each has a key. The generator writes both beside a result and reuses the result
 * only while they are equal (src/pipeline/body-generation.ts bodyReuseRefusal), and the drawn character carries them
 * (cast.ts), so an identity model, a scene build and a shot made from an earlier body are not taken for the current
 * one's.
 *
 * Both keys are the same on every machine and wherever the checkout is. An asset file that is not installed is keyed by
 * its pin in scripts/fetch-makehuman.sh, which refuses any other bytes, so a checkout without the assets (a worktree, a
 * CI job) computes the keys of one that has them; an installed file is keyed by the bytes it has.
 *
 * Node only (it reads files); docs/character-system/BLENDER_GENERATION_PIPELINE.md "Versions".
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashOf } from '../../../core/canonical.js';
import { paths } from '../../../core/paths.js';
import { BODY_PROVIDERS, type BodyProvider, type BodyRequest } from './generation.js';

/** The Cycles adapter's Python folder: the provider scripts put it on sys.path (PYTHON_EDGES in tests/architecture-production.test.ts). */
const CYCLES_PY = path.join(paths.root, 'src/engines/cycles/blender');

/** Where the MakeHuman assets are: FAE_MAKEHUMAN_DIR, else assets/cache/makehuman in the checkout (scripts/fetch-makehuman.sh). */
export const makehumanRoot = () => process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');

/** What identifies a file's content without reading it: another write gives another signature. */
const signature = (file: string): string | undefined => {
  const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return s?.isFile() ? `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : undefined;
};

/** A value computed from files, computed again only when their signatures change (the keys are asked for per shot). */
function rememberedWhile<T>(memo: Map<string, { sig: string; value: T }>, id: string, sig: string, compute: () => T): T {
  const have = memo.get(id);
  if (have?.sig === sig) return have.value;
  const value = compute();
  memo.set(id, { sig, value });
  return value;
}

/** A Python import statement at any depth: `from x import …` (group 1) or `import x, y as z` (group 2). */
const PY_IMPORT = /^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+([\w., \t]+))/gm;

/**
 * The files a provider's Blender script runs: the script, every module it imports statically (`import x`,
 * `from x import …`, at any depth, followed transitively) that its own folder or one of `importDirs` holds, and every
 * .json beside a module found (data the modules read). This is the rule of the Cycles render key (cyclesSourceFiles),
 * over more than one folder: body_gen.py puts the Cycles adapter's folder on sys.path and imports `mh` and
 * `identity_asset` from it. Modules loaded by name at run time (importlib) are not followed; a module that two folders
 * hold is taken from both. Each file is named by the index of its folder (0 = the script's own, then `importDirs`) and
 * its name, so the list, and the key, are the same wherever the checkout is.
 */
export function generatorSourceFiles(script: string, importDirs: readonly string[] = [CYCLES_PY]): Array<{ dir: number; name: string; file: string }> {
  const dirs = [path.dirname(path.resolve(script)), ...importDirs.map((d) => path.resolve(d))];
  const modules = dirs.map((d) => new Set(fs.readdirSync(d).filter((f) => f.endsWith('.py'))));
  const found = new Map<string, { dir: number; name: string; file: string }>();
  const add = (dir: number, name: string) => {
    const file = path.join(dirs[dir]!, name);
    if (found.has(file)) return false;
    found.set(file, { dir, name, file });
    return true;
  };
  add(0, path.basename(script));
  const queue = [path.resolve(script)];
  while (queue.length) {
    const src = fs.readFileSync(queue.pop()!, 'utf8');
    for (const m of src.matchAll(PY_IMPORT)) {
      const names = m[1] ? [m[1]] : m[2]!.split(',').map((x) => x.trim().split(/\s+/)[0]!);
      for (const n of names) {
        const py = `${n.split('.')[0]}.py`;
        modules.forEach((set, i) => {
          if (set.has(py) && add(i, py)) queue.push(path.join(dirs[i]!, py));
        });
      }
    }
  }
  const used = new Set([...found.values()].map((f) => f.dir));
  for (const i of used) for (const f of fs.readdirSync(dirs[i]!).filter((x) => x.endsWith('.json'))) add(i, f);
  return [...found.values()].sort((a, b) => a.dir - b.dir || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const sourceKeys = new Map<string, { sig: string; value: string }>();

/**
 * Hash of the files a provider's script runs (generatorSourceFiles): their folder index, name and bytes. A changed
 * comment changes it, as it changes the Cycles render key: the rule is "the same bytes", not "the same geometry".
 */
export function generatorSourceKey(script: string, importDirs: readonly string[] = [CYCLES_PY]): string {
  const dirs = [path.dirname(path.resolve(script)), ...importDirs.map((d) => path.resolve(d))];
  // every file the walk may read or find: a new module or data file changes the signature as an edit does
  const sources = (d: string) => fs.readdirSync(d).filter((f) => /\.(py|json)$/.test(f));
  const sig = dirs.flatMap((d) => sources(d).map((f) => `${d}/${f} ${signature(path.join(d, f))}`));
  return rememberedWhile(sourceKeys, JSON.stringify([path.resolve(script), ...dirs]), sig.join('\n'), () => {
    const h = crypto.createHash('sha256');
    for (const f of generatorSourceFiles(script, importDirs)) {
      h.update(`${f.dir}/${f.name}\n`);
      h.update(fs.readFileSync(f.file));
    }
    return h.digest('hex').slice(0, 16);
  });
}

/**
 * The head proxies' files (body_gen.py `PROXIES`): name, then fitting, mesh and colour texture (or null) relative to
 * <makehuman>/proxies.
 */
export const HEAD_PROXY_FILES: ReadonlyArray<readonly [name: string, mhclo: string, obj: string, texture: string | null]> = [
  ['eyes', 'eyes/high-poly/high-poly.mhclo', 'eyes/high-poly/high-poly.obj', 'eyes/materials/brown_eye.png'],
  ['eyebrows', 'eyebrows/eyebrow001/eyebrow001.mhclo', 'eyebrows/eyebrow001/eyebrow001.obj', 'eyebrows/eyebrow001/eyebrow001.png'],
  ['eyelashes', 'eyelashes/eyelashes01/eyelashes01.mhclo', 'eyelashes/eyelashes01/eyelashes01.obj', 'eyelashes/eyelashes01/eyelashes01.png'],
  ['teeth', 'teeth/teeth_base/teeth_base.mhclo', 'teeth/teeth_base/teeth_base.obj', null],
  ['tongue', 'tongue/tongue01/tongue01.mhclo', 'tongue/tongue01/tongue01.obj', null],
];

type AssetRequest = Pick<BodyRequest, 'provider' | 'targetWeights' | 'proxies'>;

/**
 * The MakeHuman files a request's provider reads, relative to the asset root (makehumanRoot): base mesh, skeleton and
 * skin weights; and, for a provider that shapes the body with them, the targets the request weights by at least 1e-6
 * (body_gen.py shaped_base) and the head proxies it fits.
 */
export function bodyAssetFiles(req: AssetRequest): string[] {
  const files = ['base.obj', 'default.mhskel', 'default_weights.mhw'];
  if (!BODY_PROVIDERS[req.provider]!.capabilities.includes('shape')) return files;
  for (const n of Object.keys(req.targetWeights).sort()) if (Math.abs(req.targetWeights[n]!) >= 1e-6) files.push(`targets/${n}.target`);
  for (const [name, ...rels] of HEAD_PROXY_FILES) if (req.proxies.includes(name)) files.push(...rels.filter((r) => r !== null).map((r) => `proxies/${r}`));
  return files;
}

/** The environment a provider's Blender process gets (BODY_PROVIDERS `env`): `env`'s value, else the default (`~` = the home directory). */
export function providerEnv(provider: BodyProvider, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(provider.env ?? {}).map(([k, v]) => [k, env[k] ?? process.env[k] ?? v.replace(/^~(?=\/)/, os.homedir())]));
}

/** The version of the Blender add-on a provider runs, as installed now ('missing' when it is not); undefined for a provider that runs none. */
export function providerAddonVersion(provider: BodyProvider, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!provider.addonManifest) return undefined;
  const [variable, rel] = provider.addonManifest;
  const file = path.join(providerEnv(provider, env)[variable]!, rel);
  return fs.existsSync(file) ? (/^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? 'unknown') : 'missing';
}

const MAKEHUMAN_PINS = path.join(paths.root, 'scripts', 'fetch-makehuman.sh');
const pinned = new Map<string, { sig: string; value: ReadonlyMap<string, string> }>();

/**
 * sha256 of every MakeHuman file scripts/fetch-makehuman.sh installs, by its path relative to the asset root: the lines
 * `<path> <remote> <sha256>` of its blocks, and `<path under proxies> <sha256>` of the two that extract the asset pack.
 */
function makehumanPins(script = MAKEHUMAN_PINS): ReadonlyMap<string, string> {
  return rememberedWhile(pinned, script, signature(script) ?? '', () => {
    const pins = new Map<string, string>();
    for (const [, , body] of fs.readFileSync(script, 'utf8').matchAll(/<<'(\w*PINS)'\n([\s\S]*?)\n\1(?:\n|$)/g))
      for (const line of body!.split('\n')) {
        const f = line.trim().split(/\s+/);
        const sha = f.at(-1)!;
        if (/^[0-9a-f]{64}$/.test(sha) && (f.length === 2 || f.length === 3)) pins.set(f.length === 3 ? f[0]! : `proxies/${f[0]!}`, sha);
      }
    if (!pins.size) throw new Error(`no PINS block in ${script}`);
    return pins;
  });
}

const fileHashes = new Map<string, { sig: string; value: string }>();

/**
 * Key of the assets a body is built from (bodyAssetFiles): each file with the sha256 of the bytes installed under
 * `root`, or with its pin when it is not installed (the module comment says why), and the version of the add-on the
 * provider runs. The request names targets and proxies, not their bytes, so a file changed at the same path changes this
 * key and not the request hash.
 */
export function bodyAssetsKey(req: AssetRequest, opts: { root?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const root = opts.root ?? makehumanRoot();
  const files = bodyAssetFiles(req).map((rel) => {
    const file = path.join(root, rel);
    const sig = signature(file);
    const sha = sig ? rememberedWhile(fileHashes, file, sig, () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')) : makehumanPins().get(rel);
    return [rel, sha ?? 'missing'];
  });
  const addon = providerAddonVersion(BODY_PROVIDERS[req.provider]!, opts.env);
  return hashOf('stable-strict', { files, ...(addon !== undefined ? { addon } : {}) }, 16);
}
