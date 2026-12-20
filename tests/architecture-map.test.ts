/**
 * The generated architecture map (Stage III Part VI (global stage 4), X20; docs/architecture/FAE_ARCHITECTURE.md):
 * the committed docs/architecture/architecture-map.json and the diagram between the markers of FAE_ARCHITECTURE.md
 * equal what src/cli/architecture-map.ts generates from the code now. A structural change (an engine dependency, an
 * activation, an import between units, a new pipeline module, a data format) fails here until the map is regenerated
 * in the same change, so this part of the architecture documentation cannot contradict the code. Negative controls
 * show that each kind of change moves the map, and that a change that should not (a line added to a file) does not.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EngineManifest } from '../src/core/engine.js';
import {
  MAP_COMMAND,
  MAP_FILE,
  MERMAID_BEGIN,
  MERMAID_END,
  OVERVIEW_FILE,
  UNITS,
  buildMap,
  byCode,
  mapJson,
  mermaid,
  readInputs,
  readSourceGraph,
  staleCopies,
  unitOf,
  withDiagram,
  type Graph,
  type MapInputs,
} from '../src/cli/architecture-map.js';
import { ENGINES } from '../src/pipeline/engines.js';
import { sourceGraph } from './helpers/source-graph.js';

const REGENERATE = `the architecture map is out of date: regenerate it with \`${MAP_COMMAND}\` and commit both files`;

describe('architecture map: the committed copies equal the generated map', () => {
  const inputs = readInputs();
  const map = buildMap(inputs);

  it(`${MAP_FILE} and the diagram of ${OVERVIEW_FILE} are current`, () => {
    expect(staleCopies(undefined, map), REGENERATE).toEqual([]);
  });

  it('reads the same import graph as the architecture guards (tests/helpers/source-graph.ts)', () => {
    const guard = sourceGraph();
    const posix = (p: string) => p.split(path.sep).join('/');
    const theirs = Object.fromEntries(Object.entries(guard).map(([f, es]) => [posix(f), es.map((e) => ({ ...e, to: posix(e.to) }))]));
    expect(readSourceGraph()).toEqual(theirs);
  });

  it('every source file is in a unit, every unit holds files, and every engine is in the map with its manifest contract', () => {
    for (const f of inputs.files) expect(() => unitOf(f), f).not.toThrow();
    expect(map.units.map((u) => u.path)).toEqual(UNITS.map((u) => u.path));
    expect(map.engines.map((e) => [e.id, e.contract, e.dependsOn])).toEqual(ENGINES.map((m) => [m.id, m.contract, Object.fromEntries(Object.entries(m.dependsOn).sort(([a], [b]) => byCode(a, b)))]));
  });

  it('is the same map under another locale (a Czech collation sorts "ch" after "h")', () => {
    const env = { ...process.env, LANG: 'cs_CZ.UTF-8', LC_ALL: 'cs_CZ.UTF-8' };
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/architecture-map.ts'], { encoding: 'utf8', env, maxBuffer: 64 * 2 ** 20 });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(mapJson(map));
  });

  it('holds no counts and no implementation versions (they change with every commit)', () => {
    const json = mapJson(map);
    expect(json).not.toMatch(/"(lines|loc|count|files|version)"\s*:/i);
    for (const m of ENGINES) expect(map.engines.find((e) => e.id === m.id)).not.toHaveProperty('version');
  });

  it('says what the guards say about the validation-only engines: a production loads only their manifest', () => {
    const validationOnly = ENGINES.filter((m) => m.activation.switch === 'run-mode' && !m.activation.production).map((m) => m.id);
    expect(validationOnly.length).toBeGreaterThan(0);
    for (const id of validationOnly) expect(map.units.find((u) => u.engine === id && u.path === path.posix.dirname(ENGINES.find((m) => m.id === id)!.entry))?.production, id).toBe('manifest-only');
    for (const g of map.production.gatedImports) expect(validationOnly).toContain(g.engine);
  });
});

/* ------------------------------------------------------------------- the overview and the acceptance record */

