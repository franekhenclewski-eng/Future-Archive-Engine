/**
 * The renderer record of Part VI (docs/production/RENDERERS.md) against the data it reports on: the six closing records
 * of brief §4.6 are there, every candidate role of brief §4.3 is answered, the consistency table is the property table
 * of the comparison suite with the statuses its cited run wrote to the history, every known parity gap has its
 * recorded value, a Blender 4.5.17 value and a Blender 5.0.1 value with a verdict, when the record was made and at its
 * last re-baseline (each equal to the parity history line of the run it cites; the re-baseline's verdict the category
 * parity gives that value), every run cited as written to the benchmark history is in docs/benchmarks/history.jsonl
 * with the Blender version the record gives it, the fingerprints the record states are the ones its history runs
 * recorded (the current ones those of the suite run it cites, the earlier ones those of the runs before its last
 * re-baseline), and the contact sheets are few and small (docs/ASSET_STRATEGY.md). Pure: reads files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PARITY_LIMITS, classifyMetric, parseKnownGaps } from '../src/engines/qc/index.js';
import { RENDERER_PROPERTIES } from '../src/pipeline/renderer-comparison.js';

const REPO = path.join(import.meta.dirname, '..');
const DOC = path.join(REPO, 'docs', 'production', 'RENDERERS.md');
const SHEETS = path.join(REPO, 'docs', 'production', 'renderers');
/** docs/ASSET_STRATEGY.md, "Images in docs/" (tests/docs-images.test.ts enforces it for every image under docs/). */
const DOC_IMAGE_MAX_BYTES = 300 * 1024;
const md = fs.readFileSync(DOC, 'utf8');

