/**
 * The run journal: output/<id>/runs/<runId>/ holds what a run reports about itself while it runs (progress, events,
 * its preflight report, its resolved configuration). It is evidence for a person and for `fae status`, never authority:
 * reuse is decided from content keys and verified files alone, so a journal lost with the container, or cut short by a
 * crash, never causes a wrong reuse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { headAndTail, outDir } from '../core/paths.js';
import { writeFileAtomic } from '../core/atomic-write.js';

/** The run a journal belongs to. */
export interface JournalRun {
  projectId: string;
  runId: string;
  journal: Journal;
}

/** The journal of one run: its directory, and when progress was last written (progress is written at most every 2 s). */
export interface Journal {
  dir: string;
  lastProgressAt: number;
}

/** How often progress.json is rewritten at most (ms), unless a write is forced. */
export const PROGRESS_INTERVAL_MS = 2_000;

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** output/<id>/runs/<runId>/ (a run id that cannot name one directory is refused). */
export function runDir(projectId: string, runId: string): string {
  if (!RUN_ID.test(runId) || runId.includes('..')) throw new Error(`not a run id: ${JSON.stringify(runId)}`);
  return path.join(outDir(projectId).runs, runId);
}

/** A run's journal; nothing is written until something is recorded in it. */
export function openJournal(projectId: string, runId: string): Journal {
  return { dir: runDir(projectId, runId), lastProgressAt: 0 };
}

function fileIn(run: JournalRun, name: string): string {
  if (!NAME.test(name) || name.includes('..')) throw new Error(`not a journal file name: ${JSON.stringify(name)}`);
  fs.mkdirSync(run.journal.dir, { recursive: true });
  return path.join(run.journal.dir, name);
}

/** Write `runs/<runId>/<name>` whole (atomically) as JSON. Returns the file. */
export function writeRunFile(run: JournalRun, name: string, value: unknown): string {
  const f = fileIn(run, name);
  writeFileAtomic(f, JSON.stringify(value, null, 2) + '\n');
  return f;
}

/** Append one event to `runs/<runId>/events.jsonl` (one JSON object per line, with the time it was recorded). */
export function appendEvent(run: JournalRun, event: Record<string, unknown>): void {
  const f = fileIn(run, 'events.jsonl');
  fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
}

/**
 * Write `runs/<runId>/progress.json` (atomically), at most every PROGRESS_INTERVAL_MS unless `force` (the first and the
 * last write of a run). Returns whether it wrote.
 */
export function writeProgress(run: JournalRun, progress: Record<string, unknown>, opts: { force?: boolean; now?: number } = {}): boolean {
  const now = opts.now ?? Date.now();
  if (!opts.force && now - run.journal.lastProgressAt < PROGRESS_INTERVAL_MS) return false;
  writeRunFile(run, 'progress.json', { at: new Date(now).toISOString(), ...progress });
  run.journal.lastProgressAt = now;
  return true;
}

// ------------------------------------------------------------------------------------------------ render report

/** The schema of runs/<runId>/render-report.json (ADR-043). */
export const RENDER_REPORT_SCHEMA = 'fae.render-report/1';

/** One shot of the run's tier, as the run left it. */
export interface RenderReportShot {
  shot: string;
  /** the backend that drew it (absent in the state: Three.js); null when the shot has no render at this tier */
  backend: 'threejs' | 'cycles' | null;
  /** why another backend than the spec asked drew it */
  fallback?: string;
  /** reused whole from the render cache (its key matched and its file verified) */
  cached: boolean;
  /** frames in the shot (rendered frames: editorial plus the transition handle) */
  frames: number;
  /** frames drawn by this run (0 for a cached shot) */
  framesRendered: number;
  /** kept frames reused by this run */
  framesReused: number;
  /**
   * frame files deleted before the render: for a shot rendered in this run, those its backend deleted when it prepared
   * the frames (unrecorded, damaged, of other inputs, or kept frames a tier that cannot resume renders again); for any
   * other shot, the kept frames the plan found stale or not resumable at this tier
   */
  framesDiscarded: number;
  /** how the shot's frames went to the encoder: kept as PNG files, or streamed */
  frameMode: 'png' | 'streamed' | null;
  msPerFrame: number | null;
  /** the summed resident memory of the run's processes while its job ran (MB; shared with the jobs beside it) */
  peakRssMB: number | null;
  /** attempts the job made in this run (0: cached, or not planned) */
  attempts: number;
  /** the render job's final state in this run, or `not-planned` */
  state: string;
  /** the last attempt's error, when the job failed */
  error?: string;
}

