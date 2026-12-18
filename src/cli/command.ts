/**
 * The `fae` command modules: each file in src/cli/commands/ (except `_*.ts` helpers) exports `command`, a CliCommand.
 * main.ts discovers them, dispatches to them by name and lists their usage in the help text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { operatorName } from '../core/config.js';
import { QUALITY_ORDER, isQualityName, type QualityName } from '../engines/render/index.js';
import type { ParsedArgs } from './args.js';

/** The sections of the help text, in the order it lists them. */
export const HELP_SECTIONS = ['Story', 'Production', 'Models (free, local, CPU)', 'Engines & configuration', 'Queue'] as const;
export type CliSection = (typeof HELP_SECTIONS)[number];

export interface CliCommand {
  /** the command word: `npm run fae -- <name> …` */
  name: string;
  /** the help section that lists it */
  section: CliSection;
  /** its lines in the help text (usage at column 2, description at column 56), without a final newline */
  usage: string;
  run(args: ParsedArgs): Promise<void>;
}

/** Whether a flag (or an option with a value) was given. */
export const flag = (args: ParsedArgs, name: string) => args.flags.has(name) || args.options.has(name);
/** An option's value, if given. */
export const opt = (args: ParsedArgs, name: string) => args.options.get(name);
/** Who runs the command (FAE_OPERATOR; approvals are recorded under it). */
export const operator = () => operatorName();

/** A quality name given on the command line; an unknown quality is refused, naming the qualities. */
export function qualityArg(q: string): QualityName {
  if (!isQualityName(q)) throw new Error(`unknown quality "${q}" (${QUALITY_ORDER.join(', ')})`);
  return q;
}

/** --quality, default final; an unknown quality is refused. */
export function qualityOpt(args: ParsedArgs): QualityName {
  return qualityArg(opt(args, 'quality') ?? 'final');
}

/** src/cli/commands (or its compiled twin beside this module). */
export const COMMANDS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'commands');

const COMMAND_FILE = /^[^_.][^/]*\.(ts|js|mts|mjs)$/;

/** The command module files of `dir`: every script that is not a `_` helper or a type declaration. */
export function commandFiles(dir = COMMANDS_DIR): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => COMMAND_FILE.test(f) && !/\.d\.[mc]?ts$/.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}

function isCommand(c: unknown): c is CliCommand {
  const x = c as Partial<CliCommand> | undefined;
  return !!x && typeof x.name === 'string' && typeof x.usage === 'string' && typeof x.run === 'function' && (HELP_SECTIONS as readonly string[]).includes(x.section as string);
}

/** Load every command module of `dir`. A module without a valid `command` export, or a name used twice, is refused. */
export async function discoverCommands(dir = COMMANDS_DIR): Promise<Map<string, CliCommand>> {
  const found = new Map<string, CliCommand>();
  for (const file of commandFiles(dir)) {
    const mod = (await import(pathToFileURL(file).href)) as { command?: unknown };
    if (!isCommand(mod.command)) throw new Error(`${path.basename(file)}: exports no valid \`command\` (name, section, usage, run)`);
    if (found.has(mod.command.name)) throw new Error(`${path.basename(file)}: command "${mod.command.name}" is defined twice`);
    found.set(mod.command.name, mod.command);
  }
  return found;
}

/** One entry of the help text: a command's lines, with the command word that orders it in its section. */
export interface HelpEntry {
  name: string;
  section: CliSection;
  usage: string;
}

/** The order of commands within their sections (a command not named here comes after these, by name). */
export const HELP_ORDER = [
  'new',
  'structures',
  'refine',
  'validate',
  'script',
  'deliver',
  'retitle',
  'approve',
  'produce',
  'render',
  'review',
  'states',
  'stills',
  'framing',
  'exposure',
  'status',
  'models',
  'voices',
  'engines',
  'characters',
  'estimate',
  'hardware',
  'config',
  'queue',
];

/** The help text: `head`, then each section with its entries (static and discovered) in HELP_ORDER, then `tail`. */
export function buildHelp(head: string, entries: readonly HelpEntry[], tail: string): string {
  const rank = (n: string) => {
    const i = HELP_ORDER.indexOf(n);
    return i < 0 ? HELP_ORDER.length : i;
  };
  const sections = HELP_SECTIONS.map((section) => {
    const lines = entries
      .filter((e) => e.section === section)
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .map((e) => e.usage);
    return lines.length ? `${section}\n${lines.join('\n')}\n` : '';
  }).filter(Boolean);
  return `${head}\n${sections.join('\n')}\n${tail}`;
}
