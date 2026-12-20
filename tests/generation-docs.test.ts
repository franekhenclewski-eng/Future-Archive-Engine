/**
 * The "Versions" table of docs/character-system/BLENDER_GENERATION_PIPELINE.md names the body providers, the
 * foundation table and the interpreter by version. The table said `mh-skeletal@1.2.0` for three generator versions
 * after the code moved to 1.5.0 (register row W30, docs/architecture/CROSS_STAGE_WEAKNESSES.md); this test ties each
 * row to the constant it documents.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { characterSystem as cs } from '../src/engines/character/index.js';

const DOC = 'docs/character-system/BLENDER_GENERATION_PIPELINE.md';

/** The Version cell of a row of the doc's "Versions" table, by the row's Item cell. */
function versionsRow(markdown: string, item: string): string {
  const section = /^## Versions\n([\s\S]*?)(?=^## )/m.exec(markdown)?.[1];
  if (section === undefined) throw new Error(`${DOC}: no "## Versions" section`);
  const row = section.split('\n').find((l) => l.startsWith(`| ${item} |`));
  if (row === undefined) throw new Error(`${DOC}: no "${item}" row in the Versions table`);
  return row.split('|')[2]!.trim();
}

/** `name@version` references in a cell, as a map from name to version. */
function namedVersions(cell: string): Record<string, string> {
  return Object.fromEntries([...cell.matchAll(/`([a-z][a-z0-9-]*)@([0-9]+\.[0-9]+\.[0-9]+)`/g)].map((m) => [m[1]!, m[2]!]));
}

describe('BLENDER_GENERATION_PIPELINE.md "Versions" table', () => {
  const md = fs.readFileSync(DOC, 'utf8');

  it('names every body provider at the version BODY_PROVIDERS declares', () => {
    const named = namedVersions(versionsRow(md, 'provider'));
    expect(named).toEqual(Object.fromEntries(Object.values(cs.BODY_PROVIDERS).map((p) => [p.id, p.version])));
  });

  it('names the default provider as the default', () => {
    expect(versionsRow(md, 'provider')).toContain(`\`${cs.DEFAULT_PROVIDER}@${cs.BODY_PROVIDERS[cs.DEFAULT_PROVIDER]!.version}\` (default)`);
  });

  it('names the current foundation table and interpreter', () => {
    expect(namedVersions(versionsRow(md, 'foundation'))).toEqual({ 'fae-anthro': cs.FOUNDATION_VERSION });
    expect(versionsRow(md, 'interpreter')).toBe(`\`${cs.INTERPRETER}\``);
  });

  it('has a provider-history entry for the current default provider version', () => {
    const v = cs.BODY_PROVIDERS[cs.DEFAULT_PROVIDER]!.version;
    expect(md).toMatch(new RegExp(`^- \`${v.replace(/\./g, '\\.')}\`[:,]`, 'm'));
  });

  it('reads the table, and fails on a stale provider version', () => {
    const stale = md.replace(/`mh-skeletal@[0-9.]+`/, '`mh-skeletal@1.2.0`');
    expect(namedVersions(versionsRow(stale, 'provider'))['mh-skeletal']).toBe('1.2.0');
    expect(() => versionsRow('# no table\n', 'provider')).toThrow(/Versions/);
  });
});
