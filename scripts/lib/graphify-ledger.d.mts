/** Types of scripts/lib/graphify-ledger.mjs, for the TypeScript tests that import it. */

export declare const CLASSIFICATIONS: readonly string[];
export type State = 'DETECTED' | 'TRIAGED' | 'IN_PROGRESS' | 'FIXED' | 'VERIFIED' | 'REOPENED' | 'ACCEPTED_RISK' | 'FALSE_POSITIVE';
export declare const STATES: readonly State[];
export declare const EXPLICIT_STATES: readonly State[];
export declare const OPEN_STATES: readonly State[];
export type Severity = 'P0' | 'P1' | 'P2' | 'P3' | 'cleanup' | 'unknown';
export declare const SEVERITIES: readonly Severity[];
export declare const HIGH_RISK: readonly Severity[];
export declare const FINDING_HEADER: readonly string[];
export declare const ID_RE: RegExp;
export declare const SHA_RE: RegExp;
export declare const LATER_RE: RegExp;
export declare const STATE_RE: RegExp;
export declare const FORWARD_FROM_PR: number;
export type Requirements = { requireCoverage: boolean; requireRelation: boolean; reconcile: boolean };
export declare const LEDGER_REQUIREMENTS: Readonly<Requirements>;
export declare const REPOSITORY: string;
/** The commit at which rule A was frozen, and the rows it made VERIFIED there: rule A makes no other row VERIFIED. */
export declare const RULE_A_BASELINE_COMMIT: string;
export declare const RULE_A_BASELINE: readonly string[];

// Markdown tables
export type LedgerRow = { line: number; cells: string[] };
export type LedgerTable = { heading: string; headingLine: number; section: string; header: string[]; rows: LedgerRow[]; line: number };
export declare function cells(line: string): string[];
export declare function tables(text: string): LedgerTable[];

// reviews and their Coverage and Severity lines
export declare const COVERAGE_FIELDS: readonly string[];
export declare const REVIEW_STATUS: readonly string[];
export type Coverage = {
  line: number;
  raw: string;
  status: string | undefined;
  scope: string | undefined;
  changed: number | null;
  inspected: number | null;
  notInspected: number | null;
  nonSource: number | null;
  complete: string | undefined;
  findings: number | null;
  findingsDetail: string | undefined;
  rechecked: number | null;
  notRechecked: number | null;
  reRaised: string[];
  reRaisedRaw: string | undefined;
  source: string | undefined;
  /** "Graphify coverage flag complete|incomplete" in the source: Graphify's own flag, which a complete line must not contradict. */
  graphifyFlag?: 'complete' | 'incomplete';
  problems: string[];
};
export type SeverityLine = { line: number; map: Map<string, Severity>; problems: string[] };
export type LegacyCoverage = Partial<{ inspected: number; changed: number; notInspected: number; notRechecked: number; nonSource: number; complete: 'yes' | 'no'; scope: 'incremental' }>;
export type Review = {
  pr: number;
  n: number;
  sha: string;
  heading: string;
  line: number;
  intro: string[];
  introLines: number[];
  fullSha: string | null;
  reportedProse: number | null;
  coverage: Coverage | null;
  severity: SeverityLine | null;
  legacyCoverage: LegacyCoverage | null;
};
export declare function reviews(text: string): Review[];
export declare function expectedComplete(c: { status?: string; scope?: string; notInspected?: number | null; graphifyFlag?: string }): 'yes' | 'no' | 'unknown';
export declare function parseCoverageLine(review: { intro: string[]; introLines: number[] }): Coverage | null;
export declare function parseSeverityLine(review: { intro: string[]; introLines: number[] }): SeverityLine | null;
export declare function legacyCoverage(t: string): LegacyCoverage | null;

