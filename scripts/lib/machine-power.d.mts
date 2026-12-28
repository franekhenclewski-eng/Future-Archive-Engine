/** Types of scripts/lib/machine-power.mjs, for the TypeScript test that imports it (tests/machine-power.test.ts). */
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { Reading, System as LoadSystem, WindowsProcess } from './machine-load.mjs';

export type Priority = 'low' | 'normal' | 'high' | 'critical';
/** milliseconds since 1970, or not at all */
type At = number | null;
/** the number of a process, a session or a group, and when its first process started (null: that one is gone) */
type Id = [number, number | null];

/** A task as the command that looks after it writes it down: one file of the registry. */
export interface Task {
  v: 1;
  id: string;
  /** started by `power run`, or found by a rule of `power manage` */
  kind: 'run' | 'rule';
  name: string;
  priority: Priority;
  /** the priority of a more important task that waits for a lock of this one */
  as: Priority | null;
  state: 'waiting' | 'starting' | 'running' | 'held';
  /** the power command that looks after it */
  holder: Id;
  since: number;
  /** when its file was written last */
  beat: number;
  started: At;
  /** memory in bytes: what it asked for, and what it uses */
  asked: number | null;
  used: number;
  /** that it may be held was said, and at the last look there was something to hold */
  pausable: boolean;
  /** cores */
  gets: number;
  misses: number;
  wants: number;
  /** since when it misses much */
  short: At;
  held: At;
  /** when it was last let go */
  freed: At;
  /** since when nothing keeps it from starting, or from going on */
  calm: At;
  /** macOS: since when it is in the background; 0: all of it was there before it began, and nobody takes it out */
  back: At;
  /** those of its processes that were in the background before it was put there */
  before: Id[];
  sessions: Id[];
  /** the process groups that are held */
  groups: Id[];
  /** a rule: the youngest process of the machine at the last look; what began later was not there yet */
  newest?: Id | null;
  note: string | null;
}
export interface Times {
  list: number;
  tick: number;
  stale: number;
  settle: number;
  hungry: number;
  step: number;
  calm: number;
  hold: number;
  slice: number;
  still: number;
  patience: number;
  /** how many times as long as they took the tools of the system rest */
  rest: number;
}
export interface Row {
  does: 'start' | 'wait' | 'run' | 'hold';
  why: string;
  calm: At;
  about: string | null;
  nice: number;
  oom: number;
  /** macOS: it belongs in the background */
  back: boolean;
}
export interface Process {
  pid: number;
  ppid: number;
  pgid: number;
  sid: number;
  start: number;
  state: string;
  /** seconds */
  cpu: number;
  uid?: number;
  memory?: number;
  /** macOS: the highest priority that one of its threads has now */
  pri?: number;
}
/** `reads`: it would hear of a hold and stop itself, as `script` does (Linux) */
export type OwnProcess = Process & { mine: boolean | null; memory: number; reads?: boolean };
export interface System extends LoadSystem {
  pid: number;
  uid: number;
  list(dir: string): string[];
  write(path: string, text: string): void;
  /** signal 0 only asks whether there is such a process */
  kill(pid: number, signal: NodeJS.Signals | 0): unknown;
  getNice(pid: number): number;
  setNice(pid: number, nice: number): void;
  spawn(cmd: string, args: string[], options: SpawnOptions): ChildProcess;
  exists(path: string): boolean;
  /** The cores that this process may use. */
  usable(): number;
  /** what PowerShell answers to a script; null: nothing */
  ask(script: string): Promise<string | null>;
  /** macOS: the seconds of processor time that the tools of the system took so far */
  spent?(): number;
}
export interface Rule {
  name: string;
  priority: Priority;
  folders: string[];
}
export interface Registry {
  read(): { tasks: Task[]; ignored: string[] };
  write(t: Task): void;
  remove(id: string): void;
  wish(id: string, priority: Priority): void;
  wished(id: string): Priority | null;
}
/** What decide() and the commands need of a reading of machine-load.mjs. */
export type Look = Omit<Reading, 'at' | 'platform' | 'programs' | 'verdict'>;
export interface Deps {
  system?: System;
  times?: Times;
  registry?: Registry;
  read?: (o: { ms: number; programs: false }) => Promise<Reading>;
  env?: NodeJS.ProcessEnv;
  /** a message, and when it is over */
  say?: (line: string) => unknown;
}
export interface RunOptions {
  priority: Priority;
  name: string;
  /** GB */
  memory: number | null;
  pausable: boolean;
  /** minutes */
  wait: number;
  command: string[];
}
export interface StatusTask extends Pick<Task, 'id' | 'name' | 'priority' | 'as' | 'state' | 'asked' | 'pausable' | 'note'> {
  does: Row['does'];
  why: string;
  /** `background`: only on macOS, where the other two are 0 */
  share: { nice: number; oom: number; background?: boolean };
  /** null on Windows, where nobody tells it */
  misses: number | null;
  /** null on Windows until the processes of the task have been listed */
  gets: number | null;
  wants: number | null;
  used: number | null;
  sessions: number[];
  preview?: true;
}
export interface Status extends Pick<Reading, 'at' | 'cores' | 'cpu' | 'verdict'> {
  memoryFree: number | null;
  ignored: string[];
  /** macOS: this was started as root, which nothing here needs */
  administrator: boolean;
  tasks: StatusTask[];
}
export type Options =
  ({ mode: 'run' } & RunOptions) | { mode: 'status'; rules: string | null; json: boolean } | { mode: 'set'; task: string; priority: Priority } | { mode: 'manage'; rules: string; minutes: number };

