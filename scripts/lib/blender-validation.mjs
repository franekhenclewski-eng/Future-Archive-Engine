/**
 * Blender-dependent validation (docs/production/BLENDER_VALIDATION.md): the list of what is validated, as data, and the
 * pure rules of scripts/blender-validation.mjs (tests/blender-validation.test.ts).
 *
 * Every item ends `pass`, `fail` or `not-run`. A test that vitest skipped, a step whose prerequisite failed and a step
 * that was not selected are `not-run`, with the reason: a skip is never a pass. Exit code: 1 when an item failed, else
 * 2 when an item did not run, else 0.
 */
import { GIT_STATUS_ARGS, porcelainEntries } from './verify-steps.mjs';

export const SCHEMA = 'fae.blender-validation/1';

export const STATUSES = Object.freeze(['pass', 'fail', 'not-run']);

/** The steps, in the order the runner takes them (V2 is the environment step `env`). */
export const STEPS = Object.freeze({
  env: 'V2 environment: Blender per role, MakeHuman assets, hardware',
  artefacts: 'artefacts the gated tests and measures read, made in this run',
  V1: 'V1 the Blender- and artefact-gated vitest files, 0 skipped',
  V3: 'V3 the PoC adapter tests (poc/character-visual/blender/tests.py), all 24',
  V4: 'V4 the authoritative C10 measure (Blender) with the default corrective stack, 16 bodies',
  V5: 'V5 the C10 measure (Blender) of the stacks measured only in the TypeScript mirror so far, three e2e bodies',
  V6: 'V6 the Part V detail tools on one dressed e2e character: head export, checks, close views',
});

/** The 16 bodies of the C10 regression (docs/deformation/MORPHOLOGY.md), generated from their tracked specs. */
export const BODY_SPECS = Object.freeze([
  'config/characters/benchmark/bench-01-athletic-tall.json',
  'config/characters/benchmark/bench-02-petite-slim.json',
  'config/characters/benchmark/bench-03-average-intermediate.json',
  'config/characters/benchmark/bench-04-heavy.json',
  'config/characters/benchmark/bench-05-muscular-female.json',
  'config/characters/benchmark/bench-06-tall-lean-asymmetric.json',
  'config/characters/benchmark/bench-07-senior-small-head.json',
  'config/characters/controls/ctrl-face-broad-strong.json',
  'config/characters/controls/ctrl-face-long-narrow.json',
  'config/characters/controls/ctrl-hands-feet-large.json',
  'config/characters/e2e/e2e-01-standard.json',
  'config/characters/e2e/e2e-01-standard-field.json',
  'config/characters/e2e/e2e-02-tall-heavy.json',
  'config/characters/e2e/e2e-03-senior-petite.json',
  'config/characters/testbed/testbed-operator-athletic.json',
  'config/characters/testbed/testbed-security-heavy.json',
]);

/** The body id of a spec file (its file name, which is its identity.id; the runner checks that they agree). */
export const bodyId = (spec) =>
  spec
    .split('/')
    .pop()
    .replace(/\.json$/, '');

/**
 * The e2e runs dressed in this run, with the body each dresses: the three whose dressed exports
 * tests/physics-garment-regressions.test.ts re-runs (output/_physics/dressed/<run id>.json), e2e-03 also for
 * tests/gltf-import.test.ts and step V6. The runner checks that a run's `spec` is the body named here.
 */
export const DRESSED_RUNS = Object.freeze([
  { run: 'config/characters/e2e/runs/e2e-01-field.json', body: 'e2e-01-standard-field' },
  { run: 'config/characters/e2e/runs/e2e-02.json', body: 'e2e-02-tall-heavy' },
  { run: 'config/characters/e2e/runs/e2e-03.json', body: 'e2e-03-senior-petite' },
]);

/** The run id of an e2e run file (its file name, which is its `id`; the runner checks that they agree). */
export const runId = (file) =>
  file
    .split('/')
    .pop()
    .replace(/\.json$/, '');

/** The dressed e2e run of step V6. */
export const DETAIL_RUN = 'e2e-03';

/**
 * The corrective stacks measured in Blender. `default` is DEFAULT_CORRECTIVES (V4, all 16 bodies); the others were
 * measured in the TypeScript mirror only (docs/deformation/TEMPORAL.md: 3.0.0 §9.2, S4n1 and S4n2 §10.11–10.12,
 * 2.1.0 §10.13; 0.5.0 is the default of deformation engine 0.5.0) and are measured in Blender on the three e2e bodies
 * (V5). `correctives` and `options` are the arguments of `npm run deformation -- run`.
 */
