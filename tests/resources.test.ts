import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The global resource registry (docs/resources/registry.json) and the pinned downloads (config/resources.json).
 * These tests keep the registry honest: fixed status classes, a licence assessment on every entry, no non-commercial
 * or AGPL resource marked usable in production, every "downloaded and verified" resource pinned by SHA-256, and none
 * of the downloaded resources wired into the production runtime before its roadmap stage.
 */

interface Licence {
  spdx: string;
  url: string;
  commercialUse: string;
  redistribution: string;
  modification: string;
  verified: boolean;
}
interface Resource {
  id: string;
  name: string;
  version: string;
  category: string;
  purpose: string;
  stages: number[];
  /** where it comes from: a URL, or a path in this repository for the project's own code */
  source?: string;
  licence: Licence;
  compatibility: string;
  dependencies: string[];
  install: string;
  download: unknown;
  alreadyPresent: boolean;
  decision: string;
  status: string;
  productionEligible: string;
  limitations: string;
  risks: string;
  alternatives: string[];
  acquisition?: { files: { name: string; sha256: string; bytes: number }[]; check: string };
}
interface Registry {
  statusClasses: string[];
  stages: { n: number; name: string }[];
  resources: Resource[];
}
interface PinnedFile {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
  upstreamHash: string;
}
interface Pinned {
  cacheDir: string;
  resources: { id: string; licence: string; stages: number[]; files: PinnedFile[]; check: string; integration: string }[];
}

const registry = JSON.parse(readFileSync('docs/resources/registry.json', 'utf8')) as Registry;
const pinned = JSON.parse(readFileSync('config/resources.json', 'utf8')) as Pinned;

const STATUS = [
  'ALREADY AVAILABLE',
  'DOWNLOADED AND VERIFIED',
  'INSTALLED AND CONFIGURED',
  'PREPARED FOR FUTURE INTEGRATION',
  'REQUIRES FURTHER EVALUATION',
  'REJECTED — LICENSE',
  'REJECTED — TECHNICAL COMPATIBILITY',
  'NOT REQUIRED',
];
/** Licences that may never be marked usable in a commercial production workflow. */
const BLOCKED = /AGPL|(^|[^A-Z])NC([^A-Z]|$)|NonCommercial|non-commercial/i;

