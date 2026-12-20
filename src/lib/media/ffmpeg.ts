/**
 * Thin, promise-based FFmpeg / FFprobe wrappers with stderr capture.
 *
 * FFmpeg is a separate executable, never linked or bundled: the system build (or FAE_FFMPEG / FAE_FFPROBE) is started
 * as a process. Every call site resolves the binary through ffmpegBin() / ffprobeBin() (or through run(), which maps the
 * names `ffmpeg` and `ffprobe`), so one variable switches every use.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { outputTail, withoutLocalPaths } from '../../core/paths.js';

/** an environment variable's value, or undefined when it is unset or blank */
const envBin = (name: string, env: NodeJS.ProcessEnv) => (env[name]?.trim() ? env[name]!.trim() : undefined);

/** The ffmpeg executable: FAE_FFMPEG (read on every call), else `ffmpeg` on PATH. */
export function ffmpegBin(env: NodeJS.ProcessEnv = process.env): string {
  return envBin('FAE_FFMPEG', env) ?? 'ffmpeg';
}

/** The ffprobe executable: FAE_FFPROBE (read on every call), else `ffprobe` on PATH. */
export function ffprobeBin(env: NodeJS.ProcessEnv = process.env): string {
  return envBin('FAE_FFPROBE', env) ?? 'ffprobe';
}

/** The executable to start for `cmd`: the configured ffmpeg / ffprobe for those two names, anything else as given. */
export function toolBin(cmd: string): string {
  return cmd === 'ffmpeg' ? ffmpegBin() : cmd === 'ffprobe' ? ffprobeBin() : cmd;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** raw stdout, only with `binary` (stdout is then empty) */
  stdoutBuffer?: Buffer;
}

/** Run `cmd` (`ffmpeg` and `ffprobe` resolve through ffmpegBin / ffprobeBin) and collect its output. */
export function run(cmd: string, args: string[], opts: { input?: Buffer | string; allowFail?: boolean; binary?: boolean } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(toolBin(cmd), args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    const chunks: Buffer[] = [];
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => (opts.binary ? chunks.push(d) : (stdout += d)));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const r: RunResult = { code: code ?? -1, stdout, stderr, ...(opts.binary ? { stdoutBuffer: Buffer.concat(chunks) } : {}) };
      if (code !== 0 && !opts.allowFail) reject(new Error(`${cmd} exited ${code}\n${outputTail(stderr, 3000)}`));
      else resolve(r);
    });
    // a child that exits before it has read its input fails this write (EPIPE): its exit, above, is the result, and
    // a stream error without a listener would end the Node process
    p.stdin.on('error', () => undefined);
    if (opts.input !== undefined) p.stdin.end(opts.input);
    else p.stdin.end();
  });
}

export const ffmpeg = (args: string[], opts?: { allowFail?: boolean }) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], opts);

/**
 * Escape a value for one option of a filter written in an FFmpeg filtergraph (`-filter_complex`, `-vf`, lavfi):
 * both levels of FFmpeg's filtergraph escaping, first for the filter's option list (`\`, `'` and the separator `:`),
 * then for the graph (`\`, `'`, `[`, `]`, `,` and `;`). Whitespace is escaped at both levels too, so none is trimmed.
 * The filter receives the value unchanged, whatever it contains.
 *
 * For values a filter takes as data, such as a file path. Never for drawtext's `text`, which drawtext expands once
 * more (`%{...}`, `\`): text is drawn from a file (drawtextFromFile, withLabelFiles).
 */