// rows and their history
export type Relations = { DUPLICATE: string[]; RECURRING: string[]; SIMILAR: string[]; legacy: string[] };
export type HistoryEntry = {
  kind: 'initial' | 'later' | 'state';
  text: string;
  rel: Relations;
  cls?: string | null;
  unrecorded?: boolean;
  prep?: string;
  commit?: string;
  reopened?: boolean;
  state?: string | null;
  ref?: string;
  malformed?: boolean;
};
export type Where = { file: string | null; files: string[]; line: number | null; symbols: string[] };
export type QuotedTests = { file: string; titles: string[]; at: number };
export type TestRef = { file: string; title: string };
export type VerificationKind = 'test' | 'test-missing' | 'test-file' | 'typecheck' | 'probe' | 'none';
export type Verification = { kind: VerificationKind; found: TestRef[]; missing: TestRef[] };
export type RelationKind = { kind: string; target: string; legacy?: boolean };
export type Row = {
  id: string;
  line: number;
  pr: number | null;
  review: string | null;
  reviewHeading: string;
  where: Where;
  whereRaw: string;
  finding: string;
  classification: string;
  evidence: string;
  thread: string;
  resolved: string;
  hist: HistoryEntry[];
  /** Every fix commit: those the cells name ("fixed in `sha`") and those of later notes. */
  fixes: string[];
  /** Only the fix commits the cells name, before any note. */
  textFixes: string[];
  /** Commits that a `Correction: not a fix of this finding: \`sha\`` note takes out of the fixes the cells name. */
  notFixes: string[];
  /** Every commit the cells name after "fixed in" or "fix", the corrected ones included. */
  namedFixes: string[];
  tests: QuotedTests[];
  cleanup: boolean;
  groupSize: number;
  probe: boolean;
  typecheck: boolean;
  corrections: number;
  proseSeverity: string | null;
};
/** A State note of a row, and whether it applied (rule 8): `from` is the state the row was in when it was read. */
export type StateNote = { index: number; state: string | null | undefined; applied: boolean; from: State };
export type RowState = { state: State; why: string[]; verification: Verification; ruleA: boolean; reopenedEver: boolean; stateNotes: StateNote[] };
/** Which rows rule A may make VERIFIED: `'any'` lifts the freeze (tests of the rule), else the given IDs; default the baseline. */
export type RuleAScope = 'any' | Iterable<string>;
export type ModelOptions = { ruleA?: RuleAScope };
/** A row of a model: its parsed cells with the derived state, claim and relations. */
export type ModelRow = Row & RowState & { defect: string; relationKinds: RelationKind[] };
export type Sources = (file: string) => string | null;
export declare function relations(note: string): Relations;
export declare function history(cell: string): HistoryEntry[];
export declare function where(cell: string): Where;
export declare function quotedTests(text: string): QuotedTests[];
export declare function rows(text: string): Row[];
export declare function openTable(text: string): { id: string; line: number; cells: string[] }[];
export type RecurringRow = { relation: string; relationWritten: boolean; line: number; claim: string; where: string; ids: string[]; classification: string };
export declare function recurringTable(text: string): RecurringRow[];
export declare function verification(row: Row, sources: Sources): Verification;
export declare function titlePattern(t: string, options?: { source?: boolean }): string;
export declare const MIN_TITLE_PREFIX: number;
/** The titles of the it/test/describe/bench/suite calls of a test file. */
export declare function testTitles(src: string): string[];
/** A quoted title names a test: an exact title, or a prefix of MIN_TITLE_PREFIX characters or more that only one test has. */
export declare function titleIn(src: string, t: string): boolean;
export declare function titleMatches(name: string, t: string): boolean;
export declare function rowState(row: Row, sources: Sources, opts?: ModelOptions): RowState;

// the model: claims and relations
export type Claim = { root: string; members: ModelRow[]; state: State; size: number };
export type Model = {
  rows: ModelRow[];
  byId: Map<string, ModelRow>;
  reviews: Review[];
  prSections: { pr: number; reviews: number }[];
  open: { id: string; line: number; cells: string[] }[];
  recurring: RecurringRow[];
  defects: Claim[];
  linkOnlyDefects: number;
  linkRoot: Map<string, string>;
};
export declare function model(text: string, sources: Sources, opts?: ModelOptions): Model;
/** The row records a recurrence: it was reopened, or a note links it to an earlier row as RECURRING. */
export declare function recordsRecurrence(r: Partial<RowState> & { hist?: HistoryEntry[] }): boolean;
export declare function ruleAGrowth(base: Model, head: Model): string[];
export declare function prSections(text: string): { pr: number; reviews: number }[];
export declare function orderKey(r: Pick<Row, 'pr' | 'reviewHeading' | 'line'>): number;
/** A claim's state from its rows; a FIXED row that records a recurrence keeps the claim FIXED over an older verification. */
export declare function defectState(members: readonly (Partial<RowState> & { state: State; hist?: HistoryEntry[] })[]): State;
export declare function relationKinds(r: Row, byId: Map<string, ModelRow>): RelationKind[];
export type RelationKindName = 'RECURRING' | 'UNRESOLVED_REPEAT' | 'STALE_OR_DUPLICATE_REPORT' | 'SIMILAR_DIFFERENT_CAUSE';
export declare const RELATION_KINDS: readonly RelationKindName[];

// problems
export type LifecycleContext = Partial<Requirements> & {
  sources?: Sources;
  tracked?: ReadonlySet<string>;
  isCommit?: (sha: string) => boolean;
  isAncestor?: (a: string, b: string) => boolean;
  head?: string;
  strictCounts?: boolean;
};
export declare function lifecycleProblems(m: Model, ctx?: LifecycleContext): string[];
export declare function formatProblems(text: string, files: ReadonlySet<string>): string[];
export declare function blockProblems(text: string, sources: Sources, opts?: ModelOptions): string[];
export declare function ledgerProblems(text: string, files: ReadonlySet<string>, ctx?: LifecycleContext): string[];

// recurrence candidates
export type CandidateQuery = { id?: string; pr?: number | null; line?: number; reviewHeading?: string; where: { file: string | null; files?: string[]; symbols?: string[] }; finding: string };
export type Candidate = { row: ModelRow; score: number; why: string };
export declare function candidates(m: Model, q: CandidateQuery): Candidate[];

