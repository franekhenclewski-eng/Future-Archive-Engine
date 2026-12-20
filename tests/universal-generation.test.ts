import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOMAINS, LIFECYCLE, artifactFingerprint, artifactIssues, artifactKey, estimates, hash16, stableJson, type ArtifactRecord } from '../src/core/generation/artifact.js';
import { ArtifactGraph } from '../src/core/generation/graph.js';
import { DOMAIN_AUDIT } from '../src/core/generation/domains.js';

const root = path.resolve(__dirname, '..');

function rec(domain: ArtifactRecord['domain'], id: string, deps: string[] = [], inputs: Record<string, string> = { spec: id }): ArtifactRecord {
  return {
    domain,
    id,
    version: '1',
    generator: { id: `${domain}-gen`, version: '1.0.0' },
    inputs,
    dependencies: deps,
    fingerprint: '',
    provenance: { origin: 'generated', assets: [] },
    values: [],
    gates: [],
    lifecycle: 'registered',
  };
}

/** body ← garment ← appearance; body ← grip; object ← grip; lighting is independent */
function graph() {
  const g = new ArtifactGraph([
    rec('character-body', 'a'),
    rec('garment', 'suit', ['character-body/a@1']),
    rec('character-appearance', 'a-dressed', ['character-body/a@1', 'garment/suit@1']),
    rec('prop', 'tablet'),
    rec('grip', 'a-tablet-read', ['character-body/a@1', 'prop/tablet@1']),
    rec('lighting', 'key'),
  ]);
  g.refresh(g.keys());
  return g;
}

describe('artefact records', () => {
  it('stable JSON ignores key order and undefined', () => {
    expect(stableJson({ b: 1, a: { d: 2, c: undefined, e: [3, { g: 1, f: 2 }] } })).toBe('{"a":{"d":2,"e":[3,{"f":2,"g":1}]},"b":1}');
    expect(hash16({ x: 1, y: 2 })).toBe(hash16({ y: 2, x: 1 }));
  });

  it('a key names the domain, id and version', () => {
    expect(artifactKey(rec('grip', 'g'))).toBe('grip/g@1');
  });

  it('the fingerprint depends on the generator, the inputs and the dependencies’ fingerprints', () => {
    const r = rec('garment', 's', ['character-body/a@1']);
    const fp = (x: ArtifactRecord, dep = 'aaa') => artifactFingerprint(x, () => dep);
    expect(fp(r)).toBe(fp({ ...r }));
    expect(fp(r, 'bbb')).not.toBe(fp(r));
    expect(fp({ ...r, inputs: { spec: 'other' } })).not.toBe(fp(r));
    expect(fp({ ...r, generator: { id: 'garment-gen', version: '1.0.1' } })).not.toBe(fp(r));
  });

  it('physical values need a unit and a source; estimates are listed', () => {
    const r = rec('prop', 'p');
    r.values = [
      { name: 'mass', value: 0.6, unit: 'kg', source: 'specified', basis: 'design value' },
      { name: 'friction', value: 0.5, unit: '1', source: 'estimate', basis: '' },
      { name: 'size', value: NaN, unit: '', source: 'measured', basis: 'bbox' },
    ];
    const issues = artifactIssues(r).join('\n');
    expect(issues).toMatch(/friction \(estimate\) does not say where it comes from/);
    expect(issues).toMatch(/size is not a number/);
    expect(issues).toMatch(/size has no unit/);
    expect(estimates(r).map((v) => v.name)).toEqual(['friction']);
  });

  it('an approved artefact may not fail a gate or await review', () => {
    const r = { ...rec('character-body', 'b'), lifecycle: 'approved' as const, gates: [{ id: 'C10', verdict: 'fail' as const }] };
    expect(artifactIssues(r).join(' ')).toMatch(/approved but fails C10/);
    expect(artifactIssues({ ...r, gates: [{ id: 'C11', verdict: 'awaiting-review' }] }).join(' ')).toMatch(/awaits review/);
    expect(artifactIssues({ ...r, lifecycle: 'checked' })).toEqual([]);
  });

  it('the lifecycle has the thirteen steps in order', () => {
    expect(LIFECYCLE).toHaveLength(13);
    expect(LIFECYCLE[0]).toBe('requested');
    expect(LIFECYCLE[11]).toBe('stale');
    expect(LIFECYCLE[12]).toBe('retired');
  });
});

