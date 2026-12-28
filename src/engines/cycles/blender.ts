/**
 * Locating and running Blender, and finding out what it can render on (CPU, GPU backends).
 *
 * Blender is an external program (GPL; its output is not covered by the GPL). It is never installed by this code:
 * `scripts/setup.sh --blender` documents the install, and `findBlender` only looks for it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { RenderConfig } from '../../core/config.js';
import { paths } from '../../core/paths.js';
import type { Logger } from '../../core/logger.js';
import { blenderForRole, type BlenderRole } from './blender-env.js';

export const PY_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'blender');

export interface BlenderInstall {
  path: string;
  version: string;
}

export function parseBlenderVersion(out: string): string | null {
  const m = /Blender (\d+)\.(\d+)(?:\.(\d+))?/.exec(out);
  return m ? `${m[1]}.${m[2]}.${m[3] ?? '0'}` : null;
}

export function versionAtLeast(v: string, min: string): boolean {
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

function candidates(cfg: RenderConfig, env: NodeJS.ProcessEnv, pinnedDir: string): string[] {
  const out: string[] = [];
  if (env.FAE_BLENDER) out.push(env.FAE_BLENDER);
  if (cfg.cycles.blender !== 'auto') out.push(cfg.cycles.blender);
  out.push(path.join(pinnedDir, 'blender'));
  for (const dir of (env.PATH ?? '').split(path.delimiter)) if (dir) out.push(path.join(dir, 'blender'));
  if (fs.existsSync('/opt'))
    for (const d of fs
      .readdirSync('/opt')
      .filter((n) => n.startsWith('blender-'))
      .sort()
      .reverse())
      out.push(path.join('/opt', d, 'blender'));
  return out;
}

/**
 * The Blender of a role (config/blender.json): an explicit choice (FAE_BLENDER, `cycles.blender`) is taken as it is,
 * as long as it meets `cycles.minVersion`, and an explicit choice that is missing or unusable gives null (no silent
 * fallback to another Blender); otherwise only the role's pinned version is accepted, wherever it is
 * installed. A newer or older Blender found on the machine is reported in `tried`, never used silently: every
 * recorded Cycles output belongs to one version. Null with the reasons when nothing qualifies.
 */
export function findBlender(cfg: RenderConfig, env: NodeJS.ProcessEnv = process.env, role: BlenderRole = 'production'): { install: BlenderInstall | null; tried: string[]; pinned: string } {
  const tried: string[] = [];
  const pin = blenderForRole(role);
  const explicit = new Set([env.FAE_BLENDER, cfg.cycles.blender !== 'auto' ? cfg.cycles.blender : undefined].filter(Boolean) as string[]);
  const seen = new Set<string>();
  // an explicit choice that cannot be used is an error, not a reason to take another Blender silently
  for (const p of explicit) {
    if (!fs.existsSync(p)) return { install: null, tried: [`${p} (${p === env.FAE_BLENDER ? 'FAE_BLENDER' : 'cycles.blender'}): does not exist`], pinned: pin.version };
  }
  for (const p of candidates(cfg, env, pin.dir)) {
    if (seen.has(p) || !fs.existsSync(p)) continue;
    seen.add(p);
    const r = spawnSync(p, ['--version'], { encoding: 'utf8', timeout: 60_000 });
    const v = parseBlenderVersion(r.stdout ?? '');
    if (!v) {
      tried.push(`${p}: no version output`);
      if (explicit.has(p)) return { install: null, tried, pinned: pin.version };
      continue;
    }
    if (!versionAtLeast(v, cfg.cycles.minVersion)) {
      tried.push(`${p}: ${v} < ${cfg.cycles.minVersion}`);
      if (explicit.has(p)) return { install: null, tried, pinned: pin.version };
      continue;
    }
    if (!explicit.has(p) && v !== pin.version) {
      tried.push(`${p}: ${v}, but role ${role} is pinned to ${pin.version} (config/blender.json)`);
      continue;
    }
    return { install: { path: p, version: v }, tried, pinned: pin.version };
  }
  return { install: null, tried, pinned: pin.version };
}

