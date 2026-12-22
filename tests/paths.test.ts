// Where specs, records and output live (src/core/paths.ts): FAE_OUTPUT_DIR and FAE_PROJECTS_DIR are read on every call;
// a scratch projects tree needs its own output directory and never falls back to the repository's trees; an output
// directory belongs to the projects tree that first used it (.origin).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN_FILE, ROOT, bindOutputOrigin, outDir, outputRoot, paths, projectDir, recordedPath, scratchProjectsDir } from '../src/core/paths.js';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-paths-'));
  vi.stubEnv('FAE_OUTPUT_DIR', '');
  vi.stubEnv('FAE_PROJECTS_DIR', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('output and projects directories', () => {
  it('reads FAE_OUTPUT_DIR on every call (not once at import)', () => {
    expect(outputRoot()).toBe(path.join(ROOT, 'output'));
    expect(paths.output).toBe(path.join(ROOT, 'output'));
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
    expect(paths.output).toBe(path.join(root, 'out'));
    expect(outDir('testbed-x').base).toBe(path.join(root, 'out', 'testbed-x'));
    expect(outDir('testbed-x')).toMatchObject({
      runs: path.join(root, 'out', 'testbed-x', 'runs'),
      frames: path.join(root, 'out', 'testbed-x', 'frames'),
      outputs: path.join(root, 'out', 'testbed-x', 'outputs'),
      outbox: path.join(root, 'out', 'testbed-x', 'outbox'),
    });
  });

  it('resolves specs in FAE_PROJECTS_DIR, read on every call, with no fallback to projects/ or testbeds/', () => {
    expect(projectDir('testbed-temporal-reference')).toBe(path.join(ROOT, 'testbeds', 'testbed-temporal-reference'));
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
    expect(scratchProjectsDir()).toBe(path.join(root, 'projects'));
    // a testbed and an archive that exist in the repository: still the scratch tree, never the tracked one
    expect(projectDir('testbed-temporal-reference')).toBe(path.join(root, 'projects', 'testbed-temporal-reference'));
    expect(projectDir('archive-001-the-last-signal')).toBe(path.join(root, 'projects', 'archive-001-the-last-signal'));
  });

  // Regression (Graphify review of pull request 7): the blank check trimmed the value but the path kept the padding,
  // so "/data/out\n" (a trailing newline from an env file or a command substitution) named another directory.
  it('ignores whitespace around FAE_OUTPUT_DIR and FAE_PROJECTS_DIR', () => {
    vi.stubEnv('FAE_OUTPUT_DIR', ` ${path.join(root, 'out')}\n`);
    vi.stubEnv('FAE_PROJECTS_DIR', `\t${path.join(root, 'projects')} \r\n`);
    expect(outputRoot()).toBe(path.join(root, 'out'));
    expect(outDir('testbed-x').base).toBe(path.join(root, 'out', 'testbed-x'));
    expect(scratchProjectsDir()).toBe(path.join(root, 'projects'));
    expect(projectDir('testbed-x')).toBe(path.join(root, 'projects', 'testbed-x'));
  });

  it('refuses FAE_PROJECTS_DIR without FAE_OUTPUT_DIR (a scratch copy would share output/<id> with the tracked project)', () => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
    expect(() => projectDir('testbed-temporal-reference')).toThrow(/FAE_PROJECTS_DIR .* is set without FAE_OUTPUT_DIR/);
    vi.stubEnv('FAE_OUTPUT_DIR', '   ');
    expect(() => scratchProjectsDir()).toThrow(/without FAE_OUTPUT_DIR/);
  });
});

