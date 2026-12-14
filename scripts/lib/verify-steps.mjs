/**
 * Pure logic of the verification procedure (docs/TESTING.md), with no I/O so tests can import it.
 */

/** Test tiers: `full` (every file; npm test, npm run check, CI) and `quick` (leaves out the heavy files of tests/tiers.json). */
export const TEST_TIERS = Object.freeze(['full', 'quick']);

/**
 * The vitest `exclude` additions for a test tier (FAE_TEST_TIER): nothing for `full` (also when unset or empty), the
 * `heavy` files of tests/tiers.json for `quick`. Any other value throws, so a typo cannot quietly run a different set.
 * @param {string | undefined} tier
 * @param {{ heavy: Record<string, string> }} tiers
 * @returns {string[]}
 */
export function testTierExclude(tier, tiers) {
  const t = tier || 'full';
  if (!TEST_TIERS.includes(t)) throw new Error(`FAE_TEST_TIER must be one of ${TEST_TIERS.join(', ')} (or unset), not "${tier}"`);
  return t === 'quick' ? Object.keys(tiers.heavy) : [];
}

/**
 * What is wrong with tests/tiers.json: every `heavy` key must be a tracked `tests/*.test.ts` file with a reason, so a
 * rename cannot silently move a heavy file into the quick tier (its old name would no longer exclude anything).
 * @param {unknown} tiers
 * @param {string[]} tracked repository-relative paths of tracked files (git ls-files)
 * @returns {string[]}
 */
export function tierProblems(tiers, tracked) {
  const heavy = /** @type {{ heavy?: unknown }} */ (tiers)?.heavy;
  if (!heavy || typeof heavy !== 'object' || Array.isArray(heavy)) return ['tests/tiers.json needs a "heavy" object (file → reason)'];
  const files = new Set(tracked);
  const out = [];
  for (const [file, reason] of Object.entries(heavy)) {
    if (!/^tests\/[^/]+\.test\.ts$/.test(file)) out.push(`${file}: not a tests/*.test.ts path`);
    else if (!files.has(file)) out.push(`${file}: not a tracked file (renamed or deleted? update tests/tiers.json)`);
    if (typeof reason !== 'string' || reason.trim() === '') out.push(`${file}: needs a reason`);
  }
  return out;
}