export const PRIORITIES: Priority[];
export const GIVES: Record<Priority, { nice: number; oom: number; cores: number }>;
export const TIMES: Times;
export const SYSTEM: System;
export const USAGE: string;
export function feel(task: Pick<Task, 'gets' | 'misses' | 'short'>, m: { ran: number; waited: number }, cores: number, now: number): Pick<Task, 'gets' | 'misses' | 'wants' | 'short'>;
export function workersFor(o: { priority: Priority; cores: number; free: number | null; asked: number | null }): number;
export function decide(o: { tasks: Task[]; reading: Look; now: number; times?: Times; background?: boolean; forGood?: boolean }): Map<string, Row>;
export function timedTool(cmd: string, args: string[]): string | null;
export function timedSeconds(): number;
export function parseStat(text: string): Process;
export function parsePsTasks(text: string): Process[];
export function processes(system: System): Process[];
export function untouchable(list: Process[], pid: number): Set<number>;
export function familyOf(list: Process[], sessions: Map<number, number | null>, never: Set<number>): Process[];
export function measure(
  system: System,
  procs: Process[],
  seen: Map<string | number, [number, number]> | null,
  elapsed: number,
  reading: Look,
): { ran: number; waited: number; seen: Map<string | number, [number, number]> };
export function byAutogroup(system: System): boolean;
export function give(system: System, procs: OwnProcess[], row: { nice: number | null; oom: number | null }, given: { nice: number; oom: number }[], autogroup: boolean): string | null;
export function parseLocks(text: string): { pid: number; waiters: number[] }[];
export function groupsOf(list: Process[], procs: OwnProcess[]): Id[];
export function classScript(procs: Pick<WindowsProcess, 'pid' | 'start'>[], nice: number): string;
export function windowsCommand(
  command: string[],
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
): { file: string; args: string[]; options?: SpawnOptions; error?: undefined } | { error: string };
export function patiently<T>(act: () => T, windows: boolean): T;
export function isTask(t: unknown): t is Task;
export function openRegistry(o: { uid: number; dir?: string }): Registry;
export function look(system: System, registry: Registry, now: number, times?: Times): { tasks: Task[]; ignored: string[]; list: Process[] };
export function parseRules(text: string): Rule[];
export function familiesOf(system: System, list: Process[], rules: Rule[], never: Set<number>): Process[][];
export function run(o: RunOptions, deps?: Deps): Promise<number>;
export function manage(o: { rules: string; minutes: number }, deps?: Deps): Promise<number>;
export function status(o: { rules: string | null }, deps?: Deps): Promise<Status>;
export function set(o: { task: string; priority: Priority }, deps?: Deps): string;
export function format(s: Status): string;
export function parseArgs(argv: string[]): Options;
export function main(argv: string[], deps?: Deps): Promise<number>;