export interface RenderReport {
  schema: typeof RENDER_REPORT_SCHEMA;
  project: string;
  runId: string;
  quality: string;
  /** the run's status when the report was written (`running` for the copy written before the film is registered) */
  status: string;
  /** whether the run had ended when the report was written */
  ended: boolean;
  startedAt: string;
  finishedAt?: string;
  writtenAt: string;
  /** the resolved render configuration the run read (config/render.json), the quality profile and the run's options */
  config: { render: unknown; renderConfig: { version: string; hash: string } | null; profile: { version: string; hash: string } | null; options: unknown };
  shots: RenderReportShot[];
  /** every stage the run reached: its status and wall time (s) */
  stages: Record<string, { status: string; seconds?: number }>;
  render: {
    seconds: number;
    workers: number;
    limitedBy: string;
    framesRendered: number;
    /** frames drawn per second of the render stage's wall time; null when nothing was drawn */
    framesPerSecond: number | null;
    /** the highest summed resident memory sampled during the render stage (MB) */
    peakRssMB: number | null;
    /** per job kind: jobs, done, failed, and attempts beyond the first */
    jobs: Record<string, { count: number; done: number; failed: number; retries: number }>;
    /** jobs that waited for memory, and jobs started with less than they need */
    memoryWaits: number;
  };
  /** the film's encode, from the compose stage: frames and bytes of the film over the stage's wall time */
  encode: { frames: number; bytes: number; seconds: number; framesPerSecond: number; mbPerSecond: number; basis: string } | null;
  preflight: { ok: boolean; errors: number; warnings: number; reportSha256?: string } | null;
  downgrades: unknown[];
  resources: {
    cpu: { userSeconds: number; systemSeconds: number; childrenSeconds: number | null };
    /** the summed resident memory of the run's process tree (MB), sampled every 2 s; null off Linux */
    peakRssMB: number | null;
    stagePeakRssMB: Record<string, number>;
    /** the Node process's own peak (VmHWM) */
    nodePeakRssMB: number | null;
    samples: number;
    disk: { freeAtStart: number | null; freeMin: number | null; freeAtEnd: number | null; peakUsedBytes: number | null };
  };
  /** frame-determinism findings: a resume whose overlap frame differed, and re-rendered frames whose bytes changed */
  determinism: { seekNondeterministic: unknown[]; nondeterministic: unknown[] };
  /** what the report does not cover */
  limitations: string[];
}

/** What the run hands the report builder (all of it evidence the run holds already). */
export interface RenderReportInput {
  projectId: string;
  runId: string;
  quality: string;
  ended: boolean;
  entry: {
    status: string;
    startedAt: string;
    finishedAt?: string;
    stages: Record<string, { status: string; seconds?: number; detail?: string }>;
    preflight?: RenderReport['preflight'];
    downgrades?: unknown[];
    profile?: { version: string; hash: string };
    renderConfig?: { version: string; hash: string };
    options?: unknown;
    output?: { bytes: number };
  };
  /** the shots of the spec, in order, with their rendered frame counts */
  shots: Array<{ id: string; frames: number }>;
  /** state.json's shots of the run's tier */
  states: Record<string, { frames: number; msPerFrame: number; backend?: 'threejs' | 'cycles'; fallback?: string; frameSet?: { reused: number; rendered: number; discarded?: number } }>;
  renderStats: { rendered: string[]; cached: string[]; framesRendered: number; seconds: number; workers: number; limitedBy: string };
  /** the render stage's jobs.json (null: the stage did not run, or the file could not be read) */
  jobs: {
    jobs: Record<string, { kind: string; shot?: string; state: string; attempts: number; cached?: boolean; peakRssMB?: number; error?: { message?: string } }>;
    frames?: Record<string, { discard?: number }>;
    peakRssMB?: number;
  } | null;
  /** events.jsonl, parsed (lines that do not parse are left out) */
  events: Array<Record<string, unknown>>;
  /** config/render.json as the run read it */
  config: unknown;
  /** the film's frame count (the timeline's) */
  filmFrames: number;
  /**
   * the composed film's bytes, read from the file (before the film is registered the run's record has no output yet,
   * and the copy of the report the version keeps is written then); the record's output bytes win when there are some
   */
  filmBytes?: number;
  resources: {
    samples: number;
    peakRssMB: number | null;
    stagePeakRssMB: Record<string, number>;
    nodePeakRssMB: number | null;
    disk: { freeAtStart: number | null; freeMin: number | null; freeNow: number | null };
  } | null;
  cpu: { userSeconds: number; systemSeconds: number; childrenSeconds: number | null };
  now?: () => Date;
}

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

