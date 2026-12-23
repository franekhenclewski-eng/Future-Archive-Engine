/**
 * The case table and the output of the foot-contact tool (src/cli/foot-contact.ts), without a browser: every case is a
 * shot the validator accepts and its feet are planned on the floor the set draws there; an unknown case name is an
 * error, and what could not be measured is printed and exported.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CASES, casesNamed, exported, main, refusals, specFor, subjectsOf, table, type Row } from '../src/cli/foot-contact.js';
import { loadSpec } from '../src/pipeline/production.js';
import { shotSeed } from '../src/core/math.js';
import { cyclesBlockers } from '../src/engines/cycles/index.js';
import { floorAt } from '../src/engines/render/index.js';
import { planShot, type ContactReport } from '../src/engines/character/index.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('foot-contact cases', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s: accepted, and planned on the drawn floor', (_name, c) => {
    const spec = specFor(c);
    expect(refusals(spec)).toEqual([]);
    const { template } = spec.shots[0].environment;
    const [x, y, z] = c.place?.at ?? [0, 0, 0.6];
    const seed = shotSeed(spec.seed, 0);
    const open = floorAt(template, x, z, seed).slope !== undefined;
    expect(open ? 0 : floorAt(template, x, z).y).toBe(y);
    const plan = Object.values(planShot(spec, 0).plans)[0];
    // later arrivals and slow turns are warnings of the validator; a floor the set does not have is not
    expect(plan.issues.filter((i) => ['off-floor', 'stairs', 'uneven-floor', 'steep'].includes(i.code))).toEqual([]);
    expect(plan.stances.length).toBeGreaterThan(0);
    const { footprints, path } = {
      footprints: plan.stances.map((s) => s.footprint.origin),
      path: (c.actions.find((a) => a.clip === 'walk')?.path ?? []) as Array<[number, number, number]>,
    };
    // on the drawn ground of the dunes; else on the level it stands on, or, over steps, on every level between the first and the last
    for (const o of footprints) expect(Math.abs(o[1] - floorAt(template, o[0], o[2], seed).y!)).toBeLessThan(open ? 2.5e-3 : 1e-6);
    const last = path.at(-1)?.[1] ?? y;
    const heights = new Set(footprints.map((o) => Math.round(o[1] * 1000)));
    if (open) return;
    if (last === y) expect(heights).toEqual(new Set([Math.round(y * 1000)]));
    else expect(heights.size).toBe(1 + Number(/(\d) ×/.exec(c.name)?.[1] ?? 1));
  });

  it('has raised floors at both heights of the control centre, and steps of every kind in both directions', () => {
    expect(new Set(casesNamed('raised').map((c) => c.place!.at[1]))).toEqual(new Set([0.35, 0.7]));
    for (const mm of [120, 175, 200]) for (const way of ['up', 'down']) expect(CASES.filter((c) => new RegExp(`^steps? ${way}, .*${mm} mm`).test(c.name))).toHaveLength(1);
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });

  it('refuses a case that stands on a floor the set does not have', () => {
    const lab = specFor({ name: 'floating', place: { env: 'lab-interior', preset: 'work', at: [0, 0.4, 0.6] }, actions: [] });
    expect(refusals(lab).join()).toMatch(/floats 0\.40 m above the floor/);
  });

  // regression: a film of one shot has errors of the whole film, with which validateSpec leaves the locomotion rules out: every
  // walk was "accepted", also these, and four cases over steps ended before their last step was measured
  it('refuses a case with a walk that nobody walks, or that arrives after the shot', () => {
    const level = (duration: number, walk: Record<string, unknown>) => specFor({ name: 'x', duration, actions: [{ clip: 'walk', start: 0.3, path: [[0, 0, 0.6], [0, 0, 3.8]], ...walk }] }); // prettier-ignore
    expect(refusals(level(4.5, { speed: 5 }))).toEqual([expect.stringMatching(/walks at 5\.\d\d m\/s .*outside the walking band/)]);
    const steps = CASES.find((c) => c.name.startsWith('steps up, 2 × 175'))!;
    expect(refusals(specFor({ ...steps, duration: 4.5 }))).toEqual([expect.stringMatching(/walk arrives at 4\.\d\ds, after the shot ends \(4\.50s\)/)]);
  });

  it('a --case that matches nothing ends with exit code 2 and the list of cases, before a browser opens', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await main(['--case', 'no such case'])).toBe(2);
    expect(String(said.mock.calls[0][0])).toMatch(/no case is named like "no such case"[\s\S]*stand \(idle\)/);
    expect(casesNamed('raised').map((c) => c.name).length).toBe(6);
  });

  it('--backend cycles lists what Cycles does not draw, with the reason, and starts no Blender for it', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('FAE_BLENDER', '/no/blender');
    expect(await main(['--backend', 'cycles', '--case', 'startle'])).toBe(0);
    expect(said.mock.calls.join('\n')).toContain('startle (backward): not drawn by Cycles: operator: actions not implemented in the Blender acting library: startle');
    // a kneel, a crouch and a recoil are drawn there
    const undrawn = CASES.filter((c) => cyclesBlockers(specFor(c), specFor(c).shots[0]).length).map((c) => c.name);
    expect(undrawn).toEqual(['operate panel', 'examine held tablet', 'startle (backward)']);
    await expect(main(['--backend', 'cycles', '--case', 'stand (idle)'])).rejects.toThrow(/no Blender for the production role.*\/no\/blender/);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await main(['--backend', 'eevee'])).toBe(2);
  });

  it('--project takes the shots with characters of a production on disk', () => {
    const spec = loadSpec('testbed-seated-posture');
    expect(subjectsOf(spec).map((s) => [s.name, s.shotIndex])).toEqual([0, 1, 2].map((i) => [`testbed-seated-posture S0${i + 1}`, i]));
    expect(subjectsOf(spec, ['S03']).map((s) => s.shotIndex)).toEqual([2]);
    expect(() => subjectsOf(spec, ['S01', 'S09'])).toThrow(/has no shot S09/);
    for (const s of subjectsOf(spec)) expect(refusals(spec, spec.shots[s.shotIndex].id)).toEqual([]);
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
      drag: none,
      skate: none,
      tilt: none,
      discontinuities: [],
      lockLoss: { unexplained: [], explained: [] },
      freshMismatchMm: 0,
      flights: { planned: 0, faults: [] },
    } as unknown as ContactReport;
    const rows: Row[] = [{ case: 'stand (idle)', backend: 'threejs', locomotion: '2.0.0', report, samples: 90, subFrames: 0 }];
    expect(table(rows).join('\n')).toMatch(/stand \(idle\).*FAIL\n {4}not measured: operator\.R: no drawn vertices of the toe/);
    expect(exported(rows).rows[0]).toMatchObject({ pass: false, unmeasured: report.unmeasured });
    // and each flight of a run that is not one
    const fault = { cast: 'operator', t0: 1.25, t1: 1.34, kind: 'grounded', value: 0.4 };
    const run = [{ ...rows[0], case: 'run', report: { ...report, unmeasured: [], flights: { planned: 9, faults: [fault] } } as unknown as ContactReport }];
    expect(table(run).join('\n')).toMatch(/run.*FAIL\n {4}flight 1\.25–1\.34 s: grounded 0\.40/);
    expect(exported(run).rows[0]).toMatchObject({ flights: { planned: 9, faults: [fault] } });
  });
});