/** Brief §17.6: the overview's sections, in the brief's order (stage labels as docs/GLOBAL_ROADMAP.md writes them). */
const OVERVIEW_SECTIONS = [
  'Internal Stage 1 (global stages 1 and 2): responsibilities and architecture',
  'Internal Stage 2 (global stage 3): responsibilities and architecture',
  'Stage III (global stage 4): responsibilities and architecture',
  'Dependencies between the stages',
  'Shared infrastructure and services',
  'Public interfaces and major contracts',
  'Data and control flows',
  'Critical integration boundaries',
  'Architectural changes implemented',
  'Remaining technical debt',
  'Known risks and unresolved dependencies',
  'Recommended future improvements',
];

/** Brief §17.7: the rows of the acceptance record, A–E, and the evidence E1–E8 they rest on. */
const CRITERIA_ROWS = [
  'A.1',
  'A.2',
  'A.3',
  'A.4',
  'A.5',
  'B.1',
  'B.2',
  'B.3',
  'B.4',
  'B.5',
  'C.1',
  'C.2',
  'C.3',
  'C.4',
  'C.5',
  'D.1',
  'D.2',
  'D.3',
  'D.4',
  'D.5',
  'D.6',
  'E.1',
  'E.2',
  'E.3',
  'E.4',
  'E.5',
];
const EVIDENCE_ROWS = ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'];
const VERDICTS = ['PASS', 'PARTIAL', 'FAIL', 'NOT TESTED', 'SKIPPED', 'BLOCKED'];
const PENDING = 'pending: final head';

/** Rows of the first table under a `## ` heading, as trimmed cells. */
function tableUnder(md: string, heading: string): string[][] {
  const start = md.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`no "## ${heading}" section`);
  const lines = md.slice(start).split('\n');
  const first = lines.findIndex((l) => l.startsWith('|'));
  const rows: string[][] = [];
  for (const l of lines.slice(first + 2)) {
    if (!l.startsWith('|')) break;
    rows.push(
      l
        .slice(1, -1)
        .split(' | ')
        .map((c) => c.trim()),
    );
  }
  return rows;
}

/** Problems of an acceptance record's tables: missing or extra rows, a verdict outside the six words, a verdict without its head. */
function acceptanceProblems(md: string): string[] {
  const out: string[] = [];
  const check = (heading: string, ids: string[]) => {
    const rows = tableUnder(md, heading);
    const found = rows.map((r) => r[0]!);
    if (JSON.stringify(found) !== JSON.stringify(ids)) out.push(`${heading}: rows ${found.join(', ')}; expected ${ids.join(', ')}`);
    for (const r of rows) {
      const [id, head, output, verdict] = [r[0], r.at(-3), r.at(-2), r.at(-1)];
      if (verdict !== PENDING && !VERDICTS.includes(verdict!)) out.push(`${id}: verdict "${verdict}" is not one of ${VERDICTS.join(', ')} (or "${PENDING}")`);
      if (verdict === PENDING && (head !== PENDING || output !== PENDING)) out.push(`${id}: a pending verdict with a head or an output`);
      if (verdict !== PENDING && !/^`[0-9a-f]{7,40}`$/.test(head!)) out.push(`${id}: a verdict needs the head SHA it was run on, not "${head}"`);
      if (verdict !== PENDING && (!output || output === PENDING)) out.push(`${id}: a verdict needs its output`);
    }
  };
  check('Evidence (E1–E8)', EVIDENCE_ROWS);
  check('Criteria (17.7 A–E)', CRITERIA_ROWS);
  return out;
}