export const STACKS = Object.freeze([
  { name: 'default', step: 'V4', correctives: 'default', options: null },
  { name: '3.0.0', step: 'V5', correctives: 'tension-relax@2.0.0,skin-contact@3.0.0', options: null },
  { name: 'S4n1', step: 'V5', correctives: 'tension-relax@3.0.0,skin-contact@4.1.0', options: null },
  { name: 'S4n2', step: 'V5', correctives: 'tension-relax@3.0.0,skin-contact@4.1.0', options: { 'skin-contact': { normalSweeps: 2 } } },
  { name: '2.1.0', step: 'V5', correctives: 'tension-relax@2.0.0,skin-contact@2.1.0', options: null },
  { name: '0.5.0', step: 'V5', correctives: 'tension-relax@2.0.0,skin-contact@2.0.0', options: null },
]);

/** The three e2e bodies of the historical Blender C10 measure. */
export const C10_E2E = Object.freeze(['e2e-01-standard', 'e2e-02-tall-heavy', 'e2e-03-senior-petite']);

/**
 * The documented Blender C10 result of the default stack of deformation engine 0.7.0 on the three e2e bodies:
 * 72 of 72, as with 0.6.0 (docs/deformation/CORRECTIVES.md, "Engine 0.7.0";
 * docs/deformation/PART3_ACCEPTANCE_CHECKLIST.md J3). Step V4 must reproduce it.
 */
export const C10_DOCUMENTED = Object.freeze({
  'e2e-01-standard': { passAfter: 24, failingAfter: [] },
  'e2e-02-tall-heavy': { passAfter: 24, failingAfter: [] },
  'e2e-03-senior-petite': { passAfter: 24, failingAfter: [] },
});

/** The PoC adapter tests (poc/character-visual/blender/tests.py) and how many there are. */
export const POC_TESTS = 'poc/character-visual/blender/tests.py';
export const POC_COUNT = 24;

/**
 * The vitest files with Blender- or artefact-gated tests (step V1), the number of gated tests in each, what those
 * need, and whether the test starts Blender itself (`runs`) or reads artefacts Blender made in this run (`reads`).
 * Every test file that looks for a Blender is here and in the `blender` gate of verify-steps.mjs
 * (tests/blender-validation.test.ts finds them by their use of `findBlender`).
 */
export const GATED_FILES = Object.freeze([
  { file: 'tests/cycles-blender5.test.ts', gated: 4, blender: 'runs', needs: 'Blender (role production); two tests also the MakeHuman assets', after: ['env'] },
  { file: 'tests/face-corrections-blender.test.ts', gated: 1, blender: 'runs', needs: 'Blender (role generation)', after: ['env'] },
  { file: 'tests/cycles-abort-blender.test.ts', gated: 1, blender: 'runs', needs: 'Blender (role production), the MakeHuman assets and ffmpeg', after: ['env'] },
  { file: 'tests/character-production-blender.test.ts', gated: 2, blender: 'runs', needs: 'Blender (role generation) and the MakeHuman assets', after: ['env'] },
  {
    file: 'tests/character-sequence-blender.test.ts',
    gated: 2,
    blender: 'runs',
    needs: 'Blender (role production); the heavy test also Chromium and the MakeHuman assets',
    after: ['env'],
  },
  {
    file: 'tests/appearance-delete-verts.test.ts',
    gated: 1,
    blender: 'runs',
    needs: 'Blender (role generation) and the MakeHuman assets, the shoes06 item included (scripts/fetch-makehuman.sh --appearance)',
    after: ['env'],
  },
  { file: 'tests/cycles-acting-blender.test.ts', gated: 1, blender: 'runs', needs: 'Blender (role production) and the MakeHuman assets', after: ['env'] },
  { file: 'tests/cycles-locomotion-blender.test.ts', gated: 17, blender: 'runs', needs: 'Blender (role production) and the MakeHuman assets', after: ['env'] },
  { file: 'tests/interaction.test.ts', gated: 1, blender: 'none', needs: 'the MakeHuman skeleton (default.mhskel)', after: ['env'] },
  {
    file: 'tests/deformation-c10.test.ts',
    gated: 4,
    blender: 'reads',
    needs: 'the rig exports of bench-01-athletic-tall and e2e-03-senior-petite under output/_deformation/<id>/rig (made in this run)',
    after: ['rig.bench-01-athletic-tall', 'rig.e2e-03-senior-petite'],
  },
  {
    file: 'tests/physics-garment-regressions.test.ts',
    gated: 3,
    blender: 'reads',
    needs: 'output/_physics/dressed/{e2e-01-field,e2e-02,e2e-03}.json (made in this run)',
    after: ['physics.e2e-01-field', 'physics.e2e-02', 'physics.e2e-03'],
  },
  { file: 'tests/gltf-import.test.ts', gated: 1, blender: 'reads', needs: 'a dressed e2e-03 GLB under output/_characters (made in this run)', after: ['dress.e2e-03'] },
]);

