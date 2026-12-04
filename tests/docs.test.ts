/** Documentation integrity: links and repository paths named in tracked Markdown resolve (catches stale paths after moves). */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const mdFiles = () => git('ls-files', '*.md').split('\n').filter(Boolean);

/** A backticked repository path under `src/`, `tests/`, `scripts/`, `config/` or `poc/`: a file, a folder or a glob. */
const PATH_RE = /`((?:src|tests|scripts|config|poc)\/[^`\s]*)`/g;

export interface PathRef {
  file: string;
  line: number;
  path: string;
  /** Written before a "→" on its line, i.e. the old side of a recorded move ("`old` → `new`"). */
  moveSource: boolean;
}

/** Every repository path a Markdown text names, with whether it is the old side of a move record. */
export function pathRefs(file: string, text: string): PathRef[] {
  const out: PathRef[] = [];
  text.split('\n').forEach((ln, i) => {
    const arrow = ln.indexOf('→');
    for (const m of ln.matchAll(PATH_RE)) {
      out.push({ file, line: i + 1, path: m[1].replace(/[.,;:]+$/, ''), moveSource: arrow >= 0 && m.index! < arrow });
    }
  });
  return out;
}

const tracked = () => git('ls-files').split('\n').filter(Boolean);

function globMatches(glob: string, files: string[]): boolean {
  const re = new RegExp(
    '^' +
      glob
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\0')
        .replace(/\*/g, '[^/]*')
        .replace(/\0/g, '.*') +
      '(/.*)?$',
  );
  return files.some((f) => re.test(f));
}

/** Did the path ever exist in this repository's history (file or folder)? */
function inHistory(p: string): boolean {
  return git('log', '--all', '-1', '--format=%h', '--', p).trim() !== '';
}

/** A tracked file, or a folder that holds tracked files. Untracked files do not count: CI only sees what is in git. */
function trackedPath(p: string, files: string[]): boolean {
  const dir = p.replace(/\/$/, '');
  return files.includes(dir) || files.some((f) => f.startsWith(dir + '/'));
}

/**
 * The rule: a named path must be in git now (tracked, so an untracked local file cannot make the check pass here and
 * fail in CI). The one exception is the old side of a recorded move: it no longer
 * exists by definition, so it must have existed in the history instead (a typo in an old path still fails).
 * Globs (`tests/*.test.ts`) must match at least one tracked file. Placeholders (`<id>`) are not paths.
 */
export function problems(refs: PathRef[], files: string[], shallow: boolean): string[] {
  const bad: string[] = [];
  for (const r of refs) {
    const where = `${r.file}:${r.line}: ${r.path}`;
    if (r.path.includes('<')) continue;
    if (r.path.includes('*')) {
      if (!globMatches(r.path, files)) bad.push(`${where} (glob matches no tracked file)`);
      continue;
    }
    if (trackedPath(r.path, files)) continue;
    if (r.moveSource) {
      if (shallow) continue; // history unavailable; CI fetches full history so this branch is local-only
      if (!inHistory(r.path)) bad.push(`${where} (old side of a move, but never existed in git history)`);
      continue;
    }
    bad.push(`${where} (does not exist${fs.existsSync(r.path) ? ' in git: untracked file' : ''})`);
  }
  return bad;
}

describe('docs', () => {
  it('relative Markdown links resolve', () => {
    const broken: string[] = [];
    for (const f of mdFiles()) {
      const s = fs.readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
        if (/^(https?:|mailto:)/.test(m[1])) continue;
        if (!fs.existsSync(path.join(path.dirname(f), m[1]))) broken.push(`${f} → ${m[1]}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('repository paths named in docs exist (CHANGELOG move records: old path in history, new path now)', () => {
    const shallow = git('rev-parse', '--is-shallow-repository').trim() === 'true';
    // CI checks out full history (ci.yml, fetch-depth: 0); a shallow clone there would silently skip a check
    if (process.env.CI) expect(shallow, 'CI needs full git history for the move-record check').toBe(false);
    const refs = mdFiles().flatMap((f) => pathRefs(f, fs.readFileSync(f, 'utf8')));
    expect(refs.length).toBeGreaterThan(50);
    expect(problems(refs, tracked(), shallow)).toEqual([]);
  });

  it('the path check still catches broken references', () => {
    const files = tracked();
    const doc = [
      'See `src/lib/media/ffmpeg.ts` and `src/nowhere/gone.ts`.', // current ok, missing → caught
      '- `src/rendering/ffmpeg.ts` → `src/lib/media`.', // real historical move → ok
      '- `src/rendering/ffmpge.ts` → `src/lib/media`.', // typo in the old path → caught
      '- `src/lib/media/ffmpeg.ts` → `src/lib/gone`.', // missing move target → caught
      'Tests live in `tests/*.test.ts`; nothing in `tests/*.nope`.', // second glob → caught
      'Per project: `config/<id>.json`.', // placeholder → ignored
      'Folders: `src/engines/cycles/blender/` and `src/engines/cycles`.', // tracked folders → ok
      'New: `tests/not-yet-added.test.ts`.', // exists only on disk (untracked) → caught, as CI would
    ].join('\n');
    const untracked = path.join('tests', 'not-yet-added.test.ts');
    fs.writeFileSync(untracked, '');
    let found: string[];
    try {
      found = problems(pathRefs('fixture.md', doc), files, false);
    } finally {
      fs.rmSync(untracked, { force: true });
    }
    expect(found).toEqual([
      'fixture.md:1: src/nowhere/gone.ts (does not exist)',
      'fixture.md:3: src/rendering/ffmpge.ts (old side of a move, but never existed in git history)',
      'fixture.md:4: src/lib/gone (does not exist)',
      'fixture.md:5: tests/*.nope (glob matches no tracked file)',
      'fixture.md:8: tests/not-yet-added.test.ts (does not exist in git: untracked file)',
    ]);
  });
});
