/**
 * The case table and the output of the foot-contact tool (src/cli/foot-contact.ts), without a browser: every case is a
 * shot the validator accepts and its feet are planned on the floor the set draws there; an unknown case name is an
 * error, and what could not be measured is printed and exported.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CASES, casesNamed, exported, main, refusals, specFor, table, type Row } from '../src/cli/foot-contact.js';
import { floorAt } from '../src/engines/render/index.js';
import { planShot, type ContactReport } from '../src/engines/character/index.js';

afterEach(() => vi.restoreAllMocks());

describe('foot-contact cases', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s: accepted, and planned on the drawn floor', (_name, c) => {
    const spec = specFor(c);
    expect(refusals(spec)).toEqual([]);
    const { template } = spec.shots[0].environment;
    const [x, y, z] = c.place?.at ?? [0, 0, 0.6];
    expect(floorAt(template, x, z).y).toBe(y);
    const plan = Object.values(planShot(spec, 0).plans)[0];
    // later arrivals and slow turns are warnings of the validator; a floor the set does not have is not
    expect(plan.issues.filter((i) => ['off-floor', 'stairs', 'uneven-floor'].includes(i.code))).toEqual([]);
    expect(plan.stances.length).toBeGreaterThan(0);
    for (const s of plan.stances) expect(s.footprint.origin[1]).toBe(y);
  });

  it('has raised floors at both heights of the control centre', () => {
    expect(new Set(CASES.map((c) => c.place?.at[1] ?? 0))).toEqual(new Set([0, 0.35, 0.7]));
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });

  it('refuses a case that stands on a floor the set does not have', () => {
    const lab = specFor({ name: 'floating', place: { env: 'lab-interior', preset: 'work', at: [0, 0.4, 0.6] }, actions: [] });
    expect(refusals(lab).join()).toMatch(/floats 0\.40 m above the floor/);
  });

  it('a --case that matches nothing ends with exit code 2 and the list of cases, before a browser opens', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await main(['--case', 'no such case'])).toBe(2);
    expect(String(said.mock.calls[0][0])).toMatch(/no case is named like "no such case"[\s\S]*stand \(idle\)/);
    expect(casesNamed('raised').map((c) => c.name).length).toBe(6);
  });

  it('prints and exports what was not measured', () => {
    const none = { max: 0, p50: 0, p99: 0, n: 0 };
    const report = {
      pass: false,
      unmeasured: ['operator.R: no drawn vertices of the toe in frames 0–89'],
      drift: none,
      penetration: none,
      lift: none,
      ikError: none,
      skate: none,
      tilt: none,
      discontinuities: [],
      lockLoss: { unexplained: [], explained: [] },
      freshMismatchMm: 0,
    } as unknown as ContactReport;
    const rows: Row[] = [{ case: 'stand (idle)', locomotion: '2.0.0', report, samples: 90, subFrames: 0 }];
    expect(table(rows).join('\n')).toMatch(/stand \(idle\).*FAIL\n {4}not measured: operator\.R: no drawn vertices of the toe/);
    expect(exported(rows).rows[0]).toMatchObject({ pass: false, unmeasured: report.unmeasured });
  });
});
