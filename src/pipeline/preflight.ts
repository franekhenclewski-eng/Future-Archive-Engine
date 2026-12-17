/**
 * Pre-render dependency checks (docs/production/adr/ADR-038-preflight.md).
 *
 * `preflight(spec, opts, env, probes)` checks, before the first frame, what a run will need: the spec and its format,
 * the policy, ffmpeg and its encoders/filters/muxers, Chromium, the render backends and Blender, generated bodies and
 * identity models, the narration provider, fonts and their licences, the output directory, disk and memory, and the
 * protection of the ARCHIVE productions. It runs as the `preflight` stage of every run and as `fae preflight`.
 *
 * Rules:
 *  - **Every check runs.** Nothing stops at the first problem: the report lists every finding with a remedy.
 *  - **Scoped to the stages the run reaches** (`stopAfter`, `--shot`): a check for a stage the run never reaches is
 *    `info` ("not needed: the run stops after render"), never an error. CI's `render <archive-001> --shot S01` runs
 *    offline without a narration model and never reaches the audio stage.
 *  - **Errors only for what would fail later anyway**: a missing tool or capability, a policy refusal, an unavailable
 *    narration provider, an unwritable output directory, a measured disk shortfall, a spec the validator refuses.
 *    Everything new that could be a false positive is a warning (fallbacks, bounds, memory, the ARCHIVE notice).
 *  - **Probes are injected**, so tests need no tool and no network; `defaultProbes` reads this machine.
 *  - Reading only: preflight writes nothing but a probe file it removes again (output.writable); the stage writes the
 *    report to output/<id>/runs/<runId>/preflight.json.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { cinematicIdentitiesEnabled, cyclesEnabled, loadRenderConfig, loadSeriesConfig, type RenderConfig, type SeriesConfig } from '../core/config.js';
import { PROTECTED_PRODUCTIONS } from '../core/delivery.js';
import { buildTimeline } from '../core/timeline.js';
import { outDir, paths, projectDir } from '../core/paths.js';
import { DELIVERY_LEVEL, frameMacroblocks } from '../lib/media/encoding.js';
import { encoderInfo, run, type EncoderInfo } from '../lib/media/ffmpeg.js';
import { ffmpegCapabilities, hasCapability, type CapabilityKind, type FfmpegCapabilities } from '../lib/media/capabilities.js';
import { QUALITY, WORKER_MEMORY_MB, type QualityName } from '../engines/render/index.js';
import { runtimeBuildCurrent } from '../engines/render/host/index.js';
import { validateSpec } from '../engines/story/index.js';
import { castCharacter, characters } from '../engines/character/index.js';
import { findBlender, identityAsset, identityAssetReady, type BlenderRole } from '../engines/cycles/index.js';
import { getProvider } from '../engines/audio/index.js';
import { MODELS, modelCached } from '../integrations/models/index.js';
import { STAGES, type FrameRange, type PreflightFinding, type PreflightOutcome, type StageName } from './run-context.js';
import { decideRun } from './policy.js';
import { engineStatus } from './engines.js';
import { cyclesCandidates, planBackends } from './backends.js';
import { availableMemoryMB, planWorkers } from './cache.js';
import { inspectGeneratedBody, type GeneratedBodyInspection } from './generated-bodies.js';
import { loadRecord, scriptHash, type Downgrade } from './production.js';
import { loadBenchmarks, type RenderBenchmarks } from './estimate.js';
import { checkDisk, diskPlan, freeBytes, type DiskPlan } from './resources.js';
import { shotFile } from './state.js';
import { finalFileOf } from './stages/compose.js';
import { assertFrameOptionsAvailable } from './shot-render.js';
import { assertAudioOptionsAvailable } from './stages/audio.js';

export type PreflightArea = 'spec' | 'policy' | 'tools' | 'renderer' | 'characters' | 'audio' | 'disk' | 'memory' | 'output' | 'resume' | 'protection';

/** One finding. A check may give several (one per cast member, say), each with its subject. */
export interface PreflightCheck extends PreflightFinding {
  id: string;
  area: PreflightArea;
  severity: 'error' | 'warn' | 'info';
  subject?: string;
  detail: string;
  remedy?: string;
  data?: unknown;
}

/** How an item of the brief's dependency list is resolved: by which checks, or why it does not apply. */
export interface BriefCoverage {
  item: string;
  checks: string[];
  status: 'checked' | 'n/a';
  note?: string;
}

/**
 * The brief's dependency items and what resolves each, stated honestly: textures and simulation data do not apply to
 * this pipeline (they are reported as n/a, not as passed), and the character contract check is absent until the
 * character workstream provides it.
 */
export const BRIEF_COVERAGE: readonly BriefCoverage[] = Object.freeze([
  { item: 'required assets, environment assets', checks: ['spec.valid'], status: 'checked', note: 'catalog anchors, props, environments, looks and cast, through the validator' },
  {
    item: 'character configurations',
    checks: ['characters.bodies', 'characters.identities'],
    status: 'checked',
    note: 'the character contract (prepareCharacter of the character workstream) does not exist yet: not checked, not passed',
  },
  { item: 'rig dependencies', checks: ['renderer.blender', 'characters.bodies'], status: 'checked', note: 'pinned Blender per role; the generated bodies’ C1/C4 gates' },
  { item: 'animation data', checks: ['spec.valid'], status: 'checked', note: 'catalog actions and controls, through the validator' },
  { item: 'materials', checks: ['spec.valid', 'renderer.backends'], status: 'checked', note: 'looks and material presets through the validator; what Cycles cannot draw through the backend plan' },
  { item: 'textures', checks: [], status: 'n/a', note: 'n/a (procedural): the content is procedural, there are no texture files to resolve' },
  { item: 'simulation data', checks: ['characters.flags'], status: 'n/a', note: 'no production stage uses simulation data: the production flags are off' },
  { item: 'cameras', checks: ['spec.valid'], status: 'checked', note: 'lens ranges and shot grammar through the validator; where characters land, in the framing stage after the runtime build' },
  { item: 'render settings', checks: ['spec.format', 'tools.ffmpeg', 'tools.ffmpeg.caps', 'tools.chromium', 'renderer.backends'], status: 'checked' },
  { item: 'output destinations', checks: ['output.writable', 'disk.space'], status: 'checked' },
  { item: 'audio assets', checks: ['audio.narration', 'audio.asr', 'audio.fonts'], status: 'checked' },
]);

