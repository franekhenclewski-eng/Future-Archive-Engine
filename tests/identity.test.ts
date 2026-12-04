/** Project identity (id, archive number, title) and retitling. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { identityIssues, parseProjectId, endCardText } from '../src/engines/story/identity.js';
import { retitleProject, retitleRaw } from '../src/pipeline/identity.js';
import { loadSeriesConfig } from '../src/core/config.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { clone, loadArchive001 } from './helpers.js';

const series = loadSeriesConfig();
const spec = loadArchive001();
const raw001 = () => JSON.parse(fs.readFileSync('projects/archive-001-the-last-signal/project.json', 'utf8'));

describe('project identity', () => {
  it('parses ids by the series pattern', () => {
    expect(parseProjectId('archive-003-the-third-signature', 'archive-{nnn}-{slug}')).toEqual({ number: 3, slug: 'the-third-signature' });
    expect(parseProjectId('film-3', 'archive-{nnn}-{slug}')).toEqual({});
  });

  it('ARCHIVE 001 is consistent', () => {
    expect(identityIssues(spec, series)).toEqual([]);
    expect(endCardText(spec, series)).toBe('ARCHIVE 001 — THE LAST SIGNAL');
  });

  it('a wrong archive number is an error, on the id or on screen', () => {
    const s = clone(spec);
    s.archiveNumber = 4;
    const msgs = identityIssues(s, series).filter((i) => i.severity === 'error');
    expect(msgs.some((i) => /carries archive number 1/.test(i.message))).toBe(true);
    expect(msgs.some((i) => /end card/.test(i.message))).toBe(true);
  });

  it('a retitled film warns until the user decides; workingTitle records the decision', () => {
    const s = clone(spec);
    s.title = 'Signal Lost';
    s.concept!.title = 'Signal Lost';
    for (const sh of s.shots) for (const o of sh.overlays) if (o.kind === 'end-card') o.text = 'ARCHIVE 001 — SIGNAL LOST';
    const w = identityIssues(s, series);
    expect(w).toHaveLength(1);
    expect(w[0].severity).toBe('warning');
    expect(w[0].message).toMatch(/retitle/);
    s.workingTitle = 'The Last Signal';
    expect(identityIssues(s, series)).toEqual([]);
  });

  it('retitle without rename keeps the id and records the working title', () => {
    const r = retitleRaw(raw001(), 'Signal Lost', series, { rename: false });
    expect(r.id).toBe('archive-001-the-last-signal');
    expect(r.raw.workingTitle).toBe('The Last Signal');
    const s = parseProductionSpec(r.raw);
    expect(identityIssues(s, series)).toEqual([]);
  });

  it('retitle with rename moves the project, its output and its record', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-retitle-'));
    const projects = path.join(root, 'projects');
    const output = path.join(root, 'output');
    fs.mkdirSync(path.join(projects, 'archive-001-the-last-signal'), { recursive: true });
    fs.mkdirSync(path.join(output, 'archive-001-the-last-signal'), { recursive: true });
    fs.writeFileSync(path.join(projects, 'archive-001-the-last-signal', 'project.json'), JSON.stringify(raw001()));
    fs.writeFileSync(path.join(projects, 'archive-001-the-last-signal', 'production.json'), JSON.stringify({ project: 'archive-001-the-last-signal', approvals: {}, history: [] }));
    try {
      const r = retitleProject('archive-001-the-last-signal', 'Signal Lost', { rename: true, projectsRoot: projects, outputRoot: output, series });
      expect(r.id).toBe('archive-001-signal-lost');
      const dir = path.join(projects, 'archive-001-signal-lost');
      expect(fs.existsSync(path.join(projects, 'archive-001-the-last-signal'))).toBe(false);
      expect(fs.existsSync(path.join(output, 'archive-001-signal-lost'))).toBe(true);
      const s = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')));
      expect(identityIssues(s, series)).toEqual([]);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'production.json'), 'utf8')).project).toBe('archive-001-signal-lost');
      expect(fs.readFileSync(path.join(dir, 'script.md'), 'utf8')).toMatch(/SIGNAL LOST/);
      // never overwrites
      fs.mkdirSync(path.join(projects, 'archive-001-the-last-signal'));
      fs.writeFileSync(path.join(projects, 'archive-001-the-last-signal', 'project.json'), JSON.stringify(raw001()));
      expect(() => retitleProject('archive-001-the-last-signal', 'Signal Lost', { rename: true, projectsRoot: projects, outputRoot: output, series })).toThrow(/already exists/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