/**
 * Where built characters are cached between Blender processes (blender/builder.py, docs/PERFORMANCE.md "Scene-build
 * cache"). FAE_BUILD_CACHE overrides it; "0" turns the cache off (every build fresh, as before Part 4).
 */
export const BUILD_CACHE_DIR = () => path.join(paths.output, '_cache', 'blender-build');

/**
 * The environment of every Blender process. Headless Blender needs an EGL platform for Eevee/Workbench on machines
 * without a display (Cycles ignores it); the build cache directory is set unless the caller chose one or "0"; and
 * FAE_OUTPUT_DIR is the output directory of this process, where builder.py finds a record's `output/…` file.
 */
export const blenderEnv = (env: NodeJS.ProcessEnv = process.env) => ({
  ...env,
  EGL_PLATFORM: env.EGL_PLATFORM ?? 'surfaceless',
  FAE_BUILD_CACHE: env.FAE_BUILD_CACHE ?? BUILD_CACHE_DIR(),
  FAE_OUTPUT_DIR: paths.output,
});

export interface BlenderRun {
  /** Blender's exit code; -1 when it ended by a signal (an abort, the timeout) or was never started (`aborted`) */
  code: number;
  lines: string[];
  /** the signal of `runBlender`'s options ended this run: Blender was stopped (or, already aborted, never started) */
  aborted?: boolean;
  /** the signal Blender ended by, when it did (SIGTERM: it stopped when asked; SIGKILL: it had to be killed) */
  signal?: NodeJS.Signals;
}

/** After an abort, how long Blender has to end on SIGTERM before it is killed (SIGKILL), ms. */
export const BLENDER_KILL_GRACE_MS = 3_000;

const executableFile = (p: string) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * setpriv's arguments that run `command` with a parent-death signal, and only while this process lives. The kernel
 * sends the signal for a parent that ends after it was set; a parent that ended before that is noticed by the shell,
 * which starts with the signal already set: its parent is then no longer this process, and it ends without running
 * anything. Both execute the next program in their own place, so the pid stays the one that was started.
 */
const boundToStarter = (command: string[]): string[] => ['--pdeathsig', 'KILL', '--', '/bin/sh', '-c', '[ "$PPID" = "$0" ] && exec "$@"', String(process.pid), ...command];

/** `setpriv` (util-linux) when it can set a parent-death signal here, found once per process; null elsewhere. */
let setpriv: string | null | undefined;
function parentDeathWrapper(): string | null {
  if (setpriv !== undefined) return setpriv;
  setpriv = null;
  if (process.platform !== 'linux') return setpriv;
  const found = [...(process.env.PATH ?? '').split(path.delimiter), '/usr/bin', '/bin'].map((dir) => dir && path.join(dir, 'setpriv')).find((p) => p && executableFile(p));
  if (found && spawnSync(found, boundToStarter(['true']), { stdio: 'ignore', timeout: 10_000 }).status === 0) setpriv = found;
  return setpriv;
}

/**
 * The command that starts Blender so that it ends with the process that starts it. Node's exit and signal handlers
 * (runBlender) stop Blender when this process ends normally, but nothing runs when it is killed with SIGKILL
 * (`kill -9`, the OOM killer): Blender went on as an orphan and drew one more frame (X19 run R2: 7-10 s, one
 * unrecorded frame). On Linux, `setpriv --pdeathsig KILL` sets Blender's parent-death signal and then executes Blender
 * in its own place (the same pid and arguments), so the kernel kills Blender as soon as the thread that started it
 * ends, however it ends; when this process ended before the signal was set, no Blender starts (boundToStarter). Without
 * setpriv (not Linux, or an old util-linux), or for a program that is not an executable file (the spawn error stays the
 * one it was), Blender is started directly, as before.
 */
function blenderCommand(bin: string, args: string[]): [string, string[]] {
  const wrapper = parentDeathWrapper();
  return wrapper && executableFile(bin) ? [wrapper, boundToStarter([bin, ...args])] : [bin, args];
}