interface HistoryLine {
  kind?: string;
  runId?: string;
  properties?: Record<string, string>;
  software?: { blender?: string | null; commit?: string };
  fingerprints?: { threejsRuntime?: string; cyclesAdapter?: { source?: string; assets?: string } };
  shots?: Record<string, Record<string, unknown>>;
}
const history: HistoryLine[] = fs
  .readFileSync(path.join(REPO, 'docs', 'benchmarks', 'history.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as HistoryLine);

/** The rows of the Markdown table that follows the heading starting with `heading` (cells trimmed, header and rule dropped). */
function table(heading: string): string[][] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^#{2,4} /.test(l) && l.replace(/^#+ /, '').startsWith(heading));
  if (start < 0) throw new Error(`no heading "${heading}"`);
  const rows: string[][] = [];
  let i = start + 1;
  while (i < lines.length && !lines[i].startsWith('|')) {
    if (/^#{2,4} /.test(lines[i])) throw new Error(`no table under "${heading}"`);
    i++;
  }
  for (; i < lines.length && lines[i].startsWith('|'); i++)
    rows.push(
      lines[i]
        .slice(1, -1)
        .split(' | ')
        .map((c) => c.trim()),
    );
  return rows.slice(2);
}

/** `1.617 (20261218-214709)` -> value and run. */
function valueRun(cell: string): { value: number; run: string } | null {
  const m = /^(\d+\.\d{3}) \((\d{8}-\d{6})\)$/.exec(cell);
  return m ? { value: Number(m[1]), run: m[2] } : null;
}

describe('docs/production/RENDERERS.md', () => {
  it('holds the six closing records of brief §4.6', () => {
    const headings = [...md.matchAll(/^## \d+\. (.+)$/gm)].map((m) => m[1].toLowerCase());
    for (const record of ['selected production backend', 'role of each backend', 'known differences', 'performance', 'limitations', 'future migration and extension']) {
      expect(
        headings.some((h) => h.startsWith(record)),
        record,
      ).toBe(true);
    }
  });

  it('answers each candidate role of brief §4.3 and says that Three.js resolves the scene for every backend', () => {
    const rows = table('2. Role of each backend');
    for (const role of [
      'Interactive previews',
      'Real-time scene inspection',
      'Lightweight visualization',
      'Character and asset previews',
      'Shot composition',
      'Material previews',
      'Debug visualization',
      'Production review',
    ]) {
      const row = rows.find((r) => r[0] === role);
      expect(row, role).toBeDefined();
      // every role has a finding: what was run and seen, or why it was not run here
      expect(row![4], role).not.toMatch(/^$|pending/);
    }
    expect(md).toMatch(/The Three\.js runtime resolves the scene for every backend/);
  });

  it('lists every property of the comparison suite with the class the data gives it and the status its run gave it', () => {
    const rows = table('3. What must match and what may differ');
    expect(Object.fromEntries(rows.map((r) => [r[0], r[1]]))).toEqual(Object.fromEntries(RENDERER_PROPERTIES.map((p) => [p.name, p.class])));
    // the status column is the one the renderer-compare run the section cites wrote to the benchmark history
    const section = md.slice(md.indexOf('## 3. What must match'), md.indexOf('## 4. Known differences'));
    const run = /renderer-compare\.ts --quick`, run `(\d{8}-\d{6})`/.exec(section)?.[1];
    expect(run, 'the renderer-compare run of §3').toBeDefined();
    const line = history.find((h) => h.kind === 'renderer-compare' && h.runId === run);
    expect(line?.properties, `run ${run} in docs/benchmarks/history.jsonl`).toBeDefined();
    expect(Object.fromEntries(rows.map((r) => [r[0], r[2]]))).toEqual(Object.fromEntries(RENDERER_PROPERTIES.map((p) => [p.name, line!.properties![p.id]])));
    // every row says what was measured on 5.0.1, or why nothing was
    for (const r of rows) expect(r[3], r[0]).not.toMatch(/^$|pending/);
  });

  it('gives every known parity gap its recorded value, a 4.5.17 value and a 5.0.1 value with a verdict', () => {
    const gaps = parseKnownGaps(JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'parity-known.json'), 'utf8')), Object.keys(PARITY_LIMITS));
    const rows = table('4.1 Known parity gaps');
    expect(rows).toHaveLength(gaps.length);
    for (const g of gaps) {
      const id = `${g.project} ${g.shot} ${g.pair} ${g.metric}`;
      const row = rows.find((r) => r[0] === g.project && r[1] === g.shot && r[2] === g.pair && r[3] === `\`${g.metric}\``);
      expect(row, id).toBeDefined();
      expect(row![4], id).toBe(`${g.value} (${g.run})`);
      expect(valueRun(row![5]), `${id}: 4.5.17 value`).not.toBeNull();
      const now = valueRun(row![6]);
      expect(now, `${id}: 5.0.1 value`).not.toBeNull();
      expect(row![7], id).toMatch(/^(pass|known|resolved|regression|new)$/);
      // the 5.0.1 value is the one the parity run wrote to the benchmark history, on Blender 5.0.1
      const line = history.find((h) => h.kind === 'parity' && h.runId === now!.run);
      expect(line, `${id}: run ${now!.run} in docs/benchmarks/history.jsonl`).toBeDefined();
      expect(line!.software?.blender, id).toBe('5.0.1');
      const metrics = (line!.shots?.[g.shot] as Record<string, Record<string, number>> | undefined)?.[g.pair];
      expect(metrics?.[g.metric], id).toBeDefined();
      expect(metrics![g.metric].toFixed(3), id).toBe(now!.value.toFixed(3));
      // the re-run at the head of the last re-baseline (§10.2): its value, from the history line of its run, and the
      // category parity gives that value against the known gap (src/engines/qc/parity-verdict.ts, as src/cli/parity.ts
      // classifies it)
      const rerun = /^(\d+\.\d{3}) \((\d{8}-\d{6})\) (pass|known|resolved|regression|new)$/.exec(row![8]);
      expect(rerun, `${id}: re-run value`).not.toBeNull();
      const again = history.find((h) => h.kind === 'parity' && h.runId === rerun![2]);
      expect(again?.software?.blender, `${id}: run ${rerun![2]} in docs/benchmarks/history.jsonl`).toBe('5.0.1');
      const metricsAgain = (again!.shots?.[g.shot] as Record<string, Record<string, number>> | undefined)?.[g.pair];
      expect(metricsAgain?.[g.metric]?.toFixed(3), id).toBe(rerun![1]);
      expect(rerun![3], `${id}: re-run category`).toBe(classifyMetric(g.metric, metricsAgain![g.metric], PARITY_LIMITS[g.metric], g).category);
    }
  });

  it('cites history runs that docs/benchmarks/history.jsonl holds, with the Blender version given', () => {
    const rows = table('10.1 Runs').filter((r) => /^yes\b/.test(r[4]));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const run = r[2].replace(/`/g, '');
      const line = history.find((h) => h.runId === run);
      expect(line, `${r[0]} ${run}`).toBeDefined();
      if (r[3] !== '—') expect(line!.software?.blender, `${r[0]} ${run}`).toBe(r[3]);
    }
  });

  it('states the fingerprints its runs measured, so a later head can tell whether the measurements still hold', () => {
    // two value columns: the current one (what the suite run of §3 measured) and the earlier one (what the runs before
    // the last re-baseline measured; the measurements that were not due again keep describing that code)
    const fp = table('10.2 Fingerprints');
    const now = Object.fromEntries(fp.map((r) => [r[0], r[1].replace(/`/g, '')]));
    const earlier = Object.fromEntries(fp.map((r) => [r[0], r[2].replace(/`/g, '')]));
    for (const k of ['runtime bundle', 'runtime source', 'Cycles adapter source', 'Cycles asset pins']) {
      expect(now[k], k).toMatch(/^[0-9a-f]{16}$/);
      expect(earlier[k], k).toMatch(/^[0-9a-f]{16}$/);
    }
    const facts = (h: HistoryLine) => ({
      'runtime source': h.fingerprints?.threejsRuntime,
      'Cycles adapter source': h.fingerprints?.cyclesAdapter?.source,
      'Cycles asset pins': h.fingerprints?.cyclesAdapter?.assets,
    });
    // the suite run that §3 cites measured the current values
    const section = md.slice(md.indexOf('## 3. What must match'), md.indexOf('## 4. Known differences'));
    const suiteRun = /renderer-compare\.ts --quick`, run `(\d{8}-\d{6})`/.exec(section)?.[1];
    const suite = history.find((h) => h.kind === 'renderer-compare' && h.runId === suiteRun);
    expect(suite, `run ${suiteRun}`).toBeDefined();
    for (const [k, v] of Object.entries(facts(suite!))) expect(v, `${suiteRun} ${k}`).toBe(now[k]);
    // every 5.0.1 history run the record cites measured either the current or the earlier sources
    const cited = table('10.1 Runs')
      .filter((r) => /^yes\b/.test(r[4]) && r[3] === '5.0.1')
      .map((r) => history.find((h) => h.runId === r[2].replace(/`/g, ''))!);
    expect(cited.length).toBeGreaterThan(0);
    for (const h of cited) {
      const f = facts(h);
      const era = f['Cycles adapter source'] === now['Cycles adapter source'] ? now : earlier;
      for (const [k, v] of Object.entries(f)) if (v) expect(v, `${h.runId} ${k}`).toBe(era[k]);
    }
  });

  it('keeps at most six contact sheets, each within the docs image limit and shown in the record', () => {
    const sheets = fs.existsSync(SHEETS) ? fs.readdirSync(SHEETS) : [];
    expect(sheets.length).toBeLessThanOrEqual(6);
    for (const f of sheets) {
      expect(f).toMatch(/\.jpg$/);
      expect(fs.statSync(path.join(SHEETS, f)).size, f).toBeLessThanOrEqual(DOC_IMAGE_MAX_BYTES);
      expect(md, f).toContain(`](renderers/${f})`);
    }
    for (const m of md.matchAll(/\]\(renderers\/([^)]+)\)/g)) expect(sheets, m[1]).toContain(m[1]);
  });
});
