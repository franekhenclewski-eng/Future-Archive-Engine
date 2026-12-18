import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Public-repository hygiene. The repository is public, so nothing tracked may be a credential, a local-only
 * settings file, heavy production output, or a machine-local scratch path. This runs in `npm run check`, so it
 * guards commits even while GitHub Actions is unavailable. Patterns are assembled from parts so that this file
 * never matches itself.
 */
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter((f) => f && existsSync(f));

const re = (...parts: string[]) => new RegExp(parts.join(''));

const FORBIDDEN_PATHS: RegExp[] = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$)[^/]+$/,
  /(^|\/)\.claude\/settings\.local\.json$/,
  /(^|\/)\.claude\/worktrees\//,
  /\.local\.[^/]+$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^(output|dist|node_modules|assets\/cache)\//,
  /\.(mp4|mov|mkv|webm|wav|flac|aiff?|exr|blend\d*|npz)$/i,
];

const SECRETS: RegExp[] = [
  re('\\bgh[pousr]_', '[A-Za-z0-9]{36}'),
  re('\\bgithub_pat_', '[A-Za-z0-9_]{60,}'),
  re('\\bnpm_', '[A-Za-z0-9]{36}\\b'),
  re('\\bsk-(ant-|proj-)?', '[A-Za-z0-9_-]{32,}'),
  re('\\b(AKIA|ASIA)', '[A-Z0-9]{16}\\b'),
  re('\\bAIza', '[0-9A-Za-z_-]{35}'),
  re('\\bxox[abprs]-', '[A-Za-z0-9-]{10,}'),
  re('\\bhf_', '[A-Za-z0-9]{34}\\b'),
  re('-----BEGIN [A-Z ]*', 'PRIVATE KEY-----'),
];
// an npm registry credential, in a file named .npmrc only (`needs_auth = True` elsewhere is not one)
const NPMRC = /(^|\/)\.?npmrc$/;
const NPM_AUTH = new RegExp(['^\\s*(//\\S+:)?_auth', '(Token)?\\s*='].join(''), 'm');

const LOCAL_TRACES: RegExp[] = [
  re('/tmp/', 'claude-\\d+/'), // agent scratch directories
  re('/Users/', '[A-Za-z]'), // macOS home directories
  re('/home/', '(?!user/|runner/)[a-z][a-z0-9_-]+/'), // Linux home directories (not the generic container or CI user)
  re('[A-Za-z]:(\\\\|\\\\\\\\)Users', '(\\\\|\\\\\\\\)'), // Windows home directories
  re('claude\\.ai/code/', 'session_[A-Za-z0-9]{8,}'), // private session links belong in commit trailers at most
];

// Any e-mail address in tracked text except documentation placeholders.
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[a-z]{2,}\b/g;
const EMAIL_OK = /@(example\.(com|org|net)|users\.noreply\.github\.com)$/;
// third-party licence and notice texts are kept verbatim, author addresses included
const LICENCE_TEXT = /(^|\/)(licen[cs]es?\/|(LICEN[CS]E|COPYING|NOTICE|OFL)[^/]*$)/i;

const BINARY = /\.(jpe?g|png|gif|webp|otf|ttf|woff2?|ico|pdf)$/i;
const MAX_BYTES = 1024 * 1024;

const text = (f: string) => (BINARY.test(f) ? '' : readFileSync(f, 'utf8'));

// Licences THIRD_PARTY_NOTICES.md may sum up as "permissive"; it names every other licence of a locked npm package.
const PERMISSIVE = new Set(['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Python-2.0', 'Unlicense']);

/** The npm packages row of THIRD_PARTY_NOTICES.md: a licence named elsewhere in the file says nothing about npm packages. */
const npmRow = (notices: string) => notices.split(/\r?\n/).find((l) => l.startsWith('| npm packages')) ?? '';

/** `text` names the licence id as a whole id: not as part of a longer one (GPL-3.0-or-later inside LGPL-3.0-or-later). */
const namesLicence = (text: string, id: string) => new RegExp(`(?<![A-Za-z0-9.+-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9+]|[.-][A-Za-z0-9])`).test(text);

/** Licence ids of the lock's packages (the terms of their SPDX expressions) that are not permissive and that `notices` does not name. */
function unnamedLicences(lock: { packages: Record<string, { license?: string }> }, notices: string): string[] {
  const ids = Object.entries(lock.packages)
    .filter(([path]) => path !== '')
    .flatMap(([, p]) => (p.license ?? 'UNKNOWN').split(/[()\s]+/))
    .filter((id) => id && !/^(AND|OR|WITH)$/.test(id));
  return [...new Set(ids)].filter((id) => !PERMISSIVE.has(id) && !namesLicence(notices, id)).sort();
}

