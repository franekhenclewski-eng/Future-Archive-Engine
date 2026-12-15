/** Thin, promise-based FFmpeg / FFprobe wrappers with stderr capture. */
import { spawn } from 'node:child_process';
import type { Writable } from 'node:stream';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** raw stdout, only with `binary` (stdout is then empty) */
  stdoutBuffer?: Buffer;
}

export function run(cmd: string, args: string[], opts: { input?: Buffer | string; allowFail?: boolean; binary?: boolean } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    const chunks: Buffer[] = [];
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => (opts.binary ? chunks.push(d) : (stdout += d)));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const r: RunResult = { code: code ?? -1, stdout, stderr, ...(opts.binary ? { stdoutBuffer: Buffer.concat(chunks) } : {}) };
      if (code !== 0 && !opts.allowFail) reject(new Error(`${cmd} exited ${code}\n${stderr.slice(-3000)}`));
      else resolve(r);
    });
    if (opts.input !== undefined) p.stdin.end(opts.input);
    else p.stdin.end();
  });
}

export const ffmpeg = (args: string[], opts?: { allowFail?: boolean }) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], opts);

/** Escape operator-supplied text for an FFmpeg drawtext filter value. */
export function escapeDrawtextText(text: string): string {
  return text
    .replace(/[\r\n]/g, ' ')
    .replace(/([\\':])/g, '\\$1')
    .replace(/%/g, '%%');
}

/** Start an ffmpeg process fed through stdin (frames, raw audio). */
export function ffmpegPipe(args: string[]): { stdin: Writable; done: Promise<RunResult> } {
  const p = spawn('ffmpeg', ['-hide_banner', '-y', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  p.stderr.on('data', (d) => {
    stderr += d;
    if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
  });
  const done = new Promise<RunResult>((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg exited ${code}\n${stderr.slice(-3000)}`));
      else resolve({ code: 0, stdout: '', stderr });
    });
  });
  return { stdin: p.stdin, done };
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
