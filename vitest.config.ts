import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { dropGitLocation, testTierFiles } from './scripts/lib/verify-steps.mjs';

// A run that a git hook starts must not hand the tests the location of this repository.
dropGitLocation(process.env);

// FAE_TEST_TIER=quick (`npm run test:quick`) leaves out the heavy files listed in tests/tiers.json, `heavy`
// (`npm run test:heavy`) runs only those; unset or `full` runs every file, as `npm test`, `npm run check` and
// `npm run verify` do. CI runs the two parts in two jobs. Any other value is an error.
const tiers = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./tests/tiers.json', import.meta.url)), 'utf8'));

const files = testTierFiles(process.env.FAE_TEST_TIER, tiers);

export default defineConfig({
  test: {
    include: files.include,
    exclude: [...configDefaults.exclude, ...files.exclude],
    // A guard against a hang, not a measure of speed: tests that take 14 to 32 s alone passed 60 s on a 4-vCPU machine
    // that also rendered (docs/TESTING.md). A test that needs longer sets its own limit.
    testTimeout: 120_000,
  },
});
