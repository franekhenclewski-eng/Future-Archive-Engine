/**
 * The production lifecycle (docs/production/adr/ADR-035-production-lifecycle.md): the run state machine and its
 * completion evidence, the queue job transitions, the production phase derived from the records, the commands each
 * phase allows, the options a run is resumed with, and cancellation requests.
 *
 *  - A run's status changes only through transitionRun, which checks RUN_TRANSITIONS and appends every applied change
 *    to HistoryEntry.transitions. Terminal statuses are terminal: a resume is a new run with `resumeOf`.
 *  - A run may end succeeded or awaiting-approval only with the evidence REQUIRED_EVIDENCE names (evidence.ts);
 *    otherwise it ends failed, with the missing evidence as the reason.
 *  - The production phase is a view (never stored): productionPhase derives it from production.json, the run lock and
 *    the catalogue. Run commands are guarded by the phase; commands on one version (approve film, deliver) by the
 *    version's own status.
 *  - A cancellation is a request file, output/<id>/runs/<runId>/cancel.request, which the run polls (runner.ts) and its
 *    signal handler reads (run-signals.ts). Only a `fae produce`/`render` process on this host is sent SIGTERM; a queue
 *    runner is not (it runs other jobs in the same process), unless forced after the request has been ignored for 30 s.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { outDir } from '../core/paths.js';
import { tempPath } from '../core/atomic-write.js';
import { validateSpec } from '../engines/story/index.js';
import type { QualityName } from '../engines/render/index.js';
import { DIR_LOCK_FILE, dirLockHolder, dirLockOwnerEnded, ownerOfThisBoot, type DirLockOwner } from './dir-lock.js';
import { loadRecord, scriptHash, type HistoryEntry, type ProductionRecord, type RunEvidence, type RunOptionsRecord, type RunStatus, type RunTransition } from './production.js';
import type { CatalogueEntry, CatalogueFile, CatalogueStatus } from './catalogue.js';
import { REQUIRED_EVIDENCE, type EvidenceKey } from './evidence.js';
import { runDir } from './journal.js';
import { STAGES, type FrameRange, type RunOptions, type StageName } from './run-context.js';
import { CANCEL_REQUEST_FILE, readCancelRequest, type CancelRequest } from './run-signals.js';

// ------------------------------------------------------------------------------------------------------------ runs

/** Every run status, in the order of the transition table. */
export const RUN_STATUSES: readonly RunStatus[] = ['running', 'stopped', 'succeeded', 'awaiting-approval', 'failed', 'interrupted', 'cancelled'];

/** The statuses a run may end with only when it has the completion evidence. */
export const COMPLETION_STATUSES: readonly RunStatus[] = ['succeeded', 'awaiting-approval'];

/** The statuses `fae resume` (and the queue) may resume: the run ended without finishing. */
export const RESUMABLE_STATUSES: readonly RunStatus[] = ['interrupted', 'failed', 'cancelled'];

/**
 * Which status a run may change to: `new` is a run not yet recorded (it starts running, holding the project's run
 * lock); a running run ends with one of the six end statuses; every end status is terminal.
 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus | 'new', readonly RunStatus[]>> = {
  new: ['running'],
  running: ['stopped', 'succeeded', 'awaiting-approval', 'failed', 'interrupted', 'cancelled'],
  stopped: [],
  succeeded: [],
  'awaiting-approval': [],
  failed: [],
  interrupted: [],
  cancelled: [],
};

/** A status change that its transition table does not allow. */
export class IllegalTransitionError extends Error {
  constructor(
    readonly machine: 'run' | 'queue',
    readonly from: string | null,
    readonly to: string,
    detail = '',
  ) {
    super(`illegal ${machine} transition: ${from ?? '(new)'} → ${to}${detail ? ` (${detail})` : ''}`);
    this.name = 'IllegalTransitionError';
  }
}

/** Whether RUN_TRANSITIONS allows `from` → `to` (null: a run not yet recorded). */
export function canTransitionRun(from: RunStatus | null, to: RunStatus): boolean {
  return (RUN_TRANSITIONS[from ?? 'new'] ?? []).includes(to);
}