/**
 * Run a Python script in background Blender; `onLine` sees every stdout line as it arrives. `blend` is opened before the
 * script runs (none: Blender's factory scene), `threads` limits Blender's threads (none: Blender's choice). The one
 * place that starts Blender for work: a Blender started any other way outlives a killed runner
 * (tests/cycles-abort.test.ts).
 *
 * `signal` stops Blender: when it aborts while Blender runs, Blender is sent SIGTERM, and SIGKILL if it is still running
 * BLENDER_KILL_GRACE_MS later; the run resolves once Blender has ended, with `aborted: true` (never a rejection: the
 * caller decides what an abort means, and sees the lines Blender printed until then). A signal already aborted starts
 * no Blender. A Blender that has already exited when the signal aborts is not marked aborted.
 */
export function runBlender(
  bin: string,
  script: string,
  args: string[],
  opts: { log?: Logger; onLine?: (line: string) => void; timeoutMs?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; blend?: string; threads?: number } = {},
): Promise<BlenderRun> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return resolve({ code: -1, lines: [], aborted: true });
    const open = [...(opts.blend ? [opts.blend] : []), ...(opts.threads ? ['-t', String(opts.threads)] : [])];
    const [command, argv] = blenderCommand(bin, ['-b', '--factory-startup', ...open, '--python-exit-code', '1', '--python', script, '--', ...args]);
    const child = spawn(command, argv, { env: { ...blenderEnv(), ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    // a background Blender outlives its parent unless told otherwise: stop it when this process exits
    // (on exit, and on SIGINT/SIGTERM, which otherwise end Node without running exit handlers; a SIGKILL of this
    // process runs no handler at all, and there the parent-death signal of blenderCommand ends Blender)
    const stop = () => child.kill('SIGKILL');
    const onSignal = (sig: NodeJS.Signals) => {
      stop();
      process.exit(sig === 'SIGINT' ? 130 : 143);
    };
    process.once('exit', stop);
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const lines: string[] = [];
    let buf = '';
    const take = (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        lines.push(line);
        if (lines.length > 4000) lines.splice(0, 1000);
        opts.onLine?.(line);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = opts.timeoutMs ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs) : null;
    // the caller's abort: ask Blender to stop, then make it stop
    let aborted = false;
    let killTimer: NodeJS.Timeout | null = null;
    const onAbort = () => {
      if (child.exitCode !== null || child.signalCode !== null) return; // it ended already: nothing was interrupted
      aborted = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), BLENDER_KILL_GRACE_MS);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      process.off('exit', stop);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      opts.signal?.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (buf) lines.push(buf);
      resolve({ code: code ?? -1, lines, ...(aborted ? { aborted } : {}), ...(signal ? { signal } : {}) });
    });
  });
}

export interface HardwareReport {
  blender: string;
  cpu: { threads: number; model: string };
  /** GPU devices Cycles can use, by backend (OPTIX, CUDA, HIP, METAL, ONEAPI). Empty on a CPU-only machine. */
  gpus: Array<{ backend: string; name: string }>;
}

/** Ask Blender which Cycles devices exist (src/engines/cycles/blender/hardware.py). */
export async function detectHardware(bin: string): Promise<HardwareReport> {
  const r = await runBlender(bin, path.join(PY_DIR, 'hardware.py'), [], { timeoutMs: 120_000 });
  const line = r.lines.find((l) => l.startsWith('FAE_HARDWARE '));
  if (r.code !== 0 || !line) throw new Error(`hardware probe failed (exit ${r.code}): ${r.lines.slice(-5).join(' | ')}`);
  return JSON.parse(line.slice('FAE_HARDWARE '.length)) as HardwareReport;
}

/** GPU backends in order of preference (fastest first, as Blender documents them for each vendor). */
export const GPU_PREFERENCE = ['OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI'];

/** Resolve a requested device (auto | cpu | gpu) against what the machine has: "cpu" or "gpu:<BACKEND>". */
export function chooseDevice(requested: 'auto' | 'cpu' | 'gpu', hw: Pick<HardwareReport, 'gpus'>): string {
  const backend = GPU_PREFERENCE.find((b) => hw.gpus.some((g) => g.backend === b));
  if (requested === 'cpu') return 'cpu';
  if (requested === 'gpu' && !backend) throw new Error('device "gpu" requested but Blender found no GPU (OPTIX/CUDA/HIP/METAL/ONEAPI)');
  return backend ? `gpu:${backend}` : 'cpu';
}
