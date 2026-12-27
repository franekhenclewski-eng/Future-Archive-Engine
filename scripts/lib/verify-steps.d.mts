/** Types of scripts/lib/verify-steps.mjs, for vitest.config.ts and the TypeScript tests that import it. */
export type Status = 'pass' | 'fail' | 'skipped' | 'blocked' | 'not-run';
export type Tier = 'preflight' | 'quick' | 'full';
export type Scope = 'local' | 'ci' | 'graphify' | 'info';
export interface StepDef {
  readonly id: string;
  readonly scope: Scope;
  readonly readOnly: boolean;
  readonly title: string;
  readonly tiers: Readonly<Partial<Record<Tier, boolean>>>;
}
export interface TierStep {
  id: string;
  title: string;
  scope: Scope;
  readOnly: boolean;
  required: boolean;
}
export interface StepResult {
  id: string;
  scope: string;
  required: boolean;
  status: Status;
  reason?: string;
}
export interface TestRef {
  file: string;
  name: string;
}
export interface SkippedTest extends TestRef {
  hint: string;
}
export interface CiJob {
  name: string;
  status?: string;
  conclusion?: string | null;
  steps?: { conclusion?: string | null }[];
}
export interface CiRun {
  id: number;
  path?: string;
  name?: string;
  event: string;
  status: string;
  created_at: string;
  head_branch?: string | null;
  jobs: CiJob[];
}
export interface VitestReport {
  success?: boolean;
  testResults?: { name: string; status: string; message?: string; assertionResults?: { ancestorTitles?: string[]; title: string; status: string; failureMessages?: string[] }[] }[];
}
export interface VitestAudit {
  files: number;
  total: number;
  passed: number;
  failed: { file: string; name: string; timeout: boolean; message: string }[];
  skipped: SkippedTest[];
  fileErrors: { file: string; message: string }[];
  timeoutOnly: boolean;
}
/** What scripts/lib/vitest-errors-reporter.mjs writes: the errors of a run that vitest's JSON report leaves out. */
export interface VitestRunErrors {
  reason: string | null;
  suites: { file: string; suite: string; error: string }[];
  unhandled: { file: string | null; type: string; error: string }[];
}
/** A describe block (vitest's TestSuite) or test module as vitestRunErrors reads it from vitest's reporter API. */
export interface VitestTaskLike {
  readonly type: string;
  readonly name?: string;
  readonly parent?: VitestTaskLike;
}
export interface GitState {
  branch: string | null;
  porcelain: string[];
  upstream: string | null;
  upstreamGone: boolean;
  aheadBehindUpstream: [number, number] | null;
  aheadBehindMain: [number, number] | null;
  shallow: boolean;
  fetchError: string | null;
}
export interface Gate {
  id: string;
  tests: string[];
  sources: RegExp;
  enable: string;
}

export declare const TEST_TIERS: readonly ['full', 'quick'];
export declare function testTierFiles(tier: string | undefined, tiers: { heavy: Record<string, string> }): { include: string[]; exclude: string[] };
/** Takes the variables with which git names a repository (GIT_DIR and its companions) out of `env`. */
export declare function dropGitLocation(env: Record<string, string | undefined>): void;
export declare function tierProblems(tiers: unknown, tracked: string[]): string[];

export declare const STATUSES: readonly Status[];
export declare const TIERS: readonly Tier[];
export declare const STEPS: readonly StepDef[];
export declare function stepsForTier(tier: string): TierStep[];
export declare const DOCS_FAST_CHECK: readonly string[];
export declare const RENDER_NOT_RUN: string;
export declare const GRAPHIFY_NOT_CHECKED: string;
export declare const GRAPHIFY_LEDGER: string;
export declare function graphifyLedgerClause(ledgerText: string | null, sha: string): string;
export declare const USAGE: string;
export declare function parseArgs(argv: string[], env?: Record<string, string | undefined>): { tier: Tier; workers: number | undefined; fetch: boolean; withRender: boolean; help: boolean };

export declare const EXIT: Readonly<{ pass: 0; fail: 1; incomplete: 2 }>;
export declare function localVerdict(results: StepResult[], skippedTests?: TestRef[] | null): { verdict: 'pass' | 'fail' | 'incomplete'; exitCode: number; line: string };
export declare function withoutReport(
  local: { verdict: 'pass' | 'fail' | 'incomplete'; exitCode: number; line: string },
  error: string | null,
): { verdict: 'pass' | 'fail' | 'incomplete'; exitCode: number; line: string };
export declare const REQUIRED_CI_JOBS: readonly string[];
export declare function classifyJob(job: Omit<CiJob, 'name'>): string;
export declare function ciCandidates<R extends Pick<CiRun, 'id' | 'path' | 'name' | 'event' | 'created_at' | 'head_branch'>>(runs: R[], branch?: string | null): R[][];
export declare function ciNoResult(run: Pick<CiRun, 'status' | 'jobs'>): boolean;
export declare function ciVerdict(
  runs: CiRun[],
  branch?: string | null,
): {
  verdict: 'success' | 'failure' | 'blocked' | 'in progress' | 'incomplete' | 'none';
  line: string;
  runs: { id: number; event: string; jobs: Record<string, string> }[];
};

