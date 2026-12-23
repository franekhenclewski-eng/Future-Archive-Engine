/**
 * The production QC check `foot-contact` (src/engines/qc/foot-contact-check.ts): what passes, what blocks and what a
 * pinned production says. That the QC stage calls it with the run's shot states is tested in
 * tests/qc-stage-characters.test.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { CONTACT_METRICS_VERSION, FOOT_CONTACT_LIMITS, type FootContactSummary } from '../src/engines/character/index.js';
import { determinismCheck } from '../src/engines/qc/checks.js';
import { footContactCheck, productionBlockers, type FootContactStates } from '../src/engines/qc/index.js';
import { pinned } from './helpers/pinned.js';

const load = (dir: string, id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(dir, id, 'project.json'), 'utf8')));
const free = load(paths.testbeds, 'testbed-temporal-reference');
const legacy = load(paths.projects, 'archive-001-the-last-signal');
const checkPinned = (...args: Parameters<typeof footContactCheck>) => pinned(legacy.id, () => footContactCheck(...args));
const withCharacters = (spec: ProductionSpec) => spec.shots.filter((s) => s.characters.length).map((s) => s.id);

/** A measurement exactly on every limit: the largest one that passes. */
const onLimit = (over: Partial<FootContactSummary> = {}): FootContactSummary => ({
  version: CONTACT_METRICS_VERSION,
  backend: 'threejs',
  locomotion: '2.0.0',
  pass: true,
  maxMm: { drift: 5, penetration: 2, lift: 3, ikError: 5, drag: 5 },
  discontinuities: 0,
  unexplainedLockLoss: 0,
  freshMismatchMm: 0,
  report: 'output/x/qc/foot-contact/S01.json',
  ...over,
});
const states = (spec: ProductionSpec, f: FootContactSummary): FootContactStates => Object.fromEntries(withCharacters(spec).map((id) => [id, { footContact: f, backend: f.backend }]));
const first = withCharacters(free)[0];
const withFirst = (f: FootContactSummary | undefined): FootContactStates => ({ ...states(free, onLimit()), [first]: { footContact: f } });

