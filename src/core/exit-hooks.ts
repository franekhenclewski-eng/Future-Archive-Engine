/**
 * Synchronous exit hooks. `process.exit` (from a signal handler) skips every pending asynchronous step, so work that
 * must reach the disk before the process ends (a frame manifest's last records, a run's interrupted status) registers
 * a synchronous hook here, and the code that ends the process runs the hooks first.
 *
 * In core so that any area may register (lib/media's frame writer, the pipeline's signal handler) without importing
 * the other.
 */
import fs from 'node:fs';

/** `why`: why the process ends (`interrupted by SIGTERM`, …), when the code that ends it says so */
type Hook = (why?: string) => void;

const KEY = Symbol.for('future-archive-engine/exit-hooks');
/** shared by every copy of this module in the realm (tsx and vitest may load a module twice) */
const hooks: Set<Hook> = ((globalThis as unknown as Record<symbol, Set<Hook> | undefined>)[KEY] ??= new Set<Hook>());

/** Register `fn` to run (synchronously) at runSyncExitHooks; returns the function that unregisters it. */
export function registerSyncExitHook(fn: Hook): () => void {
  const hook: Hook = (why) => fn(why);
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

/**
 * Run every registered hook once, in the order they were registered, and unregister them; each is given `why` (why the
 * process ends). A hook that throws is reported on stderr and never stops the others (the process is about to end;
 * every hook must get its turn). Returns how many hooks ran.
 */
export function runSyncExitHooks(why?: string): number {
  const all = [...hooks];
  hooks.clear();
  for (const h of all) {
    try {
      h(why);
    } catch (e) {
      try {
        fs.writeSync(2, `exit hook failed: ${(e as Error).message}\n`);
      } catch {
        // nowhere left to say it
      }
    }
  }
  return all.length;
}
