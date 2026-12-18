/**
 * The renderer record of Part VI (docs/production/RENDERERS.md) against the data it reports on: the six closing records
 * of brief §4.6 are there, every candidate role of brief §4.3 is answered, the consistency table is the property table
 * of the comparison suite, every known parity gap has a Blender 5.0.1 value and verdict beside its recorded 4.5.17
 * value, every run cited as written to the benchmark history is in docs/benchmarks/history.jsonl with the Blender
 * version the record gives it, and the contact sheets are few and small (docs/ASSET_STRATEGY.md). Pure: reads files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PARITY_LIMITS, parseKnownGaps } from '../src/engines/qc/index.js';
import { RENDERER_PROPERTIES } from '../src/pipeline/renderer-comparison.js';

const REPO = path.join(import.meta.dirname, '..');
const DOC = path.join(REPO, 'docs', 'production', 'RENDERERS.md');
const SHEETS = path.join(REPO, 'docs', 'production', 'renderers');
const md = fs.readFileSync(DOC, 'utf8');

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
    const roles = table('2. Role of each backend').map((r) => r[0]);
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
      expect(roles, role).toContain(role);
    }
    expect(md).toMatch(/The Three\.js runtime resolves the scene for every backend/);
  });

  it('lists every property of the comparison suite with the class the data gives it', () => {
    const rows = table('3. What must match and what may differ');
    expect(Object.fromEntries(rows.map((r) => [r[0], r[1]]))).toEqual(Object.fromEntries(RENDERER_PROPERTIES.map((p) => [p.name, p.class])));
    // every row says what was measured on 5.0.1, or why nothing was
    for (const r of rows) expect(r[3], r[0]).not.toBe('');
  });

  it('gives every known parity gap its recorded 4.5.17 value and a 5.0.1 value with a verdict', () => {
    const gaps = parseKnownGaps(JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'parity-known.json'), 'utf8')), Object.keys(PARITY_LIMITS));
    const rows = table('4.1 Known parity gaps');
    expect(rows).toHaveLength(gaps.length);
    for (const g of gaps) {
      const row = rows.find((r) => r[0] === g.project && r[1] === g.shot && r[2] === g.pair && r[3] === `\`${g.metric}\``);
      expect(row, `${g.project} ${g.shot} ${g.pair} ${g.metric}`).toBeDefined();
      expect(row![4]).toBe(`${g.value} (${g.run})`);
      expect(row![5], `${g.shot} ${g.pair} ${g.metric}: 5.0.1 value`).toMatch(/^\d+\.\d{3} \(\d{8}-\d{6}\)$/);
      expect(row![6]).toMatch(/^(pass|known|resolved|regression|new)$/);
    }
  });

  it('cites history runs that docs/benchmarks/history.jsonl holds, with the Blender version given', () => {
    const history = fs
      .readFileSync(path.join(REPO, 'docs', 'benchmarks', 'history.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { runId?: string; software?: { blender?: string | null } });
    const rows = table('10.1 Runs').filter((r) => r[4] === 'yes');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const run = r[2].replace(/`/g, '');
      const line = history.find((h) => h.runId === run);
      expect(line, `${r[0]} ${run}`).toBeDefined();
      if (r[3] !== '—') expect(line!.software?.blender, `${r[0]} ${run}`).toBe(r[3]);
    }
  });

  it('keeps at most six contact sheets, each under 400 kB and shown in the record', () => {
    const sheets = fs.existsSync(SHEETS) ? fs.readdirSync(SHEETS) : [];
    expect(sheets.length).toBeLessThanOrEqual(6);
    for (const f of sheets) {
      expect(f).toMatch(/\.jpg$/);
      expect(fs.statSync(path.join(SHEETS, f)).size, f).toBeLessThan(400 * 1024);
      expect(md, f).toContain(`](renderers/${f})`);
    }
  });
});