/** The item id of a gated vitest file (`V1.cycles-blender5`). */
export const gatedId = (file) => `V1.${file.replace(/^tests\/|\.test\.ts$/g, '')}`;

/** Tracked files the Blender scripts of the items run (the CLIs reach them through their own code). */
const PY = Object.freeze({
  generate: 'src/engines/character/generation/blender/body_gen.py',
  rig: 'src/engines/deformation/blender/rig_tool.py',
  dressed: 'src/engines/physics/blender/export_dressed.py',
  head: 'src/engines/character-detail/blender/head_export.py',
  views: 'src/engines/character-detail/blender/detail_views.py',
});

/**
 * Every item of a full run, in order. `after` names the items whose failure makes this one `not-run`; `files` are the
 * tracked files the item runs or reads (tests/blender-validation.test.ts checks that they are tracked).
 * @returns {{ id: string, step: string, title: string, blender: 'runs' | 'reads' | 'none', after: string[], files: string[] }[]}
 */
export function plan() {
  const out = [];
  const add = (id, step, title, blender, files, after = []) => out.push({ id, step, title, blender, after, files });
  add('env', 'env', 'Blender 5.0.1 for both roles, MakeHuman assets, fae hardware', 'runs', ['config/blender.json', 'src/engines/cycles/assets.manifest.json']);
  const bodies = BODY_SPECS.map(bodyId);
  for (const spec of BODY_SPECS)
    add(`generate.${bodyId(spec)}`, 'artefacts', `generate ${bodyId(spec)} (generator in Blender, role generation)`, 'runs', [spec, PY.generate, 'src/cli/character.ts'], ['env']);
  for (const d of DRESSED_RUNS) {
    const id = runId(d.run);
    add(`dress.${id}`, 'artefacts', `dress ${id} on ${d.body} (appearance stage in Blender)`, 'runs', [d.run, 'src/cli/character.ts'], [`generate.${d.body}`]);
    add(`physics.${id}`, 'artefacts', `dressed export ${id} for the garment regressions`, 'runs', [PY.dressed, 'src/cli/physics.ts'], [`dress.${id}`]);
  }
  for (const id of bodies) add(`rig.${id}`, 'artefacts', `rig export ${id} (deformation export)`, 'runs', [PY.rig, 'src/cli/deformation.ts'], [`generate.${id}`]);
  for (const g of GATED_FILES) add(gatedId(g.file), 'V1', `${g.file}: ${g.gated} gated test(s), 0 skipped`, g.blender, [g.file], g.after);
  add('V3.poc', 'V3', `${POC_TESTS}: RESULT ${POC_COUNT}/${POC_COUNT}`, 'runs', [POC_TESTS], ['env']);
  for (const id of bodies) add(`V4.${id}`, 'V4', `C10 of ${id}, default stack: mirror (run) and Blender (measure)`, 'runs', [PY.rig, 'src/cli/deformation.ts'], [`rig.${id}`]);
  for (const s of STACKS.filter((x) => x.step === 'V5'))
    for (const id of C10_E2E) add(`V5.${s.name}:${id}`, 'V5', `C10 of ${id}, stack ${s.name}: mirror (run) and Blender (measure)`, 'runs', [PY.rig, 'src/cli/deformation.ts'], [`rig.${id}`]);
  add('V6.head-export', 'V6', `head export of ${DETAIL_RUN} (validation mode)`, 'runs', [PY.head, 'src/cli/detail.ts'], [`dress.${DETAIL_RUN}`]);
  add('V6.check', 'V6', `eye, face, rig and oral checks of the ${DETAIL_RUN} head export`, 'none', ['src/cli/detail.ts'], ['V6.head-export']);
  add('V6.views', 'V6', `close views (face, eyes, hair) of ${DETAIL_RUN} in Cycles`, 'runs', [PY.views, 'src/cli/detail.ts'], [`dress.${DETAIL_RUN}`]);
  return out;
}

