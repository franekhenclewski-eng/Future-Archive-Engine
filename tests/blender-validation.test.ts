/**
 * The pure part of the Blender-dependent validation (scripts/lib/blender-validation.mjs; runner
 * scripts/blender-validation.mjs; docs/production/BLENDER_VALIDATION.md): the list as data, the classification of
 * vitest's JSON report and of the PoC adapter tests' output, the C10 rows and their verdict, and the exit-code rule. Runs
 * everywhere: nothing here starts Blender.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as B from '../scripts/lib/blender-validation.mjs';
import { GATES, SKIP_HINTS, endGuard, vitestAudit } from '../scripts/lib/verify-steps.mjs';
import { c10Checks } from '../src/engines/character/system/generation.js';
import { DEFAULT_CORRECTIVES } from '../src/engines/deformation/index.js';

const tracked = new Set(spawnSync('git', ['ls-files'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean));

/** The names the code under `node` uses (comments and strings are not code). */
function namesIn(node: ts.Node, out = new Set<string>()): Set<string> {
  if (ts.isIdentifier(node)) out.add(node.text);
  ts.forEachChild(node, (n) => void namesIn(n, out));
  return out;
}

const parsed = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
/** Whether one of the names stands anywhere in the text: only such a file has to be parsed. */
const mentions = (text: string, names: Set<string>): boolean => [...names].some((n) => text.includes(n));

/**
 * `findBlender`, and every name that the top-level code of `file` or of a module of tests/ it imports makes of it (an
 * exported HAS_BLENDER). `within`: the modules this call is nested in, against an import cycle.
 */
function blenderNames(file: string, read: (file: string) => string, within: readonly string[] = []): Set<string> {
  const names = new Set(['findBlender']);
  if (within.includes(file)) return names;
  const text = read(file);
  for (const [, module] of text.matchAll(/\b(?:from|import\()\s*['"](\.[^'"]*)['"]/g)) {
    const from = path.posix.join(path.posix.dirname(file), module).replace(/\.js$/, '.ts');
    if (from.startsWith('tests/')) for (const n of blenderNames(from, read, [...within, file])) names.add(n);
  }
  if (!mentions(text, names)) return names;
  const { statements } = parsed(file, text);
  // what the top-level code declares, each with the code it is made of
  const made = statements.flatMap((s): { name: ts.Node; of: ts.Node }[] => {
    if (ts.isVariableStatement(s)) return s.declarationList.declarations.map((d) => ({ name: d.name, of: d }));
    if (ts.isFunctionDeclaration(s) && s.name) return [{ name: s.name, of: s }];
    const listed = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : ts.isExportDeclaration(s) ? s.exportClause : undefined;
    return listed && 'elements' in listed ? listed.elements.map((e) => ({ name: e.name, of: e })) : [];
  });
  for (let before = 0; before < names.size;) {
    before = names.size;
    for (const m of made) if ([...namesIn(m.of)].some((n) => names.has(n))) namesIn(m.name, names);
  }
  return names;
}

/** Whether the code of a test file uses `findBlender`, or a name made of it. */
function looksForBlender(file: string, read: (file: string) => string): boolean {
  const names = blenderNames(file, read);
  const text = read(file);
  return mentions(text, names) && [...namesIn(parsed(file, text))].some((n) => names.has(n));
}

/** Skip conditions that no Blender run lifts: the operating system, and a python3 for a script that needs no Blender. */
const NOT_ENABLED_HERE = /process\.platform|!python\b/;

/** How many tests of a test file wait for a Blender or its artefacts: those skipped by their own condition or by that of a `describe` around them, each as often as its loop or `each` makes it. */
function gatedTestsIn(file: string, text: string): number {
  const rows = (list: ts.Expression): number => {
    if (!ts.isArrayLiteralExpression(list)) throw new Error(`${file}: tests made from ${list.getText()}: write the list out, or teach this count to read it`);
    return list.elements.length;
  };
  const count = (node: ts.Node, gated: boolean): number => {
    let inGate = gated;
    const inside = (): number => {
      let sum = 0;
      ts.forEachChild(node, (c) => void (sum += count(c, inGate)));
      return sum;
    };
    if (ts.isForOfStatement(node)) {
      const each = inside();
      return each && each * rows(node.expression);
    }
    if (!ts.isCallExpression(node)) return inside();
    // it.skipIf(…).each([…])(name, fn): what is called in the end, and what the calls before it say
    let made: ts.Expression = node.expression;
    let list: ts.Expression | null = null;
    while (ts.isCallExpression(made) || ts.isPropertyAccessExpression(made)) {
      if (ts.isCallExpression(made) && ts.isPropertyAccessExpression(made.expression)) {
        const how = made.expression.name.text;
        if (/^(skip|run)If$/.test(how) && !NOT_ENABLED_HERE.test(made.arguments[0].getText())) inGate = true;
        if (how === 'each') list = made.arguments[0];
      }
      made = made.expression;
    }
    const name = ts.isIdentifier(made) && node.arguments.length > 1 ? made.text : '';
    if (name !== 'it' && name !== 'test' && name !== 'describe') [inGate, list] = [gated, null];
    const n = name === 'it' || name === 'test' ? Number(inGate) : inside();
    return n && n * (list ? rows(list) : 1);
  };
  return count(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), false);
}

