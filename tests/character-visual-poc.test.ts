/**
 * Consistency of the character-visual PoC metadata (no Blender needed): the asset manifest, the pinned fetch
 * script and the identity records must agree. The Blender-side tests live in poc/character-visual/blender/tests.py.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = path.resolve('poc/character-visual');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'assets.manifest.json'), 'utf8'));
const characters = JSON.parse(fs.readFileSync(path.join(dir, 'characters.json'), 'utf8'));
const fetchScript = fs.readFileSync(path.join(dir, 'fetch_assets.sh'), 'utf8');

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

describe('character PoC identities', () => {
  it('defines complete, bounded identity records', () => {
    const roles = ['researcher', 'operator', 'security'];
    for (const [id, c] of Object.entries<{ role: string; body: Record<string, number>; costumeVersion: string }>(characters.characters)) {
      expect(id).toMatch(/^[a-z]+-[a-z0-9]+$/);
      expect(roles).toContain(c.role);
      expect(c.costumeVersion).toMatch(/^\d+\.\d+\.\d+$/);
      for (const v of Object.values(c.body)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});
