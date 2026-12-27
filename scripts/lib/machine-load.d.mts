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
  cpu: { busy: number };
  memoryFreeGb: { busy: number; overloaded: number };
  disk: { usedShare: number; freeGb: number; overloadedFreeGb: number };
};
export function cpuShare(before: Pick<CpuInfo, 'times'>[], after: Pick<CpuInfo, 'times'>[]): number | null;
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
export const SYSTEM: System;
/** `programs: false`: without the busiest programs (`programs` is null then), which cost the most to read */
export function readLoad(o?: { dir?: string; ms?: number; programs?: boolean; system?: System }): Promise<Reading>;
export function format(r: Reading): string;
export function formatLine(r: Reading): string;
export function parseArgs(argv: string[]): Options;
export function waitForRoom(o: {
  minutes: number;
  read: () => Promise<Pick<Reading, 'verdict'>>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
  onReading?: (r: never) => void;
}): Promise<boolean>;