export function escapeFilterValue(value: string): string {
  const option = value.replace(/[\\': \t\n\r]/g, '\\$&');
  return option.replace(/[\\'[\],; \t\n\r]/g, '\\$&');
}

/**
 * A drawtext filter that draws the contents of `textfile` as they are (`expansion=none`: no `%{...}`, no `\`
 * sequences). `fontfile` and `textfile` are escaped for the filtergraph. `style` is the rest of the options (position,
 * size, colours): the caller's own fixed text, never user text.
 */
export function drawtextFromFile(fontfile: string, textfile: string, style: string): string {
  return `drawtext=fontfile=${escapeFilterValue(fontfile)}:textfile=${escapeFilterValue(textfile)}:expansion=none${style ? `:${style}` : ''}`;
}

/**
 * Run `fn` with each label written to its own file in a new private temporary directory (mode 0700, files 0600), to
 * draw it with drawtextFromFile, and remove the directory afterwards, also when `fn` fails. Text from a spec reaches
 * FFmpeg only as the content of such a file, never as filtergraph syntax: quotes, `:`, `%`, `\` and anything that
 * reads like a filter option are drawn as written. A label is one line: each character drawtext breaks a line at (`\n`,
 * `\r`, `\f`, `\v`) becomes a space, and so does NUL, which would end the text drawtext reads.
 */
export async function withLabelFiles<T>(labels: readonly string[], fn: (files: string[]) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-labels-'));
  try {
    const files = labels.map((label, i) => {
      const file = path.join(dir, `label-${i}.txt`);
      fs.writeFileSync(file, label.replace(/[\0\n\r\f\v]/g, ' '), { mode: 0o600, flag: 'wx' });
      return file;
    });
    return await fn(files);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Start an ffmpeg process fed through stdin (frames, raw audio). Feed it with `write`, end the input with
 * `stdin.end()` and await `done`.
 *
 * An encoder that exits before its input ended (a full disk, a kill, a binary that does not start) fails the caller:
 * `write` rejects with the encoder's own error, which is `done`'s (the exit code and the end of its output, or the
 * error of the start), or `ffmpeg exited before its input ended` when the encoder exited 0. It never ends the Node
 * process: `done` is observed here, so an exit nobody awaits yet is not an unhandled rejection, and the pipe's own
 * error (EPIPE) has a listener. Waiting for 'drain' is not a way to feed it: a pipe whose reader has exited never
 * drains.
 */
export function ffmpegPipe(args: string[]): { stdin: Writable; done: Promise<RunResult>; write: (chunk: Uint8Array) => Promise<void> } {
  const p = spawn(ffmpegBin(), ['-hide_banner', '-y', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  p.stderr.on('data', (d) => {
    stderr += d;
    if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
  });
  const done = new Promise<RunResult>((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg exited ${code}\n${outputTail(stderr, 3000)}`));
      else resolve({ code: 0, stdout: '', stderr });
    });
  });
  done.catch(() => undefined); // observed; every later await of `done` still rejects
  p.stdin.on('error', () => undefined); // reported by `write`, with the encoder's reason
  /** Resolves once the chunk is in the pipe (a slow encoder slows its caller); rejects once the encoder has exited. */
  const write = (chunk: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      p.stdin.write(chunk, (e) => {
        if (!e) return resolve();
        // the write failed because the encoder is gone: its exit says why (an exit 0 is still an input cut short)
        void done.then(() => reject(new Error(`ffmpeg exited before its input ended: ${e.message}`)), reject);
      });
    });
  return { stdin: p.stdin, done, write };
}

export interface ProbeStream {
  index: number;
  codec_type: 'video' | 'audio' | string;
  codec_name: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_aspect_ratio?: string;
  display_aspect_ratio?: string;
  sample_rate?: string;
  channels?: number;
  duration?: string;
  nb_frames?: string;
  start_time?: string;
  bit_rate?: string;
}

export interface ProbeResult {
  streams: ProbeStream[];
  format: { duration?: string; size?: string; bit_rate?: string; format_name?: string; start_time?: string };
}

export async function probe(file: string): Promise<ProbeResult> {
  const r = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  return JSON.parse(r.stdout) as ProbeResult;
}

export function parseRate(r?: string): number {
  if (!r) return 0;
  const [a, b] = r.split('/').map(Number);
  return b ? a / b : a;
}

export async function hasFfmpeg(): Promise<boolean> {
  try {
    await run('ffmpeg', ['-version']);
    await run('ffprobe', ['-version']);
    return true;
  } catch {
    return false;
  }
}

/** The ffmpeg build that encodes: what an encoding record keeps, so a film says which encoder made it. */
export interface EncoderInfo {
  /** the executable as configured (FAE_FFMPEG or `ffmpeg`), with local directories written as in committed records */
  path: string;
  /** the first line of `ffmpeg -version` */
  version: string;
  /** the first 16 hex digits of the SHA-256 of `ffmpeg -buildconf` (identifies the build's configuration) */
  buildconfHash: string;
  /** configured with --enable-gpl: the binary is GPL (libx264, libx265 inside) */
  gpl: boolean;
  /** configured with --enable-nonfree: the binary may not be redistributed */
  nonfree: boolean;
  /** the licence the configuration gives the binary */
  license: 'GPL-2.0-or-later' | 'GPL-3.0-or-later' | 'LGPL-2.1-or-later' | 'LGPL-3.0-or-later' | 'nonfree (unredistributable)';
}

/** The licence of an ffmpeg build from its configure flags (FFmpeg's LICENSE.md rules). */
export function ffmpegLicense(buildconf: string): EncoderInfo['license'] {
  const has = (flag: string) => new RegExp(`(^|\\s)${flag}(\\s|$)`, 'm').test(buildconf);
  if (has('--enable-nonfree')) return 'nonfree (unredistributable)';
  const v3 = has('--enable-version3');
  if (has('--enable-gpl')) return v3 ? 'GPL-3.0-or-later' : 'GPL-2.0-or-later';
  return v3 ? 'LGPL-3.0-or-later' : 'LGPL-2.1-or-later';
}

/** Parse `ffmpeg -version` and `ffmpeg -buildconf` output into an EncoderInfo for `bin`. */
export function parseEncoderInfo(bin: string, version: string, buildconf: string): EncoderInfo {
  const flags = buildconf.replace(/\s+/g, ' ');
  return {
    path: withoutLocalPaths(bin),
    version: version.split('\n')[0].trim(),
    buildconfHash: crypto.createHash('sha256').update(buildconf).digest('hex').slice(0, 16),
    gpl: /(^|\s)--enable-gpl(\s|$)/.test(flags),
    nonfree: /(^|\s)--enable-nonfree(\s|$)/.test(flags),
    license: ffmpegLicense(buildconf),
  };
}

const encoders = new Map<string, Promise<EncoderInfo>>();

/** The build of the configured ffmpeg (once per binary and process). Fails when ffmpeg cannot be started. */
export function encoderInfo(bin = ffmpegBin()): Promise<EncoderInfo> {
  let info = encoders.get(bin);
  if (!info) {
    info = (async () => {
      const [v, b] = await Promise.all([run(bin, ['-hide_banner', '-version']), run(bin, ['-hide_banner', '-buildconf'])]);
      return parseEncoderInfo(bin, v.stdout, b.stdout);
    })();
    info.catch(() => encoders.delete(bin));
    encoders.set(bin, info);
  }
  return info;
}

/**
 * ffmpeg arguments that stack images into `out`, top to bottom (`v`) or left to right (`h`). The vstack and hstack
 * filters refuse fewer than two inputs ("out of range [2 - …]"), so a single image is written as it is.
 */
export function stackArgs(files: readonly string[], out: string, direction: 'v' | 'h' = 'v'): string[] {
  if (files.length === 0) throw new Error('stackArgs: no image to stack');
  const inputs = files.flatMap((f) => ['-i', f]);
  if (files.length === 1) return [...inputs, out];
  return [...inputs, '-filter_complex', `${files.map((_, i) => `[${i}:v]`).join('')}${direction}stack=inputs=${files.length}`, out];
}
