import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { compareToReference, libraryIssues, loadLibrary, loadTestbed, REFERENCE_CATEGORIES, shotConfigHash, type ReferenceLibrary } from '../src/pipeline/reference-library.js';

describe('master reference library', () => {
  const lib = loadLibrary();

  it('is consistent with the testbeds and covers every category of the brief', () => {
    expect(libraryIssues(lib)).toEqual([]);
    for (const c of REFERENCE_CATEGORIES)
      expect(
        lib.entries.some((e) => e.covers.includes(c)),
        c,
      ).toBe(true);
  });

  it('a changed reference scene is reported until it is published as a new version', () => {
    const spec = loadTestbed('testbed-cinematic-reference');
    const moved = structuredClone(spec);
    moved.shots[0].camera.lens += 5;
    expect(shotConfigHash(moved, 'S01')).not.toBe(shotConfigHash(spec, 'S01'));
    // narration and descriptions do not change how a scene looks
    const described = structuredClone(spec);
    described.shots[0].description += ' (edited)';
    expect(shotConfigHash(described, 'S01')).toBe(shotConfigHash(spec, 'S01'));
    // the set has the seed of its scene's first shot: a shot that joins or leaves the scene before it changes what stands in it
    const alone = structuredClone(spec);
    alone.shots[1].environment.params = { ...alone.shots[1].environment.params, place: 9 }; // S02, the first of the control centre
    expect(shotConfigHash(alone, 'S07')).not.toBe(shotConfigHash(spec, 'S07'));
    const issues = libraryIssues(lib, (id) => (id === 'testbed-cinematic-reference' ? moved : loadTestbed(id)));
    expect(issues.some((i) => i.startsWith('lab:') && i.includes('changed'))).toBe(true);
  });

  it('flags uncovered categories, unstated limitations and a history that does not end at the version', () => {
    // a version past the entry's last history line (independent of how often the entry was re-recorded)
    const broken: ReferenceLibrary = { version: '1.0.0', entries: [{ ...lib.entries[0], limitations: [], version: '99.0.0' }] };
    const issues = libraryIssues(broken);
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/limitations/), expect.stringMatching(/history entry must be version 99.0.0/), 'category night is not covered']));
  });

  it('regression check: within the limits matches, beyond them is a change', () => {
    const ref = { threejs: { frame: { luminance: 0.1, lab: [40, 1, -3] as [number, number, number] } } };
    expect(compareToReference(ref, { threejs: { frame: { luminance: 0.102, lab: [40.5, 1, -3] } } }).every((d) => d.ok)).toBe(true);
    const dev = compareToReference(ref, { threejs: { frame: { luminance: 0.11, lab: [43, 1, -3] } } });
    expect(dev.filter((d) => !d.ok).map((d) => d.metric)).toEqual(['luminance', 'deltaE']);
  });

  it('a region or a renderer the run did not measure is never a match', () => {
    const at = { luminance: 0.1, lab: [40, 1, -3] as [number, number, number] };
    const ref = { threejs: { frame: at, reflective: at }, cycles: { frame: at } };
    const missing = (now: Parameters<typeof compareToReference>[1]) =>
      compareToReference(ref, now)
        .filter((d) => !d.ok)
        .map((d) => [d.renderer, d.region, d.metric, d.now]);
    expect(missing(ref)).toEqual([]);
    expect(missing({ threejs: { frame: at }, cycles: { frame: at } })).toEqual([
      ['threejs', 'reflective', 'luminance', null],
      ['threejs', 'reflective', 'deltaE', null],
    ]);
    expect(missing({ threejs: ref.threejs }).map((d) => d[0])).toEqual(['cycles', 'cycles']);
    expect(missing(undefined)).toHaveLength(6);
    // a region the reference does not have is new information, not a deviation
    expect(missing({ ...ref, cycles: { frame: at, set: at } })).toEqual([]);
    expect(compareToReference(undefined, ref)).toEqual([]);
  });

  it('check prints what was not measured and exits 1; a run without a scene of the library is refused', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-reference-check-'));
    try {
      const e = lib.entries.find((x) => x.kind === 'lookref' && x.reference)!;
      const m = structuredClone(e.reference!.metrics!);
      const check = (project: string, metrics: unknown) => {
        const dir = path.join(tmp, project, 'lookref', 'r');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ shots: { [e.shot]: { metrics } } }));
        return spawnSync(path.join(paths.root, 'node_modules', '.bin', 'tsx'), [path.join(paths.root, 'src', 'cli', 'reference-library.ts'), 'check', dir], {
          encoding: 'utf8',
          timeout: 60_000,
          env: { ...process.env, NODE_NO_WARNINGS: '1' },
        });
      };
      const whole = check(e.testbed, { 'threejs-look': m.threejs, 'cycles-look': m.cycles });
      expect([whole.status, whole.stdout], whole.stderr).toEqual([0, `${e.id.padEnd(22)} matches\n`]);
      delete m.cycles!.reflective;
      const partial = check(e.testbed, { 'threejs-look': m.threejs, 'cycles-look': m.cycles });
      expect(partial.status).toBe(1);
      expect(partial.stdout).toMatch(new RegExp(`^${e.id} +not measured\n   cycles reflective luminance: \\S+ → not measured \\(limit \\S+\\)\n   cycles reflective deltaE: 0 → not measured`));
      const other = check('testbed-other', {});
      expect(other.status).toBe(1);
      expect(other.stderr).toMatch(/no reference scene of testbed-other is in/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});