describe('commands in a scratch projects tree', () => {
  // Regression: `retitle` resolved the project in the repository's projects/ whatever FAE_PROJECTS_DIR said, so a
  // retitle meant for a scratch copy rewrote (or, with --rename, moved) the tracked project of the same id.
  it('retitles the scratch copy, never the repository tree', () => {
    const id = 'testbed-retitle-scratch'; // in no tracked tree: the old code could not touch a tracked file here either
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'testbeds', 'testbed-temporal-reference', 'project.json'), 'utf8'));
    fs.writeFileSync(path.join(projects, id, 'project.json'), JSON.stringify({ ...spec, id }, null, 2) + '\n');
    const tracked = () => spawnSync('git', ['status', '--porcelain', '--', 'projects', 'testbeds'], { cwd: ROOT, encoding: 'utf8' }).stdout;
    const before = tracked();
    const r = spawnSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(ROOT, 'src', 'cli', 'main.ts'), 'retitle', id, '--title', 'A Scratch Title'], {
      encoding: 'utf8',
      env: { ...process.env, FAE_PROJECTS_DIR: projects, FAE_OUTPUT_DIR: path.join(root, 'out') },
    });
    expect(r.stderr).not.toContain('project not found');
    expect(r.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(projects, id, 'project.json'), 'utf8')).title).toBe('A Scratch Title');
    expect(fs.existsSync(path.join(projects, id, 'script.md'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'projects', id))).toBe(false);
    expect(tracked()).toBe(before);
  }, 120_000);

  // Regression (Graphify review of pull request 7): `retitle --rename` in a scratch tree moved the copy there but still
  // told the user to commit the move in the repository's projects/ (git add -A projects/), where nothing had changed.
  it('retitle --rename in a scratch tree names that tree and no git step for projects/', () => {
    const id = 'testbed-retitle-rename-scratch'; // in no tracked tree
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'testbeds', 'testbed-temporal-reference', 'project.json'), 'utf8'));
    fs.writeFileSync(path.join(projects, id, 'project.json'), JSON.stringify({ ...spec, id }, null, 2) + '\n');
    const tracked = () => spawnSync('git', ['status', '--porcelain', '--', 'projects', 'testbeds'], { cwd: ROOT, encoding: 'utf8' }).stdout;
    const before = tracked();
    const r = spawnSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(ROOT, 'src', 'cli', 'main.ts'), 'retitle', id, '--title', 'A Scratch Title', '--rename'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, FAE_PROJECTS_DIR: projects, FAE_OUTPUT_DIR: path.join(root, 'out') },
    });
    expect(r.status).toBe(0);
    const renamed = `archive-${spec.archiveNumber}-a-scratch-title`;
    expect(r.stdout).toContain(`id: ${id} → ${renamed}`);
    expect(fs.readdirSync(projects)).toEqual([renamed]); // the move happened in the scratch tree
    expect(r.stdout).not.toContain('git add -A projects/');
    expect(r.stdout).toContain(`The directory moved in the scratch projects tree ${projects} (FAE_PROJECTS_DIR), not in the repository's projects/`);
    expect(tracked()).toBe(before);
  }, 120_000);

  // Regression (Graphify review of pull request 7, G7-37): `retitle` with the title the film already has printed
  // "nothing to change" and then "the spec changed, so its script needs a fresh approval", while the spec, and so the
  // script hash an approval is bound to, had not changed.
  it('retitle with the current title asks for no fresh approval; a new title does', () => {
    const id = 'testbed-retitle-same-scratch'; // in no tracked tree
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'testbeds', 'testbed-temporal-reference', 'project.json'), 'utf8'));
    fs.writeFileSync(path.join(projects, id, 'project.json'), JSON.stringify({ ...spec, id }, null, 2) + '\n');
    const retitle = (title: string) =>
      spawnSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(ROOT, 'src', 'cli', 'main.ts'), 'retitle', id, '--title', title], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, FAE_PROJECTS_DIR: projects, FAE_OUTPUT_DIR: path.join(root, 'out') },
      });
    const same = retitle(spec.title);
    expect(same.status).toBe(0);
    expect(same.stdout).toContain('nothing to change');
    expect(same.stdout).not.toContain('needs a fresh approval');
    const changed = retitle('A Scratch Title');
    expect(changed.status).toBe(0);
    expect(changed.stdout).toContain(`title: "${spec.title}" → "A Scratch Title"`);
    expect(changed.stdout).toContain(`${id}: the spec changed, so its script needs a fresh approval`);
  }, 120_000);

  // Regression (Graphify review of pull request 7): `states` looked for the film under the path as production.json
  // records it, so a film recorded through $FAE_OUTPUT_DIR (an output directory outside the checkout) was reported "not in
  // this container" while it was there. It resolves the recorded path now, as review, approve and deliver do.
  it('states finds a film recorded through $FAE_OUTPUT_DIR, and still reports one that is gone', () => {
    const id = 'testbed-states-scratch'; // in no tracked tree
    const projects = path.join(root, 'projects');
    const out = path.join(root, 'out');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'testbeds', 'testbed-temporal-reference', 'project.json'), 'utf8'));
    fs.writeFileSync(path.join(projects, id, 'project.json'), JSON.stringify({ ...spec, id }, null, 2) + '\n');
    const film = path.join(out, id, 'final', `${id}.draft.mp4`);
    fs.mkdirSync(path.dirname(film), { recursive: true });
    fs.writeFileSync(film, 'film bytes');
    const recorded = `$FAE_OUTPUT_DIR/${id}/final/${id}.draft.mp4`;
    expect(recordedPath(film, { root: ROOT, output: out })).toBe(recorded); // as the register stage records it
    const output = { file: recorded, sha256: '0'.repeat(64), bytes: 10, duration: 1 };
    const history = [{ runId: 'r1', startedAt: '', status: 'awaiting-approval', quality: 'draft', stages: {}, output }];
    fs.writeFileSync(path.join(projects, id, 'production.json'), JSON.stringify({ project: id, approvals: {}, history }, null, 2) + '\n');
    // run outside the checkout: the answer must not depend on the current directory
    const states = () =>
      spawnSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(ROOT, 'src', 'cli', 'main.ts'), 'states', id], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, FAE_PROJECTS_DIR: projects, FAE_OUTPUT_DIR: out },
      });
    const there = states();
    expect(there.status).toBe(0);
    expect(there.stdout).toContain(`last film:           ${recorded} (draft)\n`);
    fs.rmSync(film);
    const gone = states();
    expect(gone.status).toBe(0);
    expect(gone.stdout).toContain(`last film:           ${recorded} (draft) — file not in this container\n`);
  }, 120_000);
});