/** The items of `plan()` a `--only` list selects: ids or steps (`V4`, `artefacts`), and everything they need. */
export function select(items, only) {
  if (!only || !only.length) return new Set(items.map((i) => i.id));
  const byId = new Map(items.map((i) => [i.id, i]));
  const unknown = only.filter((o) => !byId.has(o) && !(o in STEPS));
  if (unknown.length) throw new Error(`--only: unknown item or step ${unknown.join(', ')} (steps: ${Object.keys(STEPS).join(', ')})`);
  const chosen = new Set();
  const take = (id) => {
    if (chosen.has(id)) return;
    chosen.add(id);
    for (const a of byId.get(id)?.after ?? []) take(a);
  };
  for (const i of items) if (only.includes(i.id) || only.includes(i.step)) take(i.id);
  return chosen;
}

/** Why an item cannot run: the first prerequisite that did not pass, or null. */
export function blockedBy(item, results) {
  for (const a of item.after) {
    const r = results.get(a);
    if (!r) return `prerequisite ${a} was not run`;
    if (r.status !== 'pass') return `prerequisite ${a} ${r.status === 'fail' ? 'failed' : 'did not run'}`;
  }
  return null;
}

/**
 * The status of one gated vitest file from vitestAudit (scripts/lib/verify-steps.mjs) of the run: `fail` when a test of
 * the file failed or the file had an error; `fail` too when the run itself went wrong in a way no file is blamed for (an
 * error vitest names no gated file for, such as an unhandled rejection or a missing errors report, or a non-zero vitest
 * exit with no failed test and no error): then no file of the run can be trusted. Else `not-run` when a test of the file
 * was skipped (named, with what it needs), else `pass`. A file missing from the report did not run.
 * @param {{ file: string, gated: number, needs: string }} gated
 * @param {{ total: number, passed: number, failed: { file: string, name: string, message: string }[], skipped: { file: string, name: string }[], fileErrors: { file: string, message: string }[] }} audit
 * @param {{ file: string, name: string, status: string }[]} tests every test of the run (file, name, status)
 * @param {{ exitCode: number | null, files: string[] }} run vitest's exit code and the files the run was given
 */
export function gatedFileStatus(gated, audit, tests, run) {
  const mine = tests.filter((t) => t.file === gated.file);
  const failed = audit.failed.filter((t) => t.file === gated.file);
  const errors = audit.fileErrors.filter((e) => e.file === gated.file);
  const skipped = audit.skipped.filter((t) => t.file === gated.file);
  const counts = { tests: mine.length, passed: mine.filter((t) => t.status === 'passed').length, failed: failed.length, skipped: skipped.length };
  if (errors.length || failed.length) return { status: 'fail', reason: [...errors.map((e) => `file error: ${e.message}`), ...failed.map((t) => `failed: ${t.name}: ${t.message}`)].join('; '), counts };
  const outside = audit.fileErrors.filter((e) => !run.files.includes(e.file));
  if (outside.length) return { status: 'fail', reason: `vitest run error no gated file is blamed for: ${outside.map((e) => `${e.file}: ${e.message}`).join('; ')}`, counts };
  if (run.exitCode !== 0 && !audit.failed.length && !audit.fileErrors.length) return { status: 'fail', reason: `vitest exit ${run.exitCode} with no failed test and no error in its reports`, counts };
  if (!mine.length) return { status: 'not-run', reason: `${gated.file} is not in the vitest report`, counts };
  if (skipped.length) return { status: 'not-run', reason: `skipped (needs ${gated.needs}): ${skipped.map((t) => t.name).join('; ')}`, counts };
  return { status: 'pass', reason: `${counts.passed} of ${counts.tests} passed, 0 skipped`, counts };
}

/**
 * The result of the PoC adapter tests from their output: one PASS or FAIL line per test and `RESULT <passed>/<total>
 * passed`. `pass` only with every expected test passed, the RESULT line saying so and exit code 0.
 * @param {string} text the output of Blender
 * @param {number | null} exitCode
 * @param {number} [expected]
 */
