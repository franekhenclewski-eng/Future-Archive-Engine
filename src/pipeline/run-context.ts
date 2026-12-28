/**
 * The contracts of a production run: its stages, its options, its result, and the context every stage module
 * (stages/*.ts) works on. runner.ts runs the stages in order; each stage reads what earlier stages left in the context
 * and adds its own result.
 */
import type { ProductionSpec } from '../core/schema.js';
import type { RenderBackendName } from '../core/config.js';
import type { Timeline } from '../core/timeline.js';
import type { Logger } from '../core/logger.js';
import type { outDir } from '../core/paths.js';
import type { QualityName, QualityProfile } from '../engines/render/index.js';
import type { SoundtrackResult } from '../engines/audio/index.js';
import type { LayoutBox } from '../engines/editing/index.js';
import type { QcReport } from '../engines/qc/index.js';
import type { BackendPlan } from './backends.js';
import type { CharacterPreparation } from './character-production.js';
import type { RunContinuity } from './character-qc.js';
import type { PolicyDecision } from './policy.js';
import type { HistoryEntry } from './production.js';
import type { PipelineState } from './state.js';
import type { Journal } from './journal.js';

/**
 * The stages in the order a run goes through them. `bodies` runs only for a cast with a generated body (stages/bodies.ts);
 * when it measures one, `validate` and `preflight` run again on the measured foot before anything is drawn.
 */
export const STAGES = ['validate', 'script-approval', 'preflight', 'bodies', 'runtime', 'framing', 'render', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval'] as const;
export type StageName = (typeof STAGES)[number];

/** Frames of one shot, both inclusive, counted from 0 (`render --frames 40-47`). */
export interface FrameRange {
  first: number;
  last: number;
}

export interface RunOptions {
  quality: QualityName;
  workers?: number;
  /** Force re-render of these shots (or all if true). */
  force?: boolean | string[];
  /** Record script approval for the current spec (the operator — a person — explicitly passed --yes). */
  approveScript?: { by: string };
  /** Explicit narration provider for this run (e.g. "flite" for a scratch draft). Final quality refuses scratch voices. */
  narration?: string;
  /** Render only these shots (with stopAfter 'render'); others are left as they are. */
  only?: string[];
  stopAfter?: StageName;
  log?: Logger;
  /** Keep the rendered frames (`png`) or stream them into the encoder (`none`); default: config/render.json frames. */
  frames?: 'png' | 'none';
  /** Re-render only these frames of the selected shot (`render --shot S --frames a-b`). */
  frameRange?: FrameRange;
  /** Mix the soundtrack (`mix`, the default) or make a film without one (`none`). */
  audio?: 'mix' | 'none';
  /** The run this one resumes (`fae resume`). */
  resumeOf?: string;
  /** Aborts the run (a cancel request). */
  signal?: AbortSignal;
}

export interface RunResult {
  status: 'succeeded' | 'failed' | 'awaiting-approval' | 'stopped';
  finalFile?: string;
  report?: QcReport;
  runId: string;
  logFile: string;
}

/** One finding of the dependency checks before rendering. */
export interface PreflightFinding {
  id: string;
  area: string;
  severity: 'error' | 'warn' | 'info';
  subject?: string;
  detail: string;
  remedy?: string;
  data?: unknown;
}

/** What the preflight stage found: its findings, and whether any of them blocks the run. */
export interface PreflightOutcome {
  checks: PreflightFinding[];
  blocking: boolean;
}

/** The script-approval stage's decision: the narration policy's, and whether the script is approved. */
export type RunDecision = PolicyDecision & { scriptApproved: boolean };

/** Where the render time of a run went (timing.json, HistoryEntry.timing). */
export interface RenderStats {
  rendered: string[];
  cached: string[];
  framesRendered: number;
  seconds: number;
  workers: number;
  limitedBy: string;
}

/**
 * What a run planner may know about a shot's kept frames (frames/<quality>/<shot>/), without changing them: null when
 * the shot has no frame manifest (nothing kept; render it whole).
 */
export interface FrameInspectionSummary {
  /** frames in the shot */
  total: number;
  /** recorded frames that match the key and can be reused */
  reusable: number;
  /** frames to render: missing or unusable */
  missing: number[];
  /** frames whose render failed before */
  failed: number[];
  /** the manifest was made for another key: every kept frame is discarded */
  stale: boolean;
}

/** The frame inspection a planner is given (injected: a planner never reads the disk itself). `backend`: a registered name. */
export type InspectFrames = (q: { shot: string; quality: QualityName; backend: RenderBackendName; key: string; total: number; width: number; height: number }) => FrameInspectionSummary | null;

/** No kept frames anywhere: every shot is rendered whole (the behaviour before kept frames). */
export const NO_FRAME_INSPECTION: InspectFrames = () => null;

export interface RunContext {
  projectId: string;
  runId: string;
  spec: ProductionSpec;
  timeline: Timeline;
  /** the quality profile of opts.quality */
  quality: QualityProfile;
  opts: RunOptions;
  dirs: ReturnType<typeof outDir>;
  log: Logger;
  logFile: string;
  /** this run's entry in production.json (written when the run ends) */
  entry: HistoryEntry;
  state: PipelineState;
  signal?: AbortSignal;
  journal: Journal;
  /** where the render time went */
  renderStats: RenderStats;
  // filled in by the stages, in order
  decision?: RunDecision;
  /** the spec the soundtrack is built from (the narration override applied) */
  audioSpec?: ProductionSpec;
  preflight?: PreflightOutcome;
  runtimeHash?: string;
  backends?: BackendPlan;
  /** the run's characters through the production contract (stage render, prepareCharacters; runs/<runId>/characters.json) */
  characters?: CharacterPreparation;
  /** what QC's continuity check was computed from: the facts, the run's records and what was merged into them (stage qc) */
  continuity?: RunContinuity;
  shotFiles?: string[];
  sound?: SoundtrackResult;
  subs?: { assFile: string; boxes: LayoutBox[] };
  finalFile?: string;
  report?: QcReport;
}

/** A stage of the run that needed something an earlier stage provides. */
export function needs<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`run context: ${what} is not set (a stage ran out of order)`);
  return value;
}
