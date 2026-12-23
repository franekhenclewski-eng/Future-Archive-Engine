/**
 * The render-backend interface (ADR-046, docs/production/adr/ADR-046-render-backend-interface.md): what the render
 * stage, the job planner, the shot renderer and the backend QC checks ask of a backend, so that none of them names
 * one. A backend is a module of this folder and one entry of RENDER_BACKENDS (index.ts); everything it needs to know
 * about its tool (Blender, the browser, profiles, salts, its own run record) stays inside it.
 *
 * What stays outside, and why (ADR-046 "What stays outside"): the closed backend enums of the spec and the
 * configuration (src/core/config.ts, src/core/schema.ts), the scene contract (src/core/scene-contract.ts), the frame
 * library's backend table (src/lib/media/frames.ts), and the estimates and checks about one tool (estimate.ts,
 * resources.ts, preflight.ts).
 *
 * Limit: every backend receives its scene from the Three.js runtime (the scene contract is resolved and exported in
 * the browser), so every render job holds a chromium slot and the stage opens a browser session for it.
 */
import type { Logger } from '../../core/logger.js';
import type { RenderBackendName, RenderConfig } from '../../core/config.js';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { TimelineShot } from '../../core/timeline.js';
import type { RendererSupport } from '../../core/look/manifest.js';
import type { FootContactSummary } from '../../engines/character/index.js';
import type { QualityName } from '../../engines/render/index.js';
import type { RenderShotResult, RuntimeSession } from '../../engines/render/host/index.js';
import type { CheckResult } from '../../engines/qc/index.js';
import type { JobRetry, JobSlots } from '../jobs.js';
import type { FrameRange, RunContext } from '../run-context.js';
import type { FramePolicy, SerialSlot } from '../shot-render.js';
import type { ShotFrameSet, ShotState } from '../state.js';

/** The image features a backend may reproduce, in the look library's vocabulary (`native | approximate | none`). */
export const RENDER_FEATURES = ['motionBlur', 'depthOfField', 'volumetrics', 'denoising', 'ambientOcclusion', 'bounceLight', 'refraction', 'hair'] as const;
export type RenderFeature = (typeof RENDER_FEATURES)[number];

/** How a backend reproduces each feature on the production path: natively, approximately (a documented difference) or not at all. */
export type BackendCapabilities = Readonly<Record<RenderFeature, RendererSupport>>;

/** Whether a backend keeps its frames on disk before the encode: always, or as the run and the tier ask (`--frames`, config/render.json). */
export type FrameKeeping = 'always' | 'configurable';

/** What one render job of the backend holds (slots, memory) and how often it is tried (jobs.ts). */
export interface BackendJobNeeds {
  slots: Readonly<JobSlots>;
  retry: Readonly<JobRetry>;
}

/** The settings a tier renders with, flat and labelled by name (numbers, booleans, strings only). */
export interface BackendSettings {
  backend: RenderBackendName;
  quality: QualityName;
  /** the tier's profile as the backend names it, its published version when it has one, and its content hash */
  profile: { name: string; version?: string; hash: string };
  values: Readonly<Record<string, number | boolean | string>>;
}

/**
 * What planning decided for one shot: the backend that draws it, why that is not the backend the shot asked for
 * (when it is not), and the backend's own part of the plan (opaque to shared code: a Cycles plan carries its Blender,
 * device, profile and key salt).
 */
export interface ShotPlan {
  backend: RenderBackendName;
  fallback?: string;
}

/** What a backend's preparation returns: its part of the plan for the shots that asked for it, or why it cannot draw them. */
export type BackendPreparation<P extends ShotPlan = ShotPlan> = { plan: P } | { refused: string };

export interface BackendPrepareInput {
  spec: ProductionSpec;
  quality: QualityName;
  /** the shots that asked for this backend and that it can draw (its blockers are empty) */
  shots: string[];
  log: Logger;
  env: NodeJS.ProcessEnv;
  cfg: RenderConfig;
}

/** What QC needs from a shot's state record (ShotState in state.ts). */
export interface BackendShotRecord {
  backend?: RenderBackendName;
  fallback?: string;
  cycles?: { identities: Record<string, string>; contactMaxMm?: number | null; warnings: string[] };
  /** the shot's foot-contact measurement (docs/FOOT_CONTACT.md); the film check is the QC engine's `foot-contact` */
  footContact?: FootContactSummary;
}

/**
 * One shot to render, as the shot renderer hands it to a backend (renderOneShot, shot-render.ts): the run, the shot,
 * where the intermediate goes, how frames are treated, and the callbacks for progress, verification and journal events.
 */
