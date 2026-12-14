/**
 * Snapshot of the published look components: `id@version` → content hash (componentHash). tests/look.test.ts fails
 * when a published component changes, so a production that pinned it can never change silently. Regenerate only for
 * a NEW version (append it): `npx tsx src/core/look/snapshot.ts > src/core/look/snapshots.json`.
 */
import { allComponents, componentHash, refOf } from './index.js';

export function snapshot(): Record<string, string> {
  return Object.fromEntries(
    allComponents()
      .map((c) => [`${c.kind}:${refOf(c)}`, componentHash(c)] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

if (process.argv[1]?.endsWith('snapshot.ts')) process.stdout.write(JSON.stringify(snapshot(), null, 2) + '\n');
