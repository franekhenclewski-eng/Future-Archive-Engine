/**
 * Consistency of the cinematic character data (no Blender needed): the asset manifest, the pinned fetch script and
 * the identities the Blender builder reads. The Blender-side tests live in poc/character-visual/blender/tests.py.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { characters, cinematicIdentitiesJson, identityHash, IDENTITIES_FILE } from '../src/engines/character/index.js';
import { CinematicCharacter } from '../src/core/scene-contract.js';

const manifest = JSON.parse(fs.readFileSync(path.resolve('src/engines/cycles/assets.manifest.json'), 'utf8'));
const fetchScript = fs.readFileSync(path.resolve('scripts/fetch-makehuman.sh'), 'utf8');

describe('character PoC asset manifest', () => {
  it('gives every asset an id, a version, a source and a licence', () => {
    const ids = new Set<string>();
    for (const a of manifest.assets) {
      expect(a.id).toMatch(/^[a-z0-9-]+$/);
      expect(ids.has(a.id)).toBe(false);
      ids.add(a.id);
      expect(a.version).toBeTruthy();
      expect(a.source).toBeTruthy();
      expect(a.licence).toBeTruthy();
      expect(a.name).toBeTruthy();
      expect(a.commercialUse).toBeTruthy();
      for (const f of a.files ?? []) {
        expect(f.path).toBeTruthy();
        expect(Number.isInteger(f.size) && f.size > 0).toBe(true);
      }
      if (a.files?.length) expect(a.totalSize).toBe(a.files.reduce((s: number, f: { size: number }) => s + f.size, 0));
    }
    for (const a of manifest.assets) for (const d of a.dependsOn ?? []) expect(ids.has(d)).toBe(true);
  });

  it('pins every third-party file by sha256, and the fetch script pins the same hashes', () => {
    const files = manifest.assets.flatMap((a: { files?: Array<{ path: string; sha256: string }> }) => a.files ?? []);
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.path.startsWith('assets/cache/')).toBe(true); // downloaded assets stay out of git
      expect(fetchScript).toContain(f.sha256);
    }
  });

  it('uses only CC0 third-party character data', () => {
    for (const a of manifest.assets.filter((x: { files?: unknown[]; id: string }) => x.files && x.id !== 'mh-licence')) {
      expect(a.licence).toBe('CC0-1.0');
    }
  });
});

describe('cinematic identities', () => {
  it('every cinematic build is valid and the Python export is up to date (`fae characters export`)', () => {
    const cin = Object.values(characters).filter((d) => d.cinematic);
    expect(cin.length).toBeGreaterThanOrEqual(3);
    for (const d of cin) expect(CinematicCharacter.safeParse(d.cinematic).success).toBe(true);
    expect(fs.readFileSync(IDENTITIES_FILE, 'utf8')).toBe(cinematicIdentitiesJson());
  });

  it('`fae characters check` reads the identities file from the checkout, whatever the working directory', () => {
    // it read `src/engines/cycles/blender/identities.json` through the working directory, so started anywhere else it
    // reported the file out of date and failed
    const repo = path.join(import.meta.dirname, '..');
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-characters-check-'));
    try {
      const r = spawnSync(path.join(repo, 'node_modules', '.bin', 'tsx'), [path.join(repo, 'src', 'cli', 'main.ts'), 'characters', 'check'], { cwd: elsewhere, encoding: 'utf8' });
      expect(r.stdout).toContain(`${IDENTITIES_FILE} is up to date`);
      expect(r.status).toBe(0);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  }, 120_000);

  it('the identity hash covers the whole definition and ignores key order', () => {
    const d = characters['researcher-hb04'];
    const reordered = Object.fromEntries(Object.entries(d).reverse()) as typeof d;
    expect(identityHash(reordered)).toBe(identityHash(d));
    expect(identityHash({ ...d, height: d.height + 0.01 })).not.toBe(identityHash(d));
    expect(identityHash({ ...d, cinematic: { ...d.cinematic!, helmet: 'slot' } })).not.toBe(identityHash(d));
    const hashes = Object.values(characters).map(identityHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('the proof-of-concept scripts on the adapter modules', () => {
  // `bake_key` of acting.py has no caller under src/ or tests/, and was once taken for dead: scenes.py keys its previews with it
  it('every name that a script takes from a module of src/engines/cycles/blender is defined there', () => {
    const poc = path.resolve('poc/character-visual/blender');
    const adapter = path.resolve('src/engines/cycles/blender');
    const scripts = fs.readdirSync(poc).filter((f) => f.endsWith('.py'));
    const defined = (mod: string): string => fs.readFileSync(path.join(adapter, `${mod}.py`), 'utf8');
    const shared = (mod: string): boolean => fs.existsSync(path.join(adapter, `${mod}.py`)) && !scripts.includes(`${mod}.py`);
    const used = new Set<string>();
    for (const f of scripts) {
      const code = fs.readFileSync(path.join(poc, f), 'utf8').replace(/"""[\s\S]*?"""|#.*$/gm, '');
      for (const [, mod, list] of code.matchAll(/^\s*from (\w+) import (\([^)]*\)|.*)$/gm)) if (shared(mod)) for (const n of list.match(/\w+/g) ?? []) used.add(`${mod}.${n}`);
      for (const [, mod, as] of code.matchAll(/^\s*import (\w+)(?: as (\w+))?/gm))
        if (shared(mod)) for (const [, n] of code.matchAll(new RegExp(`(?<![\\w.])${as ?? mod}\\.(\\w+)`, 'g'))) used.add(`${mod}.${n}`);
    }
    expect([...used]).toEqual(expect.arrayContaining(['acting.bake_key', 'builder.build', 'costume.ITER']));
    const missing = [...used].filter((name) => {
      const [mod, n] = name.split('.');
      return !new RegExp(`^(?:def|class) ${n}\\b|^\\s*(?:\\w+, )*${n}\\b[^=\\n]*=|\\bimport .*\\b${n}\\b`, 'm').test(defined(mod));
    });
    expect(missing).toEqual([]);
  });
});
