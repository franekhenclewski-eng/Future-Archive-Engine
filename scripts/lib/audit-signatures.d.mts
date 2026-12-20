/** Types of scripts/lib/audit-signatures.mjs, for the TypeScript tests that import it. */
export interface NpmPin {
  version: string;
  tarball: string;
  integrity: string;
}
export interface AuditCounts {
  audited: number;
  signatures: number;
  attestations: number;
}
export interface RunResult {
  code: number | null;
  out: string;
}
export interface AuditIo {
  run: (cmd: string, args: string[]) => Promise<RunResult>;
  npmVersion?: () => Promise<string | null> | string | null;
  download: (url: string) => Promise<Uint8Array>;
  extract: (tarball: Uint8Array, dir: string) => Promise<string> | string;
  readJson: (file: string) => any;
  tempDir: () => string;
  removeDir: (dir: string) => void;
  log: (line: string) => void;
}
export declare const PINNED_NPM: Readonly<NpmPin>;
export declare const PREFIX: string;
export declare const FORCE_ENV: string;
export declare const UPSTREAM_ISSUE: string;
export declare const UPSTREAM_FIX: string;
export declare const SIMULATED_FIRST_PASS: string;
export declare function npmErrorLines(output: string): string[];
export declare function fallbackDecision(exitCode: number | null | undefined, output: string): { retry: true; packages: string[] } | { retry: false; reason: string };
export declare function integrityOf(buffer: Uint8Array): string;
export declare function integrityMatches(buffer: Uint8Array, integrity: unknown): boolean;
export declare function pinProblems(pin: { version?: unknown; tarball?: unknown; integrity?: unknown } | null | undefined): string[];
export declare function pinnedNpmArgs(packageDir: string, cacheDir: string): string[];
export declare function auditCounts(output: string): AuditCounts | null;
export declare function secondPassVerdict(exitCode: number | null, output: string, version: string): { pass: boolean; reason: string; counts: AuditCounts | null };
export declare function forceFallback(env: Record<string, string | undefined>): boolean;
export declare function parseVerdict(output: string): { pass: boolean; reason: string } | null;
export declare function isOwnLine(line: string): boolean;
export declare function auditSignatures(io: AuditIo, options?: { env?: Record<string, string | undefined>; pin?: NpmPin; execPath?: string }): Promise<number>;