export interface ShotRenderRequest {
  ctx: RunContext;
  shotId: string;
  shot: ShotSpec;
  timing: TimelineShot;
  /** the worker's browser session (the scene is resolved in the Three.js runtime for every backend) */
  session: RuntimeSession;
  /** output/<id>/shots/<quality>/<shot>.mp4 */
  outFile: string;
  /** kept frames (`png`) or frames streamed into the encoder (`none`), for this backend and run (frameModeFor) */
  frames: 'png' | 'none';
  /** the frame range of this shot (`render --shot S --frames a-b`), when the run has one */
  frameRange?: FrameRange;
  /** the run's frame policy (config/render.json `frames` with FRAME_RESUME_CAPABLE; tests override parts) */
  policy: FramePolicy;
  /** the run id as frame records and temporary names carry it */
  runTag: string;
  /** the shot's render key */
  key: string;
  /** the shared cinematic models of the shot (a backend whose `models` is true) */
  models?: Record<string, string>;
  log: Logger;
  /** the Blender slot of the run (the scheduler grants it before the job starts) */
  blender: SerialSlot;
  onFrame: (frame: number, total: number) => void;
  /** checks an encoded file (frame count, size); a backend calls it before its file replaces `outFile` */
  verify: (file: string) => Promise<void>;
  /** a journal event of the run (render-report material); never fails the shot */
  event: (event: Record<string, unknown>) => void;
}

/** One finished shot whose feet are measured again (measureFeet). */
export type FeetRequest = Pick<ShotRenderRequest, 'ctx' | 'shot' | 'timing' | 'key' | 'runTag' | 'models' | 'log'> & { session?: RuntimeSession };

/** The fields of ShotState a backend owns (its own run record, such as `cycles`); every other field is the shot renderer's. */
export type BackendRecord = Partial<
  Omit<ShotState, 'key' | 'file' | 'frames' | 'seconds' | 'msPerFrame' | 'errors' | 'renderedAt' | 'sha256' | 'width' | 'height' | 'scene' | 'framing' | 'backend' | 'fallback' | 'frameSet'>
>;

/** What a backend's render returns: the common result, the kept-frame record (when it kept frames) and its own record. */
export interface BackendRenderOutput {
  result: RenderShotResult;
  frameSet?: ShotFrameSet;
  record?: BackendRecord;
}

/** What of a shot a backend's key salt can depend on. */
export interface KeySaltInput {
  shot: Pick<ShotSpec, 'look' | 'tracks'>;
  /** the look of the whole production, which every shot is drawn with */
  look?: ProductionSpec['look'];
  /** the shared models that draw its characters (a backend with `models`) */
  models?: Record<string, string>;
}

/**
 * A render backend. Pure members (`capabilities`, `frames`, `job`, `models`, `settings`, `blockers`, `keySalt`,
 * `checks`) describe it; `prepare` probes the machine once per run; `render` draws one shot.
 */
export interface RenderBackend<P extends ShotPlan = ShotPlan> {
  readonly name: RenderBackendName;
  /** how people name it ("Three.js", "Cycles"); QC lists its shots under the label in lower case */
  readonly label: string;
  readonly capabilities: BackendCapabilities;
  readonly frames: FrameKeeping;
  readonly job: BackendJobNeeds;
  /** draws cinematic identities from the shared identity models (identity-models.ts); its shot keys then carry them */
  readonly models: boolean;
  /** the backend every shot falls back to: it draws any shot, needs no switch and no machine probe (one per registry) */
  readonly fallback?: boolean;
  /** an opt-in backend's switch for this session, and the reason a shot gets when it is off */
  readonly switch?: { on: (env: NodeJS.ProcessEnv, cfg: RenderConfig) => boolean; off: string };
  /** the settings of a tier (config/render.json for a configured backend) */
  settings(quality: QualityName, cfg?: RenderConfig): BackendSettings;
  /** what in a shot this backend cannot draw (pure; empty: it can draw the shot) */
  blockers(spec: ProductionSpec, shot: ShotSpec): string[];
  /** availability on this machine and the backend's part of the plan, once per run, for the shots that asked for it */
  prepare(input: BackendPrepareInput): Promise<BackendPreparation<P>>;
  /** what the backend adds to a shot's render key (visualShotKey); undefined adds nothing, so existing keys stay */
  keySalt(plan: P, extra: KeySaltInput): Record<string, unknown> | undefined;
  /** render one shot into `request.outFile` */
  render(request: ShotRenderRequest, plan: P): Promise<BackendRenderOutput>;
  /**
   * Measure the feet of a shot whose file is finished, without rendering it (a shot without a record, or with one of
   * other metrics); undefined: they could not be measured (the backend logs why). A backend that measures only what it
   * draws has no such call.
   */
  measureFeet?(request: FeetRequest): Promise<FootContactSummary | undefined>;
  /** measureFeet reads what the shot's render kept, not a page: no browser is opened for it (`session` is absent) */
  readonly feetFromKept?: boolean;
  /** the backend's QC checks over the shots of a film (it picks its own shots from the records) */
  checks(spec: ProductionSpec, shots: Readonly<Record<string, BackendShotRecord | undefined>>): CheckResult[];
}