describe('foot-contact: a production on the locomotion plan', () => {
  it('passes when every shot with characters is measured and within the limits, on either backend', () => {
    for (const backend of ['threejs', 'cycles'] as const) {
      const r = footContactCheck(free, states(free, onLimit({ backend })));
      expect(r).toMatchObject({ id: 'foot-contact', status: 'pass' });
      expect(productionBlockers([r])).toEqual([]);
    }
  });

  it('a foot drawn with another geometry than its plan passes, and the detail names it', () => {
    const warnings = [{ code: 'foot-geometry-mismatch' as const, cast: 'lead', side: 'L' as const, frame: 3, t: 0.1, valueMm: 10, frames: 31 }];
    const r = footContactCheck(free, withFirst(onLimit({ warnings })));
    expect(r.status).toBe('pass');
    expect(r.detail).toContain(`; noted: ${first} lead.L foot-geometry-mismatch 10.0 mm in 31 frame(s)`);
    expect(footContactCheck(free, states(free, onLimit())).detail).not.toContain('noted');
  });

  it("the limits are the owner's: drift 5, penetration 2, lift 3, IK 5 mm, no pop, no unexplained loss", () => {
    expect(FOOT_CONTACT_LIMITS).toEqual({ driftMm: 5, penetrationMm: 2, liftMm: 3, ikErrorMm: 5, discontinuities: 0, unexplainedLockLoss: 0 });
  });

  const mm = onLimit().maxMm;
  const over: Array<[string, Partial<FootContactSummary>, RegExp]> = [
    ['drift', { maxMm: { ...mm, drift: 5.1 } }, /stance drift 5\.1 mm \(limit 5 mm\)/],
    ['penetration', { maxMm: { ...mm, penetration: 2.1 } }, /ground penetration 2\.1 mm \(limit 2 mm\)/],
    ['lift', { maxMm: { ...mm, lift: 3.1 } }, /stance lift 3\.1 mm \(limit 3 mm\)/],
    ['IK error', { maxMm: { ...mm, ikError: 5.1 } }, /IK contact error 5\.1 mm \(limit 5 mm\)/],
    // regression: a swinging foot that slid along the floor was measured by nothing
    ['a dragged swing', { maxMm: { ...mm, drag: 5.1 } }, /swing drag 5\.1 mm \(limit 5 mm\)/],
    ['a discontinuity', { discontinuities: 1 }, /discontinuities 1 \(limit 0\)/],
    ['an unexplained lock loss', { unexplainedLockLoss: 2 }, /unexplained lock losses 2 \(limit 0\)/],
    ['a fresh mismatch', { freshMismatchMm: 0.001 }, /fresh-frame mismatch 0\.0010 mm \(limit 0 mm\)/],
    ['a value that is not a number (null after JSON)', { maxMm: JSON.parse(JSON.stringify({ ...mm, drift: NaN })) }, /stance drift not a number/],
    ['a measurement that says it did not pass', { pass: false }, /the measurement did not pass \(output\/x\/qc\/foot-contact\/S01\.json\)/],
    [
      'a part that was not measured, by name',
      { pass: false, unmeasured: ['operator.R: no drawn vertices of the toe in frames 3–9 (7 frames)'] },
      /threejs: not measured: operator\.R: no drawn vertices of the toe in frames 3–9/,
    ],
    ['something the record could not measure', { unmeasured: ['lead: no sample of frames 0-3'] }, /not measured: lead: no sample of frames 0-3/],
    // regression: the value was printed with one decimal, as "5.0 mm (limit 5 mm)"
    ['a value just over its limit, told from the limit', { maxMm: { ...mm, drift: 5.04, penetration: 2.0004 } }, /drift 5\.04 mm \(limit 5 mm\), ground penetration 2\.0004 mm \(limit 2 mm\)/],
    // regression: a reused shot kept the record of older metrics, which passed what the current ones fail
    ['a record of other contact metrics', { version: '2.0.0' }, new RegExp(`measured with contact metrics 2\\.0\\.0, this engine judges by ${CONTACT_METRICS_VERSION.replaceAll('.', '\\.')}`)],
    ['a record of another backend than the one that drew the shot', { backend: 'cycles' }, /cycles: measured on cycles, drawn by threejs/],
    ['legacy motion in a production that is not pinned', { locomotion: '1.0.0' }, /drawn with locomotion 1\.0\.0, this production uses 2\.0\.0/],
  ];
  it.each(over)('fails and blocks on %s, whatever the record says of itself', (_name, part, message) => {
    const r = footContactCheck(free, withFirst(onLimit(part)));
    expect(r.status).toBe('fail');
    expect(r.detail).toMatch(message);
    expect(r.detail).toContain(`Render again: ${first} (--force=${first})`);
    expect(productionBlockers([r])).toHaveLength(1);
  });

  it('fails a shot with characters that was not measured: a gap is never a pass', () => {
    for (const s of [withFirst(undefined), {}, Object.fromEntries(Object.entries(states(free, onLimit())).filter(([id]) => id !== first))]) {
      const r = footContactCheck(free, s);
      expect(r.status).toBe('fail');
      expect(r.detail).toContain(`${first} no foot-contact measurement`);
      expect(productionBlockers([r])).toHaveLength(1);
    }
  });

  it('asks nothing of a shot without characters', () => {
    const empty = { ...free, shots: free.shots.map((s) => ({ ...s, characters: [] })) };
    expect(footContactCheck(empty, {})).toMatchObject({ status: 'pass', detail: 'no shot has a character' });
  });

  it('keeps the measurement of every shot as data', () => {
    const r = footContactCheck(free, withFirst(undefined));
    expect(r.data!.shots).toEqual(Object.fromEntries(withCharacters(free).map((id) => [id, id === first ? null : onLimit()])));
  });

  it('names the shots that the next run measures without rendering: a Three.js shot without a current record (H7)', () => {
    // regression: a shot whose measurement failed was cached without a record, and only a forced render could close the gap
    const [a, b] = withCharacters(free);
    const detail = (part: FootContactStates) => footContactCheck(free, { ...states(free, onLimit()), ...part }).detail;
    expect(detail({ [a]: {}, [b]: { footContact: onLimit({ version: '2.0.0' }) } })).toMatch(new RegExp(`The next run measures ${a}, ${b} again without rendering$`));
    // Cycles measures only what it draws, and a value over a limit needs new pictures
    expect(detail({ [a]: { backend: 'cycles' }, [b]: { footContact: onLimit({ pass: false }) } })).toMatch(new RegExp(`Render again: ${a}, ${b} \\(--force=${a},${b}\\)$`));
  });
});

