/**
 * Documentation integrity (catches stale paths after moves): relative Markdown links resolve to tracked files or
 * folders, repository paths named in tracked Markdown exist, `docs/…` paths named in code and data are tracked, and
 * every Markdown file under `docs/` is reachable from README.md through links.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { QUALITY, QUALITY_ORDER } from '../src/engines/render/index.js';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const mdFiles = () => git('ls-files', '*.md').split('\n').filter(Boolean);

/** A backticked repository path under `src/`, `tests/`, `scripts/`, `config/`, `poc/` or `docs/`: a file, a folder or a glob. */
const PATH_RE = /`((?:src|tests|scripts|config|poc|docs)\/[^`\s]*)`/g;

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

/** Every folder that holds a tracked file, at any depth ("docs", "docs/physics", …): a link may name a folder. */
export function trackedDirs(files: Iterable<string>): Set<string> {
  const dirs = new Set<string>();
  for (const f of files) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
  return dirs;
}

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

export interface LinkRef {
  file: string;
  line: number;
  /** The link target as written, without its `#anchor`. */
  target: string;
  /** The repository path it points to ("docs/physics" for `physics/` written in docs/README.md). */
  resolved: string;
}

/** The relative link targets of a Markdown text (`[label](target)`, `![alt](target)`); URLs and in-page anchors are skipped. */
export function linkRefs(file: string, text: string): LinkRef[] {
  const out: LinkRef[] = [];
  text.split('\n').forEach((ln, i) => {
    for (const m of ln.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
      if (/^(https?:|mailto:)/.test(m[1])) continue;
      let target = m[1];
      try {
        target = decodeURIComponent(target);
      } catch {
        // not percent-encoded: keep it as written
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), target)).replace(/\/$/, '');
      out.push({ file, line: i + 1, target: m[1], resolved });
    }
  });
  return out;
}

/** Links whose target is neither a tracked file nor a folder holding tracked files (an untracked local file does not count). */
export function linkProblems(links: LinkRef[], files: Set<string>, dirs: Set<string>): string[] {
  return links.filter((l) => !files.has(l.resolved) && !dirs.has(l.resolved)).map((l) => `${l.file}:${l.line}: ${l.target}`);
}

/**
 * Markdown files under `docs/` that no chain of relative links starting at README.md reaches. A link to a folder
 * reaches that folder's README.md (GitHub shows it). Paths under an `exempt` prefix are not reported.
 */
export function unreachableDocs(texts: Map<string, string>, files: Set<string>, dirs: Set<string>, exempt: string[]): string[] {
  const seen = new Set(['README.md']);
  const queue = ['README.md'];
  while (queue.length > 0) {
    const f = queue.shift()!;
    for (const l of linkRefs(f, texts.get(f) ?? '')) {
      const md = files.has(l.resolved) ? l.resolved : dirs.has(l.resolved) && files.has(`${l.resolved}/README.md`) ? `${l.resolved}/README.md` : '';
      if (md.endsWith('.md') && !seen.has(md)) {
        seen.add(md);
        queue.push(md);
      }
    }
  }
  return [...files].filter((f) => f.startsWith('docs/') && f.endsWith('.md') && !seen.has(f) && !exempt.some((e) => f.startsWith(e))).sort();
}

/** Tracked code and data files whose `docs/…` paths are checked. */
const CODE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs|py|sh|json|yml|yaml)$/;

/**
 * A `docs/…` path named in code or data, ending in .md, .json, .jsonl, .jpg, .jpeg or .png. It must start the path:
 * the end of a URL (`…/blob/HEAD/docs/X.md`) or of a longer path (`src/docs/x.md`) is not a docs path of this repository.
 */
const CODE_DOC_RE = /(?<![\w./-])docs\/[\w./-]*?\.(?:md|jsonl|json|jpe?g|png)(?!\w)/g;

export interface CodeDocRef {
  file: string;
  line: number;
  path: string;
}

/** Every docs path a code or data file names. */
export function codeDocRefs(file: string, text: string): CodeDocRef[] {
  const out: CodeDocRef[] = [];
  text.split('\n').forEach((ln, i) => {
    for (const m of ln.matchAll(CODE_DOC_RE)) out.push({ file, line: i + 1, path: m[0] });
  });
  return out;
}

const D = 'docs'; // fixture paths below are built from this, so this file names no untracked docs path itself