describe('output directory bound to one projects tree', () => {
  it('records the first tree, accepts it again (also through a symlink), and refuses another, naming both', () => {
    const out = path.join(root, 'out', 'testbed-x');
    const tracked = path.join(root, 'repo', 'testbeds');
    const scratch = path.join(root, 'scratch', 'projects');
    fs.mkdirSync(tracked, { recursive: true });
    fs.mkdirSync(scratch, { recursive: true });
    expect(bindOutputOrigin(out, tracked)).toBe(fs.realpathSync(tracked));
    expect(fs.readFileSync(path.join(out, ORIGIN_FILE), 'utf8')).toBe(fs.realpathSync(tracked) + '\n');
    expect(bindOutputOrigin(out, tracked)).toBe(fs.realpathSync(tracked));
    fs.symlinkSync(tracked, path.join(root, 'link'));
    expect(bindOutputOrigin(out, path.join(root, 'link'))).toBe(fs.realpathSync(tracked));
    let message = '';
    try {
      bindOutputOrigin(out, scratch);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(`belongs to the projects tree ${fs.realpathSync(tracked)}`);
    expect(message).toContain(`spec is in ${fs.realpathSync(scratch)}`);
    expect(message).toContain('set FAE_OUTPUT_DIR');
    expect(fs.readFileSync(path.join(out, ORIGIN_FILE), 'utf8')).toBe(fs.realpathSync(tracked) + '\n'); // unchanged
  });
});