describe('foot-contact: a production pinned to legacy locomotion', () => {
  const slides = onLimit({ locomotion: '1.0.0', pass: false, maxMm: { drift: 153.2, penetration: 14.3, lift: 32.4, ikError: 0, drag: 210.4 }, discontinuities: 4, unexplainedLockLoss: 61 });

  it('warns with the measured values and does not block', () => {
    const r = checkPinned(legacy, states(legacy, slides));
    expect(r).toMatchObject({ status: 'warn', blocksProduction: false });
    expect(r.detail).toMatch(/^pinned to legacy locomotion 1\.0\.0 \(its feet slide until it is unpinned\): /);
    expect(r.detail).toContain(
      `${withCharacters(legacy)[0]} stance drift 153.2 mm, ground penetration 14.3 mm, stance lift 32.4 mm, discontinuities 4, unexplained lock losses 61, fresh-frame mismatch 0.0 mm, swing drag 210.4 mm`,
    );
    expect(r.detail).not.toContain('IK');
    expect(productionBlockers([r])).toEqual([]);
    // what the record lacks is said, and does not block either
    const old = checkPinned(legacy, states(legacy, { ...slides, version: '2.1.0', unmeasured: ['a', 'b'] }));
    expect(old.detail).toContain(`(metrics 2.1.0, now ${CONTACT_METRICS_VERSION}; not measured: a and 1 more) stance drift`);
    expect(productionBlockers([old])).toEqual([]);
    // a record of metrics before 2.3.0 has no swing drag to give
    const { drag: _drag, ...before } = slides.maxMm;
    const older = checkPinned(legacy, states(legacy, { ...slides, version: '2.2.0', maxMm: before as typeof slides.maxMm }));
    expect(older.detail).not.toMatch(/swing drag|not a number/);
  });

  // regression: a pinned production drawn with the plan was a warning only
  it('fails and blocks when a shot was not drawn with legacy locomotion', () => {
    const [id] = withCharacters(legacy);
    const r = checkPinned(legacy, { ...states(legacy, slides), [id]: { footContact: onLimit() } });
    expect(r.status).toBe('fail');
    expect(r.detail).toContain(`${id} drawn with locomotion 2.0.0, this production is pinned to 1.0.0`);
    expect(r.detail).toContain(`(--force=${id})`);
    expect(productionBlockers([r])).toHaveLength(1);
  });

  it('says so when a shot was not measured, and still never passes', () => {
    const r = checkPinned(legacy, {});
    expect(r).toMatchObject({ status: 'warn', blocksProduction: false });
    expect(r.detail).toContain(`${withCharacters(legacy)[0]} not measured`);
    expect(checkPinned(legacy, states(legacy, { ...slides, pass: true, maxMm: { drift: 0, penetration: 0, lift: 0, ikError: 0, drag: 0 }, discontinuities: 0, unexplainedLockLoss: 0 })).status).toBe(
      'warn',
    );
  });
});

describe('frames-deterministic', () => {
  it('is said only when a frame rendered again drew differently, and names the shot, its frames and what the film has', () => {
    expect(determinismCheck({})).toBeNull();
    expect(determinismCheck({ S01: {}, S02: { frameSet: { rendered: 1, count: 90 } }, S03: { frameSet: { rendered: 1, count: 90, nondeterministic: [] } } })).toBeNull();
    const r = determinismCheck({
      S01: { frameSet: { rendered: 90, count: 90, nondeterministic: [5, 6] } },
      S02: { frameSet: { rendered: 2, count: 90, nondeterministic: [7] } },
      S03: { frameSet: { rendered: 90, count: 90 } },
    })!;
    expect(r).toMatchObject({ id: 'frames-deterministic', status: 'warn', blocksProduction: false, data: { shots: { S01: [5, 6], S02: [7] } } });
    expect(r.detail).toBe(
      'S01: frame(s) 5, 6 drew differently when rendered again (every frame of the shot was rendered again); S02: frame(s) 7 drew differently when rendered again (the other frames are of the earlier render)',
    );
    expect(productionBlockers([r])).toEqual([]);
  });
});
