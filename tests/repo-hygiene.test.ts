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
});