describe('resource registry', () => {
  it('uses exactly the eight status classes and the nine global stages', () => {
    expect(registry.statusClasses).toEqual(STATUS);
    expect(registry.stages.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const r of registry.resources) {
      expect(STATUS, r.id).toContain(r.status);
      expect(r.stages.length, r.id).toBeGreaterThan(0);
      for (const s of r.stages) expect(s >= 1 && s <= 9, `${r.id} stage ${s}`).toBe(true);
    }
  });

  it('has one entry per id, each with the audit fields filled in', () => {
    const ids = registry.resources.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of registry.resources) {
      for (const k of ['name', 'version', 'category', 'purpose', 'compatibility', 'install', 'decision', 'limitations', 'risks'] as const) {
        expect(typeof r[k] === 'string' && r[k].trim().length > 0, `${r.id}.${k}`).toBe(true);
      }
      for (const k of ['spdx', 'commercialUse', 'redistribution', 'modification'] as const) {
        expect(typeof r.licence[k] === 'string' && r.licence[k].length > 0, `${r.id}.licence.${k}`).toBe(true);
      }
      expect(typeof r.licence.verified, r.id).toBe('boolean');
      expect(['yes', 'no', 'conditional'], r.id).toContain(r.productionEligible);
      expect(Array.isArray(r.dependencies) && Array.isArray(r.alternatives), r.id).toBe(true);
      expect(typeof r.alreadyPresent, r.id).toBe('boolean');
    }
  });

  it('never marks a non-commercial or AGPL resource, or one with an unread licence, as usable in production', () => {
    for (const r of registry.resources) {
      if (BLOCKED.test(r.licence.spdx)) expect(r.productionEligible, `${r.id} (${r.licence.spdx})`).not.toBe('yes');
      // Unread licences are allowed only for published specifications (facts, not licensed material) and the
      // project's own code.
      const exempt = r.category === 'format-or-spec' || r.licence.spdx.includes("project's own code");
      if (!r.licence.verified && !exempt) expect(r.productionEligible, r.id).not.toBe('yes');
      if (r.status === 'REJECTED — LICENSE') expect(r.productionEligible, r.id).not.toBe('yes');
    }
  });

  it('names no local directory: a source is a URL or a path in this repository, and no entry names the checkout or a home directory', () => {
    const root = path.resolve(import.meta.dirname, '..');
    for (const r of registry.resources) {
      if (r.source === undefined || /^https?:\/\//.test(r.source)) continue;
      const local = r.source === '' || path.isAbsolute(r.source) || /^[A-Za-z]:[\\/]|^~/.test(r.source) || r.source.split(/[\\/]/).includes('..');
      expect(local, `${r.id}.source must be a URL or repository-relative: ${r.source}`).toBe(false);
      expect(existsSync(path.join(root, r.source)), `${r.id}.source: ${r.source} is not in the repository`).toBe(true);
    }
    const text = readFileSync('docs/resources/registry.json', 'utf8');
    expect(text).not.toContain(root);
    if (os.homedir() !== path.parse(os.homedir()).root) expect(text).not.toContain(`${os.homedir()}${path.sep}`);
  });

  it('lists as downloaded and verified exactly the resources pinned in config/resources.json', () => {
    const verified = registry.resources.filter((r) => r.status === 'DOWNLOADED AND VERIFIED').map((r) => r.id);
    expect(verified.sort()).toEqual(pinned.resources.map((r) => r.id).sort());
    for (const r of registry.resources.filter((x) => x.status === 'DOWNLOADED AND VERIFIED')) {
      const p = pinned.resources.find((x) => x.id === r.id)!;
      expect(p.stages, `${r.id}: config/resources.json and the registry disagree on its stages`).toEqual(r.stages);
      expect(r.acquisition, r.id).toBeDefined();
      expect(r.acquisition!.files.map((f) => f.sha256)).toEqual(p.files.map((f) => f.sha256));
      expect(r.acquisition!.check.length, `${r.id}: a downloaded resource needs a recorded check`).toBeGreaterThan(20);
      expect(r.licence.verified, `${r.id}: downloaded without a read licence`).toBe(true);
      expect(BLOCKED.test(r.licence.spdx), r.id).toBe(false);
    }
  });
});

describe('pinned resource downloads (config/resources.json)', () => {
  it('pins every file by https url, size and sha256, inside the git-ignored cache', () => {
    expect(pinned.cacheDir).toBe('assets/cache/resources');
    expect(readFileSync('.gitignore', 'utf8')).toMatch(/^assets\/cache\/$/m);
    for (const r of pinned.resources) {
      expect(r.files.length, r.id).toBeGreaterThan(0);
      expect(new Set(r.files.map((f) => f.name)).size, r.id).toBe(r.files.length);
      for (const f of r.files) {
        expect(f.url, `${r.id}/${f.name}`).toMatch(/^https:\/\//);
        expect(f.sha256, `${r.id}/${f.name}`).toMatch(/^[0-9a-f]{64}$/);
        expect(f.bytes, `${r.id}/${f.name}`).toBeGreaterThan(0);
        expect(f.name, `${r.id}/${f.name}`).toMatch(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/);
        expect(f.upstreamHash.length, `${r.id}/${f.name}`).toBeGreaterThan(0);
      }
      expect(r.integration, r.id).toMatch(/^not integrated/);
    }
  });

  it('keeps the downloaded resources out of the production runtime', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, Record<string, string> | undefined>;
    const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]);
    for (const name of ['pixelmatch', '@gltf-transform/core', 'property-graph', 'gltf-validator', 'wink-nlp', 'wink-eng-lite-web-model', 'meshoptimizer']) {
      expect(declared.has(name), `${name} must not be a direct dependency before its roadmap stage`).toBe(false);
    }
    const tracked = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const users = tracked.filter((f) => readFileSync(f, 'utf8').includes('assets/cache/resources'));
    expect(users).toEqual([]);
  });

  it('keeps docs/resources/RESOURCE_REGISTRY.md generated from the registry', () => {
    expect(() => execFileSync('node', ['scripts/resources-report.mjs', '--check'], { encoding: 'utf8', stdio: 'pipe' })).not.toThrow();
  });
});
