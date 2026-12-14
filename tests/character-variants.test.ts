import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCharacterSpec, type CharacterSpec } from '../src/engines/character/system/index.js';
import { classifyChanges, emptyHistory, generationDrift, invalidatedBy, recordVersion, rollback, variantReport } from '../src/engines/character/system/variants.js';

const example = (): CharacterSpec => parseCharacterSpec(JSON.parse(fs.readFileSync('config/characters/example-senior-biotechnologist.json', 'utf8')));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const variantOf = (base: CharacterSpec, id = `${base.identity.id}-field`) => {
  const v = clone(base);
  v.identity.id = id;
  v.identity.version = '0.1.0';
  v.identity.variantOf = `${base.identity.id}@${base.identity.version}`;
  return v;
};

describe('variants', () => {
  it('clothing, equipment and posture are what a variant is for', () => {
    const base = example();
    const v = variantOf(base);
    v.equipment = [];
    v.body.posture = 'relaxed';
    const r = variantReport(base, v);
    expect(r.ok).toBe(true);
    expect(r.changes.every((c) => c.class === 'variant')).toBe(true);
    expect(r.changedLayers).toEqual(['equipment', 'posture']);
  });

  it('a hair change is drift unless declared; declared, it is accepted and named', () => {
    const base = example();
    const v = variantOf(base);
    v.head.hair = { style: 'ponytail', color: '#3a2a1e' };
    const drift = variantReport(base, v);
    expect(drift.ok).toBe(false);
    expect(drift.issues.join()).toMatch(/add "hair" to identity.variantChanges/);
    v.identity.variantChanges = ['hair'];
    const ok = variantReport(base, v);
    expect(ok.ok).toBe(true);
    expect(ok.changes.find((c) => c.path.startsWith('head.hair'))!.class).toBe('declared');
  });

  it('body, skin tone and seed changes are always drift: a different person', () => {
    const base = example();
    for (const change of [(s: CharacterSpec) => (s.body.height += 0.02), (s: CharacterSpec) => (s.head.skin.tone = '#000000'), (s: CharacterSpec) => (s.generation.seed += 1)]) {
      const v = variantOf(base);
      v.identity.variantChanges = ['hair', 'facialHair', 'skinMaterial', 'age'];
      change(v);
      expect(variantReport(base, v).ok).toBe(false);
    }
    const aged = variantOf(base);
    aged.body.age = 70;
    aged.identity.variantChanges = ['age'];
    expect(classifyChanges(base, aged).find((c) => c.path === 'body.age')!.class).toBe('declared');
  });

  it('two variants with the same changes have the same variant fingerprint; a different change differs', () => {
    const base = example();
    const a = variantOf(base);
    a.equipment = [];
    const b = variantOf(base, 'other-name');
    b.equipment = [];
    expect(variantReport(base, a).variantFingerprint).toBe(variantReport(base, b).variantFingerprint);
    b.body.posture = 'stooped';
    expect(variantReport(base, b).variantFingerprint).not.toBe(variantReport(base, a).variantFingerprint);
  });
});

describe('history, rollback, invalidation, drift', () => {
  it('records versions with the layers each changed, refuses changed content under the same version, rolls back exactly', () => {
    const v1 = example();
    let h = recordVersion(emptyHistory(v1.identity.id), v1, 'first', '2026-12-07').history;
    expect(recordVersion(h, v1, 'again', '2026-12-07').recorded).toBe(false);
    const v2 = clone(v1);
    v2.body.height = 1.7;
    expect(() => recordVersion(h, v2, 'x', '2026-12-07')).toThrow(/bump identity.version/);
    v2.identity.version = '0.2.0';
    h = recordVersion(h, v2, 'taller', '2026-12-08').history;
    expect(h.entries[1]!.changedLayers).toEqual(['body']);
    expect(rollback(h, v1.identity.version)).toEqual(v1);
    expect(() => rollback(h, '9.9.9')).toThrow(/no recorded version/);
    h.entries[0]!.spec.body.height = 2;
    expect(() => rollback(h, v1.identity.version)).toThrow(/does not match its hash/);
  });

  it('a body change invalidates the body, appearance, grip and approval; posture only staging', () => {
    expect(invalidatedBy(['body'])).toEqual(expect.arrayContaining(['approval', 'character-grip (hand dimensions)']));
    expect(invalidatedBy(['posture'])).toEqual(['shot staging (eyelines, seat heights)']);
    expect(invalidatedBy(['narrative'])).toEqual([]);
  });

  it('repeated generation: identical hashes are no drift; any difference is named', () => {
    const a = { geometryHash: 'a1', proxyHash: 'p', items: { shoes02: 's' } };
    expect(generationDrift(a, { ...a })).toEqual([]);
    expect(generationDrift(a, { ...a, items: { shoes02: 't' } })).toEqual(['shoes02 geometry s → t']);
  });
});