/** Docs paths in code that are not references to this repository's documents, by file, with the reason. */
const CODE_REF_ALLOW: Record<string, Array<{ path: string; reason: string }>> = {
  'tests/parity-verdict.test.ts': [{ path: `${D}/x.md`, reason: 'a fixture value of a parity record, not a reference' }],
};

/** Code references to untracked docs paths, and allowlist entries that no longer match anything (so the list cannot rot). */
export function codeRefProblems(refs: CodeDocRef[], files: Set<string>, allow: Record<string, Array<{ path: string }>>): string[] {
  const bad: string[] = [];
  const used = new Set<string>();
  for (const r of refs) {
    if (files.has(r.path)) continue;
    if (allow[r.file]?.some((a) => a.path === r.path)) {
      used.add(`${r.file} ${r.path}`);
      continue;
    }
    bad.push(`${r.file}:${r.line}: ${r.path} (not a tracked file)`);
  }
  for (const [file, entries] of Object.entries(allow)) {
    for (const a of entries) if (!used.has(`${file} ${a.path}`)) bad.push(`${file}: ${a.path} (allowlist entry matches nothing)`);
  }
  return bad;
}

/**
 * Prefixes the reachability check skips: none. Stage III Part VI (global stage 4) wrote its documents under
 * docs/production/ before its index linked them; its documentation package (WP11) added that index and removed the
 * entry for the folder here, so every Part VI document must now be reachable.
 */
const REACHABILITY_EXEMPT: string[] = [];

/** Documents that say at which quality tiers Three.js draws ambient occlusion (GTAO). */
const AO_DOCS = ['README.md', 'docs/COLOR_MANAGEMENT.md', 'docs/KNOWN_LIMITATIONS.md', 'docs/RENDERER_COMPATIBILITY.md', 'docs/production/RENDERERS.md'];

/** The sentences and table cells of a text that give GTAO a quality tier but leave out a tier that has it. */
export function incompleteAoTiers(text: string): string[] {
  const tiers = QUALITY_ORDER.filter((q) => QUALITY[q].ao);
  const names = (s: string, q: string) => new RegExp(`\\b${q}\\b`).test(s);
  return text.split(/[|\n]|\. /).filter((s) => s.includes('GTAO') && QUALITY_ORDER.some((q) => names(s, q)) && !tiers.every((q) => names(s, q)));
}