describe('the list of what is validated', () => {
  const items = B.plan();

  it('names only tracked files, and every item id once', () => {
    for (const i of items) for (const f of i.files) expect(tracked.has(f), `${i.id}: ${f}`).toBe(true);
    for (const f of [...B.BODY_SPECS, ...B.DRESSED_RUNS.map((d) => d.run), B.POC_TESTS, ...B.GATED_FILES.map((g) => g.file)]) expect(tracked.has(f), f).toBe(true);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('every prerequisite is an earlier item, and every step is known', () => {
    const seen = new Set<string>();
    for (const i of items) {
      expect(Object.keys(B.STEPS)).toContain(i.step);
      for (const a of i.after) expect(seen.has(a), `${i.id} after ${a}`).toBe(true);
      seen.add(i.id);
    }
  });

  it('covers the 16 bodies (tracked specs, file name = identity), the twelve gated files, the PoC tests and the e2e dressings', () => {
    expect(B.BODY_SPECS).toHaveLength(16);
    for (const spec of B.BODY_SPECS) expect(JSON.parse(fs.readFileSync(spec, 'utf8')).identity.id).toBe(B.bodyId(spec));
    for (const d of B.DRESSED_RUNS) {
      const run = JSON.parse(fs.readFileSync(d.run, 'utf8'));
      expect(run.id).toBe(B.runId(d.run));
      expect(JSON.parse(fs.readFileSync(run.spec, 'utf8')).identity.id).toBe(d.body);
      expect(B.BODY_SPECS.map(B.bodyId)).toContain(d.body);
    }
    expect(items.filter((i) => i.step === 'V4').map((i) => i.id.slice(3))).toEqual(B.BODY_SPECS.map(B.bodyId));
    expect(items.filter((i) => i.step === 'V5')).toHaveLength(5 * 3);
    // the gated files are the ones verify knows how to enable
    for (const g of B.GATED_FILES) expect(Object.keys(SKIP_HINTS)).toContain(g.file);
    const poc = fs.readFileSync(B.POC_TESTS, 'utf8');
    expect(poc.match(/^def test_\w+\(\):/gm)).toHaveLength(B.POC_COUNT);
  });

  // regression: written by hand, the plan said 8 gated tests of a file that had 17, 3 of one that had 4, and the test
  // added up what was written
  it('says as many gated tests of each file as the file has, in the list and in the documents', () => {
    const page = fs.readFileSync('docs/production/BLENDER_VALIDATION.md', 'utf8');
    for (const g of B.GATED_FILES) {
      const has = gatedTestsIn(g.file, fs.readFileSync(g.file, 'utf8'));
      expect(g.gated, g.file).toBe(has);
      expect(page).toContain(`| \`${g.file}\` | ${has} | `);
    }
    const all = B.GATED_FILES.reduce((n, g) => n + g.gated, 0);
    expect(page).toContain(`Blender- or artefact-gated tests, ${all} gated tests,`);
    expect(fs.readFileSync('docs/TESTING.md', 'utf8')).toContain(`files, ${all} gated tests)`);
  });

  it('counts gated tests in every form they are written in', () => {
    const count = (text: string) => gatedTestsIn('tests/x.test.ts', text);
    const three = `it('a', () => {});\n  it('b', async () => { expect(run.it('no test')).toBe(1); });\n  it.each([[1], [2]])('c %s', () => {});`;
    expect(count(`describe('x', () => {\n  ${three}\n});`)).toBe(0);
    expect(count(`describe.skipIf(!blender)('x', () => {\n  ${three}\n});`)).toBe(4);
    expect(count(`describe.skipIf(!blender)('x', () => {\n  describe('y', () => { ${three} });\n  for (const id of ['a', 'b', 'c'])\n    it(id, () => {});\n});`)).toBe(7);
    expect(count(`describe('x', () => {\n  it('a', () => {});\n  it.skipIf(!dressed.length)('b', () => {});\n  it.skipIf(!blender).each([1, 2])('c', () => {});\n});`)).toBe(3);
    expect(count(`it.skipIf(process.platform === 'win32')('a', () => {});\ndescribe.skipIf(!python)('x', () => { it('b', () => {}); });`)).toBe(0);
    expect(() => count(`describe.skipIf(!blender)('x', () => { it.each(CASES)('a', () => {}); });`)).toThrow(/write the list out/);
  });

  // Four files added after the lists were made were in neither: this runner did not run them, and `verify` passed a branch
  // that changed the code they test while they were skipped (F7). A test finds its Blender with findBlender, whatever its
  // skip condition looks like, so a file whose code uses it must be listed.
  it('every test file that looks for a Blender is run here, gates a local verify pass, and says how to enable it', () => {
    // a file that looks for a Blender and needs none, with the reason
    const noBlender = { 'tests/character-e2e.test.ts': 'gives findBlender two paths that are no Blender' };
    const read = (f: string): string => (tracked.has(f) ? fs.readFileSync(f, 'utf8') : '');
    const found = [...tracked].filter((f) => /^tests\/[^/]+\.test\.ts$/.test(f) && looksForBlender(f, read)).sort();
    for (const f of Object.keys(noBlender)) expect(found, f).toContain(f);
    const gated = found.filter((f) => !(f in noBlender));
    expect(
      B.GATED_FILES.filter((g) => g.blender === 'runs')
        .map((g) => g.file)
        .sort(),
    ).toEqual(gated);
    expect([...GATES.find((g) => g.id === 'blender')!.tests].sort()).toEqual(gated);
    for (const f of gated) expect(SKIP_HINTS[f as keyof typeof SKIP_HINTS], f).toMatch(/needs Blender/);
  });

  it('sees a test look for a Blender in every form of the look-up and of the skip', () => {
    const helpers = `import { findBlender, profileFor } from '../src/engines/cycles/index.js';
export const DRAFT = profileFor(cfg, 'draft');
const { install } = findBlender(cfg);
export const HAS_BLENDER = !!install;
export function blenderIt(name: string) { return it.skipIf(!HAS_BLENDER)(name, () => {}); }`;
    const looks = (test: string): boolean =>
      looksForBlender('tests/x.test.ts', (f) => ({ 'tests/x.test.ts': test, 'tests/helpers.ts': helpers, 'tests/more.ts': `export { HAS_BLENDER as READY } from './helpers.js';` })[f] ?? '');
    const plain = `const blender = findBlender(cfg).install;\n`;
    for (const test of [
      `${plain}describe.skipIf(!blender)('x', () => {});`,
      `${plain}describe.skipIf(\n  !(blender && assets),\n)('x', () => {});`,
      `${plain}describe.skipIf(!blender || !fs.existsSync(SKEL))('x', () => {});`,
      `${plain}it('x', (ctx) => { if (!blender) return ctx.skip(); });`,
      `${plain}it('x', { skip: !blender }, () => {});`,
      `const { install: blender } = findBlender(cfg);\ndescribe.skipIf(!blender)('x', () => {});`,
      `describe.runIf(cycles.findBlender(cfg).install)('x', () => {});`,
      `import { HAS_BLENDER } from './helpers.js';\ndescribe.skipIf(!HAS_BLENDER)('x', () => {});`,
      `import * as H from './helpers.js';\nH.blenderIt('x');`,
      `import { READY as ok } from './more.js';\ndescribe.skipIf(!ok)('x', () => {});`,
      `const { HAS_BLENDER: ok } = await import('./helpers.js');\ndescribe.skipIf(!ok)('x', () => {});`,
    ])
      expect(looks(test), test).toBe(true);
    for (const test of [
      `// findBlender(cfg) decides whether the others skip\nimport { DRAFT } from './helpers.js';\ndescribe.skipIf(!DRAFT)('Blender', () => {});`,
      `expect(gate).toMatch('findBlender(cfg)');`,
    ])
      expect(looks(test), test).toBe(false);
  });

  it('the documented C10 result belongs to the default stack the engine runs today', () => {
    expect(DEFAULT_CORRECTIVES.map((c) => `${c.id}@${c.version}`)).toEqual(['tension-relax@2.0.0', 'tension-relax@2.0.0', 'joint-volume@1.1.0', 'skin-contact@2.1.0']);
    expect(Object.keys(B.C10_DOCUMENTED).sort()).toEqual([...B.C10_E2E].sort());
    expect(Object.values(B.C10_DOCUMENTED).reduce((n, d) => n + d.passAfter, 0)).toBe(72);
    expect(B.STACKS.filter((s) => s.step === 'V5').map((s) => s.name)).toEqual(['3.0.0', 'S4n1', 'S4n2', '2.1.0', '0.5.0']);
  });

  it('--only selects the named items and what they need; a gated file needs its artefacts', () => {
    const only = B.select(items, ['V1.gltf-import']);
    expect([...only].sort()).toEqual(['V1.gltf-import', 'dress.e2e-03', 'env', 'generate.e2e-03-senior-petite']);
    expect(B.select(items, ['V3'])).toEqual(new Set(['V3.poc', 'env']));
    expect(B.select(items, null).size).toBe(items.length);
    expect(() => B.select(items, ['V7'])).toThrow(/unknown item or step V7/);
  });

  it('a prerequisite that failed or did not run blocks an item, with the reason', () => {
    const item = items.find((i) => i.id === 'physics.e2e-03')!;
    expect(B.blockedBy(item, new Map())).toBe('prerequisite dress.e2e-03 was not run');
    expect(B.blockedBy(item, new Map([['dress.e2e-03', { status: 'fail' }]]))).toBe('prerequisite dress.e2e-03 failed');
    expect(B.blockedBy(item, new Map([['dress.e2e-03', { status: 'not-run' }]]))).toBe('prerequisite dress.e2e-03 did not run');
    expect(B.blockedBy(item, new Map([['dress.e2e-03', { status: 'pass' }]]))).toBeNull();
  });
});

describe('classification of a vitest JSON report: a skip is never a pass', () => {
  const root = '/r';
  const gated = B.GATED_FILES.find((g) => g.file === 'tests/gltf-import.test.ts')!;
  const report = (statuses: string[], message = '') => ({
    testResults: [
      {
        name: '/r/tests/gltf-import.test.ts',
        status: statuses.includes('failed') || message ? 'failed' : 'passed',
        message,
        assertionResults: statuses.map((status, i) => ({ ancestorTitles: ['glTF reader'], title: `t${i}`, status, failureMessages: status === 'failed' ? ['AssertionError: x'] : [] })),
      },
    ],
  });
  const classify = (r: ReturnType<typeof report>) => {
    const tests = r.testResults.flatMap((f) => f.assertionResults.map((a) => ({ file: 'tests/gltf-import.test.ts', name: `glTF reader › ${a.title}`, status: a.status })));
    const exitCode = r.testResults.some((f) => f.status === 'failed') ? 1 : 0;
    return B.gatedFileStatus(gated, vitestAudit(r, root), tests, { exitCode, files: [gated.file] });
  };

  it('all passed → pass', () => {
    expect(classify(report(['passed', 'passed']))).toMatchObject({ status: 'pass', counts: { tests: 2, passed: 2, failed: 0, skipped: 0 } });
  });
  it('one skipped → not-run, naming the test and what it needs', () => {
    const s = classify(report(['passed', 'skipped']));
    expect(s.status).toBe('not-run');
    expect(s.reason).toContain('glTF reader › t1');
    expect(s.reason).toContain(gated.needs);
  });
  it('a failure wins over a skip → fail', () => {
    const s = classify(report(['failed', 'skipped']));
    expect(s.status).toBe('fail');
    expect(s.reason).toMatch(/failed: glTF reader › t0: AssertionError/);
  });
  it('a file error → fail; a file missing from the report → not-run', () => {
    expect(classify(report(['passed'], 'Error: hook timed out')).status).toBe('fail');
    expect(B.gatedFileStatus(gated, vitestAudit({ testResults: [] }, root), [], { exitCode: 0, files: [gated.file] })).toMatchObject({
      status: 'not-run',
      reason: 'tests/gltf-import.test.ts is not in the vitest report',
    });
  });
  it('regression: an error no gated file is blamed for, or a non-zero vitest exit without a failure → fail, never pass', () => {
    // the runner ignored vitest's exit code and every error outside the gated files: all gated tests passed, vitest
    // exited 1 on an unhandled rejection, and V1 still reported pass
    const r = report(['passed', 'passed']);
    const tests = r.testResults[0].assertionResults.map((a) => ({ file: gated.file, name: `glTF reader › ${a.title}`, status: a.status }));
    const run = { exitCode: 1, files: [gated.file] };
    const unhandled = vitestAudit(r, root, { reason: 'failed', suites: [], unhandled: [{ file: null, type: 'Unhandled Rejection', error: 'Error: boom' }] });
    expect(B.gatedFileStatus(gated, unhandled, tests, run)).toMatchObject({ status: 'fail', reason: expect.stringContaining('(no test file): Unhandled Rejection: Error: boom') });
    // the errors report is missing: what happened outside the tests is unknown
    expect(B.gatedFileStatus(gated, vitestAudit(r, root, null), tests, { exitCode: 0, files: [gated.file] }).status).toBe('fail');
    // vitest exit 1 with every test passed and no error in its reports
    expect(B.gatedFileStatus(gated, vitestAudit(r, root, { reason: 'failed', suites: [], unhandled: [] }), tests, run)).toMatchObject({
      status: 'fail',
      reason: 'vitest exit 1 with no failed test and no error in its reports',
    });
    // another gated file of the same run failed: this file keeps its own verdict
    const other = { file: 'tests/interaction.test.ts', name: 'x', status: 'failed' };
    const audit = { ...vitestAudit(r, root, { reason: 'failed', suites: [], unhandled: [] }), failed: [{ file: other.file, name: other.name, timeout: false, message: 'AssertionError' }] };
    expect(B.gatedFileStatus(gated, audit, [...tests, other], { exitCode: 1, files: [gated.file, other.file] }).status).toBe('pass');
  });
});

describe('the PoC adapter tests', () => {
  const lines = (n: number, fail = -1) => Array.from({ length: n }, (_, i) => (i === fail ? `FAIL test_t${i}: boom` : `PASS test_t${i} ok (0.1s)`)).join('\n');
  it('pass only with RESULT n/n, n lines, exit 0', () => {
    const n = B.POC_COUNT;
    expect(B.pocResult(`${lines(n)}\nRESULT ${n}/${n} passed`, 0)).toMatchObject({ status: 'pass', result: { passed: n, total: n } });
    expect(B.pocResult(`${lines(n, 3)}\nRESULT ${n - 1}/${n} passed`, 1)).toMatchObject({ status: 'fail', reason: `RESULT ${n - 1}/${n}; failed: test_t3: boom` });
    expect(B.pocResult(`${lines(n - 1)}\nRESULT ${n - 1}/${n - 1} passed`, 0).status).toBe('fail');
    expect(B.pocResult(lines(n), 0)).toMatchObject({ status: 'fail', reason: 'no RESULT line (Blender exit 0)' });
    expect(B.pocResult(`${lines(n)}\nRESULT ${n}/${n} passed`, 1)).toMatchObject({ status: 'fail', reason: `RESULT ${n}/${n} but Blender exit 1` });
  });
});

describe('C10 rows (production rule c10Checks) and their verdict', () => {
  const pose = (f: number, n: number, mn: number, mx: number) => ({ foldedFaces: f, newIntersections: n, edgeStretch: { min: mn, max: mx } });
  const poses = (p: ReturnType<typeof pose>) => Object.fromEntries(['P0', 'stand', 'walk', 'sit', 'reach', 'overhead'].map((k) => [k, p]));
  const measure = {
    reference: poses(pose(10, 500, 0.2, 2)),
    generated: { ...poses(pose(10, 520, 0.2, 2)), sit: pose(12, 520, 0.1, 2) },
    corrected: { ...poses(pose(10, 500, 0.2, 2)), P0: pose(10, 501, 0.2, 2) },
  };
  /** the same body with no pair left: what the documented 24 of 24 looks like */
  const clean = { ...measure, corrected: poses(pose(10, 500, 0.2, 2)) };
  const base = { stack: 'default', run: 'validation-x', fingerprint: 'x', correctives: [], blender: '5.0.1', commit: 'c', generator: 'mh-skeletal@1.5.0', measure };

  it('builds the before/after checks of the committed rows with the production rule', () => {
    const row = B.c10Row({ ...base, id: 'e2e-03-senior-petite' }, c10Checks);
    expect(row.checks).toHaveLength(24);
    expect(row.passBefore).toBe(24 - 6 - 2); // six newIntersections over the reference, sit folds and its edgeMin
    expect(row.passAfter).toBe(23);
    expect(row.checks.find((c) => c.id === 'P0.newIntersections')).toMatchObject({ limit: '≤ reference (500)', reference: 500, before: 520, after: 501, passBefore: false, passAfter: false });
    // the committed rows of c10.json have the same check ids in the same order
    const committed = JSON.parse(fs.readFileSync('docs/deformation/benchmarks/c10.json', 'utf8')).blender[0].checks.map((c: { id: string }) => c.id);
    expect(row.checks.map((c) => c.id)).toEqual(committed);
  });

  it('a default-stack row of an e2e body must reproduce the documented result; other rows are measurements', () => {
    for (const id of B.C10_E2E) {
      expect(B.c10Verdict(B.c10Row({ ...base, measure: clean, id }, c10Checks)).status).toBe('pass');
      // one finger pair over the reference, the result of engine 0.5.0 on e2e-03, is a regression on every body
      const worse = B.c10Verdict(B.c10Row({ ...base, id }, c10Checks));
      expect(worse).toMatchObject({ status: 'fail' });
      expect(worse.reason).toContain('documented 24/24, measured');
    }
    expect(B.c10Verdict(B.c10Row({ ...base, id: 'bench-04-heavy' }, c10Checks))).toMatchObject({ status: 'pass', reason: expect.stringMatching(/^measured: 16\/24 before, 23\/24 after/) });
    expect(B.c10Verdict(B.c10Row({ ...base, stack: 'S4n2', id: 'e2e-01-standard' }, c10Checks)).status).toBe('pass');
  });

  it('regression: a row whose Blender re-measure differs from result.json fails its item and is not written', () => {
    // the runner wrote every measured row to c10.json, also when the re-measure showed it measured another body
    const row = B.c10Row({ ...base, measure: clean, id: 'e2e-03-senior-petite' }, c10Checks);
    expect(B.c10Result(row, { generated: true, reference: true })).toMatchObject({ status: 'pass', write: true });
    expect(B.c10Result(row, { generated: false, reference: true })).toMatchObject({ status: 'fail', write: false, reason: expect.stringContaining('row not written') });
    expect(B.c10Result(row, null)).toMatchObject({ status: 'fail', write: false });
    // a measured regression is still written: it is what Blender measured
    expect(B.c10Result(B.c10Row({ ...base, id: 'e2e-01-standard' }, c10Checks), { generated: true, reference: true })).toMatchObject({ status: 'fail', write: true });
  });

  it('regression: a rig export passes only when it rebuilt exactly the stored body', () => {
    // the runner accepted any export that exited 0; the CLI exits 0 also when the hashes or the C10 measures differ
    const line = 'EXPORT_OK e2e-03-senior-petite hash=3f23daf4823609e9 stored=3f23daf4823609e9 c10_same=True c10_ref_same=True maxk=9 t=9.0s';
    expect(B.rigExportResult(`Blender 5.0.1\n${line}\n`)).toEqual({ status: 'pass', reason: line });
    expect(B.rigExportResult(line.replace('stored=3f23daf4823609e9', 'stored=0000000000000000'))).toMatchObject({
      status: 'fail',
      reason: expect.stringContaining('is not the stored 0000000000000000'),
    });
    expect(B.rigExportResult(line.replace('c10_same=True', 'c10_same=False')).status).toBe('fail');
    expect(B.rigExportResult(line.replace('c10_ref_same=True', 'c10_ref_same=False')).status).toBe('fail');
    expect(B.rigExportResult('[exit 0]')).toEqual({ status: 'fail', reason: 'no EXPORT_OK line in the export output' });
  });

  it('reads the mirror and re-measure lines of the deformation CLI', () => {
    expect(B.mirrorCounts('e2e-03 C10 mirror (dual-quaternion; tension-relax + skin-contact): 18/24 before, 24/24 after')).toEqual({
      stack: 'dual-quaternion; tension-relax + skin-contact',
      passBefore: 18,
      passAfter: 24,
      total: 24,
    });
    expect(B.remeasureLine('e2e-03: Blender re-measure equals result.json — generated true, reference false')).toEqual({ generated: true, reference: false });
    expect(B.remeasureLine('nothing')).toBeNull();
  });

  it('--write-c10 replaces the row of the same body and stack and keeps every other row', () => {
    const old = [{ id: 'e2e-01-standard' }, { id: 'a', stack: 'default', v: 1 }, { id: 'a', stack: 'S4n1', v: 1 }, { id: 'b', stack: 'default', v: 1 }];
    const rows = [
      { id: 'a', stack: 'default', v: 2 },
      { id: 'c', stack: 'default', v: 2 },
    ];
    // a partial run (--only) does not drop the rows it did not measure; the historical row without a stack stays
    expect(B.mergeC10Rows(old, rows)).toEqual([
      { id: 'e2e-01-standard' },
      { id: 'a', stack: 'default', v: 2 },
      { id: 'a', stack: 'S4n1', v: 1 },
      { id: 'b', stack: 'default', v: 1 },
      { id: 'c', stack: 'default', v: 2 },
    ]);
    // the committed rows: three historical rows, then one row per body and stack, no duplicates
    const committed = JSON.parse(fs.readFileSync('docs/deformation/benchmarks/c10.json', 'utf8')).blender as { id: string; stack?: string }[];
    expect(committed.filter((r) => !r.stack).length).toBe(3);
    const keys = committed.filter((r) => r.stack).map((r) => `${r.id} ${r.stack}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      B.mergeC10Rows(
        committed,
        committed.filter((r) => r.stack),
      ),
    ).toEqual(committed);
  });

  it('lists the FAIL and PARTIAL checks of a detail check row', () => {
    // the detail check writes upper-case statuses: a lower-case comparison listed no FAIL of 17 (first run, V6.check)
    const row = {
      checks: [
        { id: 'a', status: 'FAIL' },
        { id: 'b', status: 'PASS' },
        { id: 'c', status: 'PARTIAL' },
        { id: 'd', status: 'NOT TESTED' },
        { id: 'e', status: 'FAIL' },
      ],
    };
    expect(B.detailStatuses(row)).toEqual({ failing: ['a', 'e'], partial: ['c'] });
  });
});

describe('the validation document states the committed Blender rows', () => {
  it('regression: the V4 table of BLENDER_VALIDATION.md equals the default-stack rows of c10.json, total included', () => {
    // the total line said 334 before, while the rows it sums (and c10.json) give 326
    const doc = fs.readFileSync('docs/production/BLENDER_VALIDATION.md', 'utf8');
    const rows = (
      JSON.parse(fs.readFileSync('docs/deformation/benchmarks/c10.json', 'utf8')).blender as { id: string; stack?: string; passBefore: number; passAfter: number; checks: unknown[] }[]
    ).filter((r) => r.stack === 'default');
    expect(rows.map((r) => r.id)).toEqual(B.BODY_SPECS.map(B.bodyId));
    for (const r of rows) {
      const m = new RegExp(`^\\| ${r.id} \\| (\\d+) → (\\d+) \\|`, 'm').exec(doc);
      expect(m, r.id).not.toBeNull();
      expect([Number(m![1]), Number(m![2])], r.id).toEqual([r.passBefore, r.passAfter]);
    }
    const total = /^\| \*\*total\*\* \| \*\*(\d+) → (\d+) of (\d+)\*\* \|/m.exec(doc);
    expect(total).not.toBeNull();
    const sum = (k: 'passBefore' | 'passAfter') => rows.reduce((n, r) => n + r[k], 0);
    expect(total!.slice(1).map(Number)).toEqual([sum('passBefore'), sum('passAfter'), rows.reduce((n, r) => n + r.checks.length, 0)]);
  });
});

describe('exit code and report', () => {
  it('1 when an item failed, else 2 when one did not run, else 0', () => {
    expect(B.exitCodeOf([{ status: 'pass' }, { status: 'pass' }])).toBe(0);
    expect(B.exitCodeOf([{ status: 'pass' }, { status: 'not-run' }])).toBe(2);
    expect(B.exitCodeOf([{ status: 'not-run' }, { status: 'fail' }])).toBe(1);
    expect(B.exitCodeOf([])).toBe(0);
  });

  it('Blender executed an item only when the item starts Blender and ran', () => {
    expect(B.blenderExecuted({ blender: 'runs' }, { status: 'pass' })).toBe(true);
    expect(B.blenderExecuted({ blender: 'runs' }, { status: 'fail' })).toBe(true);
    expect(B.blenderExecuted({ blender: 'runs' }, { status: 'not-run' })).toBe(false);
    expect(B.blenderExecuted({ blender: 'runs' }, { status: 'fail', ran: false })).toBe(false);
    expect(B.blenderExecuted({ blender: 'reads' }, { status: 'pass' })).toBe(false);
  });

  it('regression: a character the generator cache already held (--reuse) was not made by Blender in this run', () => {
    // the report said Blender ran a cached generate (1.3 s, no Blender process) like a fresh one
    const gen = 'e2e-03-senior-petite: request 6e3157821739d8bd, geometry 3f23daf4823609e9, Blender 5.0.1';
    expect(B.characterLine('generate', 'e2e-03-senior-petite', `x\n${gen}\n`)).toEqual({ first: '6e3157821739d8bd', second: '3f23daf4823609e9', blender: '5.0.1', cached: false, ran: true });
    const cached = B.characterLine('generate', 'e2e-03-senior-petite', `${gen} (cached)`)!;
    expect(cached).toMatchObject({ cached: true, ran: false });
    expect(B.blenderExecuted({ blender: 'runs' }, { status: 'pass', ran: cached.ran })).toBe(false);
    expect(B.characterLine('dress', 'e2e-03', 'e2e-03: body 3f23daf4823609e9, appearance 897de573006fcb3f, Blender 5.0.1 (cached)')).toMatchObject({
      second: '897de573006fcb3f',
      cached: true,
      ran: false,
    });
    // another body's line is not this body's (e2e-01-standard is a prefix of e2e-01-standard-field)
    expect(B.characterLine('generate', 'e2e-01-standard', 'e2e-01-standard-field: request 0123456789abcdef, geometry 01, Blender 5.0.1')).toBeNull();
  });

  it('parses its arguments; a partial run is possible but never exits 0', () => {
    expect(B.parseArgs(['--only', 'V3,env', '--write-c10'])).toMatchObject({ only: ['V3', 'env'], writeC10: true, reuse: false, threads: 3 });
    expect(() => B.parseArgs(['--only'])).toThrow(/--only needs a list/);
    expect(() => B.parseArgs(['--frames'])).toThrow(/unknown argument/);
    expect(B.runName(new Date('2026-12-18T14:05:06.789Z'), 'abcdef1234')).toBe('20261218T140506Z-abcdef1');
  });
});

describe('regression: a gated test names its input by pattern, not by request-hash directories', () => {
  // tests/gltf-import.test.ts named output/_characters/e2e-03-senior-petite/<request hash>/appearance/<id>-<hash>/: when
  // a generator or appearance version changed the hashes, the test skipped for ever without saying why
  it('no gated test file names an output/_characters path with a 16-hex hash directory', () => {
    for (const g of B.GATED_FILES) expect(fs.readFileSync(g.file, 'utf8'), g.file).not.toMatch(/output\/_characters\/[^'"`\s]*[0-9a-f]{16}/);
  });
});

describe('regression (Group A2 integration): the end guard reads the working tree one entry per path', () => {
  // porcelainEntries (scripts/lib/verify-steps.mjs) parses `git status --porcelain=v1 -z` since 1370e10 on the
  // integration branch; the runner, written against the newline form, still passed it `git status --porcelain`: two or
  // more entries became one, so --write-c10 failed its end guard beside any other entry (a worktree's assets/cache link)
  it('lists each changed or untracked path as its own entry; --write-c10 passes the guard beside another entry', () => {
    const C10 = 'docs/deformation/benchmarks/c10.json';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-blender-validation-'));
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trimEnd();
    };
    try {
      git('init', '-q');
      fs.mkdirSync(path.join(dir, path.dirname(C10)), { recursive: true });
      fs.writeFileSync(path.join(dir, C10), '{}\n');
      git('add', C10);
      git('-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'c10');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
      fs.writeFileSync(path.join(dir, 'b c.txt'), 'x');
      const start = B.workingTreeEntries(git);
      expect(start).toEqual(['?? a.txt', '?? b c.txt']);
      // the run writes c10.json (--write-c10)
      fs.writeFileSync(path.join(dir, C10), '{"blender":[]}\n');
      const end = B.workingTreeEntries(git);
      expect(end).toEqual([` M ${C10}`, '?? a.txt', '?? b c.txt']);
      // the runner's rule: the c10.json entry the run made is allowed, every other entry must be as it was
      const allowed = end.filter((l) => !(l.endsWith(` ${C10}`) && !start.includes(l)));
      expect(endGuard(start, allowed).status).toBe('pass');
      fs.writeFileSync(path.join(dir, 'new.txt'), 'x');
      expect(endGuard(start, B.workingTreeEntries(git))).toMatchObject({ status: 'fail', added: expect.arrayContaining(['?? new.txt']) });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the runner reads the working tree only through workingTreeEntries, at the start and at the end', () => {
    const runner = fs.readFileSync('scripts/blender-validation.mjs', 'utf8');
    expect(runner).not.toMatch(/git\(\s*'status'/);
    expect(runner.match(/B\.workingTreeEntries\(git\)/g)).toHaveLength(2);
  });
});
