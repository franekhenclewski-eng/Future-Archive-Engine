import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ASSET_STATUS,
  PROVIDERS,
  availableForProduction,
  buildRegistry,
  dependentsOf,
  entryFingerprint,
  registryIssues,
  replaceProvider,
  staleAssets,
  transition,
  type ManifestAsset,
  type RegistryEntry,
} from '../src/engines/character/system/asset-registry.js';

const manifest = JSON.parse(fs.readFileSync('src/engines/cycles/assets.manifest.json', 'utf8')) as { assets: ManifestAsset[] };

describe('asset registry', () => {
  const reg = buildRegistry(manifest);
  const issues = registryIssues(reg, manifest);

  it('registers every manifest asset and every appearance item, each with category, type, format, version, status, source, provider', () => {
    expect(reg.length).toBe(manifest.assets.length + 15);
    for (const e of reg) {
      expect(e.category && e.type && e.version && e.status && e.source.url && e.provider.id).toBeTruthy();
      expect(PROVIDERS[e.provider.id]).toBeDefined();
      expect(e.fingerprint).toBe(entryFingerprint(e));
    }
    const shoes = reg.find((e) => e.id === 'appearance/shoes02')!;
    expect(shoes).toMatchObject({ category: 'footwear', status: 'validated', partOf: 'mh-appearance-pack' });
    expect(shoes.files.map((f) => f.path.split('/').pop()).sort()).toEqual(['shoes02.mhclo', 'shoes02.mhmat', 'shoes02.obj', 'shoes02_diffuse.png']);
  });

  it('the committed registry has no errors; appearance items are not available to productions', () => {
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const avail = availableForProduction(reg, issues).map((e) => e.id);
    expect(avail).toContain('mh-base-mesh');
    expect(avail.some((id) => id.startsWith('appearance/'))).toBe(false);
    // the pack they came in is acquired and validated, not used: not available either
    expect(avail).not.toContain('mh-appearance-pack');
    expect(reg.find((e) => e.id === 'mh-appearance-pack')!.status).toBe('validated');
  });

  it('detects duplicate content: shoes02 and shoes06 share one mesh (two materials of one asset)', () => {
    const dup = issues.filter((i) => i.severity === 'info' && /shoes02\.obj/.test(i.message) && /shoes06\.obj/.test(i.message));
    expect(dup.length).toBeGreaterThan(0);
  });

  it('refuses duplicate ids, unknown providers, missing dependencies, a changed record and a licence it cannot verify', () => {
    const base = reg.find((e) => e.id === 'mh-base-mesh')!;
    const bad: RegistryEntry[] = [
      ...reg,
      { ...base },
      { ...base, id: 'x-provider', provider: { id: 'random-site', version: '1' }, fingerprint: '' },
      { ...base, id: 'x-dep', dependsOn: ['nothing'], fingerprint: '' },
    ];
    bad[bad.length - 2]!.fingerprint = entryFingerprint(bad[bad.length - 2]!);
    bad[bad.length - 1]!.fingerprint = entryFingerprint(bad[bad.length - 1]!);
    const m = registryIssues(bad).map((i) => `${i.id}: ${i.message}`);
    expect(m.some((x) => /mh-base-mesh: identifier used twice/.test(x))).toBe(true);
    expect(m.some((x) => /x-provider: no adapter for provider random-site/.test(x))).toBe(true);
    expect(m.some((x) => /x-dep: depends on nothing/.test(x))).toBe(true);
    const edited = reg.map((e) => (e.id === 'mh-base-mesh' ? { ...e, files: [{ ...e.files[0]!, sha256: 'f'.repeat(64) }] } : e));
    expect(registryIssues(edited).some((i) => i.id === 'mh-base-mesh' && /fingerprint does not match/.test(i.message))).toBe(true);
    const nc = { assets: manifest.assets.map((a) => (a.id === 'mh-base-mesh' ? { ...a, licence: 'CC-BY-NC-4.0' } : a)) };
    expect(registryIssues(reg, nc).some((i) => i.id === 'mh-base-mesh' && /not allowed/.test(i.message))).toBe(true);
  });

  it('lifecycle: one step at a time, no validation with open errors, reject from anywhere', () => {
    const e = { ...reg.find((x) => x.id === 'appearance/fedora01')!, status: 'catalogued' as const };
    expect(() => transition(e, 'validated')).toThrow(/skips/);
    const v = transition(transition(e, 'licence-verified'), 'acquired');
    expect(() => transition(v, 'validated', [{ id: e.id, severity: 'error', message: 'x' }])).toThrow(/open errors/);
    expect(transition(v, 'validated').status).toBe('validated');
    expect(transition(e, 'rejected').status).toBe('rejected');
    expect(ASSET_STATUS.indexOf('approved')).toBeGreaterThan(ASSET_STATUS.indexOf('integrated'));
  });

  it('cache invalidation: a changed file makes the record and its dependants stale; same version is flagged as silent', () => {
    const next = reg.map((e) => {
      if (e.id !== 'mh-base-mesh') return e;
      const n = { ...e, files: [{ ...e.files[0]!, sha256: 'a'.repeat(64) }] };
      return { ...n, fingerprint: entryFingerprint(n) };
    });
    const s = staleAssets(reg, next);
    expect(s.changed).toEqual(['mh-base-mesh']);
    expect(s.silentlyChanged).toEqual(['mh-base-mesh']);
    expect(s.stale).toContain('appearance/short02');
    expect(dependentsOf(reg, 'mh-appearance-pack').length).toBe(15);
    expect(staleAssets(reg, reg)).toEqual({ changed: [], silentlyChanged: [], removed: [], stale: [] });
  });

  it('replacing a provider gives a new record that must be validated again', () => {
    const e = reg.find((x) => x.id === 'appearance/short02')!;
    const r = replaceProvider(e, { id: 'fae-procedural', version: '1.0.0', settings: { groom: 'cards' } }, []);
    expect(r.status).toBe('acquired');
    expect(r.fingerprint).not.toBe(e.fingerprint);
    expect(() => replaceProvider(e, { id: 'unknown', version: '1' }, [])).toThrow(/no adapter/);
  });
});