/**
 * What `evidence` lacks for `required`: a missing item by its name, a failing one as `<name> (<what failed>)`. QC must
 * be present and not `fail`; the video validation present and ok; the registration a version number.
 */
export function missingEvidence(evidence: RunEvidence | undefined, required: readonly EvidenceKey[] = REQUIRED_EVIDENCE): { missing: EvidenceKey[]; failing: string[] } {
  const missing: EvidenceKey[] = [];
  const failing: string[] = [];
  for (const k of required) {
    const v = evidence?.[k];
    if (v === undefined || v === null) missing.push(k);
    else if (k === 'qc' && v === 'fail') failing.push('qc (fail)');
    else if (k === 'video' && !(v as NonNullable<RunEvidence['video']>).ok) failing.push('video (validation failed)');
    else if (k === 'registered' && !Number.isInteger(v)) failing.push('registered (no version number)');
  }
  return { missing, failing };
}

/** The reason a run without its completion evidence ends failed (undefined: the evidence is complete). */
export function evidenceProblem(evidence: RunEvidence | undefined, required: readonly EvidenceKey[] = REQUIRED_EVIDENCE): string | undefined {
  const { missing, failing } = missingEvidence(evidence, required);
  const parts = [...(missing.length ? [`evidence missing: ${missing.join(', ')}`] : []), ...(failing.length ? [`evidence failed: ${failing.join(', ')}`] : [])];
  return parts.length ? parts.join('; ') : undefined;
}

/** A run that may not end succeeded or awaiting-approval: it lacks the evidence `problem` names. */
export class EvidenceMissingError extends Error {
  constructor(readonly problem: string) {
    super(problem);
    this.name = 'EvidenceMissingError';
  }
}

/** Throw an EvidenceMissingError unless `entry` has every item of `required` (and none of them failed). */
export function assertCompletionEvidence(entry: Pick<HistoryEntry, 'evidence'>, required: readonly EvidenceKey[] = REQUIRED_EVIDENCE): void {
  const problem = evidenceProblem(entry.evidence, required);
  if (problem) throw new EvidenceMissingError(problem);
}

export interface TransitionOptions {
  /** evidence to record with the transition (merged into entry.evidence first) */
  evidence?: RunEvidence;
  /** the evidence a completion status needs (default REQUIRED_EVIDENCE) */
  required?: readonly EvidenceKey[];
  /** when (default now) */
  at?: string;
}

/**
 * Change `entry`'s status to `to`, the only way a run's status changes: checks RUN_TRANSITIONS (an illegal change throws
 * an IllegalTransitionError and changes nothing), and appends `{from, to, at, reason}` to entry.transitions. A
 * completion status (succeeded, awaiting-approval) without its evidence is turned into `failed`, with the missing
 * evidence as its reason. Returns the transition applied.
 */
export function transitionRun(entry: HistoryEntry, to: RunStatus, reason: string, opts: TransitionOptions = {}): RunTransition {
  const from = entry.status;
  // the entry is changed only once the transition is allowed: a refused one changes nothing, its evidence included
  const evidence = opts.evidence ? { ...entry.evidence, ...opts.evidence } : entry.evidence;
  let target = to;
  let why = reason;
  if (COMPLETION_STATUSES.includes(to)) {
    const problem = evidenceProblem(evidence, opts.required ?? REQUIRED_EVIDENCE);
    if (problem) [target, why] = ['failed', problem];
  }
  if (!canTransitionRun(from, target)) throw new IllegalTransitionError('run', from, target, `run ${entry.runId}`);
  const t: RunTransition = { from, to: target, at: opts.at ?? new Date().toISOString(), reason: why };
  if (opts.evidence) entry.evidence = evidence;
  entry.transitions = [...(entry.transitions ?? []), t];
  entry.status = target;
  return t;
}

/** A new run's history entry, recorded running (the transition from no entry to running). */
export function startRunEntry(fields: Omit<HistoryEntry, 'status' | 'transitions'>, reason = 'run started', at = fields.startedAt): HistoryEntry {
  if (!canTransitionRun(null, 'running')) throw new IllegalTransitionError('run', null, 'running');
  const { runId, startedAt, ...rest } = fields;
  return { runId, startedAt, status: 'running', transitions: [{ from: null, to: 'running', at, reason }], ...rest };
}

