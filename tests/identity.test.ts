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
import { loadState, saveState } from '../src/pipeline/state.js';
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

  // Regression (REC-5): `retitle --rename` moved a production whose catalogue has versions, whose entries, paths and
  // version directories then named an id that no longer exists, moved it under a run in progress, and rewrote
  // production.json outside the record lock.
  describe('retitle --rename refuses, and moves nothing', () => {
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

    // Regression (review of REC-5): only the run lock of this output directory was looked at, so a run started with
    // another FAE_OUTPUT_DIR lost its project directory and its record while it ran
    it('a run in progress in another output directory, until it has ended', () =>
      withProduction(({ root, projects, output, rename }) => {
        vi.stubEnv('FAE_OUTPUT_DIR', output);
        const elsewhere = path.join(root, 'other-output', OLD);
        fs.mkdirSync(elsewhere, { recursive: true });
        const record = path.join(projects, OLD, 'production.json');
        const held = tryDirLockSync(elsewhere, (runner) => {
          fs.writeFileSync(record, JSON.stringify({ project: OLD, approvals: {}, history: [{ runId: 'r1', startedAt: runner.since, status: 'running', quality: 'draft', stages: {}, runner }] }));
          const before = tree(root);
          expect(rename).toThrow(new RegExp(`a run is in progress in another output directory \\(r1, pid ${process.pid} on `));
          fs.rmSync(path.join(output, OLD), { recursive: true }); // with no output directory here, the same
          expect(rename).toThrow(/a run is in progress in another output directory/);
          expect(tree(root)).toEqual(before);
        });
        expect(held.taken).toBe(true);
        // it ended without recording it: the entry still says `running`, and its process no longer runs
        rename();
        expect(fs.readdirSync(projects)).toEqual([NEW]);
        expect(JSON.parse(fs.readFileSync(record.replace(OLD, NEW), 'utf8'))).toMatchObject({ project: NEW, history: [{ runId: 'r1', status: 'running' }] });
      }));
  });

  // Regression (review of REC-5): when a move or a write failed (another file system mounted there, a full disk),
  // projects/<id> had the new name while output/<id>, the spec and the record kept the old one, and running the command
  // again reported nothing moved
  it('retitle --rename that fails half-way undoes what it did, and works when run again', () =>
    withProduction(({ root, projects, output, rename }) => {
      fs.writeFileSync(path.join(projects, OLD, 'catalogue.json'), JSON.stringify({ ...emptyCatalogue(OLD), nextVersion: 3 }));
      fs.writeFileSync(path.join(output, OLD, 'state.json'), '{}');
      const before = tree(root);
      const { renameSync } = fs;
      // each rename the command makes (the files it replaces, the two directories) fails once, in turn
      let steps = 0;
      for (let failing = 0; ; failing++) {
        let n = 0;
        const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (n++ === failing) throw Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${String(from)}'`), { code: 'EXDEV' });
          renameSync(from, to);
        });
        let failed: unknown;
        try {
          rename();
        } catch (e) {
          failed = e;
        } finally {
          spy.mockRestore();
        }
        if (failed === undefined) break; // no such step any more: this one went through
        steps++;
        expect((failed as Error).message, `step ${failing}`).toMatch(/^EXDEV/);
        expect(tree(root), `step ${failing}`).toEqual(before);
      }
      expect(steps).toBe(6); // production.json, catalogue.json, script.md, project.json, output/<id>, projects/<id>
      expect([fs.readdirSync(projects), fs.readdirSync(output)]).toEqual([[NEW], [NEW]]);
      const dir = path.join(projects, NEW);
      const named = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      expect([named('project.json').id, named('production.json').project, named('catalogue.json').project]).toEqual([NEW, NEW, NEW]);
    }));

  it('retitle --rename that is stopped while it writes or moves, and can undo nothing, is finished by running it again', () => {
    for (const written of [1, 2, 3, 4, 5])
      withProduction(({ projects, output, rename }) => {
        // the last run's working state names the production its output directory belongs to
        fs.writeFileSync(path.join(output, OLD, 'state.json'), JSON.stringify({ project: OLD, shots: {}, stages: {} }));
        fs.writeFileSync(path.join(projects, OLD, 'catalogue.json'), JSON.stringify(emptyCatalogue(OLD)));
        const { renameSync } = fs;
        let n = 0;
        const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (n++ >= written) throw new Error('no space left on device');
          renameSync(from, to);
        });
        try {
          expect(rename).toThrow(/^no space left on device; and what was done before it could not be undone \(no space left on device\): run the command again/);
        } finally {
          spy.mockRestore();
        }
        // stopped between the two moves (5), the output directory has moved and projects/<id> has not
        expect([fs.readdirSync(projects), fs.readdirSync(output)]).toEqual([[OLD], [written === 5 ? NEW : OLD]]);
        // project.json is written last: until then the whole command is done again, after it only the moves are left
        expect(JSON.parse(fs.readFileSync(path.join(projects, OLD, 'project.json'), 'utf8')).id).toBe(written >= 4 ? NEW : OLD);
        rename();
        expect([fs.readdirSync(projects), fs.readdirSync(output)], `${written} written`).toEqual([[NEW], [NEW]]);
        for (const [f, key] of [
          ['project.json', 'id'],
          ['production.json', 'project'],
          ['catalogue.json', 'project'],
        ])
          expect(JSON.parse(fs.readFileSync(path.join(projects, NEW, f), 'utf8'))[key], f).toBe(NEW);
        expect(fs.readFileSync(path.join(projects, NEW, 'script.md'), 'utf8')).toContain('SIGNAL LOST');
      });
  });

  it('retitle --rename refuses an output directory of the new id that another production, or nothing it can read, left there', () => {
    for (const state of [undefined, '{', JSON.stringify({ project: 'archive-009-another', shots: {}, stages: {} })])
      withProduction(({ root, output, rename }) => {
        fs.renameSync(path.join(output, OLD), path.join(output, NEW));
        if (state) fs.writeFileSync(path.join(output, NEW, 'state.json'), state);
        const before = tree(root);
        expect(rename).toThrow(/^cannot rename: .*already exists$/);
        expect(tree(root)).toEqual(before);
      });
  });

  // Regression: state.json kept the old id, so the next run of a renamed production wrote its state to output/<old id>
  it("a renamed production's working state is read, and written, under its new id", () =>
    withProduction(({ output, rename }) => {
      vi.stubEnv('FAE_OUTPUT_DIR', output);
      fs.writeFileSync(path.join(output, OLD, 'state.json'), JSON.stringify({ project: OLD, shots: {}, stages: { audio: { status: 'done', at: '2026-01-01T00:00:00.000Z' } } }));
      rename();
      const state = loadState(NEW);
      expect([state.project, Object.keys(state.stages)]).toEqual([NEW, ['audio']]);
      saveState(state);
      expect(fs.readdirSync(output)).toEqual([NEW]);
      expect(JSON.parse(fs.readFileSync(path.join(output, NEW, 'state.json'), 'utf8')).project).toBe(NEW);
    }));

  // Regression (review of REC-5): the catalogue was read as that of the directory's name only, so a directory not named
  // after its spec's id was refused as another project's
  it('retitle --rename moves a directory not named after its spec to that name, its catalogue too', () =>
    withProduction(({ projects, output }) => {
      const copy = path.join(projects, 'tmp-copy');
      fs.renameSync(path.join(projects, OLD), copy);
      fs.rmSync(path.join(output, OLD), { recursive: true });
      const move = (title: string) => retitleProject('tmp-copy', title, { rename: true, projectsRoot: projects, outputRoot: output, series });
      const text = JSON.stringify({ ...emptyCatalogue(OLD), nextVersion: 3, entries: [entry] });
      fs.writeFileSync(path.join(copy, 'catalogue.json'), text);
      // to another id its versions would name an id that is gone; to the id they name, nothing in them changes
      expect(() => move('Signal Lost')).toThrow(/has 1 version\(s\) \(v0002\), whose ids, paths and directories name archive-001-the-last-signal/);
      expect(fs.readdirSync(projects)).toEqual(['tmp-copy']);
      expect(move('The Last Signal').moved).toHaveLength(1);
      expect(fs.readdirSync(projects)).toEqual([OLD]);
      expect(JSON.parse(fs.readFileSync(path.join(projects, OLD, 'catalogue.json'), 'utf8'))).toEqual(JSON.parse(text));
      // a catalogue of another production is still refused
      fs.renameSync(path.join(projects, OLD), copy);
      fs.writeFileSync(path.join(copy, 'catalogue.json'), JSON.stringify(emptyCatalogue('archive-009-another')));
      expect(() => move('The Last Signal')).toThrow(/the catalogue of "archive-009-another", not of tmp-copy/);
    }));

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
