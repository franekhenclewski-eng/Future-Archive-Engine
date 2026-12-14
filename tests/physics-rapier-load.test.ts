/**
 * Rapier loader: a failed load must not be cached for the rest of the process (review finding, PR #1).
 * The WASM package is mocked so the first init() rejects and the second resolves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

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
});