/**
 * Record the transition of an entry the reconciler (markInterruptedRuns) has just ended: running → interrupted (or the
 * status its run journal names), with its error as the reason. The reconciler sets the status itself. A run its journal
 * ended cancelled gets `cancel`, the run's cancel request (who cancelled it, when, why), which the journal does not carry.
 */
export function noteReconciled(entry: HistoryEntry, at = new Date().toISOString(), cancel?: CancelRequest): void {
  if (entry.status === 'cancelled' && cancel && !entry.cancel) entry.cancel = { ...cancel };
  const last = entry.transitions?.at(-1);
  if (last?.to === entry.status) return;
  entry.transitions = [...(entry.transitions ?? []), { from: 'running', to: entry.status, at: entry.finishedAt ?? at, reason: entry.error ?? 'its process ended without finishing the run' }];
}

// ----------------------------------------------------------------------------------------------------------- queue

export type QueueStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** Which status a queue job may change to: done and cancelled are terminal; a failed job is queued again while attempts remain. */
export const QUEUE_TRANSITIONS: Readonly<Record<QueueStatus, readonly QueueStatus[]>> = {
  queued: ['running', 'cancelled'],
  running: ['done', 'failed', 'queued', 'cancelled'],
  failed: ['queued'],
  done: [],
  cancelled: [],
};

/** Change a queue job's status, checked against QUEUE_TRANSITIONS (an illegal change throws and changes nothing). */
export function transitionQueueJob(job: { id?: string; status: QueueStatus }, to: QueueStatus): void {
  if (!QUEUE_TRANSITIONS[job.status]?.includes(to)) throw new IllegalTransitionError('queue', job.status, to, job.id ? `job ${job.id}` : '');
  job.status = to;
}

// ----------------------------------------------------------------------------------------------- production phase

export const PRODUCTION_PHASES = ['draft', 'ready', 'in-production', 'interrupted', 'failed', 'cancelled', 'review', 'completed', 'delivered', 'retired'] as const;
export type ProductionPhase = (typeof PRODUCTION_PHASES)[number];

export interface PhaseOptions {
  /** whether the spec validates (default: validateSpec finds no error); evaluated only when rule 7 is reached */
  specValid?: boolean | ((spec: ProductionSpec) => boolean);
  /** whether the lock owner has ended (default dirLockOwnerEnded(owner, owner)) */
  ownerEnded?: (owner: DirLockOwner) => boolean;
}

const specValidates = (spec: ProductionSpec) => !validateSpec(spec).some((i) => i.severity === 'error');

/**
 * Rule 6 without catalogue versions: the latest film a run made (its `output`) awaits review when that run finished with
 * it (succeeded or awaiting-approval) and QC did not fail it, as registering it makes a catalogue version in review. A
 * later run that made no film (a `--stop-after` or `render --shot` run) does not hide it.
 */
function filmAwaitsReview(record: ProductionRecord): boolean {
  const film = [...record.history].reverse().find((h) => h.output);
  return !!film && film.qc !== 'fail' && (film.status === 'succeeded' || film.status === 'awaiting-approval');
}

/** The final film of a catalogue version (its sha256 is what `fae approve film` binds). */
const finalOutput = (v: CatalogueEntry) => v.outputs.find((o) => o.kind === 'final');

/**
 * The production's phase, derived (the first rule that matches wins):
 *  1. retired: the record is retired (`fae retire`);
 *  2. in-production: the run lock is held by an owner that has not ended, or it is there but cannot be read (`lockOwner`
 *     null, as dirLockHolder gives it): the next run waits for such a lock, so a run may be in progress, and the
 *     production is never reported as having none;
 *  3. interrupted / failed / cancelled: the status of the latest run (a latest run still recorded running, with no live
 *     lock holder, has ended without finishing: interrupted; except a run of this boot of this machine and this PID
 *     namespace whose process still runs, as markInterruptedRuns checks it: one of another output directory, whose run
 *     lock is not this one, is in-production);
 *  4. delivered: an approved version has a delivery whose retrieval was verified (automated or confirmed by a person);
 *  5. completed: the film approval binds the sha256 of a catalogue version's film (or, for films approved before the
 *     catalogue, of a recorded run's film);
 *  6. review: the latest catalogue version awaits review (without catalogue versions: the latest film a run made, unless
 *     QC failed it or its run did not finish with it);
 *  7. ready: the spec validates and its script is approved;
 *  8. draft: otherwise.
 */