export function pocResult(text, exitCode, expected = POC_COUNT) {
  const tests = [];
  for (const line of String(text).split('\n')) {
    const m = /^(PASS|FAIL) (test_\w+)(?::)? ?(.*)$/.exec(line);
    if (m) tests.push({ name: m[2], status: m[1] === 'PASS' ? 'pass' : 'fail', detail: m[3].trim() });
  }
  const r = /^RESULT (\d+)\/(\d+) passed/m.exec(String(text));
  const result = r ? { passed: Number(r[1]), total: Number(r[2]) } : null;
  const failed = tests.filter((t) => t.status === 'fail');
  if (!result) return { status: 'fail', reason: `no RESULT line (Blender exit ${exitCode})`, tests, result };
  if (failed.length) return { status: 'fail', reason: `RESULT ${result.passed}/${result.total}; failed: ${failed.map((t) => `${t.name}: ${t.detail}`).join('; ')}`, tests, result };
  if (result.total !== expected || tests.length !== expected)
    return { status: 'fail', reason: `RESULT ${result.passed}/${result.total} with ${tests.length} test lines, ${expected} expected: a test was added, removed or not run`, tests, result };
  if (exitCode !== 0) return { status: 'fail', reason: `RESULT ${result.passed}/${result.total} but Blender exit ${exitCode}`, tests, result };
  return { status: 'pass', reason: `RESULT ${result.passed}/${result.total} passed`, tests, result };
}

/**
 * One Blender C10 row in the shape of docs/deformation/benchmarks/c10.json `blender[]`, from the `measure` output of a
 * run (`<run dir>/c10-blender.json`: Blender's measures of the reference, of the generated body as Blender skinned it,
 * and of the engine's corrected positions). The checks are c10Checks, the production rule (passed in, so this module
 * stays free of TypeScript imports).
 * @param {{ id: string, stack: string, run: string, fingerprint: string, correctives: { id: string, version: string }[], options?: unknown, blender: string, commit: string, generator: string, measure: { reference: object, generated: object, corrected: object } }} m
 * @param {(d: { generated: object, reference: object }) => { id: string, target?: number, measured: number, limit: string, pass: boolean }[]} c10Checks
 */
export function c10Row(m, c10Checks) {
  const before = c10Checks({ generated: m.measure.generated, reference: m.measure.reference });
  const after = c10Checks({ generated: m.measure.corrected, reference: m.measure.reference });
  if (before.length !== after.length || before.some((c, i) => c.id !== after[i].id)) throw new Error(`c10Row ${m.id}: before and after checks differ`);
  const checks = after.map((a, i) => ({
    id: a.id,
    limit: a.limit,
    reference: a.target,
    before: before[i].measured,
    after: a.measured,
    passBefore: before[i].pass,
    passAfter: a.pass,
  }));
  return {
    id: m.id,
    stack: m.stack,
    blender: m.blender,
    generator: m.generator,
    commit: m.commit,
    run: m.run,
    fingerprint: m.fingerprint,
    correctives: m.correctives,
    ...(m.options ? { options: m.options } : {}),
    passBefore: checks.filter((c) => c.passBefore).length,
    passAfter: checks.filter((c) => c.passAfter).length,
    checks,
  };
}

/** Does a default-stack row reproduce the documented Blender result (C10_DOCUMENTED)? Bodies without one: measured. */
export function c10Verdict(row) {
  const doc = C10_DOCUMENTED[row.id];
  const failing = row.checks.filter((c) => !c.passAfter).map((c) => c.id);
  const counts = `${row.passBefore}/${row.checks.length} before, ${row.passAfter}/${row.checks.length} after${failing.length ? ` (failing after: ${failing.join(', ')})` : ''}`;
  if (row.stack !== 'default' || !doc) return { status: 'pass', reason: `measured: ${counts}` };
  const same = row.passAfter === doc.passAfter && failing.length === doc.failingAfter.length && failing.every((f) => doc.failingAfter.includes(f));
  return same
    ? { status: 'pass', reason: `reproduces the documented ${doc.passAfter}/24: ${counts}` }
    : { status: 'fail', reason: `documented ${doc.passAfter}/24${doc.failingAfter.length ? ` failing ${doc.failingAfter.join(', ')}` : ''}, measured ${counts}` };
}

