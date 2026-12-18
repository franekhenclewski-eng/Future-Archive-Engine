/**
 * The run's signal handler: records a run that SIGINT, SIGTERM or any other exit ends before it finished. It imports no
 * pipeline module, so a process that loads it does not compile the pipeline.
 */
import fs from 'node:fs';

/**
 * Until the returned function is called, SIGINT or SIGTERM first calls `interrupted` (which records the run, synchronously)
 * and then ends the process (exit code 130 or 143); any other exit of the process calls `interrupted` too. It runs before
 * any other handler of the signal (Playwright's, a Blender run's); process.exit still runs their exit handlers, which stop
 * Chromium and Blender. A failure of `interrupted` is reported on stderr and never thrown: an exit handler that throws
 * would skip the exit handlers after it, and leave Chromium or Blender running.
 */
export function onInterruption(interrupted: (reason: string) => void): () => void {
  const record = (reason: string) => {
    try {
      interrupted(reason);
    } catch (e) {
      try {
        fs.writeSync(2, `could not record the interrupted run: ${(e as Error).message}\n`);
      } catch {
        // nowhere left to say it
      }
    }
  };
  const onSignal = (sig: NodeJS.Signals) => {
    record(`interrupted by ${sig}`);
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