export function productionPhase(
  record: ProductionRecord,
  spec: ProductionSpec | undefined,
  lockOwner: DirLockOwner | null | undefined,
  catalogue: CatalogueFile | undefined,
  opts: PhaseOptions = {},
): ProductionPhase {
  if (record.retired) return 'retired';
  const ended = opts.ownerEnded ?? ((o: DirLockOwner) => dirLockOwnerEnded(o, o));
  if (lockOwner === null || (lockOwner && !ended(lockOwner))) return 'in-production';
  const latest = record.history.at(-1);
  if (latest?.status === 'interrupted' || latest?.status === 'failed' || latest?.status === 'cancelled') return latest.status;
  if (latest?.status === 'running') {
    const runner = latest.runner;
    // its record names its host as another output directory's salt hashes it: checked by its process, as this host's
    return runner && ownerOfThisBoot(runner) && !ended({ ...runner, host: os.hostname() }) ? 'in-production' : 'interrupted';
  }
  const versions = catalogue?.entries ?? [];
  if (versions.some((v) => v.status === 'approved' && v.deliveries.some((d) => d.retrieval.state === 'automated' || d.retrieval.state === 'user-confirmed'))) return 'delivered';
  const film = record.approvals.film?.hash;
  if (film && (versions.some((v) => finalOutput(v)?.sha256 === film) || record.history.some((h) => h.output?.sha256 === film))) return 'completed';
  const newest = versions.length ? versions.reduce((a, b) => (b.version > a.version ? b : a)) : undefined;
  if (newest ? newest.status === 'review' : filmAwaitsReview(record)) return 'review';
  if (spec && record.approvals.script?.hash === scriptHash(spec)) {
    const valid = opts.specValid === undefined ? specValidates(spec) : typeof opts.specValid === 'function' ? opts.specValid(spec) : opts.specValid;
    if (valid) return 'ready';
  }
  return 'draft';
}

const ALL_PHASES: readonly ProductionPhase[] = PRODUCTION_PHASES;
const except = (...out: ProductionPhase[]) => ALL_PHASES.filter((p) => !out.includes(p));

/**
 * The phases each command is allowed in. `produce`/`render` in-production meet the run lock, which fails at once
 * naming the holder. `approve film` and `deliver` are also guarded by the target version's status
 * (assertVersionCommandAllowed), not by the phase alone: a failed draft run after an approved, delivered film must not
 * block delivering that film.
 */
export const PHASE_COMMANDS = {
  produce: except('retired'),
  render: except('retired'),
  resume: ['interrupted', 'failed', 'cancelled'],
  cancel: ['in-production'],
  'approve script': except('retired', 'in-production'),
  'approve film': except('retired', 'in-production'),
  deliver: except('retired', 'in-production'),
  retire: except('in-production'),
} as const satisfies Record<string, readonly ProductionPhase[]>;
export type PhaseCommand = keyof typeof PHASE_COMMANDS;

/** A command that the production's phase (or the target version's status) does not allow. */
export class CommandNotAllowedError extends Error {
  constructor(
    readonly command: string,
    readonly phase: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommandNotAllowedError';
  }
}

/** Whether `command` is allowed in `phase`. */
export function commandAllowed(phase: ProductionPhase, command: PhaseCommand): boolean {
  return (PHASE_COMMANDS[command] as readonly ProductionPhase[]).includes(phase);
}