// What an agent session or `npm ci` obeys beyond the reviewed set (docs/security/PUBLIC_REPOSITORY_SECURITY.md, C-07):
// files that give agents instructions, tools or commands, and files that make an install run a command or use
// another registry. The reviewed set is CLAUDE.md, one SKILL.md per skill in the root .claude/skills with a name and a
// description, an .npmrc with the settings and values below, and a private package.json with no script that an
// install runs, with no root binding.gyp.
const SKILL = /^\.claude\/skills\/[a-z0-9-]+\/SKILL\.md$/;
const AGENT_FILE = /(^|\/)\.claude\/|(^|\/)(CLAUDE(\.local)?\.md|AGENTS\.md|\.mcp\.json)$/;
const NPMRC_SETTINGS = new Map([['onnxruntime-node-install-cuda', 'skip']]);
// the scripts of the root package that `npm ci` runs (npm 10.9.9, each seen to run in a scratch project; the three
// `dependencies` events run when the install changes node_modules). A root binding.gyp makes `npm ci` run
// `node-gyp rebuild` as the install script when package.json has none.
const INSTALL_SCRIPTS = ['predependencies', 'dependencies', 'postdependencies', 'preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];

function agentAndInstallProblems(files: string[], read: (f: string) => string): string[] {
  const problems: string[] = [];
  for (const f of files) {
    if (AGENT_FILE.test(f) && f !== 'CLAUDE.md' && !SKILL.test(f)) problems.push(`${f}: agent configuration outside CLAUDE.md and .claude/skills/<name>/SKILL.md`);
    if (SKILL.test(f)) {
      const lines = read(f).split(/\r?\n/);
      // front matter: from a first line `---` to the next such line, or to the end of the file when it is never closed
      const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
      const front = lines[0].trim() === '---' ? lines.slice(1, close < 0 ? undefined : close) : [];
      // keys start at column 0: YAML reads a block of equally indented lines as keys too, which the next line would skip
      const first = front.find((l) => l.trim() && !l.trim().startsWith('#'));
      if (first && /^\s/.test(first)) problems.push(`${f}: front matter other than name and description: ${first}`);
      for (const l of front) if (/^[^\s#]/.test(l) && !/^(name|description):/.test(l)) problems.push(`${f}: front matter other than name and description: ${l}`);
    }
    if (NPMRC.test(f))
      for (const l of read(f).split(/\r?\n/)) {
        const setting = l.split('=')[0].trim();
        if (!setting || /^[#;]/.test(setting)) continue;
        if (!NPMRC_SETTINGS.has(setting)) problems.push(`${f}: setting ${setting}`);
        else if (l.slice(l.indexOf('=') + 1).trim() !== NPMRC_SETTINGS.get(setting)) problems.push(`${f}: setting ${setting} is not ${NPMRC_SETTINGS.get(setting)}`);
      }
  }
  const pkg = JSON.parse(read('package.json')) as { private?: unknown; scripts?: Record<string, unknown> };
  if (pkg.private !== true) problems.push('package.json: not private');
  for (const name of INSTALL_SCRIPTS) if (pkg.scripts && name in pkg.scripts) problems.push(`package.json: script ${name} runs on install`);
  if (files.includes('binding.gyp')) problems.push('binding.gyp: npm ci runs node-gyp rebuild for it');
  return problems;
}

describe('public repository hygiene', () => {
  it('tracks no secrets files, local settings, output dumps or heavy media', () => {
    expect(tracked.filter((f) => FORBIDDEN_PATHS.some((p) => p.test(f)))).toEqual([]);
  });

  it('keeps every tracked file under 1 MiB (heavy assets live outside git, see docs/ASSET_STRATEGY.md)', () => {
    expect(tracked.filter((f) => statSync(f).size > MAX_BYTES)).toEqual([]);
  });

  it('contains no credential-shaped strings', () => {
    const hits = tracked.flatMap((f) => [...SECRETS, ...(NPMRC.test(f) ? [NPM_AUTH] : [])].filter((p) => p.test(text(f))).map((p) => `${f}: ${p.source.slice(0, 12)}…`));
    expect(hits).toEqual([]);
  });

  it('contains no agent scratch paths, personal home paths or private session links', () => {
    const hits = tracked.flatMap((f) => LOCAL_TRACES.filter((p) => p.test(text(f))).map((p) => `${f}: ${p.source.slice(0, 12)}…`));
    expect(hits).toEqual([]);
  });

  it('contains no e-mail addresses other than documentation placeholders', () => {
    const hits = tracked
      .filter((f) => !LICENCE_TEXT.test(f))
      .flatMap((f) =>
        [...text(f).matchAll(EMAIL)]
          .map((m) => m[0])
          .filter((e) => !EMAIL_OK.test(e))
          .map(() => f),
      );
    expect([...new Set(hits)]).toEqual([]);
  });

  it('THIRD_PARTY_NOTICES.md names every licence of a locked npm package that is not a permissive one', () => {
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    expect(unnamedLicences(lock, npmRow(readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')))).toEqual([]);
    // the check still catches a notice that sums such a lock up as permissive only, and a package with no licence
    const sample = {
      packages: {
        '': {},
        'node_modules/a': { license: 'MPL-2.0' },
        'node_modules/b': { license: 'Apache-2.0 AND LGPL-3.0-or-later' },
        'node_modules/c': { license: '(MIT OR CC0-1.0)' },
        'node_modules/d': {},
      },
    };
    expect(unnamedLicences(sample, 'npm packages: permissive licences only')).toEqual(['LGPL-3.0-or-later', 'MPL-2.0', 'UNKNOWN']);
    expect(unnamedLicences(sample, 'permissive licences, plus MPL-2.0, LGPL-3.0-or-later and UNKNOWN')).toEqual([]);
    // a licence is named as a whole id, and in the npm row: not inside a longer id, not in another paragraph
    const gpl = { packages: { '': {}, 'node_modules/e': { license: 'GPL-3.0-or-later' }, 'node_modules/f': { license: 'GPL-2.0-or-later' } } };
    expect(unnamedLicences(gpl, 'plus LGPL-3.0-or-later.')).toEqual(['GPL-2.0-or-later', 'GPL-3.0-or-later']);
    expect(unnamedLicences(gpl, npmRow('Blender (GPL-3.0-or-later)\n| npm packages | GPL-2.0-or-later. | x |\n'))).toEqual(['GPL-3.0-or-later']);
  });

  it('tracks no agent configuration or install-time setting outside the reviewed set', () => {
    expect(agentAndInstallProblems(tracked, text)).toEqual([]);
    // the check sees what it checks: the skills and the .npmrc are there
    expect(tracked.filter((f) => SKILL.test(f)).length).toBeGreaterThan(0);
    expect(tracked).toContain('.npmrc');
  });

  it('the agent configuration and install-time check still catches each kind of change', () => {
    const clean: Record<string, string> = {
      'CLAUDE.md': '# rules',
      '.claude/skills/editor/SKILL.md': '---\nname: editor\ndescription: Edit the film.\n  Second line.\n---\n\nallowed-tools: prose, not front matter\n',
      '.npmrc': '# comment\nonnxruntime-node-install-cuda=skip\n',
      'package.json': '{"private":true,"scripts":{"test":"vitest run","postinstallation":"echo"}}',
      'docs/README.md': 'docs',
    };
    const problems = (changed: Record<string, string>) => {
      const tree = { ...clean, ...changed };
      return agentAndInstallProblems(Object.keys(tree), (f) => tree[f]);
    };
    expect(problems({})).toEqual([]);
    for (const added of [
      '.claude/settings.json',
      '.claude/hooks/start.sh',
      '.claude/agents/reviewer.md',
      '.claude/skills/editor/run.sh',
      '.mcp.json',
      'projects/CLAUDE.md',
      'CLAUDE.local.md',
      'src/AGENTS.md',
      'src/.claude/settings.json',
      'projects/.claude/skills/editor/SKILL.md',
    ])
      expect(problems({ [added]: '{}' }), added).toEqual([`${added}: agent configuration outside CLAUDE.md and .claude/skills/<name>/SKILL.md`]);
    for (const line of ['allowed-tools: Bash', 'hooks:', '"allowed-tools": Bash', '{ model: other }'])
      expect(problems({ '.claude/skills/editor/SKILL.md': `---\nname: editor\n${line}\ndescription: Edit.\n---\n` }), line).toEqual([
        `.claude/skills/editor/SKILL.md: front matter other than name and description: ${line}`,
      ]);
    expect(problems({ '.claude/skills/editor/SKILL.md': '---\nname: editor\nhooks:\n' })).toEqual(['.claude/skills/editor/SKILL.md: front matter other than name and description: hooks:']);
    expect(problems({ '.claude/skills/editor/SKILL.md': '---\n  name: editor\n  allowed-tools: Bash\n  description: Edit.\n---\n' })).toEqual([
      '.claude/skills/editor/SKILL.md: front matter other than name and description:   name: editor',
    ]);
    expect(problems({ '.npmrc': 'onnxruntime-node-install-cuda=v12\n' })).toEqual(['.npmrc: setting onnxruntime-node-install-cuda is not skip']);
    expect(problems({ 'binding.gyp': '{}' })).toEqual(['binding.gyp: npm ci runs node-gyp rebuild for it']);
    for (const line of [
      'registry=https://registry.example.com/',
      '@scope:registry = https://registry.example.com/',
      '//registry.example.com/:_authToken=x',
      'script-shell=/bin/sh',
      'ignore-scripts=false',
    ])
      expect(problems({ '.npmrc': `onnxruntime-node-install-cuda=skip\n${line}\n` }), line).toHaveLength(1);
    expect(problems({ 'tools/.npmrc': 'registry=https://registry.example.com/' })).toEqual(['tools/.npmrc: setting registry']);
    // the ten scripts npm 10.9.9 ran, named here rather than read from INSTALL_SCRIPTS, so a name the list misses fails
    for (const name of ['predependencies', 'dependencies', 'postdependencies', 'preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'])
      expect(problems({ 'package.json': JSON.stringify({ private: true, scripts: { [name]: 'node x.js' } }) }), name).toEqual([`package.json: script ${name} runs on install`]);
    expect(problems({ 'package.json': '{"scripts":{}}' })).toEqual(['package.json: not private']);
  });
});
