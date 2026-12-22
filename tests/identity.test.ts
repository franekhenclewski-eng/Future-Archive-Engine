/** Project identity (id, archive number, title) and retitling. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { identityIssues, parseProjectId, endCardText } from '../src/engines/story/identity.js';
import { emptyCatalogue, entryShapeProblems, type CatalogueEntry } from '../src/pipeline/catalogue.js';
import { DIR_LOCK_FILE, DirLockTimeoutError, tryDirLockSync } from '../src/pipeline/dir-lock.js';
import { retitleMoveNote, retitleProject, retitleRaw } from '../src/pipeline/identity.js';
import { updateRecordsSync } from '../src/pipeline/production.js';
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

  // Regression (REC-5): `retitle --rename` moved a production whose catalogue has versions, whose entries, paths and
  // version directories then named an id that no longer exists, moved it under a run in progress, and rewrote
  // production.json outside the record lock.
  describe('retitle --rename refuses, and moves nothing', () => {
    const OLD = 'archive-001-the-last-signal';
    const NEW = 'archive-001-signal-lost';
    /** every file under `dir` with its text (lock directories, which stay, are left out) */
    const tree = (dir: string) =>
      Object.fromEntries(
        (fs.readdirSync(dir, { recursive: true }) as string[])
          .filter((f) => fs.statSync(path.join(dir, f)).isFile())
          .sort()
          .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]),
      );
    /** a version as far as a reader of the catalogue checks it (entryShapeProblems) */
    const entry = {
      ...{ id: `${OLD}@v2`, project: OLD, version: 2, runId: 'r2', quality: 'draft', status: 'review' },
      ...{ resumeOf: [], shots: [], downgrades: [], statusHistory: [], outputs: [], deliveries: [] },
      ...{ profile: {}, engine: {}, audio: {}, encoder: { video: 'review-h264@1.0.0' }, qc: { status: 'pass', production: { blockers: [] } } },
    } as unknown as CatalogueEntry;
    const withProduction = (run: (at: { root: string; projects: string; output: string; rename: () => unknown }) => void) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-retitle-refused-'));
      const [projects, output] = [path.join(root, 'projects'), path.join(root, 'output')];
      fs.mkdirSync(path.join(projects, OLD), { recursive: true });
      fs.mkdirSync(path.join(output, OLD), { recursive: true });
      fs.writeFileSync(path.join(projects, OLD, 'project.json'), JSON.stringify(raw001()));
      fs.writeFileSync(path.join(projects, OLD, 'production.json'), JSON.stringify({ project: OLD, approvals: {}, history: [] }));
      try {
        run({ root, projects, output, rename: () => retitleProject(OLD, 'Signal Lost', { rename: true, projectsRoot: projects, outputRoot: output, series }) });
      } finally {
        vi.unstubAllEnvs();
        fs.rmSync(root, { recursive: true, force: true });
      }
    };

    for (const [where, file] of [
      ['its tracked catalogue', (projects: string) => path.join(projects, OLD, 'catalogue.json')],
      ['the catalogue in its output directory', (_: string, output: string) => path.join(output, OLD, 'catalogue.local.json')],
    ] as const)
      it(`a production with a version in ${where}; one with none is renamed, its catalogue too`, () =>
        withProduction(({ root, projects, output, rename }) => {
          const f = file(projects, output);
          fs.writeFileSync(f, JSON.stringify({ ...emptyCatalogue(OLD), nextVersion: 3, entries: [entry] }));
          expect(entryShapeProblems(entry, OLD)).toEqual([]);
          const before = tree(root);
          expect(rename).toThrow(/cannot rename archive-001-the-last-signal: its catalogue .* has 1 version\(s\) \(v0002\).* without --rename/);
          expect(tree(root)).toEqual(before);
          // a number reserved and never registered is no version
          fs.writeFileSync(f, JSON.stringify({ ...emptyCatalogue(OLD), nextVersion: 3 }));
          rename();
          expect(JSON.parse(fs.readFileSync(f.replace(OLD, NEW), 'utf8'))).toEqual({ ...emptyCatalogue(NEW), nextVersion: 3 });
          expect(Object.keys(tree(root)).filter((x) => x.includes(OLD) || path.basename(x) === DIR_LOCK_FILE)).toEqual([]);
        }));

    it('a run in progress, and another writer of its record', () =>
      withProduction(({ root, projects, output, rename }) => {
        const before = tree(root);
        const held = tryDirLockSync(path.join(output, OLD), () => expect(rename).toThrow(new RegExp(`a run is in progress \\(pid ${process.pid} on .*fae cancel ${OLD}`)));
        expect(held.taken).toBe(true);
        expect(tree(root)).toEqual(before);
        vi.stubEnv('FAE_PROJECTS_DIR', projects);
        vi.stubEnv('FAE_OUTPUT_DIR', output);
        updateRecordsSync(OLD, () => expect(rename).toThrow(DirLockTimeoutError));
        expect(tree(root)).toEqual(before);
        rename();
        expect(fs.readdirSync(output)).toEqual([NEW]);
      }));
  });

  // Regression (verification of G7-37, Graphify review of pull request 7): `retitle` with the title a film already has
  // printed "nothing to change" and still rewrote project.json in its own layout (projects/archive-001's `1.0` became
  // `1`, a diff in a tracked file) and wrote a script.md where there was none.
  it('retitle with nothing to change writes nothing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-retitle-noop-'));
    try {
      const projects = path.join(root, 'projects');
      const dir = path.join(projects, 'archive-001-the-last-signal');
      fs.mkdirSync(dir, { recursive: true });
      const text = JSON.stringify(raw001()); // one line: not the layout retitle writes
      fs.writeFileSync(path.join(dir, 'project.json'), text);
      for (const rename of [false, true]) {
        const r = retitleProject('archive-001-the-last-signal', 'The Last Signal', { rename, projectsRoot: projects, outputRoot: path.join(root, 'output'), series });
        expect(r).toEqual({ oldId: 'archive-001-the-last-signal', id: 'archive-001-the-last-signal', changes: [], moved: [] });
        expect(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).toBe(text);
        expect(fs.readdirSync(dir)).toEqual(['project.json']);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Regression (Graphify review of pull request 7, follow-up of G7-24): the git step after `retitle --rename` was printed
  // only when FAE_PROJECTS_DIR was spelled exactly as the checkout's projects/. Reached through a link, or naming
  // testbeds/, the tracked tree moved while the command said it was a scratch tree with nothing to commit.
  it('after retitle --rename, a tracked tree gets the git step however FAE_PROJECTS_DIR spells it', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-retitle-note-'));
    try {
      const repo = path.join(root, 'repo');
      const trees = { projects: path.join(repo, 'projects'), testbeds: path.join(repo, 'testbeds') };
      fs.mkdirSync(trees.projects, { recursive: true });
      fs.mkdirSync(trees.testbeds);
      fs.symlinkSync(repo, path.join(root, 'link'));
      const scratch = path.join(root, 'scratch', 'projects');
      fs.mkdirSync(scratch, { recursive: true });
      const gitStep = (tree: string) => `Commit the directory move with git (git add -A ${tree}/)`;
      expect(retitleMoveNote(undefined, trees)).toContain(gitStep('projects'));
      expect(retitleMoveNote(trees.projects, trees)).toContain(gitStep('projects'));
      expect(retitleMoveNote(path.join(root, 'link', 'projects'), trees)).toContain(gitStep('projects'));
      expect(retitleMoveNote(path.join(root, 'link', 'testbeds'), trees)).toContain(gitStep('testbeds'));
      expect(retitleMoveNote(trees.testbeds, trees)).toContain(gitStep('testbeds'));
      const note = retitleMoveNote(scratch, trees);
      expect(note).not.toContain('git add');
      expect(note).toContain(`The directory moved in the scratch projects tree ${scratch} (FAE_PROJECTS_DIR)`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
