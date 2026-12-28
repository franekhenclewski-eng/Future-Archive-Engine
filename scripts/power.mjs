#!/usr/bin/env node
/**
 * Hands the power of this machine out to tasks by priority (docs/DEVELOPMENT.md, "Power by priority"). Linux, macOS
 * (not tested on a Mac) and Windows, nothing to install, no administrator rights.
 *
 *   npm run -s power -- run --priority critical|high|normal|low [--name <name>] [--memory <GB>] [--pausable]
 *                           [--wait <minutes>] -- <command ...>
 *                                         waits for its turn (at most 30 or that many minutes), starts the command, gives
 *                                         it its share while it runs and ends with its exit code. Exit 3: no turn in time
 *   npm run -s power -- status [--json]   the tasks: what each gets, misses and waits for, and why
 *   npm run -s power -- status --rules <file>   also what `manage` would do with these rules; changes nothing
 *   npm run -s power -- set <name|id> <priority>   another priority while it runs
 *   npm run -s power -- manage --rules <file> [--for <minutes>]   the same shares for programs that something else started,
 *                                         found by the folder they work in (Linux)
 *
 * `npm run load` only reads; this command changes the priority of processes, and holds those started with --pausable (not on
 * Windows).
 */
import { main } from './lib/machine-power.mjs';

process.exitCode = await main(process.argv.slice(2));
// a look at the machine can still be under way when a command ends: nobody waits for it, on Windows only for the last line on the console.
// Elsewhere nothing here may open process.stderr (`print` in the module says why)
if (['run', 'manage'].includes(process.argv[2]))
  if (process.platform === 'win32') process.stderr.on('error', () => {}).write('', () => process.exit());
  else process.exit();
