/**
 * Locomotion 2.0.0 in the runtime controller (design §2.2, §7.1 node-harness column): every scenario is drawn by
 * `addCharacter` in the node harness (procedural rig, plan mode), sampled from the drawn rig (render/runtime/feet.ts,
 * the same code FAE.feet runs in the browser) and measured by contact-metrics.ts against the owner's limits:
 * stance drift ≤ 5 mm, penetration ≤ 2 mm, stance lift ≤ 3 mm, IK contact error ≤ 5 mm, no discontinuity, no
 * unexplained lock loss; and sequential evaluation equals a freshly built rig.
 *
 * Regressions (fail on the controller of 551eb13, contact model 1 or 3): straight-walk stance drift (RC-01/02, 94–180
 * mm), the first stance from standing (RC-03), stop and start-stop (RC-07/08/10/11), the slow walk's leg miss (RC-09),
 * leg discontinuities (RC-12), idle boot penetration (RC-13/14), the start turn (RC-17), the facing turn of 12° (RC-19),
 * recoil and startle drift (RC-20), and the planted foot of a short turn step under model 3 (M3).
 */
import { describe, expect, it } from 'vitest';
import { FOOT_CONTACT_LIMITS, type ContactReport, type Distribution } from '../src/engines/character/contact-metrics.js';
import { SCENARIOS } from './helpers/locomotion-scenarios.js';
import { runRuntime, type RuntimeRun } from './helpers/runtime-foot-samples.js';

const fmt = (d: Distribution) =>
  `max ${d.max.toFixed(3)} p50 ${d.p50.toFixed(3)} p95 ${d.p95.toFixed(3)} p99 ${d.p99.toFixed(3)} n ${d.n}${d.worst ? ` worst ${d.worst.side}@${d.worst.frame} ${d.worst.point}` : ''}`;

function print(name: string, r: ContactReport) {
  console.log(
    `${name}: drift ${fmt(r.drift)} | penetration ${fmt(r.penetration)} | lift ${fmt(r.lift)} | ik ${fmt(r.ikError)} | discontinuities ${r.discontinuities.length} | unexplained lock loss ${r.lockLoss.unexplained.length} | fresh ${r.freshMismatchMm} mm`,
  );
}

/** The six owner metrics, with the measurement not vacuous (stance and IK samples were measured). */
function expectOwnerLimits(run: RuntimeRun) {
  const r = run.report;
  expect(r.drift.n).toBeGreaterThan(0);
  expect(r.ikError.n).toBeGreaterThan(0);
  expect(r.drift.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
  expect(r.penetration.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
  expect(r.lift.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
  expect(r.ikError.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.ikErrorMm);
  expect(r.discontinuities).toEqual([]);
  expect(r.lockLoss.unexplained).toEqual([]);
  expect(r.freshMismatchMm).toBe(0);
  expect(r.pass).toBe(true);
}

describe('locomotion 2.0.0 runtime: the six owner metrics on the drawn rig', () => {
  for (const sc of SCENARIOS)
    it(`${sc.name} (row ${sc.row})`, { timeout: 120_000 }, () => {
      const run = runRuntime(sc.chars, { envId: sc.envId ?? 'lab-interior', fps: 30, until: sc.until, targets: sc.targets });
      print(sc.name, run.report);
      expectOwnerLimits(run);
    });

  for (const fps of [24, 25, 60])
    it(`straight-1.0 at ${fps} fps (row 12)`, { timeout: 120_000 }, () => {
      const sc = SCENARIOS.find((s) => s.name === 'straight-1.0')!;
      const run = runRuntime(sc.chars, { fps, until: sc.until });
      print(`straight-1.0@${fps}`, run.report);
      expectOwnerLimits(run);
    });
});

describe('locomotion 2.0.0 runtime: targeted regressions', () => {
  it('RC-09: the slow walk (0.3 m/s) reaches every ankle target (no leg miss)', { timeout: 60_000 }, () => {
    const sc = SCENARIOS.find((s) => s.name === 'straight-0.3')!;
    const run = runRuntime(sc.chars, { fps: 30, until: sc.until });
    const miss = Math.max(...run.samples.flatMap((s) => [s.feet.L.miss ?? Infinity, s.feet.R.miss ?? Infinity]));
    expect(miss * 1000).toBeLessThan(1e-3);
  });

  it('RC-19 / face target: 12° turns on planted feet (no step), 90° steps, a look never turns the root', { timeout: 60_000 }, () => {
    const sc = SCENARIOS.find((s) => s.name === 'face-target-12-90')!;
    const run = runRuntime(sc.chars, { fps: 30, until: sc.until });
    const within = (t0: number, t1: number) => run.samples.filter((s) => s.t >= t0 && s.t <= t1);
    const spread = (h: number[]) => Math.max(...h) - Math.min(...h);
    const steps = (t0: number, t1: number) => within(t0, t1).filter((s) => s.feet.L.plan.phase === 'swing' || s.feet.R.plan.phase === 'swing').length;
    // the 12° stare: the body turns toward it with both feet planted (the old controller slid them, 38.9 mm); the
    // turn is complete by 1.1 s (the plan steps later, from 1.6 s, to unwind it before the 90° turn)
    expect(spread(within(0, 1.5).map((s) => s.heading))).toBeGreaterThan(11 * (Math.PI / 180));
    expect(steps(0, 1.5)).toBe(0);
    // the 90° turn steps and turns the root
    expect(steps(2.6, 5.0)).toBeGreaterThan(0);
    expect(Math.abs(within(4.8, 5.0)[0].heading - within(0, 0)[0].heading)).toBeGreaterThan(80 * (Math.PI / 180));
    // the look (negative control) never turns the root
    expect(spread(within(5.0, 6.9).map((s) => s.heading))).toBe(0);
  });

  it('M3: a planted foot never steps for one frame after a short turn, even with the old `animation.contact: 3`', { timeout: 60_000 }, () => {
    const chars = [
      { character: 'operator-hale', placement: { cast: 'c', at: [0, 0, 0.5], rotationY: 0, actions: [{ clip: 'turn' as const, start: 0.3, target: [1.2, 1.5, 2.6] as [number, number, number] }] } },
    ];
    const run = runRuntime(chars as never, { fps: 30, until: 4, contact: 3 });
    // per-frame horizontal step of every active contact point during its stance window
    let worst = 0;
    const bySide = { L: run.samples.map((s) => s.feet.L), R: run.samples.map((s) => s.feet.R) };
    for (const side of ['L', 'R'] as const)
      for (let i = 1; i < bySide[side].length; i++) {
        const a = bySide[side][i - 1];
        const b = bySide[side][i];
        for (const p of b.plan.contact.filter((c) => a.plan.contact.includes(c))) worst = Math.max(worst, Math.hypot(b[p][0] - a[p][0], b[p][2] - a[p][2]) * 1000);
      }
    expect(worst).toBeLessThanOrEqual(0.01);
    expectOwnerLimits(run);
  });
});
