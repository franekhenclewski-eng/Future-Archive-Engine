// The render stage's workers (src/pipeline/stages/render.ts, runShotWorkers). Regression (R1): after a shot failed for
// good, the other workers went on taking shots and writing state.json while the stage had already failed, and the
// stage settled before the renders in flight did.
import { describe, expect, it } from 'vitest';
import { runShotWorkers } from '../src/pipeline/stages/render.js';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake shot render: each shot takes `ms`; S2 fails after `failAfter` ms. Records when each starts and ends. */
function fakeRender(o: { ms: number; failAfter?: number; fail?: string[] } = { ms: 30 }) {
  const events: string[] = [];
  const inFlight = new Set<string>();
  const renderOne = async (id: string) => {
    events.push(`start ${id}`);
    inFlight.add(id);
    try {
      if ((o.fail ?? ['S2']).includes(id)) {
        await tick(o.failAfter ?? 5);
        throw new Error(`shot ${id} failed after 3 attempts: boom`);
      }
      await tick(o.ms);
      events.push(`end ${id}`);
    } finally {
      inFlight.delete(id);
    }
  };
  return { events, inFlight, renderOne };
}

describe('render workers', () => {
  it('renders every shot once, longest first as given, on at most `workers` workers', async () => {
    const f = fakeRender({ ms: 10, fail: [] });
    let peak = 0;
    await runShotWorkers(['S1', 'S2', 'S3', 'S4', 'S5'], 2, async (id) => {
      await f.renderOne(id);
      peak = Math.max(peak, f.inFlight.size + 1);
    });
    expect(f.events.filter((e) => e.startsWith('start')).map((e) => e.slice(6))).toEqual(['S1', 'S2', 'S3', 'S4', 'S5']);
    expect(f.events.filter((e) => e.startsWith('end'))).toHaveLength(5);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('after a permanent failure no worker starts another shot, and it settles only after the renders in flight', async () => {
    const f = fakeRender({ ms: 60, failAfter: 5 });
    let settledWith: Error | undefined;
    const t0 = Date.now();
    await runShotWorkers(['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], 2, (id) => f.renderOne(id)).catch((e: Error) => {
      settledWith = e;
      // nothing still renders when the stage gives up
      expect([...f.inFlight]).toEqual([]);
    });
    expect(settledWith?.message).toBe('shot S2 failed after 3 attempts: boom'); // the shot's own error, unchanged
    // S1 was in flight when S2 failed: it finished; no shot after S2 was started
    expect(f.events).toEqual(['start S1', 'start S2', 'end S1']);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    // and nothing starts later either
    await tick(150);
    expect(f.events).toEqual(['start S1', 'start S2', 'end S1']);
  });

  it('names every failed shot when several renders in flight fail', async () => {
    const f = fakeRender({ ms: 20, failAfter: 10, fail: ['S1', 'S2'] });
    const err = await runShotWorkers(['S1', 'S2', 'S3'], 2, (id) => f.renderOne(id)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).errors.map((e: Error) => e.message)).toEqual(['shot S1 failed after 3 attempts: boom', 'shot S2 failed after 3 attempts: boom']);
    expect((err as Error).message).toMatch(/^2 shots failed: shot S1 .* \| shot S2 /);
    expect(f.events.some((e) => e.includes('S3'))).toBe(false);
  });

  it('closes every worker (its browser session) once it stops, also after a failure', async () => {
    const f = fakeRender({ ms: 20, failAfter: 5 });
    const closed: number[] = [];
    await expect(runShotWorkers(['S1', 'S2', 'S3'], 2, (id) => f.renderOne(id), { onWorkerEnd: (w) => void closed.push(w) })).rejects.toThrow(/S2/);
    expect(closed.sort()).toEqual([0, 1]);
  });

  it('starts no shot after an abort, and fails with the abort reason once the renders in flight settle', async () => {
    const f = fakeRender({ ms: 40, fail: [] });
    const ac = new AbortController();
    const run = runShotWorkers(['S1', 'S2', 'S3', 'S4'], 2, (id) => f.renderOne(id), { signal: ac.signal });
    await tick(10);
    ac.abort(new Error('cancelled by the user'));
    await expect(run).rejects.toThrow('cancelled by the user');
    expect(f.events).toEqual(['start S1', 'start S2', 'end S1', 'end S2']);
  });
});
