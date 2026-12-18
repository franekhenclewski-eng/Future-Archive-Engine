/** Types of scripts/lib/blender-validation.mjs, for the TypeScript test that imports it (tests/blender-validation.test.ts). */
import type { VitestAudit } from './verify-steps.mjs';

export type Status = 'pass' | 'fail' | 'not-run';
export type BlenderUse = 'runs' | 'reads' | 'none';
export interface Item {
  id: string;
  step: string;
  title: string;
  blender: BlenderUse;
  after: string[];
  files: string[];
}
export interface GatedFile {
  readonly file: string;
  readonly gated: number;
  readonly blender: BlenderUse;
  readonly needs: string;
  readonly after: readonly string[];
}
export interface Stack {
  readonly name: string;
  readonly step: 'V4' | 'V5';
  readonly correctives: string;
  readonly options: Record<string, Record<string, unknown>> | null;
}
export interface C10Measures {
  [pose: string]: { foldedFaces: number; newIntersections: number; edgeStretch: { min: number; max: number } };
}
export interface C10Check {
  id: string;
  limit: string;
  reference?: number;
  before: number;
  after: number;
  passBefore: boolean;
  passAfter: boolean;
}
export interface C10Row {
  id: string;
  stack: string;
  blender: string;
  generator: string;
  commit: string;
  run: string;
  fingerprint: string;
  correctives: { id: string; version: string }[];
  options?: unknown;
  passBefore: number;
  passAfter: number;
  checks: C10Check[];
}
export interface Verdict {
  status: Status;
  reason: string;
}

export declare const SCHEMA: string;
export declare const STATUSES: readonly Status[];
export declare const STEPS: Readonly<Record<string, string>>;
export declare const BODY_SPECS: readonly string[];
export declare function bodyId(spec: string): string;
export declare const DRESSED_RUNS: readonly { readonly run: string; readonly body: string }[];
export declare function runId(file: string): string;
export declare const DETAIL_RUN: string;
export declare const STACKS: readonly Stack[];
export declare const C10_E2E: readonly string[];
export declare const C10_DOCUMENTED: Readonly<Record<string, { passAfter: number; failingAfter: string[] }>>;
export declare const POC_TESTS: string;
export declare const POC_COUNT: number;
export declare const GATED_FILES: readonly GatedFile[];
export declare function gatedId(file: string): string;
export declare function plan(): Item[];
export declare function select(items: Item[], only: string[] | null): Set<string>;
export declare function blockedBy(item: Item, results: Map<string, { status: string }>): string | null;
export declare function gatedFileStatus(
  gated: GatedFile,
  audit: VitestAudit,
  tests: { file: string; name: string; status: string }[],
  run: { exitCode: number | null; files: string[] },
): Verdict & { counts: { tests: number; passed: number; failed: number; skipped: number } };
export declare function pocResult(
  text: string,
  exitCode: number | null,
  expected?: number,
): Verdict & { tests: { name: string; status: 'pass' | 'fail'; detail: string }[]; result: { passed: number; total: number } | null };
export declare function c10Row(
  m: {
    id: string;
    stack: string;
    run: string;
    fingerprint: string;
    correctives: { id: string; version: string }[];
    options?: unknown;
    blender: string;
    commit: string;
    generator: string;
    measure: { reference: C10Measures; generated: C10Measures; corrected: C10Measures };
  },
  c10Checks: (d: never) => { id: string; target?: number; measured: number; limit: string; pass: boolean }[],
): C10Row;
export declare function c10Verdict(row: C10Row): Verdict;
export declare function c10Result(row: C10Row, remeasure: { generated: boolean; reference: boolean } | null): Verdict & { write: boolean };
export declare function rigExportResult(text: string): Verdict;
export declare function characterLine(kind: 'generate' | 'dress', id: string, text: string): { first: string; second: string; blender: string; cached: boolean; ran: boolean } | null;
export declare function mirrorCounts(text: string): { stack: string; passBefore: number; passAfter: number; total: number } | null;
export declare function mergeC10Rows<T extends { id: string; stack?: string }>(existing: T[], rows: T[]): T[];
export declare function detailStatuses(row: { checks: { id: string; status: string }[] }): { failing: string[]; partial: string[] };
export declare function remeasureLine(text: string): { generated: boolean; reference: boolean } | null;
export declare function exitCodeOf(results: Iterable<{ status: string }>): 0 | 1 | 2;
export declare function countsOf(results: Iterable<{ status: string }>): Record<Status, number>;
export declare function blenderExecuted(item: { blender: string }, result: { status: string; ran?: boolean }): boolean;
export declare function table(report: {
  items: { id: string; status: string; blenderExecuted?: boolean; seconds?: number; reason?: string }[];
  counts: Record<Status, number>;
  exitCode: number;
}): string;
export declare function workingTreeEntries(git: (...args: string[]) => string): string[];
export declare function runName(date: Date, commit: string): string;
export declare const USAGE: string;
export declare function parseArgs(argv: string[]): { only: string[] | null; reuse: boolean; writeC10: boolean; threads: number; help: boolean };
