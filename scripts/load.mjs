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
import { format, formatLine, parseArgs, readLoad, waitForRoom } from './lib/machine-load.mjs';

let o;
try {
  o = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`${e.message}. Use: npm run -s load -- [--watch [seconds] | --wait [minutes]] [--json]`);
  process.exit(2);
}
// the reader went away (`| head`): nothing is wrong, there is only nobody left to tell. --wait still has its exit code to give
process.stdout.on('error', (e) => {
  if (e.code !== 'EPIPE') throw e;
  if (o.mode !== 'wait') process.exit(0);
});
const print = (r, text) => console.log(o.json ? JSON.stringify(r) : text(r));

if (o.mode === 'watch') {
  for (;;) {
    const t0 = performance.now();
    print(await readLoad(), formatLine);
    await sleep(Math.max(0, o.seconds * 1000 - (performance.now() - t0)));
  }
} else if (o.mode === 'wait') {
  const room = await waitForRoom({ minutes: o.minutes, read: readLoad, sleep, now: Date.now, onReading: (r) => print(r, formatLine) });
  if (!room) console.error(`no room after ${o.minutes} min`);
  process.exitCode = room ? 0 : 3;
} else print(await readLoad(), format);
