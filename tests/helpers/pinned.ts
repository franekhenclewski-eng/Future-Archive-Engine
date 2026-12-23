/**
 * No production is pinned to legacy locomotion since ARCHIVE 001 to 003 walk on the plan. The legacy path stays tested until
 * it is removed: `pinned(ids, f)` runs `f` with those productions on the pin (src/core/locomotion-pin.ts), which every reader
 * asks when it is called.
 */
import { LEGACY_LOCOMOTION_PRODUCTIONS } from '../../src/core/locomotion-pin.js';

export function pinned<T>(ids: string | readonly string[], f: () => T): T {
  const pins = LEGACY_LOCOMOTION_PRODUCTIONS as string[];
  pins.push(...[ids].flat());
  try {
    const out = f();
    if (out instanceof Promise) throw new Error('pinned() is for synchronous code: the pin is off again when a promise settles');
    return out;
  } finally {
    pins.length = 0;
  }
}