describe('the overview (brief §17.6) and the acceptance record (brief §17.7)', () => {
  const overview = fs.readFileSync(OVERVIEW_FILE, 'utf8');
  const acceptance = fs.readFileSync('docs/architecture/CROSS_STAGE_ACCEPTANCE.md', 'utf8');

  it("the overview has the brief's twelve sections in order and one diagram block", () => {
    expect([...overview.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim())).toEqual(OVERVIEW_SECTIONS);
    expect(overview.split(MERMAID_BEGIN).length - 1).toBe(1);
    expect(overview.split(MERMAID_END).length - 1).toBe(1);
  });

  it('the acceptance record has every row of A–E and E1–E8, each verdict a verdict word with its head, or pending', () => {
    expect(acceptanceProblems(acceptance)).toEqual([]);
  });

  it('the record check refuses a missing row, a seventh verdict word and a verdict without a head', () => {
    const row = (id: string, head: string, out: string, v: string) => `| ${id} | x | y | \`cmd\` | ${head} | ${out} | ${v} |`;
    const table = (heading: string, rows: string[]) => `\n## ${heading}\n\n| Id | a | b | c | Head | Output | Verdict |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`;
    const good = (ids: string[]) => ids.map((id) => row(id, PENDING, PENDING, PENDING));
    const md = (e: string[], c: string[]) => `# r\n${table('Evidence (E1–E8)', e)}${table('Criteria (17.7 A–E)', c)}`;
    expect(acceptanceProblems(md(good(EVIDENCE_ROWS), good(CRITERIA_ROWS)))).toEqual([]);
    expect(acceptanceProblems(md(good(EVIDENCE_ROWS.slice(1)), good(CRITERIA_ROWS)))[0]).toMatch(/^Evidence \(E1–E8\): rows E2/);
    const passed = good(EVIDENCE_ROWS);
    passed[0] = row('E1', '`7beda4a`', 'all files passed', 'PASS');
    expect(acceptanceProblems(md(passed, good(CRITERIA_ROWS)))).toEqual([]);
    passed[0] = row('E1', '`7beda4a`', 'all files passed', 'OK');
    expect(acceptanceProblems(md(passed, good(CRITERIA_ROWS)))).toEqual(['E1: verdict "OK" is not one of PASS, PARTIAL, FAIL, NOT TESTED, SKIPPED, BLOCKED (or "pending: final head")']);
    passed[0] = row('E1', PENDING, 'all files passed', 'PASS');
    expect(acceptanceProblems(md(passed, good(CRITERIA_ROWS)))).toEqual(['E1: a verdict needs the head SHA it was run on, not "pending: final head"']);
  });
});

/* ------------------------------------------------------------------------------------------- negative controls */

