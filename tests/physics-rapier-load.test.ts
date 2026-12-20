/**
 * Rapier loader: a failed load must not be cached for the rest of the process (review finding, PR #1), and a restore
 * refuses a snapshot of another solver or world before it loads the module. The WASM package is mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseWorld } from '../src/engines/physics/contracts.js';

afterEach(() => {
  vi.doUnmock('@dimforge/rapier3d-deterministic-compat');
  vi.resetModules();
});

describe('loadRapier', () => {
  it('retries after a rejected load instead of returning the cached rejection', async () => {
    let calls = 0;
    const init = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient wasm init failure');
    });
    vi.resetModules();
    vi.doMock('@dimforge/rapier3d-deterministic-compat', () => ({ default: { init, marker: 'mock-rapier' } }));
    const { loadRapier } = await import('../src/engines/physics/adapters/rapier.js');

    await expect(loadRapier()).rejects.toThrow('transient wasm init failure');
    const R = await loadRapier();
    expect((R as unknown as { marker: string }).marker).toBe('mock-rapier');
    expect(init).toHaveBeenCalledTimes(2);
    // a successful load is still cached: no third init
    await loadRapier();
    expect(init).toHaveBeenCalledTimes(2);
  });

  it('refuses a snapshot of another solver or another world before it loads the module', async () => {
    const init = vi.fn(async () => {});
    const load = vi.fn(() => ({ default: { init } }));
    vi.resetModules();
    vi.doMock('@dimforge/rapier3d-deterministic-compat', load);
    const { rapierAdapter } = await import('../src/engines/physics/adapters/rapier.js');
    const spec = parseWorld({
      id: 'one',
      time: { durationS: 1 },
      bodies: [{ id: 'ground', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 1 }, material: 'concrete' }] }],
    });
    // FAE's header and no solver bytes: the refusal comes first
    const header = (meta: unknown) => {
      const m = new TextEncoder().encode(JSON.stringify(meta));
      const out = new Uint8Array(4 + m.length);
      new DataView(out.buffer).setUint32(0, m.length, true);
      out.set(m, 4);
      return out;
    };
    const world = { id: 'one', bodies: 1, joints: 0, cloths: 0, softBodies: 0, hash: 'another spec' };
    await expect(rapierAdapter.restore(spec, header({ solver: 'jolt', stepIndex: 0, spec: world }))).rejects.toThrow('not a rapier snapshot (a jolt snapshot of one)');
    await expect(rapierAdapter.restore(spec, header({ solver: 'rapier', stepIndex: 0, spec: world }))).rejects.toThrow(
      /rapier snapshot of one \(1 bodies, .*spec another spec\) does not belong to one/,
    );
    expect(load).not.toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
  });
});