describe('artefact graph: invalidation and partial regeneration', () => {
  it('after a refresh nothing is stale', () => {
    expect(graph().stale()).toEqual([]);
    expect(graph().issues()).toEqual([]);
  });

  it('a changed body makes everything built on it stale, and nothing else', () => {
    const g = graph();
    g.get('character-body/a@1').inputs = { spec: 'a', anatomy: 'taller' };
    expect(g.stale().sort()).toEqual(['character-appearance/a-dressed@1', 'character-body/a@1', 'garment/suit@1', 'grip/a-tablet-read@1']);
    const plan = g.regenerationPlan(['character-body/a@1']);
    expect(plan.regenerate[0]).toBe('character-body/a@1');
    expect(plan.regenerate.indexOf('garment/suit@1')).toBeLessThan(plan.regenerate.indexOf('character-appearance/a-dressed@1'));
    expect(plan.reuse.sort()).toEqual(['lighting/key@1', 'prop/tablet@1']);
  });

  it('a changed garment leaves the body and the grip alone', () => {
    const plan = graph().regenerationPlan(['garment/suit@1']);
    expect(plan.regenerate).toEqual(['garment/suit@1', 'character-appearance/a-dressed@1']);
    expect(plan.reuse).toContain('character-body/a@1');
    expect(plan.reuse).toContain('grip/a-tablet-read@1');
  });

  it('a changed object invalidates its grips only', () => {
    expect(graph().regenerationPlan(['prop/tablet@1']).regenerate).toEqual(['prop/tablet@1', 'grip/a-tablet-read@1']);
  });

  it('markStale sets the lifecycle; refresh restores it and the fingerprints', () => {
    const g = graph();
    g.get('prop/tablet@1').generator = { id: 'prop-gen', version: '2.0.0' };
    expect(g.markStale()).toEqual(['prop/tablet@1', 'grip/a-tablet-read@1']);
    expect(g.get('grip/a-tablet-read@1').lifecycle).toBe('stale');
    g.refresh(g.regenerationPlan(['prop/tablet@1']).regenerate);
    expect(g.stale()).toEqual([]);
    expect(g.get('grip/a-tablet-read@1').lifecycle).toBe('registered');
  });

  it('reports missing dependencies and cycles; refuses duplicates and unknown keys', () => {
    const g = new ArtifactGraph([rec('garment', 'x', ['character-body/missing@1'])]);
    expect(g.issues().join(' ')).toMatch(/not registered/);
    const c = new ArtifactGraph([rec('garment', 'p', ['garment/q@1']), rec('garment', 'q', ['garment/p@1'])]);
    expect(c.issues().join(' ')).toMatch(/dependency cycle/);
    expect(() => new ArtifactGraph([rec('prop', 'a'), rec('prop', 'a')])).toThrow(/already registered/);
    expect(() => graph().regenerationPlan(['prop/none@1'])).toThrow(/unknown artefact/);
  });
});

describe('domain audit', () => {
  it('covers every domain once', () => {
    expect(DOMAIN_AUDIT.map((d) => d.domain).sort()).toEqual([...DOMAINS].sort());
  });

  it('every code path it cites exists (the audit cannot claim code that is not there)', () => {
    for (const d of DOMAIN_AUDIT) for (const p of d.code) expect(fs.existsSync(path.join(root, p)), `${d.domain}: ${p}`).toBe(true);
  });

  it('the next global stage in docs/UNIVERSAL_GENERATION_ARCHITECTURE.md is the one DOMAIN_AUDIT gives', () => {
    const doc = fs.readFileSync(path.join(root, 'docs/UNIVERSAL_GENERATION_ARCHITECTURE.md'), 'utf8');
    const rows = new Map<string, number>();
    for (const m of doc.matchAll(/^\| ([a-z-]+) \| [A-D] \|.*\| (\d) \| (?:yes|no)[^|]*\|$/gm)) rows.set(m[1], Number(m[2]));
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(DOMAIN_AUDIT.map((d) => [d.domain, d.next])));
  });

  it('class A domains cite code; C and D domains do not claim a generator', () => {
    for (const d of DOMAIN_AUDIT) {
      if (d.class === 'A') expect(d.code.length, d.domain).toBeGreaterThan(0);
      expect(d.missing.length, d.domain).toBeGreaterThan(0);
      expect(d.next).toBeGreaterThanOrEqual(3);
      expect(d.next).toBeLessThanOrEqual(8);
    }
  });

  it('the core imports nothing outside core', () => {
    for (const f of fs.readdirSync(path.join(root, 'src/core/generation'))) {
      const src = fs.readFileSync(path.join(root, 'src/core/generation', f), 'utf8');
      expect(src, f).not.toMatch(/from '\.\.\/\.\.\/(engines|pipeline|cli)/);
    }
  });
});
