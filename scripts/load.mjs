#!/usr/bin/env node
/**
 * How loaded this machine is (docs/DEVELOPMENT.md, "Load of the machine"). Linux and Windows, nothing
 * to install; written for macOS as well, but not tested on a Mac.
 *
 *   npm run -s load                      one reading: verdict, processor, memory, disk, the busiest programs. Exit 0
 *   npm run -s load -- --watch [seconds] a line every 5 (or that many) seconds, until Ctrl+C
 *   npm run -s load -- --wait [minutes]  wait until there is room for a heavy job, at most 30 (or that many) minutes.
 *                                        Exit 0: there is room; 3: still none
 *   --json                               a JSON object per reading, for a script or a log file
 *
 * It starts, stops and changes nothing. Exit 2: an option it does not know.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { format, formatLine, parseArgs, readLoad, tell, waitForRoom } from './lib/machine-load.mjs';

let o;
try {
  o = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`${e.message}. Use: npm run -s load -- [--watch [seconds] | --wait [minutes]] [--json]`);
  process.exit(2);
}
// the reader went away (`| head`): nothing is wrong, there is only nobody left to tell
process.stdout.on('error', (e) => {
  if (e.code !== 'EPIPE') throw e;
  process.exit(0);
});
const text = (r, how) => (o.json ? JSON.stringify(r) : how(r));

if (o.mode === 'watch') {
  for (;;) {
    const t0 = performance.now();
    console.log(text(await readLoad(), formatLine));
    await sleep(Math.max(0, o.seconds * 1000 - (performance.now() - t0)));
  }
} else if (o.mode === 'wait') {
  // it has its time to keep and its exit code to give, also when its reader has stopped or gone away: a message that nobody reads for 5 s is lost
  const ends = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
  const say = (fd, line) =>
    tell(fd, line, 5000, (stop) => {
      const heard = (signal) => process.exit((stop(), ends[signal]));
      Object.keys(ends).forEach((s) => process.on(s, heard));
      return () => Object.keys(ends).forEach((s) => process.off(s, heard));
    });
  const room = await waitForRoom({ minutes: o.minutes, read: readLoad, sleep, now: Date.now, onReading: (r) => say(1, text(r, formatLine)) });
  if (!room) await say(2, `no room after ${o.minutes} min`);
  process.exitCode = room ? 0 : 3;
} else console.log(text(await readLoad(), format));