/** The ffmpeg version line docs/DEPENDENCIES.md pins (major.minor); another version is a warning. */
export const FFMPEG_PIN = '6.1';

/** A project id as the spec schema allows it (src/core/schema.ts): lower-case words joined by single hyphens. */
const PROJECT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Why `id` cannot name a project, or null. A project id names one directory under the projects tree and one under the
 * output tree; an id with a path separator, `..` or anything else the spec schema refuses would resolve outside them.
 */
export function projectIdProblem(id: string | undefined): string | null {
  if (id === undefined || id === '') return 'no project id given';
  if (PROJECT_ID.test(id)) return null;
  if (/[/\\]/.test(id) || id.split(/[/\\]/).includes('..') || id === '.' || id === '..')
    return `"${id}" is not a project id: it is a path (a project id names one directory, and this one would resolve outside the projects and output trees)`;
  return `"${id}" is not a project id (lower-case letters and digits in words joined by single hyphens, as the spec's id)`;
}

/** Throw unless `id` is a project id (projectIdProblem). Returns it. */
export function assertProjectId(id: string | undefined): string {
  const problem = projectIdProblem(id);
  if (problem) throw new Error(problem);
  return id!;
}

/** Whether the delivery encode's H.264 level holds this frame size at this rate (macroblocks a frame and a second). */
export function fpsLevelOk(width: number, height: number, fps: number): boolean {
  const mbs = frameMacroblocks(width, height);
  return mbs <= DELIVERY_LEVEL.maxFrameMacroblocks && mbs * fps <= DELIVERY_LEVEL.maxMacroblocksPerSecond;
}

/** The last stage a run with these options reaches: `stopAfter`, `render` for `--shot`, else the end. */
export function lastStage(opts: { stopAfter?: StageName; only?: string[] }): StageName {
  return opts.stopAfter ?? (opts.only ? 'render' : STAGES[STAGES.length - 1]);
}

/** Whether a run that ends at `last` reaches `stage`. */
export function reaches(last: StageName, stage: StageName): boolean {
  return STAGES.indexOf(stage) <= STAGES.indexOf(last);
}

/** One ffmpeg capability a run needs, and the stage that needs it. */
export interface CapabilityNeed {
  kind: CapabilityKind;
  name: string;
  stage: StageName;
  for: string;
}

/** What every run needs from ffmpeg, by stage (the filters scripts/setup.sh also checks). */
export const FFMPEG_NEEDS: readonly CapabilityNeed[] = Object.freeze([
  { kind: 'encoder', name: 'libx264', stage: 'render', for: 'shot intermediates and the film (H.264)' },
  { kind: 'muxer', name: 'mp4', stage: 'render', for: 'shot intermediates and the film' },
  { kind: 'filter', name: 'ebur128', stage: 'audio', for: 'loudness of the mix' },
  { kind: 'encoder', name: 'aac', stage: 'compose', for: 'the film’s soundtrack' },
  { kind: 'filter', name: 'subtitles', stage: 'compose', for: 'burnt-in captions' },
  { kind: 'filter', name: 'xfade', stage: 'compose', for: 'transitions' },
  { kind: 'encoder', name: 'png', stage: 'qc', for: 'the QC waveform and contact sheets' },
  { kind: 'filter', name: 'blackdetect', stage: 'qc', for: 'QC black frames' },
  { kind: 'filter', name: 'signalstats', stage: 'qc', for: 'QC exposure' },
  { kind: 'filter', name: 'astats', stage: 'qc', for: 'QC audio levels' },
  { kind: 'filter', name: 'showwavespic', stage: 'qc', for: 'the QC waveform' },
] as CapabilityNeed[]);

/** What the scratch narration provider (flite) needs from ffmpeg. */
export const FLITE_NEEDS: readonly CapabilityNeed[] = Object.freeze([
  { kind: 'filter', name: 'flite', stage: 'audio', for: 'the flite scratch voice' },
  { kind: 'filter', name: 'atempo', stage: 'audio', for: 'the flite scratch voice' },
  { kind: 'filter', name: 'rubberband', stage: 'audio', for: 'the flite scratch voice' },
] as CapabilityNeed[]);

/** What a ProRes master needs (asked for by `outputs.master`; the master itself is a later package). */
export const MASTER_NEEDS: readonly CapabilityNeed[] = Object.freeze([
  { kind: 'encoder', name: 'prores_ks', stage: 'compose', for: 'the ProRes master' },
  { kind: 'muxer', name: 'mov', stage: 'compose', for: 'the ProRes master' },
] as CapabilityNeed[]);

/** What the run asks for. */
export interface PreflightOptions {
  quality: QualityName;
  /** the project id the run was started with (default: the spec's id) */
  projectId?: string;
  stopAfter?: StageName;
  only?: string[];
  workers?: number;
  narration?: string;
  frames?: 'png' | 'none';
  frameRange?: FrameRange;
  audio?: 'mix' | 'none';
  /** whether the script is approved for this spec (default: read from production.json) */
  scriptApproved?: boolean;
  /** outputs besides the film (a preview, a ProRes master) */
  outputs?: { preview?: boolean; master?: boolean };
}