describe('architecture map: negative controls (synthetic inputs)', () => {
  const edge = (to: string, o: { typeOnly?: boolean; dynamic?: boolean } = {}) => ({ to, typeOnly: false, dynamic: false, ...o });
  const manifest = (id: string, o: Partial<EngineManifest> = {}): EngineManifest => ({
    id,
    kind: 'engine',
    name: id,
    version: '1.0.0',
    contract: '1.0.0',
    purpose: id,
    entry: `src/engines/${id}/index.ts`,
    inputs: [],
    outputs: [],
    dependsOn: {},
    required: true,
    config: [],
    docs: `docs/engines/${id}.md`,
    activation: { switch: 'always' },
    ...o,
  });
  const units = [
    { path: 'src/core', stage: 'shared' as const, what: 'core' },
    { path: 'src/engines/alpha', stage: 'I' as const, what: 'alpha' },
    { path: 'src/engines/beta', stage: 'III' as const, what: 'beta' },
    { path: 'src/pipeline', stage: 'shared' as const, what: 'pipeline' },
    { path: 'src/cli', stage: 'shared' as const, what: 'cli' },
  ];
  const base = (
    graph: Graph,
    engines = [manifest('alpha'), manifest('beta', { required: false, activation: { switch: 'run-mode', env: 'FAE_BETA', production: false, opensWith: 'x.md' } })],
  ): MapInputs => ({
    root: '/nowhere',
    graph,
    files: Object.keys(graph),
    engines,
    activation: engines.map((m) => ({
      id: m.id,
      switch: m.activation.switch,
      how: '',
      state: m.activation.switch === 'always' ? 'on' : 'disabled (default)',
      production: m.activation.switch === 'always',
      gate: m.activation.switch === 'run-mode' ? m.activation.opensWith : undefined,
    })),
    productionEntries: ['src/cli/main.ts'],
    bundleEntries: [],
    formats: [],
    units,
  });
  const tree: Graph = {
    'src/cli/main.ts': [edge('src/pipeline/runner.ts')],
    'src/pipeline/runner.ts': [edge('src/engines/alpha/index.ts'), edge('src/engines/beta/manifest.ts'), edge('src/core/paths.ts')],
    'src/pipeline/plan.ts': [],
    'src/engines/alpha/index.ts': [edge('src/core/paths.ts')],
    'src/engines/beta/index.ts': [edge('src/engines/beta/solver.ts')],
    'src/engines/beta/solver.ts': [],
    'src/engines/beta/manifest.ts': [],
    'src/core/paths.ts': [],
  };

  it('a manifest with another dependency changes the map, and a committed copy of the old map is then reported stale, naming the command', () => {
    const before = buildMap(base(tree));
    const after = buildMap(base(tree, [manifest('alpha', { dependsOn: { beta: '^1.0.0' } }), base(tree).engines[1]]));
    expect(mapJson(after)).not.toBe(mapJson(before));
    expect(after.engines[0].dependsOn).toEqual({ beta: '^1.0.0' });
    // an import between units changes the diagram as well
    const imported = buildMap(base({ ...tree, 'src/engines/alpha/index.ts': [...tree['src/engines/alpha/index.ts'], edge('src/engines/beta/index.ts')] }));
    expect(mermaid(imported)).not.toBe(mermaid(before));
    // a checkout whose committed copies hold the old map
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-archmap-'));
    try {
      fs.mkdirSync(path.join(root, path.dirname(MAP_FILE)), { recursive: true });
      fs.writeFileSync(path.join(root, MAP_FILE), mapJson(before));
      fs.writeFileSync(path.join(root, OVERVIEW_FILE), `# x\n\n${MERMAID_BEGIN}\n${mermaid(before)}\n${MERMAID_END}\n`);
      expect(staleCopies(root, before)).toEqual([]);
      // a declared dependency is in the JSON only (the diagram draws imports)
      expect(staleCopies(root, after)).toEqual([MAP_FILE]);
      expect(staleCopies(root, imported)).toEqual([MAP_FILE, `${OVERVIEW_FILE} (the diagram between the architecture-map markers)`]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('an import between two units, and a static import into a validation-only engine, change the map', () => {
    const before = buildMap(base(tree));
    expect(before.imports).toEqual(
      [
        { from: 'engines/alpha', to: 'core', kinds: ['value'] },
        { from: 'pipeline', to: 'core', kinds: ['value'] },
        { from: 'pipeline', to: 'engines/alpha', kinds: ['value'] },
        { from: 'pipeline', to: 'engines/beta', kinds: ['value'] },
        { from: 'cli', to: 'pipeline', kinds: ['value'] },
      ].sort((a, b) => byCode(a.from, b.from) || byCode(a.to, b.to)),
    );
    expect(before.units.find((u) => u.id === 'engines/beta')!.production).toBe('manifest-only');
    expect(before.stageDependencies).toEqual([
      { from: 'I', to: 'shared', via: ['engines/alpha → core'] },
      { from: 'shared', to: 'I', via: ['pipeline → engines/alpha'] },
      { from: 'shared', to: 'III', via: ['pipeline → engines/beta'] },
    ]);
    const statik = buildMap(base({ ...tree, 'src/pipeline/runner.ts': [...tree['src/pipeline/runner.ts'], edge('src/engines/beta/index.ts')] }));
    expect(statik.units.find((u) => u.id === 'engines/beta')!.production).toBe('loaded');
    const crossStage = buildMap(base({ ...tree, 'src/engines/beta/solver.ts': [edge('src/engines/alpha/index.ts')] }));
    expect(crossStage.stageDependencies).toContainEqual({ from: 'III', to: 'I', via: ['engines/beta → engines/alpha'] });
  });

  it('an import() into a validation-only engine is a gated import, not a load; a type-only import is not a load either', () => {
    const g = buildMap(
      base({ ...tree, 'src/pipeline/runner.ts': [...tree['src/pipeline/runner.ts'], edge('src/engines/beta/index.ts', { dynamic: true }), edge('src/pipeline/plan.ts', { typeOnly: true })] }),
    );
    expect(g.units.find((u) => u.id === 'engines/beta')!.production).toBe('manifest-only');
    expect(g.production.gatedImports).toEqual([{ from: 'src/pipeline/runner.ts', to: 'src/engines/beta/index.ts', engine: 'beta' }]);
    expect(g.production.pipeline).toEqual([
      { module: 'runner', production: 'loaded' },
      { module: 'plan', production: 'types-only' },
    ]);
    expect(g.imports.find((e) => e.to === 'engines/beta')!.kinds).toEqual(['value', 'dynamic']);
  });

  it('an activation that changes state, a new pipeline module and a new data format change the map', () => {
    const before = mapJson(buildMap(base(tree)));
    const on = base(tree);
    on.activation[1] = { ...on.activation[1], state: 'validation (FAE_BETA)' };
    expect(mapJson(buildMap(on))).not.toBe(before);
    expect(mapJson(buildMap(base({ ...tree, 'src/pipeline/new.ts': [] })))).not.toBe(before);
    const fmt = base(tree);
    fmt.formats = [{ id: 'fae.beta.thing/1', kind: 'document', owner: 'src/engines/beta/solver.ts', writers: ['src/engines/beta/solver.ts'], readers: ['src/pipeline/runner.ts'] }];
    expect(buildMap(fmt).dataFormats).toEqual([{ id: 'fae.beta.thing/1', kind: 'document', owner: 'engines/beta', writers: ['engines/beta'], readers: ['pipeline'], crossesLanguage: false }]);
  });

  it('orders imports, dependencies and data formats by code unit, not by the locale (localeCompare puts "alpha" before "Zeta")', () => {
    const z = [...units, { path: 'src/engines/Zeta', stage: 'I' as const, what: 'zeta' }];
    const i = base({ ...tree, 'src/engines/Zeta/index.ts': [], 'src/pipeline/runner.ts': [...tree['src/pipeline/runner.ts'], edge('src/engines/Zeta/index.ts')] });
    i.units = z;
    i.engines = [manifest('alpha', { dependsOn: { beta: '^1.0.0', Zeta: '^1.0.0' } }), ...i.engines.slice(1)];
    i.formats = ['fae.alpha.x/1', 'fae.Zeta.x/1'].map((id) => ({ id, kind: 'document', owner: null, writers: [], readers: [] }));
    const m = buildMap(i);
    expect(m.imports.filter((e) => e.from === 'pipeline').map((e) => e.to)).toEqual(['core', 'engines/Zeta', 'engines/alpha', 'engines/beta']);
    expect(Object.keys(m.engines[0].dependsOn)).toEqual(['Zeta', 'beta']);
    expect(m.dataFormats.map((f) => f.id)).toEqual(['fae.Zeta.x/1', 'fae.alpha.x/1']);
  });

  it('labels a Python-only unit as run by Blender, not as a unit no production uses', () => {
    const py = base({ ...tree });
    py.units = [...units, { path: 'src/engines/alpha/blender', stage: 'II', what: 'generator' }];
    py.files = [...Object.keys(tree), 'src/engines/alpha/blender/gen.py'];
    const d = mermaid(buildMap(py));
    expect(d).toContain('engines/alpha/blender<br/><small>Python only, run by Blender</small>');
    expect(d).not.toContain('not loaded by a production');
  });

  it('a line or a file added inside a unit without a new import between units does not change the map', () => {
    const before = mapJson(buildMap(base(tree)));
    expect(mapJson(buildMap(base({ ...tree, 'src/engines/alpha/extra.ts': [edge('src/engines/alpha/index.ts')], 'src/core/more.ts': [] })))).toBe(before);
  });

  it('a file in no unit fails with the table and the command to run; a unit with no file fails too', () => {
    expect(() => buildMap(base({ ...tree, 'src/elsewhere/x.ts': [] }))).toThrow(
      `src/elsewhere/x.ts is in no unit: add its folder with its stage to UNITS in src/cli/architecture-map.ts, then run ${MAP_COMMAND}`,
    );
    const empty = base(tree);
    empty.units = [...units, { path: 'src/engines/gamma', stage: 'III', what: 'gamma' }];
    expect(() => buildMap(empty)).toThrow('unit src/engines/gamma holds no TypeScript or Python file');
  });

  it('the diagram is replaced only between its markers; an overview without them is refused', () => {
    const md = `# t\n\nbefore\n\n${MERMAID_BEGIN}\nold\n${MERMAID_END}\n\nafter\n`;
    expect(withDiagram(md, 'NEW')).toBe(`# t\n\nbefore\n\n${MERMAID_BEGIN}\nNEW\n${MERMAID_END}\n\nafter\n`);
    expect(() => withDiagram('# t\n', 'NEW')).toThrow('has no diagram markers');
  });
});
