// Package metadata that must agree: the package.json version and the newest numbered CHANGELOG.md section (the rule
// in the CHANGELOG header), package.json and the package-lock.json root (version and engines.node), and the Node
// range against what the toolchain declares (docs/TECH_STACK.md; scripts/setup.sh checks it at setup).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '..');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

/** The lowest version a ">=MAJOR[.MINOR[.PATCH]]" range allows, or null for any other form. */
export function minimumOf(range: string): [number, number, number] | null {
  const m = /^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range);
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/**
 * The version of the newest numbered CHANGELOG section: the first `## X.Y.Z` heading. A title and an "(unreleased)"
 * suffix after the number are ignored ("(unreleased)" means not tagged); `## Unreleased` above it is not numbered.
 */
export function changelogVersion(markdown: string): string | null {
  return /^## (\d+\.\d+\.\d+)\b/m.exec(markdown)?.[1] ?? null;
}

const atLeast = (v: [number, number, number], min: [number, number, number]) => (v[0] - min[0] || v[1] - min[1] || v[2] - min[2]) >= 0;

describe('package metadata', () => {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');

  it('package.json carries the version of the newest numbered CHANGELOG section', () => {
    const changelog = changelogVersion(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'));
    expect(changelog, 'CHANGELOG.md has no "## X.Y.Z" heading').not.toBeNull();
    expect(pkg.version, 'bump package.json with `npm version <X.Y.Z> --no-git-tag-version` (CHANGELOG.md header)').toBe(changelog);
  });

  it('the CHANGELOG version reader skips Unreleased and ignores titles and "(unreleased)" (negative controls)', () => {
    // a release title as CHANGELOG.md writes it; Stage III is internal work of global stage 4
    expect(changelogVersion('# Changelog\n\n## Unreleased\n\n### A part\n\n## 0.16.0 — Stage III Part V: detail (unreleased)\n\n## 0.15.0 — x\n')).toBe('0.16.0');
    expect(changelogVersion('## 1.2.3\n')).toBe('1.2.3');
    expect(changelogVersion('## Unreleased\n### 0.17.0 is a subsection, not a release\n')).toBeNull();
    expect(changelogVersion('##0.1.0\n## v0.2.0\n')).toBeNull();
    expect(changelogVersion('text ## 0.3.0 inline\n')).toBeNull();
  });

  it('package-lock.json carries the package.json version and engines at its root', () => {
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
    expect(lock.packages[''].engines).toEqual(pkg.engines);
  });

  it('engines.node is a ">=" range no lower than what vitest and vite need (22.12)', () => {
    const min = minimumOf(pkg.engines.node);
    expect(min, `engines.node must be ">=MAJOR[.MINOR[.PATCH]]" (scripts/setup.sh parses it): ${pkg.engines.node}`).not.toBeNull();
    expect(atLeast(min!, [22, 12, 0])).toBe(true);
    // vite 8 declares "^20.19.0 || >=22.12.0" and vitest 5 "^22.12.0 || ^24.0.0 || >=26.0.0": both accept 22.12
    for (const dep of ['vite', 'vitest']) expect(readJson(`node_modules/${dep}/package.json`).engines.node, dep).toMatch(/22\.12\.0/);
  });

  it('the range parser rejects what the setup guard cannot read (negative controls)', () => {
    expect(minimumOf('>=22.12')).toEqual([22, 12, 0]);
    expect(minimumOf('>=20')).toEqual([20, 0, 0]);
    expect(minimumOf('^22')).toBeNull();
    expect(minimumOf('>=22.12.x')).toBeNull();
    expect(atLeast([22, 11, 9], minimumOf('>=22.12')!)).toBe(false);
    expect(atLeast(minimumOf('>=20')!, [22, 12, 0])).toBe(false); // the old range would fail the floor check
  });
});
