import { describe, expect, it } from 'vitest';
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
});