/** Everything preflight reads from the machine. Injected, so tests need no tool and no network. */
export interface PreflightProbes {
  validate(spec: ProductionSpec): Array<{ severity: 'error' | 'warning'; message: string; shot?: string }>;
  /** problems of the configured engine set (config/engines.json) */
  engines(): string[];
  encoder(): Promise<EncoderInfo | { error: string }>;
  /** the first line of `ffprobe -version`, or null when ffprobe cannot be started */
  ffprobe(): Promise<string | null>;
  capabilities(): Promise<FfmpegCapabilities | { error: string }>;
  chromium(): Promise<{ path: string; exists: boolean } | { error: string }>;
  runtimeCurrent(): boolean;
  /** the backend of every shot, with the reason a shot falls back; `error` when the plan itself fails */
  backends(spec: ProductionSpec, quality: QualityName, env: NodeJS.ProcessEnv): Promise<{ shots: Record<string, { backend: 'threejs' | 'cycles'; fallback?: string }>; error?: string }>;
  blender(role: BlenderRole, env: NodeJS.ProcessEnv): { install: { path: string; version: string } | null; tried: string[]; pinned: string };
  generatedBody(member: { id: string; body: string }): GeneratedBodyInspection | { error: string };
  identityReady(spec: ProductionSpec, castId: string): boolean;
  productionFlags(): Promise<Record<string, boolean>>;
  narration(provider: string, projectDir: string): Promise<boolean>;
  asrCached(): boolean;
  /** the font files in assets/fonts and the licence files in assets/fonts/licenses */
  fonts(): { fonts: string[]; licences: string[] };
  /** null when a file can be written, synced, renamed and removed in `dir`; else why not */
  writable(dir: string): string | null;
  freeBytes(dir: string): number | null;
  memoryMB(): number;
  cpus(): number;
  scriptApproved(projectId: string, spec: ProductionSpec): boolean;
  /** sizes of this project's files at this quality that exist now */
  existing(projectId: string, quality: QualityName): { shots: Record<string, number>; film?: number };
  bench(): RenderBenchmarks;
  renderConfig(): RenderConfig;
  seriesNarration(): SeriesConfig['narration'];
}

const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 300);

