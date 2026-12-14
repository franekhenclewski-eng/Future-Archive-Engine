/** Types of scripts/lib/verify-steps.mjs, for vitest.config.ts and the TypeScript tests that import it. */
export declare const TEST_TIERS: readonly ['full', 'quick'];
export declare function testTierExclude(tier: string | undefined, tiers: { heavy: Record<string, string> }): string[];
export declare function tierProblems(tiers: unknown, tracked: string[]): string[];