/** Throw a CommandNotAllowedError, with the remedy, unless `command` is allowed in `phase` (`id`: the production, for the message). */
export function assertCommandAllowed(phase: ProductionPhase, command: PhaseCommand, id = '<id>'): void {
  if (commandAllowed(phase, command)) return;
  const message =
    phase === 'retired'
      ? `${id} is retired: run "fae retire ${id} --undo" first`
      : command === 'resume'
        ? `${id} is ${phase}: only an interrupted, failed or cancelled run can be resumed`
        : command === 'cancel'
          ? `${id}: no run in progress (the production is ${phase})`
          : phase === 'in-production'
            ? `${id}: a run is in progress: wait for it to end, or cancel it (fae cancel ${id})`
            : `${id}: ${command} is not allowed while the production is ${phase}`;
  throw new CommandNotAllowedError(command, phase, message);
}

/** The version statuses `approve film --version n` and `deliver --version n` accept. */
export const VERSION_COMMAND_STATUSES: readonly CatalogueStatus[] = ['review', 'approved'];

/**
 * Throw a CommandNotAllowedError unless the target version may be approved or delivered: it exists, its status is
 * review or approved, and (deliver) its film is present. Run with assertCommandAllowed (phase: not in-production, not
 * retired); today's film checks (QC, final quality, hash) stay with the command.
 */
export function assertVersionCommandAllowed(command: 'approve film' | 'deliver', version: Pick<CatalogueEntry, 'version' | 'status'> | undefined, opts: { present?: boolean } = {}): void {
  if (!version) throw new CommandNotAllowedError(command, 'no version', `${command}: no such catalogue version`);
  if (!VERSION_COMMAND_STATUSES.includes(version.status))
    throw new CommandNotAllowedError(
      command,
      version.status,
      `${command}: version ${version.version} is ${version.status} (only a version in review or approved can be ${command === 'deliver' ? 'delivered' : 'approved'})`,
    );
  if (command === 'deliver' && opts.present === false)
    throw new CommandNotAllowedError(command, version.status, `deliver: the film of version ${version.version} is not present (pruned, or made in another container)`);
}

// ---------------------------------------------------------------------------------------------------------- resume

/**
 * The stages a run can stop after (`--stop-after`; `render --shot` stops after render): the runner checks for a stop
 * after these alone, so it refuses any other stop stage (it would run on to the end: at final quality, to a registered
 * film that awaits approval).
 */
export const STOP_STAGES = ['validate', 'preflight', 'render'] as const satisfies readonly StageName[];

/** Whether a run can stop after `stage` (see STOP_STAGES). */
export function canStopAfter(stage: string): boolean {
  return (STOP_STAGES as readonly string[]).includes(stage);
}

/** A worker count as a run records it: a whole number of at least 1 (anything else plans its workers itself). */
const workerCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;

/** The options of a run as HistoryEntry.options records them: never `force` (a resume reuses what is valid). */
export function runOptionsRecord(opts: Pick<RunOptions, 'quality' | 'only' | 'stopAfter' | 'narration' | 'frames' | 'frameRange' | 'audio' | 'workers'>): RunOptionsRecord {
  const frames = opts.frameRange ? `${opts.frameRange.first}-${opts.frameRange.last}` : opts.frames;
  return {
    quality: opts.quality,
    ...(opts.only ? { only: [...opts.only] } : {}),
    ...(opts.stopAfter ? { stopAfter: opts.stopAfter } : {}),
    ...(opts.narration ? { narration: opts.narration } : {}),
    ...(frames ? { frames } : {}),
    ...(opts.audio ? { audio: opts.audio } : {}),
    // a count that is not one (`--workers abc`: NaN, which JSON writes as null) let the run plan its workers itself
    ...(workerCount(opts.workers) ? { workers: opts.workers } : {}),
  };
}

/**
 * The run options a recorded run is replayed with (the inverse of runOptionsRecord; `force` is never among them).
 * production.json is committed, so a hand edit or a merge can change a recorded option: one of the wrong type or value
 * is refused, never replayed as it is (a shot list that is a string would be spread into its letters).
 */
