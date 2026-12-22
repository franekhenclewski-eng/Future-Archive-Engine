/**
 * The run's signal handler: records a run that SIGINT, SIGTERM or any other exit ends before it finished, as cancelled
 * when the run has a cancel request (`fae cancel`), else as interrupted. It imports node built-ins and the core exit
 * hooks only, so a process that loads it does not compile the pipeline.
 */
import fs from 'node:fs';
import { runSyncExitHooks } from '../core/exit-hooks.js';

/** The file `fae cancel` writes in the run's journal directory (output/<id>/runs/<runId>/). */
export const CANCEL_REQUEST_FILE = 'cancel.request';

/** A request to cancel a run: who asked, when, and why. */
export interface CancelRequest {
  by: string;
  at: string;
  reason?: string;
}

/**
 * The cancel request in `file`, or undefined when there is none. A request that cannot be parsed (a damaged file) still
 * counts: the user asked to cancel; it is reported as from `unknown` at the file's time.
 */
export function readCancelRequest(file: string): CancelRequest | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const j = JSON.parse(text) as Partial<CancelRequest>;
    if (typeof j.by === 'string' && typeof j.at === 'string') return { by: j.by, at: j.at, ...(typeof j.reason === 'string' && j.reason ? { reason: j.reason } : {}) };
  } catch {
    // damaged: still a request
  }
  let at: string;
  try {
    at = fs.statSync(file).mtime.toISOString();
  } catch {
    at = new Date().toISOString();
  }
  return { by: 'unknown', at };
}

/** How a run that a signal (or an exit) ends is recorded. */
export interface InterruptionEnd {
  status: 'interrupted' | 'cancelled';
  reason: string;
  cancel?: CancelRequest;
}

/**
 * The status a run ended by `why` (a signal or an exit) is recorded with: cancelled when it has a cancel request (the
 * user's intent; never resumed on its own), else interrupted (involuntary; `fae resume` and the queue pick it up).
 */
export function interruptionEnd(why: string, cancel: CancelRequest | undefined): InterruptionEnd {
  if (!cancel) return { status: 'interrupted', reason: why };
  return { status: 'cancelled', reason: `cancelled by ${cancel.by}${cancel.reason ? ` (${cancel.reason})` : ''}: ${why}`, cancel };
}

/**
 * Until the returned function is called, SIGINT or SIGTERM first runs the synchronous exit hooks with the reason
 * (core/exit-hooks.ts: the frame writers flush their manifests, the render stage records its jobs' end in the run
 * journal), then calls `interrupted` (which records the run, synchronously), then ends
 * the process (exit code 130 or 143); any other exit of the process runs the hooks and calls `interrupted` too. It runs
 * before any other handler of the signal (Playwright's, a Blender run's); process.exit still runs their exit handlers,
 * which stop Chromium and Blender. A failure of a hook or of `interrupted` is reported on stderr and never thrown: an
 * exit handler that throws would skip the exit handlers after it, and leave Chromium or Blender running.
 */
export function onInterruption(interrupted: (reason: string, signal?: NodeJS.Signals) => void): () => void {
  const record = (reason: string, signal?: NodeJS.Signals) => {
    try {
      runSyncExitHooks(reason);
    } catch {
      // runSyncExitHooks reports each failing hook itself and never throws
    }
    try {
      interrupted(reason, signal);
    } catch (e) {
      try {
        fs.writeSync(2, `could not record the interrupted run: ${(e as Error).message}\n`);
      } catch {
        // nowhere left to say it
      }
    }
  };
  const onSignal = (sig: NodeJS.Signals) => {
    record(`interrupted by ${sig}`, sig);
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  const onExit = (code: number) => record(`the process exited (code ${code}) before the run finished`);
  process.prependListener('SIGINT', onSignal);
  process.prependListener('SIGTERM', onSignal);
  process.prependListener('exit', onExit);
  return () => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('exit', onExit);
  };
}
