import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { dropGitLocation, testTierExclude } from './scripts/lib/verify-steps.mjs';

// A run that a git hook starts must not hand the tests the location of this repository.
dropGitLocation(process.env);

// FAE_TEST_TIER=quick (`npm run test:quick`) leaves out the heavy files listed in tests/tiers.json; unset or `full`
// runs every file, as `npm test`, `npm run check`, `npm run verify` and CI do. Any other value is an error.
const tiers = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./tests/tiers.json', import.meta.url)), 'utf8'));

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...testTierExclude(process.env.FAE_TEST_TIER, tiers)],
    // A guard against a hang, not a measure of speed: tests that take 14 to 32 s alone passed 60 s on a 4-vCPU machine
    // that also rendered (docs/TESTING.md). A test that needs longer sets its own limit.
    testTimeout: 120_000,
  },
});