export function replayRunOptions(rec: RunOptionsRecord): Pick<RunOptions, 'quality' | 'only' | 'stopAfter' | 'narration' | 'frames' | 'frameRange' | 'audio' | 'workers'> {
  const raw = rec as unknown as Record<string, unknown>;
  if (typeof raw.quality !== 'string') throw new Error(`recorded quality "${String(raw.quality)}" is not a quality name`);
  if (raw.only !== undefined && !(Array.isArray(raw.only) && raw.only.length > 0 && raw.only.every((s) => typeof s === 'string' && s !== '')))
    throw new Error(`recorded shots (only) are not a list of shot ids: ${JSON.stringify(raw.only)}`);
  if (raw.narration !== undefined && (typeof raw.narration !== 'string' || raw.narration === '')) throw new Error(`recorded --narration "${String(raw.narration)}" is not a provider name`);
  // null: a count that was not a number (NaN), with which the run planned its workers itself, as the replay does
  if (raw.workers !== undefined && raw.workers !== null && !workerCount(raw.workers)) throw new Error(`recorded workers "${String(raw.workers)}" is not a whole number of at least 1`);
  if (raw.stopAfter !== undefined && typeof raw.stopAfter !== 'string') throw new Error(`recorded --stop-after "${String(raw.stopAfter)}" is not a stage name`);
  if (raw.frames !== undefined && typeof raw.frames !== 'string') throw new Error(`recorded --frames "${String(raw.frames)}" is not png, none or a frame range`);
  if (raw.audio !== undefined && typeof raw.audio !== 'string') throw new Error(`recorded --audio "${String(raw.audio)}" is not mix or none`);
  const range = rec.frames ? /^(\d+)-(\d+)$/.exec(rec.frames) : null;
  const frameRange: FrameRange | undefined = range ? { first: Number(range[1]), last: Number(range[2]) } : undefined;
  if (rec.frames && !range && rec.frames !== 'png' && rec.frames !== 'none') throw new Error(`recorded --frames "${rec.frames}" is not png, none or a frame range`);
  if (rec.audio && rec.audio !== 'mix' && rec.audio !== 'none') throw new Error(`recorded --audio "${rec.audio}" is not mix or none`);
  // the runner stops after STOP_STAGES alone: any other stop stage (or one this pipeline does not have) would run on
  if (rec.stopAfter && !canStopAfter(rec.stopAfter))
    throw new Error(
      `recorded --stop-after "${rec.stopAfter}" is not a stage a run can stop after (${STOP_STAGES.join(', ')})${(STAGES as readonly string[]).includes(rec.stopAfter) ? '' : ': not a stage of this pipeline'}`,
    );
  return {
    quality: rec.quality as QualityName,
    ...(rec.only ? { only: [...rec.only] } : {}),
    ...(rec.stopAfter ? { stopAfter: rec.stopAfter as StageName } : {}),
    ...(rec.narration ? { narration: rec.narration } : {}),
    ...(frameRange ? { frameRange } : rec.frames ? { frames: rec.frames as 'png' | 'none' } : {}),
    ...(rec.audio ? { audio: rec.audio as 'mix' | 'none' } : {}),
    ...(workerCount(rec.workers) ? { workers: rec.workers } : {}),
  };
}

/** What `fae resume` runs: the run it resumes, and the options it replays (`recorded` false: the run predates recorded options; only its quality is known). */
export interface ResumePlan {
  runId: string;
  status: RunStatus;
  recorded: boolean;
  options: ReturnType<typeof replayRunOptions>;
}

/** The plan to resume the latest run of `record` (or run `runId`): it must have ended interrupted, failed or cancelled. */
export function resumePlan(record: ProductionRecord, runId?: string): ResumePlan {
  const run = runId ? record.history.find((h) => h.runId === runId) : record.history.at(-1);
  if (!run) throw new Error(runId ? `${record.project}: no run ${runId}` : `${record.project}: no run to resume`);
  if (!RESUMABLE_STATUSES.includes(run.status)) throw new Error(`${record.project}: run ${run.runId} is ${run.status}; only an interrupted, failed or cancelled run can be resumed`);
  return { runId: run.runId, status: run.status, recorded: !!run.options, options: replayRunOptions(run.options ?? { quality: run.quality }) };
}

// ---------------------------------------------------------------------------------------------------- cancellation

export { CANCEL_REQUEST_FILE, readCancelRequest, type CancelRequest } from './run-signals.js';

/** How long a cancel request must have been ignored before `fae cancel --force` signals a queue runner. */
export const FORCE_AFTER_MS = 30_000;

