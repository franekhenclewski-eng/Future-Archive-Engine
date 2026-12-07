import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { clothingStatus, e2eFailureCases, e2eVerdict, loadE2ERun } from '../src/pipeline/character-e2e.js';
import { characterSystem as cs } from '../src/engines/character/index.js';
import { findBlender } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';

const RUNS = 'config/characters/e2e/runs';
const runs = fs.readdirSync(RUNS).map((f) => loadE2ERun(path.join(RUNS, f)));
const spec = (f: string) => cs.parseCharacterSpec(JSON.parse(fs.readFileSync(f, 'utf8')));

describe('end-to-end run configurations', () => {
  it('every run parses; every spec resolves without errors and is a test subject outside ARCHIVE 001–003', () => {
    expect(runs.map((r) => r.id).sort()).toEqual(['e2e-01', 'e2e-01-field', 'e2e-01-helmet', 'e2e-02', 'e2e-03']);
    for (const r of runs) {
      const s = spec(r.spec);
      expect(cs.resolve(s).issues.filter((i) => i.severity === 'error')).toEqual([]);
      expect(s.narrative.description).toMatch(/not a character design/);
      expect(cs.appearance.appearanceIssues(r.appearance as unknown as cs.appearance.AppearanceSpec)).toEqual([]);
    }
    for (const p of fs.readdirSync('projects')) {
      const f = path.join('projects', p, 'project.json');
      if (fs.existsSync(f)) expect(fs.readFileSync(f, 'utf8')).not.toMatch(/e2e-0\d/);
    }
  });

  it('the set covers the brief: different proportions, layers, one- and two-handed grips, age, several postures', () => {
    const specs = runs.map((r) => spec(r.spec));
    const heights = specs.map((s) => s.body.height);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.35);
    expect(Math.max(...specs.map((s) => s.body.age ?? 0))).toBeGreaterThanOrEqual(70);
    expect(new Set(specs.map((s) => cs.habitualPosture(s))).size).toBeGreaterThanOrEqual(3);
    const layered = runs
      .find((r) => r.id === 'e2e-02')!
      .appearance.items.map(cs.appearance.catalogItem)
      .filter((c) => c.kind === 'garment');
    expect(new Set(layered.map((c) => c.layer)).size).toBe(2);
    const handsUsed = runs.flatMap((r) => r.grips.map((g) => cs.interaction.interactionObject(g.object).intents.find((i) => i.id === g.intent)!.hands));
    expect(handsUsed).toContain(1);
    expect(handsUsed).toContain(2);
    expect(runs.some((r) => r.base)).toBe(true);
  });

  it('the variant is a valid variant of its base: hair declared, body untouched', () => {
    const v = runs.find((r) => r.base)!;
    const r = cs.variantReport(spec(v.base!), spec(v.spec));
    expect(r.ok).toBe(true);
    expect(r.changes.filter((c) => c.class === 'declared').map((c) => c.path)).toEqual(['head.hair.style']);
    expect(r.changedLayers).not.toContain('body');
  });
});

describe('end-to-end verdicts', () => {
  it('any failed step fails the run; limitations and review items do not', () => {
    expect(e2eVerdict([{ status: 'pass' }, { status: 'pass' }])).toBe('pass');
    expect(e2eVerdict([{ status: 'pass' }, { status: 'limitation' }, { status: 'review' }])).toBe('pass-with-limitations');
    expect(e2eVerdict([{ status: 'limitation' }, { status: 'fail' }])).toBe('fail');
  });

  it('clothing: a fitted-state failure is a failure; skinned-pose failures are listed as the skinning limitation', () => {
    const ok = { id: 'male_worksuit01.inside', pass: true };
    expect(clothingStatus([ok]).status).toBe('pass');
    const posed = clothingStatus([ok, { id: 'male_worksuit01.sit.pokeThrough', pass: false }, { id: 'female_sportsuit01.under.male_worksuit01.walk', pass: false }]);
    expect(posed).toEqual({ status: 'limitation', fitted: [], skinned: ['male_worksuit01.sit.pokeThrough', 'female_sportsuit01.under.male_worksuit01.walk'] });
    const bind = clothingStatus([
      { id: 'male_worksuit01.bind.pokeThrough', pass: false },
      { id: 'body.unchanged', pass: false },
    ]);
    expect(bind.status).toBe('fail');
    expect(bind.fitted).toEqual(['male_worksuit01.bind.pokeThrough', 'body.unchanged']);
  });
});

describe('controlled failures', () => {
  it('each stops before any Blender work with an error naming the cause', async () => {
    const cases = await e2eFailureCases('config/characters/e2e/e2e-01-standard.json');
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases) expect(c.clear, `${c.case}: ${c.error}`).toBe(true);
  });

  it('an explicit FAE_BLENDER that is missing or not Blender is an error, never a silent fallback', () => {
    const missing = findBlender(loadRenderConfig(), { FAE_BLENDER: '/nonexistent/blender', PATH: '' }, 'generation');
    expect(missing.install).toBeNull();
    expect(missing.tried).toEqual(['/nonexistent/blender (FAE_BLENDER): does not exist']);
    const notBlender = findBlender(loadRenderConfig(), { FAE_BLENDER: '/bin/true', PATH: '' }, 'generation');
    expect(notBlender.install).toBeNull();
    expect(notBlender.tried).toEqual(['/bin/true: no version output']);
  });
});

describe('gate with a generated, dressed body', () => {
  const a = cs.resolve(spec('config/characters/e2e/e2e-01-standard.json'));
  const check = (id: string, pass: boolean) => ({ id, pass, measured: 1, limit: 'x' });
  const base = { geometryHash: 'g', c1: { pass: true, checks: [check('stature', true)] }, c4: { pass: true, checks: [check('manifold', true)] } };
  const status = (id: string, gen: Parameters<typeof cs.characterGate>[1]) => cs.characterGate(a, gen).results.find((r) => r.criterion.id === id)!;

  it('C10 and C5 stay not-measured without the measurements', () => {
    expect(status('C10', { generated: base }).status).toBe('not-measured');
    expect(status('C5', { generated: base }).status).toBe('not-measured');
  });

  it('a measured C10 is judged; a failed pose check is named', () => {
    expect(status('C10', { generated: { ...base, c10: { pass: true, checks: [check('stand.foldedFaces', true)] } } }).status).toBe('pass');
    const r = status('C10', { generated: { ...base, c10: { pass: false, checks: [check('sit.foldedFaces', false)] } } });
    expect(r.status).toBe('fail');
    expect(r.evidence[0]).toMatch(/^sit\.foldedFaces measured 1/);
  });

  it('the appearance fit checks judge C5', () => {
    expect(status('C5', { generated: { ...base, clothing: { checks: [{ id: 'shirt.inside', pass: true }] } } }).status).toBe('pass');
    const r = status('C5', { generated: { ...base, clothing: { checks: [{ id: 'shirt.sit.pokeThrough', pass: false }] } } });
    expect(r.status).toBe('fail');
    expect(r.evidence).toEqual(['shirt.sit.pokeThrough failed']);
  });
});
