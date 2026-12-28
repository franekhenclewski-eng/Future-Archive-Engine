/** Types of scripts/lib/machine-load.mjs, for the TypeScript test that imports it (tests/machine-load.test.ts). */
import type { CpuInfo } from 'node:os';

export type Level = 'room' | 'busy' | 'overloaded';
export type Pressure = 'normal' | 'warn' | 'critical';
export interface Program {
  name: string;
  count: number;
  /** in cores: 1.5 is one and a half */
  cpu: number;
  /** bytes */
  memory: number;
}
export interface Reading {
  at: string;
  platform: string;
  cores: number;
  cpu: number | null;
  load: number[] | null;
  /** Windows only, which has no load: the threads that wait for a core */
  queue?: number | null;
  memory: { total: number; available: number | null; swapUsed: number | null; pressure: Pressure | null };
  disk: { used: number; free: number } | null;
  programs: Program[] | null;
  verdict: { level: Level; reasons: string[] };
}
export interface System {
  platform: string;
  tool(cmd: string, args: string[]): string | null;
  file(path: string): string;
  /** the target of a symbolic link */
  link(path: string): string;
}
export interface Options {
  mode: 'once' | 'watch' | 'wait';
  seconds: number;
  minutes: number;
  json: boolean;
}

export const GB: number;
export const LIMITS: {
  loadPerCore: { busy: number; overloaded: number };
  queuePerCore: { overloaded: number };
  cpu: { busy: number };
  memoryFreeGb: { busy: number; overloaded: number };
  disk: { usedShare: number; freeGb: number; overloadedFreeGb: number };
};
export function cpuShare(before: Pick<CpuInfo, 'times'>[], after: Pick<CpuInfo, 'times'>[]): number | null;
export function parseProcStat(text: string): Pick<CpuInfo, 'times'>[] | null;
export function parseMeminfo(text: string): { available: number | null; swapUsed: number | null };
export function parsePressure(text: string): Pressure | null;
export function parseVmStat(text: string, total: number): number | null;
export function parseSwapUsage(text: string): number | null;
export function parsePressureLevel(text: string): Pressure | null;
export function parsePs(text: string): { pid: number; cpu: number; memory: number; name: string }[];
export function parseStatSeconds(text: string): number | null;
export function topPrograms(processes: { name: string; cpu: number; memory: number }[], count?: number): Program[];
export function containerRoom(file: System['file']): { total: number; available: number } | null;
export function programName(exe: string | null, title: string): string;
export function verdict(r: Omit<Reading, 'verdict' | 'at' | 'platform' | 'programs'>): Reading['verdict'];
export interface WindowsProcess {
  pid: number;
  ppid: number;
  pgid: number;
  sid: number;
  /** milliseconds since 1601 */
  start: number;
  state: string;
  /** seconds */
  cpu: number;
  /** bytes */
  memory: number;
  /** base priority: 8 normal, 6 below normal, 4 idle */
  base: number;
  name: string;
}
export function windowsQuery(ms: number): string;
/** One look at the processes; `at`: seconds since 1601. */
export interface WindowsLook {
  at: number;
  processes: WindowsProcess[];
}
export function parseWindows(text: string): { looks: WindowsLook[]; queue: number | null; swapUsed: number | null };
export function between(looks: WindowsLook[]): WindowsProcess[] | null;
/** the System32 folder, and PowerShell in it */
export const WINDOWS_TOOLS: string;
export const POWERSHELL: string;
/** the arguments that let PowerShell run a script */
export function powershell(script: string): string[];
export function toolOptions(cmd: string): { encoding: 'utf8'; timeout: number; windowsHide: true; env: NodeJS.ProcessEnv };
export const SYSTEM: System;
/** `programs: false`: without the busiest programs (`programs` is null then), which cost the most to read */
export function readLoad(o?: { dir?: string; ms?: number; programs?: boolean; system?: System }): Promise<Reading>;
export function format(r: Reading): string;
export function formatLine(r: Reading): string;
export function parseArgs(argv: string[]): Options;
/** says it on `fd` through a program of its own; `during` gets the function that stops the message and returns the one that ends this */
export function tell(fd: number, line: string, ms: number, during?: (stop: () => void) => () => void): Promise<void>;
export function waitForRoom(o: {
  minutes: number;
  read: () => Promise<Pick<Reading, 'verdict'>>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
  onReading?: (r: never) => void;
}): Promise<boolean>;