/** Write, fsync, rename and remove a probe file in `dir` (created when missing). */
function probeWritable(dir: string): string | null {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const a = path.join(dir, `.preflight-probe.${tag}.fae-tmp`);
  const b = path.join(dir, `.preflight-probe.${tag}.renamed.fae-tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(a, 'w');
    try {
      fs.writeSync(fd, 'fae preflight probe\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(a, b);
    fs.unlinkSync(b);
    return null;
  } catch (e) {
    for (const f of [a, b]) fs.rmSync(f, { force: true });
    return errorOf(e);
  }
}

const statSize = (f: string) => {
  const st = fs.statSync(f, { throwIfNoEntry: false });
  return st?.isFile() ? st.size : undefined;
};

/** The probes of this machine. */
export const defaultProbes: PreflightProbes = {
  validate: (spec) => validateSpec(spec),
  engines: () => engineStatus().problems.map((p) => `${p.engine}: ${p.message}`),
  encoder: async () => {
    try {
      return await encoderInfo();
    } catch (e) {
      return { error: errorOf(e) };
    }
  },
  ffprobe: async () => {
    try {
      return (await run('ffprobe', ['-version'])).stdout.split('\n')[0].trim();
    } catch {
      return null;
    }
  },
  capabilities: async () => {
    try {
      return await ffmpegCapabilities();
    } catch (e) {
      return { error: errorOf(e) };
    }
  },
  chromium: async () => {
    try {
      const { chromium } = await import('playwright');
      const p = chromium.executablePath();
      return { path: p, exists: fs.existsSync(p) };
    } catch (e) {
      return { error: errorOf(e) };
    }
  },
  runtimeCurrent: () => runtimeBuildCurrent(),
  backends: async (spec, quality, env) => {
    try {
      const plan = await planBackends(spec, quality, new Logger('preflight', { quiet: true }), env);
      return { shots: Object.fromEntries(Object.entries(plan.shots).map(([id, b]) => [id, b.backend === 'threejs' ? { backend: 'threejs', ...(b.fallback ? { fallback: b.fallback } : {}) } : { backend: 'cycles' }])) };
    } catch (e) {
      return { shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])), error: errorOf(e) };
    }
  },
  blender: (role, env) => {
    const f = findBlender(loadRenderConfig(), env, role);
    return { install: f.install, tried: f.tried, pinned: f.pinned };
  },
  generatedBody: (member) => {
    try {
      return inspectGeneratedBody(member);
    } catch (e) {
      return { error: errorOf(e) };
    }
  },
  identityReady: (spec, castId) => {
    const def = castCharacter(spec, castId);
    return !!def && identityAssetReady(identityAsset(def));
  },
  productionFlags: async () => {
    const [deformation, physics, motion, detail, character] = await Promise.all([
      import('../engines/deformation/index.js'),
      import('../engines/physics/index.js'),
      import('../engines/motion/index.js'),
      import('../engines/character-detail/index.js'),
      import('../engines/character/index.js'),
    ]);
    return {
      PRODUCTION_STAGES_USE_DEFORMATION: deformation.PRODUCTION_STAGES_USE_DEFORMATION,
      PRODUCTION_STAGES_USE_GARMENT_PHYSICS: physics.PRODUCTION_STAGES_USE_GARMENT_PHYSICS,
      PRODUCTION_STAGES_USE_MOTION: motion.PRODUCTION_STAGES_USE_MOTION,
      PRODUCTION_STAGES_USE_CHARACTER_DETAIL: detail.PRODUCTION_STAGES_USE_CHARACTER_DETAIL,
      PRODUCTION_RENDERERS_DRAW_APPEARANCE: character.PRODUCTION_RENDERERS_DRAW_APPEARANCE,
    };
  },
  narration: async (provider, dir) => (await getProvider(provider, dir)).available(),
  asrCached: () => modelCached(MODELS.whisper),
  fonts: () => {
    const list = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => fs.statSync(path.join(d, f)).isFile()) : []);
    return { fonts: list(paths.fonts).filter((f) => /\.(otf|ttf)$/i.test(f)), licences: list(path.join(paths.fonts, 'licenses')) };
  },
  writable: probeWritable,
  freeBytes,
  memoryMB: () => availableMemoryMB(),
  cpus: () => os.cpus().length,
  scriptApproved: (projectId, spec) => loadRecord(projectId).approvals.script?.hash === scriptHash(spec),
  existing: (projectId, quality) => {
    const dirs = outDir(projectId);
    const found: { shots: Record<string, number>; film?: number } = { shots: {}, film: statSize(finalFileOf({ projectId, opts: { quality }, dirs })) };
    const shotsDir = path.join(dirs.shots, quality);
    for (const f of fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir) : []) {
      const m = /^(S\d{2})\.mp4$/.exec(f);
      const size = m ? statSize(shotFile(dirs.shots, quality, m[1])) : undefined;
      if (m && size !== undefined) found.shots[m[1]] = size;
    }
    return found;
  },
  bench: () => loadBenchmarks(),
  renderConfig: () => loadRenderConfig(),
  seriesNarration: () => loadSeriesConfig().narration,
};

/** The report of one preflight (output/<id>/runs/<runId>/preflight.json, `fae preflight --json`). */
export interface PreflightReport extends PreflightOutcome {
  schema: 'fae.preflight/1';
  project: string;
  quality: QualityName;
  at: string;
  /** the last stage the run reaches; a check for a later stage is info ("not needed") */
  stopsAfter: StageName;
  checks: PreflightCheck[];
  blocking: boolean;
  counts: { error: number; warn: number; info: number };
  plan: { backends: Record<string, 'threejs' | 'cycles'>; frames: 'png' | 'none'; audio: 'mix' | 'none'; narration: string; workers: number; shots: string[] };
  disk: DiskPlan & { free: number | null };
  coverage: readonly BriefCoverage[];
}

const NOT_NEEDED = (last: StageName) => `not needed: the run stops after ${last}`;

/** Remedies for a narration provider that is not available. */
function narrationRemedy(provider: string, quality: QualityName, audioNoneAvailable: boolean): string {
  const alternatives = [
    ...(quality !== 'final' ? ['--narration flite for a scratch draft (labelled scratch; never allowed at final)'] : []),
    ...(audioNoneAvailable ? ['--audio none (a film without a soundtrack; never approvable)'] : []),
  ];
  const fix =
    provider === 'kokoro'
      ? 'npm run fae -- models fetch (downloads the local Kokoro model once, free; needs the network, so FAE_OFFLINE must be unset)'
      : provider === 'file'
        ? 'put the recorded takes into the project’s voice/ folder'
        : provider === 'flite'
          ? 'an ffmpeg built with libflite (the Ubuntu package has it)'
          : `"${provider}" is not connected (a paid provider needs the owner's explicit approval)`;
  return [fix, ...alternatives].join('; or ');
}

/** Run every check. Never throws for a finding: a check whose probe fails reports that as a warning. */
export async function preflight(spec: ProductionSpec, opts: PreflightOptions, env: NodeJS.ProcessEnv = process.env, probes: PreflightProbes = defaultProbes, now = new Date()): Promise<PreflightReport> {
  const projectId = opts.projectId ?? spec.id;
  const quality = opts.quality;
  const last = lastStage(opts);
  const reached = (stage: StageName) => reaches(last, stage);
  const checks: PreflightCheck[] = [];
  const add = (c: PreflightCheck) => checks.push(c);
  const cfg = probes.renderConfig();
  const selected = spec.shots.filter((s) => !opts.only || opts.only.includes(s.id)).map((s) => s.id);
  const provider = opts.narration ?? spec.voice.provider;
  const frames = opts.frames ?? cfg.frames.persist[quality];
  const audio = opts.audio ?? 'mix';
  const idOk = !projectIdProblem(projectId);
  // the output directory of a project id that is not one is never touched
  const outBase = idOk ? outDir(projectId).base : undefined;
  /** run a check; a probe that throws is reported (never as passed), and the other checks still run */
  const guard = async (id: string, area: PreflightArea, fn: () => Promise<void> | void) => {
    try {
      await fn();
    } catch (e) {
      add({ id, area, severity: 'warn', detail: `the check could not run: ${errorOf(e)}` });
    }
  };
  /** a check for a stage the run does not reach: info, without probing */
  const scoped = (id: string, area: PreflightArea, stage: StageName) => {
    if (reached(stage)) return true;
    add({ id, area, severity: 'info', detail: NOT_NEEDED(last) });
    return false;
  };
  const blenderCache = new Map<BlenderRole, ReturnType<PreflightProbes['blender']>>();
  const blender = (role: BlenderRole) => {
    if (!blenderCache.has(role)) blenderCache.set(role, probes.blender(role, env));
    return blenderCache.get(role)!;
  };

  // ------------------------------------------------------------------ spec
  await guard('spec.id', 'spec', () => {
    const problem = projectIdProblem(projectId);
    if (problem) add({ id: 'spec.id', area: 'spec', severity: 'error', subject: projectId, detail: problem, remedy: 'name the project by its id (projects/<id> or testbeds/<id>)' });
    else if (projectId !== spec.id) add({ id: 'spec.id', area: 'spec', severity: 'warn', subject: projectId, detail: `the project directory is "${projectId}" but the spec's id is "${spec.id}"` });
    else add({ id: 'spec.id', area: 'spec', severity: 'info', subject: projectId, detail: 'a project id' });
  });
  let issues: ReturnType<PreflightProbes['validate']> = [];
  await guard('spec.valid', 'spec', () => {
    issues = probes.validate(spec);
    const errors = issues.filter((i) => i.severity === 'error' && !i.message.startsWith('format '));
    const warnings = issues.filter((i) => i.severity === 'warning').length;
    if (errors.length)
      add({
        id: 'spec.valid',
        area: 'spec',
        severity: 'error',
        detail: `${errors.length} validation error(s): ${errors
          .slice(0, 5)
          .map((i) => `${i.shot ? `${i.shot} ` : ''}${i.message}`)
          .join('; ')}${errors.length > 5 ? '; …' : ''}`,
        remedy: `fix the spec (npm run fae -- validate ${projectId})`,
        data: { errors: errors.map((i) => i.message), warnings },
      });
    else add({ id: 'spec.valid', area: 'spec', severity: 'info', detail: `valid (${warnings} warning(s), see npm run fae -- validate ${projectId})` });
  });
  await guard('spec.format', 'spec', () => {
    const { width, height, fps } = spec.format;
    const problems = issues.filter((i) => i.severity === 'error' && i.message.startsWith('format ')).map((i) => i.message);
    if (!fpsLevelOk(width, height, fps))
      problems.push(`${width}x${height} at ${fps} fps is ${frameMacroblocks(width, height) * fps} macroblocks a second, more than H.264 level ${DELIVERY_LEVEL.level} allows (${DELIVERY_LEVEL.maxMacroblocksPerSecond})`);
    if (problems.length) add({ id: 'spec.format', area: 'spec', severity: 'error', detail: problems.join('; '), remedy: 'set spec.format to 1080x1920 (9:16) at a whole frame rate from 24 to 60' });
    else
      add({
        id: 'spec.format',
        area: 'spec',
        severity: 'info',
        detail: `${width}x${height} at ${fps} fps: the aspect every tier renders, even sides, within H.264 level ${DELIVERY_LEVEL.level} (${frameMacroblocks(width, height) * fps} macroblocks a second)`,
      });
  });

  // ------------------------------------------------------------------ policy
  await guard('policy.script', 'policy', () => {
    if (!scoped('policy.script', 'policy', 'script-approval')) return;
    const approved = opts.scriptApproved ?? probes.scriptApproved(projectId, spec);
    const d = decideRun({ quality, scriptApproved: approved, specProvider: spec.voice.provider, override: opts.narration, narration: probes.seriesNarration() });
    if (!d.allowed)
      add({
        id: 'policy.script',
        area: 'policy',
        severity: 'error',
        detail: d.reason!,
        remedy: !approved && quality === 'final' ? `read projects/${projectId}/script.md, then npm run fae -- approve ${projectId} script` : 'use a narration provider the series allows at this quality (config/series.json narration)',
      });
    else if (d.warnings.length) add({ id: 'policy.script', area: 'policy', severity: 'warn', detail: d.warnings.join('; ') });
    else add({ id: 'policy.script', area: 'policy', severity: 'info', detail: `script approved; narration "${d.provider}" allowed at ${quality}` });
  });
  await guard('policy.options', 'policy', () => {
    try {
      assertFrameOptionsAvailable(opts);
      assertAudioOptionsAvailable(opts);
      add({ id: 'policy.options', area: 'policy', severity: 'info', detail: `frames ${frames}, audio ${audio}` });
    } catch (e) {
      add({ id: 'policy.options', area: 'policy', severity: 'error', detail: errorOf(e), remedy: 'run without that option' });
    }
  });
  await guard('engines.compat', 'policy', () => {
    const problems = probes.engines();
    if (problems.length) add({ id: 'engines.compat', area: 'policy', severity: 'error', detail: problems.join('; '), remedy: 'fix config/engines.json (npm run fae -- engines)' });
    else add({ id: 'engines.compat', area: 'policy', severity: 'info', detail: 'the configured engine set is compatible' });
  });

  // ------------------------------------------------------------------ tools
  await guard('tools.ffmpeg', 'tools', async () => {
    const [info, probe] = await Promise.all([probes.encoder(), probes.ffprobe()]);
    const missing = [...('error' in info ? [`ffmpeg cannot be started: ${info.error}`] : []), ...(probe === null ? ['ffprobe cannot be started'] : [])];
    if (missing.length) {
      add({ id: 'tools.ffmpeg', area: 'tools', severity: 'error', detail: missing.join('; '), remedy: 'install ffmpeg 6.1 (scripts/setup.sh), or set FAE_FFMPEG and FAE_FFPROBE' });
      return;
    }
    const e = info as EncoderInfo;
    const line = e.version.replace(/\s+Copyright.*$/, '');
    const version = /ffmpeg version n?(\d+)\.(\d+)/.exec(e.version);
    const data = { version: e.version, buildconfHash: e.buildconfHash, license: e.license, gpl: e.gpl, nonfree: e.nonfree };
    if (!version || `${version[1]}.${version[2]}` !== FFMPEG_PIN)
      add({ id: 'tools.ffmpeg', area: 'tools', severity: 'warn', detail: `${line}: not the ffmpeg ${FFMPEG_PIN} that docs/DEPENDENCIES.md pins (outputs may differ)`, data });
    else add({ id: 'tools.ffmpeg', area: 'tools', severity: 'info', detail: `${line} (${e.license}, build ${e.buildconfHash})`, data });
  });
  await guard('tools.ffmpeg.caps', 'tools', async () => {
    const needs = [...FFMPEG_NEEDS, ...(provider === 'flite' && audio !== 'none' ? FLITE_NEEDS : []), ...(opts.outputs?.master ? MASTER_NEEDS : [])];
    const wanted = needs.filter((n) => reached(n.stage));
    if (!wanted.length) {
      add({ id: 'tools.ffmpeg.caps', area: 'tools', severity: 'info', detail: NOT_NEEDED(last) });
      return;
    }
    const caps = await probes.capabilities();
    if ('error' in caps) {
      add({ id: 'tools.ffmpeg.caps', area: 'tools', severity: 'error', detail: `the encoders, filters and muxers of ffmpeg cannot be listed: ${caps.error}`, remedy: 'install ffmpeg 6.1 (scripts/setup.sh)' });
      return;
    }
    const missing = wanted.filter((n) => !hasCapability(caps, n.kind, n.name));
    const later = needs.filter((n) => !reached(n.stage)).map((n) => n.name);
    if (missing.length)
      add({
        id: 'tools.ffmpeg.caps',
        area: 'tools',
        severity: 'error',
        detail: `ffmpeg lacks ${missing.map((n) => `${n.kind} ${n.name} (${n.stage}: ${n.for})`).join(', ')}`,
        remedy: 'an ffmpeg with libx264, libass, libflite and rubberband (the Ubuntu 24.04 package; scripts/setup.sh checks it), or FAE_FFMPEG',
        data: { missing: missing.map((n) => n.name) },
      });
    else add({ id: 'tools.ffmpeg.caps', area: 'tools', severity: 'info', detail: `all ${wanted.length} needed: ${wanted.map((n) => n.name).join(', ')}${later.length ? ` (not needed by this run: ${later.join(', ')})` : ''}` });
  });
  await guard('tools.chromium', 'tools', async () => {
    if (!scoped('tools.chromium', 'tools', 'framing')) return;
    const c = await probes.chromium();
    if ('error' in c) add({ id: 'tools.chromium', area: 'tools', severity: 'error', detail: `Playwright's Chromium cannot be located: ${c.error}`, remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
    else if (!c.exists) add({ id: 'tools.chromium', area: 'tools', severity: 'error', detail: `Playwright's Chromium is missing (${c.path})`, remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
    else add({ id: 'tools.chromium', area: 'tools', severity: 'info', detail: 'Playwright’s Chromium is installed' });
  });

  // ------------------------------------------------------------------ renderer
  await guard('renderer.runtime', 'renderer', () => {
    if (!scoped('renderer.runtime', 'renderer', 'runtime')) return;
    add({ id: 'renderer.runtime', area: 'renderer', severity: 'info', detail: probes.runtimeCurrent() ? 'the runtime bundle is current' : 'the runtime bundle will be rebuilt in stage runtime (its sources changed, or it was never built)' });
  });
  const backends: Record<string, 'threejs' | 'cycles'> = Object.fromEntries(spec.shots.map((s) => [s.id, 'threejs' as const]));
  await guard('renderer.backends', 'renderer', async () => {
    if (!scoped('renderer.backends', 'renderer', 'render')) return;
    const plan = await probes.backends(spec, quality, env);
    for (const [id, b] of Object.entries(plan.shots)) backends[id] = b.backend;
    if (plan.error) {
      add({ id: 'renderer.backends', area: 'renderer', severity: 'error', detail: plan.error, remedy: 'set FAE_CYCLES_DEVICE / cycles.device to auto or cpu on a machine without a GPU' });
      return;
    }
    const fallbacks = selected.filter((id) => plan.shots[id]?.fallback);
    const by = (b: string) => selected.filter((id) => backends[id] === b).join(', ') || '—';
    if (fallbacks.length) {
      const downgrades: Downgrade[] = fallbacks.map((id) => ({ kind: 'backend-fallback', subject: id, requested: 'cycles', used: 'threejs', reason: plan.shots[id].fallback! }));
      add({
        id: 'renderer.backends',
        area: 'renderer',
        severity: 'warn',
        detail: `${fallbacks.map((id) => `${id} falls back to Three.js: ${plan.shots[id].fallback}`).join('; ')} (a downgrade)`,
        data: { downgrades },
      });
    } else add({ id: 'renderer.backends', area: 'renderer', severity: 'info', detail: `three.js: ${by('threejs')}; cycles: ${by('cycles')}` });
  });
  // generated bodies (the render stage generates a missing one, with the `generation` Blender)
  const bodies: GeneratedBodyInspection[] = [];
  await guard('characters.bodies', 'characters', () => {
    const members = spec.cast.filter((m) => m.body);
    if (!members.length) {
      add({ id: 'characters.bodies', area: 'characters', severity: 'info', detail: 'no generated body in the cast' });
      return;
    }
    if (!scoped('characters.bodies', 'characters', 'render')) return;
    for (const m of members) {
      const r = probes.generatedBody({ id: m.id, body: m.body! });
      if ('error' in r) {
        add({ id: 'characters.bodies', area: 'characters', severity: 'error', subject: m.id, detail: `the character spec ${m.body} cannot be read: ${r.error}`, remedy: 'fix cast[].body' });
        continue;
      }
      bodies.push(r);
      if (r.refused.length)
        add({
          id: 'characters.bodies',
          area: 'characters',
          severity: 'error',
          subject: m.id,
          detail: `generated body ${m.body} fails ${r.refused.join(', ')}: a production never draws it`,
          remedy: 'change the character spec until the body passes C1 and C4 (npm run fae -- character …)',
        });
      else if (r.state === 'to-generate') add({ id: 'characters.bodies', area: 'characters', severity: 'info', subject: m.id, detail: `will be generated in stage render (about 25 s, Blender role generation)` });
      else if (r.c10Fails) add({ id: 'characters.bodies', area: 'characters', severity: 'warn', subject: m.id, detail: 'C10 fails against its reference (reported, not refused)' });
      else add({ id: 'characters.bodies', area: 'characters', severity: 'info', subject: m.id, detail: 'generated, C1 and C4 pass' });
    }
  });
  // identity models (threejs.cinematicIdentities)
  const identitiesOn = cinematicIdentitiesEnabled(env);
  const needModels = selected.some((id) => backends[id] === 'threejs');
  const cinematic = spec.cast.filter((m) => characters[m.character]?.cinematic).map((m) => m.id);
  const toBuild = identitiesOn && needModels && reached('render') ? cinematic.filter((c) => !probes.identityReady(spec, c)) : [];
  await guard('renderer.blender', 'renderer', () => {
    if (!scoped('renderer.blender', 'renderer', 'render')) return;
    const cyclesShots = cyclesCandidates(spec, cyclesEnabled(env), cfg.backends.default).wanted.filter((id) => selected.includes(id));
    const toGenerate = bodies.filter((b) => b.state === 'to-generate').map((b) => b.cast);
    const needs: Array<{ role: BlenderRole; why: string; severity: 'error' | 'warn'; consequence: string }> = [
      ...(toGenerate.length ? [{ role: 'generation' as const, why: `generated bodies to make (${toGenerate.join(', ')})`, severity: 'error' as const, consequence: 'the render stage fails' }] : []),
      ...(cyclesShots.length ? [{ role: 'production' as const, why: `Cycles shots (${cyclesShots.join(', ')})`, severity: 'warn' as const, consequence: 'they fall back to Three.js (a downgrade)' }] : []),
      ...(toBuild.length ? [{ role: 'production' as const, why: `identity models to build (${toBuild.join(', ')})`, severity: 'warn' as const, consequence: 'they are drawn procedurally (a downgrade)' }] : []),
    ];
    if (!needs.length) {
      add({ id: 'renderer.blender', area: 'renderer', severity: 'info', detail: 'not needed: no Cycles shot, no generated body to make, no identity model to build' });
      return;
    }
    for (const n of needs) {
      const f = blender(n.role);
      if (f.install) add({ id: 'renderer.blender', area: 'renderer', severity: 'info', subject: n.role, detail: `Blender ${f.install.version} for ${n.why}` });
      else
        add({
          id: 'renderer.blender',
          area: 'renderer',
          severity: n.severity,
          subject: n.role,
          detail: `no Blender ${f.pinned} for role ${n.role}, needed for ${n.why}: ${n.consequence}${f.tried.length ? ` (tried: ${f.tried.join('; ')})` : ''}`,
          remedy: 'scripts/setup-blender.sh installs the pinned Blender (free, from download.blender.org), or set FAE_BLENDER',
        });
    }
  });
  await guard('characters.identities', 'characters', () => {
    if (!cinematic.length) {
      add({ id: 'characters.identities', area: 'characters', severity: 'info', detail: 'no cinematic identity in the cast' });
      return;
    }
    if (!scoped('characters.identities', 'characters', 'render')) return;
    if (!identitiesOn) {
      add({ id: 'characters.identities', area: 'characters', severity: 'info', detail: 'threejs.cinematicIdentities is off: Three.js draws the procedural characters, as before' });
      return;
    }
    if (!needModels) {
      add({ id: 'characters.identities', area: 'characters', severity: 'info', detail: 'not needed: no shot of this run is drawn by Three.js' });
      return;
    }
    const canBuild = !!blender('production').install;
    for (const c of cinematic) {
      if (!toBuild.includes(c)) add({ id: 'characters.identities', area: 'characters', severity: 'info', subject: c, detail: 'identity model built' });
      else if (canBuild) add({ id: 'characters.identities', area: 'characters', severity: 'info', subject: c, detail: 'identity model will be built in stage render (Blender)' });
      else {
        const downgrades: Downgrade[] = [{ kind: 'identity-model-skipped', subject: c, requested: 'identity model', used: 'procedural', reason: 'not built and no usable Blender to build it' }];
        add({ id: 'characters.identities', area: 'characters', severity: 'warn', subject: c, detail: 'identity model not built and no Blender to build it: drawn procedurally (a downgrade)', data: { downgrades } });
      }
    }
  });
  await guard('characters.flags', 'characters', async () => {
    const flags = await probes.productionFlags();
    const on = Object.entries(flags).filter(([, v]) => v);
    add({
      id: 'characters.flags',
      area: 'characters',
      severity: 'info',
      detail: on.length ? `on: ${on.map(([k]) => k).join(', ')}` : `all off (${Object.keys(flags).join(', ')}): validation-only features stay out of the film`,
      data: flags,
    });
  });

  // ------------------------------------------------------------------ audio
  await guard('audio.narration', 'audio', async () => {
    if (!scoped('audio.narration', 'audio', 'audio')) return;
    if (audio === 'none') {
      add({ id: 'audio.narration', area: 'audio', severity: 'info', detail: 'not needed: --audio none' });
      return;
    }
    const dir = idOk ? projectDir(projectId) : paths.projects;
    if (await probes.narration(provider, dir)) add({ id: 'audio.narration', area: 'audio', severity: 'info', subject: provider, detail: `narration provider "${provider}" is available` });
    else {
      let audioNone = false;
      try {
        assertAudioOptionsAvailable({ audio: 'none' });
        audioNone = true;
      } catch {
        audioNone = false;
      }
      add({
        id: 'audio.narration',
        area: 'audio',
        severity: 'error',
        subject: provider,
        detail: `narration provider "${provider}" is not available here: the audio stage would fail after the render (there is no silent fallback)`,
        remedy: narrationRemedy(provider, quality, audioNone),
      });
    }
  });
  await guard('audio.asr', 'audio', () => {
    if (!scoped('audio.asr', 'audio', 'qc')) return;
    if (audio === 'none') add({ id: 'audio.asr', area: 'audio', severity: 'info', detail: 'not needed: --audio none' });
    else if (probes.asrCached()) add({ id: 'audio.asr', area: 'audio', severity: 'info', detail: 'the Whisper model is cached (QC checks the narration against the script)' });
    else add({ id: 'audio.asr', area: 'audio', severity: 'warn', detail: 'the Whisper model is not cached: QC skips the narration intelligibility check', remedy: 'npm run fae -- models fetch' });
  });
  await guard('audio.fonts', 'audio', () => {
    if (!scoped('audio.fonts', 'audio', 'captions')) return;
    const { fonts, licences } = probes.fonts();
    if (!fonts.length) {
      add({ id: 'audio.fonts', area: 'audio', severity: 'error', detail: 'no font in assets/fonts: captions and graphics cannot be drawn', remedy: 'restore assets/fonts from git' });
      return;
    }
    const family = (f: string) => f.replace(/\.(otf|ttf)$/i, '').split('-')[0].toLowerCase();
    const unlicensed = fonts.filter((f) => !licences.some((l) => l.toLowerCase().includes(family(f))));
    if (unlicensed.length)
      add({ id: 'audio.fonts', area: 'audio', severity: 'error', detail: `no licence file in assets/fonts/licenses for ${unlicensed.join(', ')}`, remedy: 'commit the font’s licence next to it, or remove the font' });
    else add({ id: 'audio.fonts', area: 'audio', severity: 'info', detail: `${fonts.length} fonts, each with its licence file` });
  });

  // ------------------------------------------------------------------ output, disk, memory
  await guard('output.writable', 'output', () => {
    if (!outBase) {
      add({ id: 'output.writable', area: 'output', severity: 'info', detail: 'not checked: not a project id (spec.id)' });
      return;
    }
    const problem = probes.writable(outBase);
    if (problem) add({ id: 'output.writable', area: 'output', severity: 'error', detail: `the output directory cannot be written: ${problem}`, remedy: 'make it writable, or set FAE_OUTPUT_DIR' });
    else add({ id: 'output.writable', area: 'output', severity: 'info', detail: 'the output directory takes a file (write, fsync, rename, remove)' });
  });
  const workers = planWorkers({ requested: opts.workers, cpus: probes.cpus(), availableMB: probes.memoryMB(), perWorkerMB: WORKER_MEMORY_MB[quality], pending: Math.max(1, selected.length) }).workers;
  const bench = probes.bench();
  const plan = diskPlan(spec, quality, {
    frames,
    retain: cfg.frames.retain,
    workers,
    outputs: { film: reached('compose'), preview: !!opts.outputs?.preview && reached('compose'), master: !!opts.outputs?.master && reached('compose') },
    audio: reached('audio') && audio !== 'none',
    render: reached('render'),
    shots: selected,
    backends,
    bench,
    existing: idOk ? probes.existing(projectId, quality) : undefined,
    cfg,
  });
  let free: number | null = null;
  await guard('disk.space', 'disk', () => {
    const where = outBase ?? paths.output;
    free = probes.freeBytes(where);
    const d = checkDisk(plan, free, 'the output directory');
    add({ id: 'disk.space', area: 'disk', severity: d.severity, detail: d.detail, ...(d.remedy ? { remedy: d.remedy } : {}), data: { free, need: plan.need, confident: plan.confident, target: plan.target } });
  });
  await guard('memory.worker', 'memory', () => {
    if (!scoped('memory.worker', 'memory', 'render')) return;
    const mem = probes.memoryMB();
    const want = WORKER_MEMORY_MB[quality] + 1024;
    if (mem >= want) add({ id: 'memory.worker', area: 'memory', severity: 'info', detail: `${mem} MB available ≥ ${want} MB for one ${quality} worker and the reserve; ${workers} worker(s)` });
    else add({ id: 'memory.worker', area: 'memory', severity: 'warn', detail: `${mem} MB available < ${want} MB for one ${quality} worker and the reserve: the run renders with 1 worker, slowly`, remedy: 'close other programs' });
  });

  // ------------------------------------------------------------------ protection
  const isProtected = (PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id);
  await guard('protection.archive', 'protection', () => {
    if (isProtected)
      add({
        id: 'protection.archive',
        area: 'protection',
        severity: 'warn',
        detail: `${spec.id} is a protected production (ARCHIVE 001–003): a run rewrites its tracked production.json and script.md; work on it in a scratch copy (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR) unless the owner asked for this run`,
      });
    else add({ id: 'protection.archive', area: 'protection', severity: 'info', detail: 'not a protected production' });
  });
  await guard('protection.optins', 'protection', () => {
    const optins = isProtected
      ? [
          ...(spec.delivery?.color ? [`delivery.color "${spec.delivery.color}"`] : []),
          ...spec.cast.filter((m) => m.body).map((m) => `cast "${m.id}" body`),
          ...spec.cast.filter((m) => m.appearance).map((m) => `cast "${m.id}" appearance`),
        ]
      : [];
    if (optins.length)
      add({
        id: 'protection.optins',
        area: 'protection',
        severity: 'error',
        detail: `opt-in outputs a protected production refuses: ${optins.join(', ')}`,
        remedy: 'remove them: changing a protected production’s outputs is the owner’s decision',
      });
    else add({ id: 'protection.optins', area: 'protection', severity: 'info', detail: isProtected ? 'no opt-in output' : 'not a protected production' });
  });

  const counts = { error: 0, warn: 0, info: 0 };
  for (const c of checks) counts[c.severity]++;
  return {
    schema: 'fae.preflight/1',
    project: projectId,
    quality,
    at: now.toISOString(),
    stopsAfter: last,
    checks,
    blocking: counts.error > 0,
    counts,
    plan: { backends, frames, audio, narration: provider, workers, shots: selected },
    disk: { ...plan, free },
    coverage: BRIEF_COVERAGE,
  };
}

/** The blocking findings as one message: every error with its remedy. */
export function blockingMessage(report: PreflightReport): string {
  const errors = report.checks.filter((c) => c.severity === 'error');
  return `preflight: ${errors.length} blocking problem(s) — ${errors.map((c) => `[${c.id}${c.subject ? ` ${c.subject}` : ''}] ${c.detail}${c.remedy ? ` (remedy: ${c.remedy})` : ''}`).join(' | ')}`;
}

/** The timeline length of a spec, for reports (seconds). */
export const filmSeconds = (spec: ProductionSpec) => buildTimeline(spec).duration;

/** The render size of a tier (for reports). */
export const tierSize = (quality: QualityName) => ({ width: QUALITY[quality].width, height: QUALITY[quality].height });
