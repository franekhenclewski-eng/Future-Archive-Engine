/** Types of scripts/lib/deps-checks.mjs, for the TypeScript tests that import it. */
export type SpdxNode = { licence: string } | { op: 'AND' | 'OR'; args: SpdxNode[] };
export declare const ALLOWED: ReadonlySet<string>;
export declare const INSTALL_SCRIPTS: ReadonlySet<string>;
export type BundleRecord = { integrity: string; bundleDependencies: readonly string[]; entries: readonly string[] };
export declare const BUNDLES: ReadonlyMap<string, BundleRecord>;
export declare const NPM_REGISTRY: string;
export declare function parseSpdx(expr: unknown): SpdxNode | null;
export declare function licenceAllowed(expr: unknown, allowed?: ReadonlySet<string>): boolean;
export declare function lockEntryName(key: string, entry: { name?: unknown } | undefined): string;
export declare function registryTarball(name: string, version: string): string;
export declare function lockfileProblems(lock: unknown, installScripts?: ReadonlySet<string>, bundles?: ReadonlyMap<string, BundleRecord>): string[];
export declare function registrySpec(spec: unknown): boolean;
export declare function projectProblems(pkg: unknown, files: readonly string[]): string[];
