/** Command-line parsing for `fae`: `--name value`, `--name=value` and boolean `--flag`. */

/** Options that take a value (all others are boolean flags; `--force=S01,S02` also takes one via `=`). */
export const VALUE_OPTIONS = new Set([
  'topic',
  'archive',
  'seed',
  'structure',
  'world',
  'title',
  'quality',
  'workers',
  'stop-after',
  'shot',
  'note',
  'by',
  'out',
  'reason',
  'narration',
  'frames',
  'audio',
]);

export interface ParsedArgs {
  cmd: string | undefined;
  positional: string[];
  flags: Set<string>;
  options: Map<string, string>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [cmd, ...rest] = argv;
  const positional: string[] = [];
  const flags = new Set<string>();
  const options = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (eq >= 0) options.set(name, a.slice(eq + 1));
    else if (VALUE_OPTIONS.has(name)) {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`option --${name} needs a value`);
      options.set(name, v);
      i++;
    } else flags.add(name);
  }
  return { cmd, positional, flags, options };
}