/** output/<id>/runs/<runId>/cancel.request */
export function cancelRequestFile(projectId: string, runId: string): string {
  return path.join(runDir(projectId, runId), CANCEL_REQUEST_FILE);
}

/** link(2) errors of a file system without hard links */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/**
 * Write the cancel request of run `runId`, whole, and only where there is none. A request already there is kept as it
 * is (its time decides when --force may signal a queue runner), also one that another `fae cancel` writes at the same
 * moment: the request is written aside and linked into place, which fails when the file exists. Returns the request in
 * force and whether this call wrote it.
 */
export function writeCancelRequest(projectId: string, runId: string, req: CancelRequest): { request: CancelRequest; written: boolean } {
  const f = cancelRequestFile(projectId, runId);
  const existing = readCancelRequest(f);
  if (existing) return { request: existing, written: false };
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const text = JSON.stringify(req, null, 2) + '\n';
  const aside = tempPath(f);
  // the temporary file is this call's from here on (a unique name: never another writer's), and removed below
  const fd = fs.openSync(aside, 'wx');
  try {
    try {
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(aside, f); // EEXIST: only from here
    return { request: req, written: true };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') return { request: readCancelRequest(f) ?? req, written: false };
    if (!NO_HARD_LINKS.has(code)) throw e;
    // no hard links here: created exclusively instead (a reader that meets it half-written still counts a request)
    try {
      fs.writeFileSync(f, text, { flag: 'wx' });
      return { request: req, written: true };
    } catch (e2) {
      if ((e2 as NodeJS.ErrnoException).code === 'EEXIST') return { request: readCancelRequest(f) ?? req, written: false };
      throw e2;
    }
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

/** The cancel request of run `runId`, or undefined (none, or a run id that names no journal directory). */
export function runCancelRequest(projectId: string, runId: string): CancelRequest | undefined {
  let f: string;
  try {
    f = cancelRequestFile(projectId, runId);
  } catch {
    return undefined; // not a run id (a hand-edited record): it has no journal, so no request
  }
  return readCancelRequest(f);
}

/** The running entry of the run that holds the lock `holder` (the lock carries no run id; the entry carries its token). */
export function runOfLock(record: ProductionRecord, holder: DirLockOwner): HistoryEntry | undefined {
  return record.history.find((h) => h.status === 'running' && h.runner?.token === holder.token);
}

/** What `fae cancel` and `fae status` say about a run lock that is there but cannot be read (dirLockHolder gave null). */
export function unreadableLockNote(projectId: string): string {
  return `the run lock ${path.join(outDir(projectId).base, DIR_LOCK_FILE)} is there but cannot be read (a read error, another format, or still being written): a run may be in progress, and the next run waits for this lock`;
}

/**
 * The run in progress in production `projectId`: the running entry of the live holder of its run lock. undefined: none.
 * null: the run lock is there but cannot be read (dirLockHolder), so a run may be in progress and which one cannot be
 * told; a caller must not take that for "no run".
 */
export function runInProgress(projectId: string): HistoryEntry | null | undefined {
  const holder = dirLockHolder(outDir(projectId).base);
  if (holder === null) return null;
  if (!holder || dirLockOwnerEnded(holder, holder)) return undefined;
  try {
    return runOfLock(loadRecord(projectId), holder);
  } catch {
    return undefined;
  }
}

let ownPidNs: { value: string | undefined } | undefined;
const pidNamespace = () => {
  if (!ownPidNs) {
    try {
      ownPidNs = { value: fs.readlinkSync('/proc/self/ns/pid') };
    } catch {
      ownPidNs = { value: undefined };
    }
  }
  return ownPidNs.value;
};

/** Whether a lock owner's process can be signalled from here: same host and PID namespace. */
export function ownerIsLocal(owner: DirLockOwner): boolean {
  return owner.host === os.hostname() && owner.pidNs === pidNamespace();
}

/**
 * Whether `fae cancel` sends SIGTERM to the lock owner: only to a process it can reach (same host and namespace); to a
 * `fae produce`/`render` process (role cli, or no role: a lock from before roles) at once; to a queue runner only with
 * --force once the request has been ignored for FORCE_AFTER_MS (the SIGTERM ends the whole queue).
 */
export function cancelSignalDecision(owner: DirLockOwner, o: { local: boolean; force?: boolean; requestAgeMs: number }): { signal: boolean; why: string } {
  if (!o.local) return { signal: false, why: `the run is on another host or PID namespace (${owner.host}): it stops at its next cancel check (about every second)` };
  if ((owner.role ?? 'cli') === 'cli') return { signal: true, why: `SIGTERM sent to pid ${owner.pid}` };
  if (!o.force)
    return {
      signal: false,
      why: `pid ${owner.pid} is a queue runner: it stops this run at its next cancel check and goes on with the queue (no SIGTERM; --force after ${FORCE_AFTER_MS / 1000} s ends the whole queue)`,
    };
  if (o.requestAgeMs < FORCE_AFTER_MS)
    return {
      signal: false,
      why: `--force: the cancel request is ${Math.round(o.requestAgeMs / 1000)} s old; a queue runner is sent SIGTERM only once the request has been ignored for ${FORCE_AFTER_MS / 1000} s`,
    };
  return { signal: true, why: `--force: the request was ignored for ${Math.round(o.requestAgeMs / 1000)} s; SIGTERM sent to the queue runner (pid ${owner.pid})` };
}

export interface CancelOutcome {
  runId: string;
  owner: DirLockOwner;
  request: CancelRequest;
  /** the cancel request file */
  file: string;
  /** whether the owner was sent SIGTERM */
  signalled: boolean;
  why: string;
}

/**
 * `fae cancel`: find the run in progress (the running entry whose runner token is the run lock's), write its cancel
 * request, and SIGTERM its process where cancelSignalDecision says so. Throws when no run is in progress, and when the
 * run lock is there but cannot be read (`holder` null): a run may be in progress then, but neither its entry (found by
 * the lock's token) nor its process is known, so nothing is requested and nothing is signalled. The queue job of the run
 * is marked by the caller (queue.ts cancelJobByRun).
 */
export function requestCancel(
  projectId: string,
  o: { by: string; reason?: string; force?: boolean; now?: number },
  deps: { kill?: (pid: number, signal: NodeJS.Signals) => void; holder?: DirLockOwner | null; record?: ProductionRecord; local?: (owner: DirLockOwner) => boolean } = {},
): CancelOutcome {
  const holder = 'holder' in deps ? deps.holder : dirLockHolder(outDir(projectId).base);
  if (holder === null)
    throw new CommandNotAllowedError(
      'cancel',
      'in-production',
      `${projectId}: ${unreadableLockNote(projectId)}. Which run that is cannot be told, so nothing was requested: try again in a moment (a lock that stays unreadable needs a look by hand)`,
    );
  if (!holder || dirLockOwnerEnded(holder, holder)) throw new CommandNotAllowedError('cancel', 'not in production', `${projectId}: no run in progress`);
  const record = deps.record ?? loadRecord(projectId);
  const run = runOfLock(record, holder);
  if (!run)
    throw new CommandNotAllowedError(
      'cancel',
      'in-production',
      `${projectId}: the run lock is held by pid ${holder.pid} on ${holder.host} (since ${holder.since}), but no running run carries its token: a run that is starting, or another command holding the lock; try again in a moment`,
    );
  const now = o.now ?? Date.now();
  const { request } = writeCancelRequest(projectId, run.runId, { by: o.by, at: new Date(now).toISOString(), ...(o.reason ? { reason: o.reason } : {}) });
  const age = now - Date.parse(request.at);
  const decision = cancelSignalDecision(holder, { local: (deps.local ?? ownerIsLocal)(holder), force: o.force, requestAgeMs: Number.isFinite(age) ? age : 0 });
  let signalled = false;
  let why = decision.why;
  if (decision.signal) {
    try {
      (deps.kill ?? process.kill)(holder.pid, 'SIGTERM');
      signalled = true;
    } catch (e) {
      why = `could not signal pid ${holder.pid} (${(e as Error).message}): the run stops at its next cancel check`;
    }
  }
  return { runId: run.runId, owner: holder, request, file: cancelRequestFile(projectId, run.runId), signalled, why };
}
