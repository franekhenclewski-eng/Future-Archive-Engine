/** Documentation integrity: relative links in every tracked Markdown file resolve (catches stale paths after moves). */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('docs', () => {
  it('relative Markdown links resolve', () => {
    const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const broken: string[] = [];
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
        if (/^(https?:|mailto:)/.test(m[1])) continue;
        if (!fs.existsSync(path.join(path.dirname(f), m[1]))) broken.push(`${f} → ${m[1]}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('source paths named in docs exist', () => {
    const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const missing: string[] = [];
    // CHANGELOG.md records moves, so it names old paths on purpose
    for (const f of files.filter((x) => x !== 'CHANGELOG.md')) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/`((?:src|tests|scripts|config)\/[\w./-]+\.(?:ts|mjs|mts|sh|json))`/g)) {
        if (!fs.existsSync(m[1])) missing.push(`${f}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