export declare const SKIP_HINTS: Readonly<Record<string, string>>;
export declare const GATES: readonly Gate[];
export declare function relativeTo(root: string, file: string): string;
export declare const VITEST_ERRORS_REPORTER: string;
export declare const VITEST_ERRORS_ENV: string;
export declare function vitestRunArgs(root: string, outFile: string, extra?: string[]): { args: string[]; env: Record<string, string>; errorsFile: string };
export declare function vitestRunErrors(
  testModules: ReadonlyArray<{ readonly moduleId: string; readonly children: { allSuites(): Iterable<VitestTaskLike & { errors(): ReadonlyArray<unknown> }> } }>,
  unhandledErrors?: ReadonlyArray<unknown>,
  reason?: string | null,
): VitestRunErrors;
export declare function vitestAudit(report: VitestReport, root: string, runErrors?: VitestRunErrors | null): VitestAudit;
export declare function testStepStatus(
  exitCode: number | null,
  audit: VitestAudit | null,
  rerun?: { exitCode: number | null; audit: VitestAudit | null; unfinished?: string | null } | null,
): { status: 'pass' | 'fail' | 'blocked'; reason: string };
export declare function gatedSkips(skipped: TestRef[], changedFiles: string[]): { gate: string; enable: string; touched: string[]; tests: TestRef[] }[];
export declare function skipAudit(skipped: TestRef[], changedFiles: string[] | null, tier: string): { status: 'pass' | 'blocked'; reason: string };

export declare function nodeSatisfies(version: string, range: string): boolean | null;
export declare function githubRepo(url: string | null | undefined): string | null;
export declare function nulFields(text: string): string[];
export declare const GIT_STATUS_ARGS: readonly string[];
export declare function gitDiffNamesArgs(from: string, to?: string): string[];
export declare function porcelainRecords(text: string): { xy: string; path: string; from: string | null }[];
export declare function porcelainEntries(text: string): string[];
export declare function porcelainPaths(text: string): string[];
export declare function changeSet(diffNames: string, status: string): string[];
export declare const GIT_UNTRACKED_FILES_ARGS: readonly string[];
export declare const GIT_STAGED_ARGS: readonly string[];
/** What the end guard compares: the status entries, HEAD, the staged changes and a fingerprint per changed or untracked file. */
export interface TreeState {
  porcelain: string[];
  head?: string | null;
  index?: string | null;
  content?: Record<string, string>;
  /** what git could not tell ("git status", "git ls-files", …): not compared */
  unread?: string[];
}
export declare function endGuard(
  start: string[] | TreeState,
  end: string[] | TreeState,
): { status: 'pass' | 'fail'; reason: string; added: string[]; removed: string[]; changed: string[]; headMoved: boolean };
export declare function parseWorktrees(text: string): { path: string; head: string; branch: string | null; locked: boolean; detached: boolean }[];
export declare const READ_BY_STEPS: RegExp;
export declare function assessGit(s: GitState): { status: 'pass' | 'blocked'; reason: string; warnings: string[] };
export declare function npmAuditStatus(exitCode: number | null, output: string): { status: 'pass' | 'fail' | 'skipped' | 'blocked'; reason: string };
export declare function signatureAuditStatus(exitCode: number | null, output: string): { status: 'pass' | 'fail' | 'skipped' | 'blocked'; reason: string };
export declare const GIT_TREE_FILES_ARGS: readonly string[];
export declare const GIT_DELETED_FILES_ARGS: readonly string[];
export declare function secretScanStatus(scan: { history: number | null; tree: number | null; unreadable: string[]; detail: string; unfinished?: string[] }): {
  status: 'pass' | 'fail' | 'blocked';
  reason: string;
};
export declare function unfinished(r: { code: number | null; missing?: boolean; timedOut?: boolean; signal?: string | null }, what: string, timeoutMin: number): string | null;
export declare function redact(text: string, pairs: [string, string][]): string;
export declare function markdownSummary(r: {
  tier: string;
  head: { short: string; branch: string | null };
  startedAt: string;
  durationMs: number;
  machine: { cpus: number; load1Start: number; load1End: number };
  tools: Record<string, string>;
  steps: { id: string; title: string; required: boolean; status: Status; reason: string; durationMs: number }[];
  tests: { skipped: SkippedTest[] } | null;
  verdicts: { local: { line: string }; ci: { line: string }; graphify: { line: string } };
  warnings: string[];
  reportPath: string;
}): string;