/**
 * The render report of a run (runs/<runId>/render-report.json): per shot the backend, fallback, frames rendered,
 * reused and discarded, ms per frame and peak memory; per stage the wall time; the render's throughput and jobs; the
 * film's encode throughput; the preflight summary; the downgrades; the run's CPU time, peak memory and disk use. Evidence
 * for a person and for refreshing config/render-benchmarks.json by hand, never authority.
 */
export function buildRenderReport(i: RenderReportInput): RenderReport {
  const jobs = i.jobs?.jobs ?? {};
  const byShot = new Map<string, (typeof jobs)[string]>();
  for (const j of Object.values(jobs)) if (j.kind === 'render-frames' && j.shot) byShot.set(j.shot, j);
  const cached = new Set(i.renderStats.cached);
  const rendered = new Set(i.renderStats.rendered);
  const shots: RenderReportShot[] = i.shots.map(({ id, frames }) => {
    const st = i.states[id];
    const job = byShot.get(id);
    const isCached = cached.has(id) || job?.cached === true;
    const thisRun = rendered.has(id) && !isCached;
    const fs_ = st?.frameSet;
    return {
      shot: id,
      backend: st ? (st.backend ?? 'threejs') : null,
      ...(st?.fallback ? { fallback: st.fallback } : {}),
      cached: isCached,
      frames,
      framesRendered: thisRun ? (fs_ ? fs_.rendered : (st?.frames ?? 0)) : 0,
      framesReused: thisRun && fs_ ? fs_.reused : 0,
      // the backend saw the folder (an orphaned writer's unrecorded frame, a key change the plan cannot check); the plan
      // only its records
      framesDiscarded: thisRun && fs_?.discarded !== undefined ? fs_.discarded : (i.jobs?.frames?.[id]?.discard ?? 0),
      frameMode: st ? (fs_ ? 'png' : 'streamed') : null,
      msPerFrame: st ? round(st.msPerFrame, 1) : null,
      peakRssMB: job?.peakRssMB ?? null,
      attempts: job?.attempts ?? 0,
      state: job?.state ?? 'not-planned',
      ...(job?.state === 'failed' && job.error?.message ? { error: headAndTail(job.error.message, 500) } : {}),
    };
  });
  const kinds: RenderReport['render']['jobs'] = {};
  for (const j of Object.values(jobs)) {
    const k = (kinds[j.kind] ??= { count: 0, done: 0, failed: 0, retries: 0 });
    k.count++;
    if (j.state === 'done') k.done++;
    if (j.state === 'failed') k.failed++;
    k.retries += Math.max(0, j.attempts - 1);
  }
  const compose = i.entry.stages.compose;
  const bytes = i.entry.output?.bytes ?? i.filmBytes;
  const encode =
    compose?.status === 'done' && compose.seconds && compose.seconds > 0 && bytes && i.filmFrames > 0
      ? {
          frames: i.filmFrames,
          bytes,
          seconds: round(compose.seconds),
          framesPerSecond: round(i.filmFrames / compose.seconds),
          mbPerSecond: round(bytes / 2 ** 20 / compose.seconds, 3),
          basis: 'the compose stage: the film frames and bytes over its wall time (the stage also draws captions and graphics and mixes the sound in)',
        }
      : null;
  const r = i.resources;
  const disk = r?.disk ?? { freeAtStart: null, freeMin: null, freeNow: null };
  const limitations = [
    'transfer seconds are not part of a run: they are recorded with each delivery receipt in the catalogue',
    'peak memory is the sum of the resident memory of the run process and its children, sampled every 2 s: a peak between samples is missed, and shared pages are counted once per process',
    "a job's peak memory is the whole process tree while it ran, shared with the jobs that ran beside it",
    'frames discarded are, for a shot rendered in this run, the frame files its backend deleted before or during the render (its last attempt only), else those the plan found stale or not resumable',
    'peak disk use is the drop in free space on the output disk while the run ran: other writers on the same disk count too',
    'CPU time of child processes counts only those that ended and were waited for: the processes a browser starts (renderer, GPU) count only as far as the browser waited for them, so a browser render is undercounted',
  ];
  if (!i.ended) limitations.push('written before the film was registered: the run had not ended (the run journal holds the final report)');
  if (!i.jobs) limitations.push('no jobs.json: the render stage did not run, or its journal could not be read');
  return {
    schema: RENDER_REPORT_SCHEMA,
    project: i.projectId,
    runId: i.runId,
    quality: i.quality,
    status: i.entry.status,
    ended: i.ended,
    startedAt: i.entry.startedAt,
    ...(i.entry.finishedAt ? { finishedAt: i.entry.finishedAt } : {}),
    writtenAt: (i.now?.() ?? new Date()).toISOString(),
    config: { render: i.config ?? null, renderConfig: i.entry.renderConfig ?? null, profile: i.entry.profile ?? null, options: i.entry.options ?? null },
    shots,
    stages: Object.fromEntries(Object.entries(i.entry.stages).map(([k, v]) => [k, { status: v.status, ...(v.seconds !== undefined ? { seconds: round(v.seconds) } : {}) }])),
    render: {
      seconds: round(i.renderStats.seconds),
      workers: i.renderStats.workers,
      limitedBy: i.renderStats.limitedBy,
      framesRendered: i.renderStats.framesRendered,
      framesPerSecond: i.renderStats.framesRendered > 0 && i.renderStats.seconds > 0 ? round(i.renderStats.framesRendered / i.renderStats.seconds, 3) : null,
      peakRssMB: i.jobs?.peakRssMB ?? r?.stagePeakRssMB.render ?? null,
      jobs: kinds,
      memoryWaits: i.events.filter((e) => e.type === 'memory').length,
    },
    encode,
    preflight: i.entry.preflight ?? null,
    downgrades: i.entry.downgrades ?? [],
    resources: {
      cpu: { userSeconds: round(i.cpu.userSeconds), systemSeconds: round(i.cpu.systemSeconds), childrenSeconds: i.cpu.childrenSeconds === null ? null : round(i.cpu.childrenSeconds) },
      peakRssMB: r?.peakRssMB ?? null,
      stagePeakRssMB: r?.stagePeakRssMB ?? {},
      nodePeakRssMB: r?.nodePeakRssMB ?? null,
      samples: r?.samples ?? 0,
      disk: {
        freeAtStart: disk.freeAtStart,
        freeMin: disk.freeMin,
        freeAtEnd: disk.freeNow,
        peakUsedBytes: disk.freeAtStart !== null && disk.freeMin !== null ? Math.max(0, disk.freeAtStart - disk.freeMin) : null,
      },
    },
    determinism: {
      seekNondeterministic: i.events.filter((e) => e.type === 'frames.seek-nondeterministic').map(({ at: _at, type: _t, ...rest }) => rest),
      nondeterministic: i.events.filter((e) => e.type === 'frames.nondeterministic').map(({ at: _at, type: _t, ...rest }) => rest),
    },
    limitations,
  };
}

/** A run's jobs.json and events.jsonl, read for its report (what cannot be read is left out: evidence only). */
export function readRunJournal(run: JournalRun): { jobs: RenderReportInput['jobs']; events: RenderReportInput['events'] } {
  let jobs: RenderReportInput['jobs'] = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(run.journal.dir, 'jobs.json'), 'utf8')) as RenderReportInput['jobs'];
    if (j && typeof j === 'object' && j.jobs && typeof j.jobs === 'object') jobs = j;
  } catch {
    // no render stage, or a file cut short
  }
  const events: RenderReportInput['events'] = [];
  let text = '';
  try {
    text = fs.readFileSync(path.join(run.journal.dir, 'events.jsonl'), 'utf8');
  } catch {
    // none
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as unknown;
      if (e && typeof e === 'object' && !Array.isArray(e)) events.push(e as Record<string, unknown>);
    } catch {
      // a line cut short by a crash
    }
  }
  return { jobs, events };
}

/** Write runs/<runId>/render-report.json (atomically). Returns the file. */
export function writeRenderReport(run: JournalRun, report: RenderReport): string {
  return writeRunFile(run, 'render-report.json', report);
}