/**
 * The result of one V4/V5 item: the verdict of its row (c10Verdict), unless Blender's re-measure of the stored body
 * differs from its result.json (or `measure` printed no re-measure line): then the item fails and its row is not
 * written to c10.json (`write: false`), because the run measured something other than the stored body. A row that
 * measures a regression is written: it is what Blender measured.
 * @param {Parameters<typeof c10Verdict>[0]} row
 * @param {{ generated: boolean, reference: boolean } | null} remeasure remeasureLine of the `measure` output
 */
export function c10Result(row, remeasure) {
  const v = c10Verdict(row);
  if (!remeasure || !remeasure.generated || !remeasure.reference)
    return { status: 'fail', reason: `Blender's re-measure of the stored body differs from its result.json (${JSON.stringify(remeasure)}), row not written; ${v.reason}`, write: false };
  return { ...v, write: true };
}

/**
 * The rig export (`deformation export`) of a body generated in this run must rebuild exactly the stored body: its
 * `EXPORT_OK` line names the rebuilt and the stored geometry hash and whether Blender's C10 measures of the rebuilt
 * generated and reference bodies equal result.json. The CLI exits 0 either way, so the runner checks the line.
 * @param {string} text the output of `deformation export`
 */
export function rigExportResult(text) {
  const m = /^EXPORT_OK (\S+) hash=(\S+) stored=(\S+) c10_same=(\w+) c10_ref_same=(\w+).*$/m.exec(String(text));
  if (!m) return { status: 'fail', reason: 'no EXPORT_OK line in the export output' };
  const line = m[0];
  const problems = [];
  if (m[2] !== m[3]) problems.push(`rebuilt geometry ${m[2]} is not the stored ${m[3]}`);
  if (m[4] !== 'True') problems.push('C10 of the rebuilt generated body differs from result.json');
  if (m[5] !== 'True') problems.push('C10 of the rebuilt reference body differs from result.json');
  return problems.length ? { status: 'fail', reason: `${problems.join('; ')}: ${line}` } : { status: 'pass', reason: line };
}

/**
 * The line `character generate` or `character dress` prints for a character: `<id>: request <hash>, geometry <hash>,
 * Blender <v>[ (cached)]` or `<run id>: body <hash>, appearance <hash>, Blender <v>[ (cached)]`. A cached character
 * (`--reuse`) was not made in this run, so Blender did not execute the item (`ran: false`).
 * @param {'generate' | 'dress'} kind
 * @param {string} id the body id (generate) or the e2e run id (dress)
 * @param {string} text the command's output
 */