// metrics
export declare function severityOf(m: Model, r: ModelRow): Severity;
export type Metrics = {
  reviews: number;
  reported: number;
  reportedReviews: number;
  rows: number;
  findingsInRows: number;
  defects: number;
  linkOnlyDefects: number;
  claimsReal: number;
  claimsFalse: number;
  claimsUnconfirmed: number;
  verifiedByNote: number;
  verifiedByReview: number;
  cleanupsDone: number;
  reviewStatus: Record<string, number>;
  prsWithoutReview: number[];
  repeats: number;
  openRepeats: number;
  groupRows: number;
  groupFindings: number;
  acceptedRisks: string[];
  reopenedIds: string[];
  rowsByState: Record<State, number>;
  defectsByState: Record<State, number>;
  openRows: number;
  openFindings: number;
  openDefects: number;
  newInLatestPr: { pr: number; defects: number; rows: number };
  reopened: { now: number; ever: number };
  verifiedDefects: number;
  verifiedRowsByTest: number;
  fixedNotVerified: string[];
  falsePositiveDefects: number;
  falsePositiveRows: number;
  duplicateRows: number;
  relationRows: Record<RelationKindName, number>;
  awaitingReproduction: { rows: number; findings: number };
  coverage: { withLine: number; complete: number; partial: number; unknown: number; inspected: number; ofReviewable: number; reviewsWithCounts: number };
  highRisk: { open: string[]; accepted: string[]; openUnknownSeverity: string[] };
  verificationKinds: Record<VerificationKind, number>;
  protectionLost: string[];
};
export declare function metrics(m: Model): Metrics;
export declare function effectiveClass(r: Row): string | null;
export declare const METRICS_BEGIN: string;
export declare const METRICS_END: string;
export declare function renderMetrics(x: Metrics): string;
export declare function committedBlock(text: string): string | null;
export declare function replaceBlock(text: string, block: string): string;

// one commit, the next ID
export declare function reviewOf(m: Model, sha: string): Review | null;
export declare function graphifyLedgerLine(text: string, sha: string): string;
export declare function nextId(m: Model, pr: number): string;

// coverage from Graphify's records
/** A check run as GET repos/{owner}/{repo}/commits/{sha}/check-runs gives it (the fields read). */
export type CheckRun = {
  id?: number;
  name?: string;
  head_sha?: string;
  status?: string;
  conclusion?: string | null;
  output?: { title?: string | null; summary?: string | null; text?: string | null };
};
/** Issues by P level, `unranked` bugs (no P level) and cleanups; `preexisting`: how many of the bugs were in the code before the change (counted among them, not added). */
export type Counts = Partial<Record<'P0' | 'P1' | 'P2' | 'P3' | 'unranked' | 'cleanup' | 'preexisting', number>>;
export type CheckRunCoverage = {
  id?: number;
  sha?: string;
  conclusion?: string | null;
  title?: string | null;
  pending?: true;
  status?: string;
  changed?: number;
  inspected?: number;
  notInspected?: number;
  findings?: number;
  counts?: Counts;
  rechecked?: number;
  notRechecked?: number;
};
export declare function checkRunCoverage(runs: readonly CheckRun[] | null | undefined): CheckRunCoverage | null;
export type SummaryCoverage = {
  reviewed: string;
  inspected?: number;
  changed?: number;
  notInspected?: number;
  nonSource?: number;
  scope?: string;
  incrementalWithoutCommit?: true;
  rechecked?: number;
  notRechecked?: number;
};
export declare function summaryReviewCoverage(body: string | null | undefined, sha: string): SummaryCoverage | null;
export declare function countsText(counts: Counts | null | undefined): string;
export type CoverageInput = {
  status?: string | null;
  scope?: string | null;
  changed?: number | null;
  inspected?: number | null;
  notInspected?: number | null;
  nonSource?: number | null;
  findings?: number | null;
  counts?: Counts | null;
  rechecked?: number | null;
  notRechecked?: number | null;
  reRaised?: readonly string[] | null;
  source?: string | null;
};
export declare function coverageLine(c: CoverageInput): string;

// verification by a test run
/** The fields of vitest's JSON report (`--reporter=json`) that are read. */
export type VitestReport = {
  testResults?: { status?: string; message?: string; assertionResults?: { title?: string; fullName?: string; status?: string; failureMessages?: string[] }[] }[];
};
export type VerifyOutcome = { conclusive: boolean; reason: string; failures?: string[]; names?: string[] };
/** A first failure line that shows the test never reached the code under test (a missing export, module or function). */
export declare const NOT_REACHED: RegExp;
export declare function verifyOutcome(before: VitestReport | null, after: VitestReport | null, title: string): VerifyOutcome;
export declare function verifiedNote(o: { head: string; file: string; title: string; failsAt: string }): string;
/** The (file, title, fails-at) runs that the State: VERIFIED notes of a row name. */
export declare function notedTests(row: Pick<Row, 'hist'>): { file: string; title: string; failsAt: string }[];