describe('docs', () => {
  it('a document that says where ambient occlusion is on names every tier that has it', () => {
    for (const file of AO_DOCS) expect(incompleteAoTiers(fs.readFileSync(file, 'utf8')), file).toEqual([]);
    expect(incompleteAoTiers('| none (GTAO only at final quality) | GTAO at the high and final tiers |')).toEqual([' none (GTAO only at final quality) ']);
  });

  it('relative Markdown links resolve to tracked files or folders', () => {
    const files = tracked();
    const links = mdFiles().flatMap((f) => linkRefs(f, fs.readFileSync(f, 'utf8')));
    expect(links.length).toBeGreaterThan(1000);
    expect(linkProblems(links, new Set(files), trackedDirs(files))).toEqual([]);
  });

  it('repository paths named in docs exist (CHANGELOG move records: old path in history, new path now)', () => {
    const shallow = git('rev-parse', '--is-shallow-repository').trim() === 'true';
    // CI checks out full history (ci.yml, fetch-depth: 0); a shallow clone there would silently skip a check
    if (process.env.CI) expect(shallow, 'CI needs full git history for the move-record check').toBe(false);
    const refs = mdFiles().flatMap((f) => pathRefs(f, fs.readFileSync(f, 'utf8')));
    expect(refs.length).toBeGreaterThan(50);
    expect(refs.filter((r) => r.path.startsWith('docs/')).length).toBeGreaterThan(50);
    expect(problems(refs, tracked(), shallow)).toEqual([]);
  });

  it('docs paths named in code and data are tracked files', () => {
    const files = tracked();
    const refs = files.filter((f) => CODE_FILE.test(f)).flatMap((f) => codeDocRefs(f, fs.readFileSync(f, 'utf8')));
    expect(refs.length).toBeGreaterThan(300);
    expect(codeRefProblems(refs, new Set(files), CODE_REF_ALLOW)).toEqual([]);
  });

  it('every Markdown file under docs/ is reachable from README.md through links', () => {
    const files = tracked();
    const texts = new Map(mdFiles().map((f) => [f, fs.readFileSync(f, 'utf8')]));
    expect(unreachableDocs(texts, new Set(files), trackedDirs(files), REACHABILITY_EXEMPT)).toEqual([]);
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
      'New: `tests/not-yet-added.fixture`.', // exists only on disk (untracked) → caught, as CI would
      `Docs: \`${D}/ARCHITECTURE.md\`, \`${D}/physics/\` and \`${D}/NOWHERE.md\`.`, // docs paths: file, folder ok; missing → caught
    ].join('\n');
    // the untracked file is not named *.test.ts, so a concurrent or interrupted vitest run never collects it
    const untracked = path.join('tests', 'not-yet-added.fixture');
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
      'fixture.md:8: tests/not-yet-added.fixture (does not exist in git: untracked file)',
      `fixture.md:9: ${D}/NOWHERE.md (does not exist)`,
    ]);
  });

  it('the link check uses tracked files and folders, and still catches broken links', () => {
    const files = tracked();
    // docs/ARCHITECTURE.md exists on disk; leaving it out of the tracked set must make its link fail
    const set = new Set(files.filter((f) => f !== `${D}/ARCHITECTURE.md`));
    const doc = [
      '[ok](TESTING.md) [folder](physics/) [folder without slash](physics) [up](../README.md#quick-start)', // ok
      '[url](https://example.org/x.md) [mail](mailto:a@example.org) [anchor](#here)', // skipped
      '[gone](NOWHERE.md) [untracked](ARCHITECTURE.md)', // missing → caught; on disk but untracked → caught
      '[outside](../../outside.md) ![image](lookdev-cast.jpg) ![missing image](lookdev-gone.jpg)', // escape → caught; image ok; missing image → caught
    ].join('\n');
    expect(linkProblems(linkRefs(`${D}/fixture.md`, doc), set, trackedDirs(files))).toEqual([
      `${D}/fixture.md:3: NOWHERE.md`,
      `${D}/fixture.md:3: ARCHITECTURE.md`,
      `${D}/fixture.md:4: ../../outside.md`,
      `${D}/fixture.md:4: lookdev-gone.jpg`,
    ]);
  });

  it('the code reference check still catches untracked docs paths and stale allowlist entries', () => {
    const set = new Set(tracked());
    const code = [
      `// see ${D}/CAMERA.md and ${D}/benchmarks/history.jsonl`, // tracked → ok
      `// motion blur: ${D}/CAMERA_SYSTEM.md`, // never existed → caught
      `const url = 'https://github.com/o/r/blob/HEAD/${D}/VOICES.md'; // ${D}/engines/<id>.md`, // URL and placeholder → ignored
      `const p = 'src/${D}/inner.md', q = '${D}/fixture-only.json';`, // longer path → ignored; allowed fixture → ok
    ].join('\n');
    const refs = codeDocRefs('src/fixture.ts', code);
    expect(refs.map((r) => r.path)).toEqual([`${D}/CAMERA.md`, `${D}/benchmarks/history.jsonl`, `${D}/CAMERA_SYSTEM.md`, `${D}/fixture-only.json`]);
    const allow = { 'src/fixture.ts': [{ path: `${D}/fixture-only.json` }], 'src/other.ts': [{ path: `${D}/stale.md` }] };
    expect(codeRefProblems(refs, set, allow)).toEqual([`src/fixture.ts:2: ${D}/CAMERA_SYSTEM.md (not a tracked file)`, `src/other.ts: ${D}/stale.md (allowlist entry matches nothing)`]);
  });

  it('the reachability check still catches orphans and orphan clusters', () => {
    const texts = new Map([
      ['README.md', `[map](${D}/README.md)`],
      [`${D}/README.md`, '[folder](a/) [topic](T.md)'],
      [`${D}/a/README.md`, 'index'],
      [`${D}/T.md`, '[back](README.md)'],
      [`${D}/orphan.md`, '[cluster](cluster.md)'], // nothing links here
      [`${D}/cluster.md`, '[orphan](orphan.md)'], // linked, but only from an orphan
      [`${D}/drafts/ADR-x.md`, 'draft'], // under an exempt prefix when one is given
    ]);
    const files = new Set(texts.keys());
    expect(unreachableDocs(texts, files, trackedDirs(files), [`${D}/drafts/`])).toEqual([`${D}/cluster.md`, `${D}/orphan.md`]);
    expect(unreachableDocs(texts, files, trackedDirs(files), REACHABILITY_EXEMPT)).toEqual([`${D}/cluster.md`, `${D}/drafts/ADR-x.md`, `${D}/orphan.md`]);
  });
});
