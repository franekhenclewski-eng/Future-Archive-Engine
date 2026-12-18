/**
 * docs/architecture: the stage reviews of brief §17.1 and the cross-stage weakness register of §17.2. These checks keep
 * the folder's structure honest when rows are added or completed later: every §17.1 bullet has its section in its
 * review, every weakness named anywhere in the folder has a row, every row has a status from the register's own list,
 * and the fifteen §17.2 classes are each mapped.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'docs/architecture';
const read = (f: string) => fs.readFileSync(`${DIR}/${f}`, 'utf8');
const headings = (md: string) => [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());

const REVIEWS: Record<string, string[]> = {
  'STAGE_I_REVIEW.md': [
    'Foundational architecture',
    'Core system responsibilities',
    'Internal component organization',
    'Public interfaces and contracts',
    'Data structures and data flows',
    'Dependencies and integration relationships',
    'Reusability and extensibility',
    'Error handling and recovery',
    'Testing and validation architecture',
    'Performance and scalability',
  ],
  'STAGE_II_REVIEW.md': [
    'Complete internal architecture',
    'Implemented systems and their relationships',
    'Integration with Stage I',
    'Shared infrastructure and duplicated functionality',
    'Public contracts and dependency boundaries',
    'Data flow and orchestration',
    'Resource and asset management',
    'Validation, diagnostics and recovery',
    'Performance and scalability',
    'Compatibility with Stage III',
  ],
  'STAGE_III_REVIEW.md': [
    'Complete architecture of Parts I–VI',
    'Internal responsibilities and dependencies',
    'Shared infrastructure and common services',
    'Character, deformation and motion architecture',
    'Appearance and secondary systems',
    'Simulation and evaluation boundaries',
    'Renderer and production integration',
    'Production orchestration and delivery',
    'Integration with Stages I and II',
    'Long-term extensibility and maintainability',
  ],
};

const CLASSES = [
  'Duplicated functionality',
  'Fragmented implementations',
  'Inconsistent interfaces and contracts',
  'Unnecessary coupling',
  'Poorly defined responsibilities',
  'Missing abstractions or integration layers',
  'Inconsistent versioning',
  'Inefficient data flows',
  'Incomplete orchestration',
  'Weak error handling and recovery',
  'Inconsistent diagnostics',
  'Performance bottlenecks caused by architecture',
  'Missing infrastructure',
  'Technical debt that limits future development',
  'Systems that technically work but are architecturally suboptimal',
];

/** Rows of the first Markdown table after a heading, as arrays of trimmed cells (header and delimiter dropped). */
function tableAfter(md: string, heading: string): string[][] {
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
        .split('|')
        .map((c) => c.trim()),
    );
  }
  return rows;
}

describe('docs/architecture', () => {
  const register = read('CROSS_STAGE_WEAKNESSES.md');
  const statuses = tableAfter(register, 'Status words').map((r) => r[0]!);
  const summary = tableAfter(register, 'Summary');
  const ids = summary.map((r) => r[0]!);

  it('the index links every document of the folder', () => {
    const index = read('README.md');
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.md') && x !== 'README.md')) {
      expect(index, f).toContain(`](${f})`);
    }
  });

  it('each stage review has one section per §17.1 bullet, then what holds, findings and what was not examined', () => {
    for (const [file, bullets] of Object.entries(REVIEWS)) {
      expect(headings(read(file)), file).toEqual([
        ...bullets,
        ...(file === 'STAGE_I_REVIEW.md' ? ["The Part 3 audit's seven findings, at the head"] : []),
        'What holds',
        'Findings',
        'Not examined, and why',
      ]);
    }
  });

  it("every summary row has a status from the register's list, a severity and a section, and the ids are consecutive", () => {
    expect(statuses).toEqual(['FIXED', 'PARTIAL', 'PLANNED', 'DEFERRED', 'STILL_OPEN', 'NEEDS_REPRODUCTION']);
    expect(ids).toEqual(ids.map((_, i) => `W${i + 1}`));
    for (const [id, , severity, , status] of summary) {
      expect(statuses, `${id} status`).toContain(status);
      expect(['high', 'medium', 'low'], `${id} severity`).toContain(severity);
      expect(register, `${id} section`).toMatch(new RegExp(`^### ${id} — `, 'm'));
    }
  });

  it('every W, DF and CF id named in the folder exists in the register', () => {
    const deferred = new Set(tableAfter(register, 'Deferred items (DF1–DF10)').map((r) => r[0]!));
    const cf = new Set(tableAfter(register, 'Open findings handed over by the Part VI packages (CF1–CF16)').map((r) => r[0]!));
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.md'))) {
      const md = read(f);
      for (const [w] of md.matchAll(/\bW[0-9]+\b/g)) expect(ids, `${f}: ${w}`).toContain(w);
      for (const [d] of md.matchAll(/\bDF[0-9]+\b/g)) expect([...deferred], `${f}: ${d}`).toContain(d);
      for (const [c] of md.matchAll(/\bCF[0-9]+\b/g)) expect([...cf], `${f}: ${c}`).toContain(c);
    }
  });

  it('maps each of the fifteen §17.2 classes to rows that exist', () => {
    const table = tableAfter(register, 'The fifteen classes of §17.2');
    expect(table.map((r) => r[0])).toEqual(CLASSES);
    for (const [cls, rows, examined] of table) {
      const named = rows!.match(/W[0-9]+/g) ?? [];
      for (const w of named) expect(ids, `${cls}: ${w}`).toContain(w);
      if (named.length === 0) expect(examined, `${cls}: no rows, so the table says what was examined`).not.toBe('');
    }
  });
});
