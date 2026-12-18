/** Types of scripts/lib/verify-run.mjs, for the TypeScript tests that import it. */
export interface RunResult {
  /** null when a signal ended the command or it never started */
  code: number | null;
  signal: string | null;
  /** the binary was not found */
  missing: boolean;
  /** the command ran past its limit and its process group was ended */
  timedOut: boolean;
  stdout: string;
  /** stdout followed by stderr */
  out: string;
  ms: number;
}
export declare function run(cmd: string, args: string[], options?: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number; graceMs?: number }): Promise<RunResult>;
export declare function endRunning(signal?: NodeJS.Signals): void;
export declare function scratchDir(parent: string, prefix: string, staleMs?: number): string;
export declare function removeScratch(dir?: string): void;
export declare function cleanUpOnExit(): void;
export declare function copyListedFiles(root: string, dest: string, files: string[], deleted?: string[]): { copied: string[]; unreadable: string[] };
export declare function missingFiles(dir: string, files: string[]): string[];
export declare function fingerprints(root: string, paths: string[], maxBytes?: number): Record<string, string>;
