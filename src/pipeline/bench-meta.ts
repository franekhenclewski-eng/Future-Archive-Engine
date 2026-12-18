/**
 * Reproducibility metadata of a benchmark or reference run (docs/BENCHMARKING.md): what machine, what software, and
 * the fingerprints of everything that decides the pixels, so two runs in docs/benchmarks/history.jsonl can be compared
 * only when they are comparable, and a difference can be traced to the input that changed.
 *
 *   machine       CPU model and count, RAM, GPU (as detected; VRAM is not measurable without one), OS, and the load
 *                 average (1, 5, 15 min) when the record was taken: a timing taken on a busy machine says so
 *   software      commit (+ dirty flag), Node, Three.js, Blender, ffmpeg
 *   fingerprints  Three.js runtime sources, Cycles adapter sources + pinned assets + Blender (the cache key's facts),
 *                 config/render.json (profiles), package-lock.json (dependencies)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { REVISION as THREE_REVISION } from 'three';
import { paths } from '../core/paths.js';
import { ffmpegBin } from '../lib/media/ffmpeg.js';
import { cyclesAdapterFacts } from '../engines/cycles/index.js';
import { runtimeSourceHash } from '../engines/render/host/index.js';

export interface BenchMeta {
  machine: { cpus: number; cpuModel?: string; memoryGb: number; gpu: string; vram: string; os: string; loadAverage: number[] };
  software: { commit: string | null; dirty: boolean; node: string; threejs: string; blender: string | null; ffmpeg: string | null };
  fingerprints: { threejsRuntime: string; cyclesAdapter: Record<string, string> | null; renderConfig: string; lockfile: string };
}

const sha16 = (file: string) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16) : 'missing');

function tryRun(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** GPUs as the system reports them (nvidia-smi, else /dev/dri render nodes); 'none detected' otherwise. */
export function detectGpu(): string {
  const nv = tryRun('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader']);
  if (nv) return nv.split('\n').join('; ');
  const dri = fs.existsSync('/dev/dri') ? fs.readdirSync('/dev/dri').filter((f) => f.startsWith('renderD')) : [];
  return dri.length ? `${dri.length} DRI render node(s), model unknown` : 'none detected';
}

/** The 1, 5 and 15 minute load averages, two decimals. */
export function loadAverage(): number[] {
  return os.loadavg().map((x) => Math.round(x * 100) / 100);
}

export function benchMeta(blenderVersion: string | null): BenchMeta {
  const gpu = detectGpu();
  const commit = tryRun('git', ['rev-parse', '--short', 'HEAD']);
  return {
    machine: {
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      memoryGb: Math.round(os.totalmem() / 2 ** 30),
      gpu,
      vram: gpu === 'none detected' ? 'not measurable (no GPU)' : 'see gpu',
      os: `${os.type()} ${os.release()}`,
      loadAverage: loadAverage(),
    },
    software: {
      commit,
      dirty: (tryRun('git', ['status', '--porcelain']) ?? '').length > 0,
      node: process.version,
      threejs: THREE_REVISION,
      blender: blenderVersion,
      ffmpeg: tryRun(ffmpegBin(), ['-version'])?.split('\n')[0] ?? null,
    },
    fingerprints: {
      threejsRuntime: runtimeSourceHash(),
      cyclesAdapter: blenderVersion ? cyclesAdapterFacts(blenderVersion) : null,
      renderConfig: sha16(path.join(paths.root, 'config', 'render.json')),
      lockfile: sha16(path.join(paths.root, 'package-lock.json')),
    },
  };
}