export function characterLine(kind, id, text) {
  const head = kind === 'generate' ? 'request ([0-9a-f]{16}), geometry ([0-9a-f]+)' : 'body (\\S+), appearance ([0-9a-f]+)';
  const m = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: ${head}, Blender (\\S+)( \\(cached\\))?`, 'm').exec(String(text));
  return m ? { first: m[1], second: m[2], blender: m[3], cached: Boolean(m[4]), ran: !m[4] } : null;
}

/** The mirror line `run` prints: `<id> C10 mirror (<stack>): <b>/<n> before, <a>/<n> after`. */
export function mirrorCounts(text) {
  const m = /C10 mirror \(([^)]*)\): (\d+)\/(\d+) before, (\d+)\/(\d+) after/.exec(String(text));
  return m ? { stack: m[1], passBefore: Number(m[2]), passAfter: Number(m[4]), total: Number(m[3]) } : null;
}

/**
 * The Blender rows of docs/deformation/benchmarks/c10.json after a `--write-c10` run: a row of this run replaces the
 * earlier row of the same body and stack, every other row stays (the historical rows without `stack`, and the rows of
 * bodies or stacks this run did not measure, so a `--only` run cannot drop them). Kept rows keep their order; new
 * ones follow.
 * @param {{ id: string, stack?: string }[]} existing
 * @param {{ id: string, stack: string }[]} rows
 */
export function mergeC10Rows(existing, rows) {
  const key = (r) => `${r.id}\u0000${r.stack ?? ''}`;
  const fresh = new Map(rows.map((r) => [key(r), r]));
  const out = existing.map((r) => (r.stack && fresh.has(key(r)) ? fresh.get(key(r)) : r));
  const placed = new Set(out.filter((r) => r.stack).map(key));
  return [...out, ...rows.filter((r) => !placed.has(key(r)))];
}

/**
 * The checks of one `detail check --write` row by status: the detail check writes upper-case statuses (PASS, FAIL,
 * PARTIAL, NOT TESTED, SKIPPED).
 * @param {{ checks: { id: string, status: string }[] }} row
 */
export function detailStatuses(row) {
  const ids = (status) => row.checks.filter((c) => c.status === status).map((c) => c.id);
  return { failing: ids('FAIL'), partial: ids('PARTIAL') };
}

/** The line `measure` prints: does Blender's re-measure of the stored body equal its result.json? */
export function remeasureLine(text) {
  const m = /Blender re-measure equals result\.json — generated (true|false), reference (true|false)/.exec(String(text));
  return m ? { generated: m[1] === 'true', reference: m[2] === 'true' } : null;
}

/** The exit code of a run: 1 when an item failed, else 2 when an item did not run, else 0. */
export function exitCodeOf(results) {
  const list = [...results];
  if (list.some((r) => r.status === 'fail')) return 1;
  if (list.some((r) => r.status !== 'pass')) return 2;
  return 0;
}

/** Counts per status. */
export function countsOf(results) {
  const c = { pass: 0, fail: 0, 'not-run': 0 };
  for (const r of results) c[r.status] = (c[r.status] ?? 0) + 1;
  return c;
}

/**
 * Whether Blender executed an item: `runs` items whose command ran (pass or fail); `reads` items never start Blender
 * (they read artefacts Blender made in this run); a gated vitest file of kind `runs` only when none of its tests was
 * skipped.
 */
export function blenderExecuted(item, result) {
  if (item.blender !== 'runs') return false;
  if (result.status === 'not-run') return false;
  return result.ran !== false;
}

/** A plain-text table of a report (one line per item). */
export function table(report) {
  const w = Math.max(...report.items.map((i) => i.id.length), 4);
  const lines = [`${'item'.padEnd(w)}  status   blender  seconds  reason`];
  for (const i of report.items)
    lines.push(`${i.id.padEnd(w)}  ${i.status.padEnd(7)}  ${(i.blenderExecuted ? 'ran' : '-').padEnd(7)}  ${String(i.seconds ?? '-').padStart(7)}  ${String(i.reason ?? '').split('\n')[0]}`);
  const c = report.counts;
  lines.push(`${c.pass} pass, ${c.fail} fail, ${c['not-run']} not-run → exit ${report.exitCode}`);
  return lines.join('\n');
}

/**
 * The working tree the end guard compares, one "XY path" entry per changed or untracked path: `git status` in the
 * NUL-separated form porcelainEntries parses (scripts/lib/verify-steps.mjs GIT_STATUS_ARGS). Read without -z, two or
 * more entries came back as one, so --write-c10 failed its end guard beside any other entry (a worktree's assets/cache
 * link) and report.json listed the working tree as one string.
 * @param {(...args: string[]) => string} git runs git in the checkout and returns its standard output
 */
export function workingTreeEntries(git) {
  return porcelainEntries(git(...GIT_STATUS_ARGS));
}

/** The run's directory name: UTC time and the short commit. */
export function runName(date, commit) {
  return `${date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')}-${String(commit).slice(0, 7)}`;
}

export const USAGE = `usage: npx tsx scripts/blender-validation.mjs [--only <item|step>,…] [--reuse] [--write-c10] [--threads N]

Runs the Blender-dependent validation of docs/production/BLENDER_VALIDATION.md and writes
output/_blender-validation/<run>/report.json. Exit 0: every item passed; 1: an item failed; 2: an item did not run.
  --only       run only these items or steps (env, artefacts, V1, V3, V4, V5, V6) and what they need; the others
               are reported as not-run, so a partial run never exits 0
  --reuse      accept characters and dressings the generator's own cache already holds (default: made again, --force)
  --write-c10  write the Blender rows of V4 and V5 to docs/deformation/benchmarks/c10.json, replacing the earlier row
               of the same body and stack (the only tracked file the run may change)
  --threads    Blender threads for the detail views (default 3)`;

/** Parse the command line. */
export function parseArgs(argv) {
  const o = { only: null, reuse: false, writeC10: false, threads: 3, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--only')
      o.only = String(argv[++i] ?? '')
        .split(',')
        .filter(Boolean);
    else if (a === '--reuse') o.reuse = true;
    else if (a === '--write-c10') o.writeC10 = true;
    else if (a === '--threads') o.threads = Number(argv[++i]);
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.only && !o.only.length) throw new Error('--only needs a list');
  if (!Number.isInteger(o.threads) || o.threads < 1) throw new Error('--threads needs a positive integer');
  return o;
}
