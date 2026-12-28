/**
 * Pre-render dependency checks (docs/production/adr/ADR-038-preflight.md).
 *
 * `preflight(spec, opts, env, probes)` checks, before the first frame, what a run will need: the spec and its format,
 * the policy and the run's options, ffmpeg and its encoders/filters/muxers, Chromium, the render backends and Blender,
 * generated bodies and identity models, every cast member through the character production contract, the
 * character-detail switch, the narration provider, the fonts and their licences, the output directory, disk and
 * memory, and the protection of the ARCHIVE productions. It runs as the `preflight` stage of every run and as
 * `fae preflight`.
 *
 * Rules:
 *  - **Every check runs.** Nothing stops at the first problem: the report lists every finding with a remedy. A probe
 *    that throws is reported as a warning ("the check could not run"), never as passed, and the other checks still run.
 *  - **Scoped to the stages the run reaches** (`stopAfter`, `--shot`): a check for a stage the run never reaches is
 *    `info` ("not needed: the run stops after render"), never an error. CI's `render <archive-001> --shot S01` runs
 *    offline without a narration model and never reaches the audio stage.
 *  - **Errors only for what would fail later anyway**: a missing tool or capability, a policy refusal, an option the
 *    pipeline cannot honour, an unavailable narration provider, an unwritable output directory, a measured disk
 *    shortfall, a spec the validator refuses. What could be a false positive is a warning (fallbacks, bounds, memory,
 *    the ARCHIVE notice).
 *  - **Probes are injected**, so tests need no tool and no network; `defaultProbes` reads this machine.
 *  - **Reading only**: preflight writes nothing but a probe file it removes again, with any directory it made for it
 *    (output.writable); the stage writes the report to output/<id>/runs/<runId>/preflight.json.
 *
 * It throws only when config/render.json cannot be read (the validator, and so every run, needs it too).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { buildTimeline } from '../core/timeline.js';
import { cinematicIdentitiesEnabled, cyclesEnabled, loadRenderConfig, loadSeriesConfig, offline, type RenderConfig, type SeriesConfig } from '../core/config.js';
import { PROTECTED_PRODUCTIONS } from '../core/delivery.js';
import { outDir, paths, projectDir, scratchProjectsDir } from '../core/paths.js';
import { DELIVERY_LEVEL, frameMacroblocks } from '../lib/media/encoding.js';
import { encoderInfo, run, type EncoderInfo } from '../lib/media/ffmpeg.js';
import { ffmpegCapabilities, hasCapability, type CapabilityKind, type FfmpegCapabilities } from '../lib/media/capabilities.js';
import { WORKER_MEMORY_MB, type QualityName } from '../engines/render/index.js';
import { runtimeBuildCurrent } from '../engines/render/host/index.js';
import { castCharacter, PRODUCTION_RENDERERS_DRAW_APPEARANCE } from '../engines/character/index.js';
import { findBlender, identityAsset, identityAssetReady, type BlenderRole } from '../engines/cycles/index.js';
import { KOKORO_VOICES, getProvider, voiceRecordings } from '../engines/audio/index.js';
import { MODELS, modelCached } from '../integrations/models/index.js';
import { STAGES, type FrameRange, type PreflightFinding, type PreflightOutcome, type StageName } from './run-context.js';
import { decideRun } from './policy.js';
import { ENGINES, engineStatus } from './engines.js';
import { runModeActivation } from '../core/engine.js';
import { inspectCharacters, type CharacterPreparation, type CharacterPreparationOptions } from './character-production.js';
import { cyclesCandidates, planBackends } from './backends.js';
import { specIssues } from './spec-issues.js';
import { availableMemoryMB, planWorkers } from './cache.js';
import { inspectGeneratedBody, type GeneratedBodyInspection } from './generated-bodies.js';
import { makehumanRoot } from './makehuman.js';
import { cinematicCast } from './identity-models.js';
import { loadRecord, scriptHash, type Downgrade } from './production.js';
import { loadBenchmarks, type RenderBenchmarks } from './estimate.js';
import { checkDisk, diskPlan, emptyDiskPlan, frameSummary, freeBytes, keptFrameSets, shortFact, type DiskPlan, type KeptFrameSet } from './resources.js';
import { shotFile } from './state.js';
import { finalFileOf } from './stages/compose.js';
import { assertFrameOptionsAvailable } from './shot-render.js';
import { assertAudioOptionsAvailable } from './stages/audio.js';

/** The areas of the checks (`resume` is for the resume checks of a later package). */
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

/** Every check, in the order the report lists them. Each gives at least one finding on every call. */
export const PREFLIGHT_CHECKS: readonly string[] = Object.freeze([
  'spec.id',
  'spec.valid',
  'spec.format',
  'policy.script',
  'policy.options',
  'engines.compat',
  'tools.ffmpeg',
  'tools.ffmpeg.caps',
  'tools.chromium',
  'renderer.runtime',
  'renderer.backends',
  'characters.bodies',
  'renderer.blender',
  'characters.identities',
  'characters.contract',
  'characters.flags',
  'characters.detail',
  'audio.narration',
  'audio.asr',
  'audio.fonts',
  'output.writable',
  'disk.space',
  'memory.worker',
  'resume.frames',
  'resume.stale',
  'protection.archive',
  'protection.optins',
]);

/** How an item of the brief's dependency list is resolved: by which checks, or why it does not apply. */
export interface BriefCoverage {
  item: string;
  checks: string[];
  status: 'checked' | 'n/a';
  note?: string;
}

/**
 * The brief's dependency items and what resolves each, stated honestly: textures and simulation data do not apply to
 * this pipeline (they are reported as n/a, not as passed).
 */
export const BRIEF_COVERAGE: readonly BriefCoverage[] = Object.freeze([
  { item: 'required assets, environment assets', checks: ['spec.valid'], status: 'checked', note: 'catalog anchors, props, environments, looks and cast, through the validator' },
  {
    item: 'character configurations',
    checks: ['characters.bodies', 'characters.identities', 'characters.contract', 'characters.detail'],
    status: 'checked',
    note: 'every cast member through the character production contract (inspectCharacters: refusals are errors, substitutions listed); the character-detail switch against the protected productions',
  },
  {
    item: 'rig dependencies',
    checks: ['renderer.blender', 'characters.bodies'],
    status: 'checked',
    note: 'pinned Blender per role; the MakeHuman assets a body to generate needs; the generated bodies’ C1/C4 gates',
  },
  { item: 'animation data', checks: ['spec.valid'], status: 'checked', note: 'catalog actions and controls, arm reach and seat heights, through the validator' },
  { item: 'materials', checks: ['spec.valid', 'renderer.backends'], status: 'checked', note: 'looks and material presets through the validator; what Cycles cannot draw through the backend plan' },
  { item: 'textures', checks: [], status: 'n/a', note: 'n/a (procedural): the content is procedural, there are no texture files to resolve' },
  { item: 'simulation data', checks: ['characters.flags'], status: 'n/a', note: 'no production stage uses simulation data: a production run does not load the validation-only engines that make it' },
  { item: 'cameras', checks: ['spec.valid'], status: 'checked', note: 'lens ranges and shot grammar through the validator; where characters land, in the framing stage after the runtime build' },
  { item: 'render settings', checks: ['spec.format', 'tools.ffmpeg', 'tools.ffmpeg.caps', 'tools.chromium', 'renderer.backends'], status: 'checked' },
  { item: 'output destinations', checks: ['output.writable', 'disk.space'], status: 'checked' },
  { item: 'audio assets', checks: ['audio.narration', 'audio.asr', 'audio.fonts'], status: 'checked' },
]);

/**
 * What `characters.flags` says of the validation-only engines. Production code does not load them: only the engine
 * registry (src/pipeline/engines.ts) reads their manifests, which tests/deformation-engine.test.ts and
 * tests/physics-garment-pipeline.test.ts hold. Their flags are therefore not read, and not reported as passed.
 */
export const VALIDATION_ONLY_ENGINES =
  'the validation-only engines are not loaded by a production run (the engine registry reads only their manifests), so no production stage uses them; their PRODUCTION_STAGES_USE_* flags are not read here';

/** The mode in which QC computes the character plan (src/pipeline/character-qc.ts DETAIL_PLAN_MODE, held equal by a test). */
export const DETAIL_PLAN_MODE = 'validation';

/** The run-mode variable of the character-detail engine (`FAE_CHARACTER_DETAIL`), from its manifest through the registry (ADR-048). */
export function detailModeEnvName(): string {
  const m = ENGINES.find((e) => e.id === 'character-detail');
  if (!m) throw new Error('the engine registry has no "character-detail" manifest');
  return runModeActivation(m).env;
}

/** One substitution, as the contract records it. */
const substitutionText = (s: CharacterPreparation['substitutions'][number]) => `${s.kind} in ${s.shots.join(', ')}: ${s.used} instead of ${s.requested} (${s.reason})`;

/**
 * The MakeHuman CC0 assets (scripts/fetch-makehuman.sh; `FAE_MAKEHUMAN_DIR` or assets/cache/makehuman) that the body
 * generator of a production (`mh-skeletal`, body_gen.py) reads on every generation: the base mesh, the shape targets,
 * the skeleton and its weights. The head proxies are left out: a request may leave them out.
 */
export const MAKEHUMAN_INPUTS: readonly string[] = Object.freeze(['base.obj', 'targets', 'default.mhskel', 'default_weights.mhw']);

/** The ffmpeg version line docs/DEPENDENCIES.md pins (major.minor); another version is a warning. */
export const FFMPEG_PIN = '6.1';

/**
 * Why `id` cannot name a project, or null. A project id is what the spec schema allows as `id` (the one rule, from
 * src/core/schema.ts): it names one directory under the projects tree and one under the output tree. An id with a path
 * separator or `..` in it would resolve outside them.
 */
export function projectIdProblem(id: string | undefined): string | null {
  if (id === undefined || id === '') return 'no project id given';
  if (ProductionSpec.shape.id.safeParse(id).success) return null;
  if (/[/\\]/.test(id) || id === '.' || id === '..')
    return `"${id}" is not a project id: it is a path (a project id names one directory, and this one would resolve outside the projects and output trees)`;
  return `"${id}" is not a project id (lower-case letters and digits in words joined by single hyphens, as the spec's id)`;
}

/**
 * The git checkout `dir` lies in (the nearest directory at or above it with a `.git` entry, a directory or a worktree's
 * file), following links; undefined outside any checkout. A protected production's directory inside a checkout may be
 * the tracked one (`FAE_PROJECTS_DIR=projects`, or a link to it), so it is no scratch copy.
 */
export function gitCheckoutOf(dir: string): string | undefined {
  let d = path.resolve(dir);
  try {
    d = fs.realpathSync(d);
  } catch {
    // not made yet: its nearest existing directory decides below
  }
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return undefined;
    try {
      d = fs.realpathSync(up);
    } catch {
      d = up;
    }
  }
}

/** Whether the delivery encode's H.264 level holds this frame size at this rate (macroblocks a frame and a second). */
export function fpsLevelOk(width: number, height: number, fps: number): boolean {
  const mbs = frameMacroblocks(width, height);
  return mbs <= DELIVERY_LEVEL.maxFrameMacroblocks && mbs * fps <= DELIVERY_LEVEL.maxMacroblocksPerSecond;
}

/**
 * The stages after which the runner ends a run on request (src/pipeline/runner.ts): `--stop-after` takes any stage
 * name, but a run ends early only after one of these; for another stage it goes on to the end.
 */
export const STOP_POINTS: readonly StageName[] = Object.freeze(['validate', 'preflight', 'render'] as StageName[]);

/** The last stage a run with these options reaches: the stop point it asked for; `render` for `--shot`; else the end. */
export function lastStage(opts: { stopAfter?: StageName; only?: string[] }): StageName {
  if (opts.stopAfter && STOP_POINTS.includes(opts.stopAfter)) return opts.stopAfter;
  // a --shot run that does not stop after the render fails there ("it must stop after the render stage")
  return opts.only ? 'render' : STAGES[STAGES.length - 1];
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
  /** the downgrade a run records when it is missing and goes on without what it is for; absent: the run would fail */
  downgrade?: 'master-skipped';
}

/**
 * What a run needs from ffmpeg, by stage: the encoders, filters and muxers each stage uses (the ones scripts/setup.sh
 * also checks, and the native ones a minimal build may lack).
 */
export function ffmpegNeeds(o: { provider: string; audio: 'mix' | 'none'; pitch?: boolean; outputs?: { master?: boolean; hevc?: boolean } }): CapabilityNeed[] {
  const need = (kind: CapabilityKind, name: string, stage: StageName, what: string): CapabilityNeed => ({ kind, name, stage, for: what });
  // the compose stage makes the film without a master it cannot encode (ADR-042)
  const master = (kind: CapabilityKind, name: string): CapabilityNeed => ({ ...need(kind, name, 'compose', 'the ProRes master'), downgrade: 'master-skipped' });
  return [
    need('encoder', 'libx264', 'render', 'the shot intermediates and the film (H.264)'),
    need('muxer', 'mp4', 'render', 'the shot intermediates and the film'),
    ...(o.audio !== 'none'
      ? [
          ...(o.provider === 'flite' ? [need('filter', 'flite', 'audio', 'the flite scratch voice'), need('filter', 'rubberband', 'audio', 'the flite scratch voice')] : []),
          ...(o.provider !== 'flite' && o.pitch ? [need('filter', 'rubberband', 'audio', 'the voice pitch (voice.pitch)')] : []),
          need('filter', 'atempo', 'audio', 'narration lines that overrun their window'),
          need('filter', 'ebur128', 'audio', 'the loudness of the mix'),
          need('encoder', 'aac', 'compose', 'the film’s soundtrack'),
        ]
      : []),
    need('filter', 'subtitles', 'compose', 'burnt-in captions'),
    need('filter', 'xfade', 'compose', 'transitions'),
    ...(o.outputs?.master ? [master('encoder', 'prores_ks'), master('muxer', 'mov')] : []),
    ...(o.outputs?.hevc ? [need('encoder', 'libx265', 'compose', 'the HEVC output')] : []),
    need('encoder', 'png', 'qc', 'the QC waveform'),
    need('encoder', 'mjpeg', 'qc', 'the QC contact sheet and thumbnail'),
    need('muxer', 'image2', 'qc', 'the QC stills'),
    need('filter', 'blackdetect', 'qc', 'QC black frames'),
    need('filter', 'signalstats', 'qc', 'QC exposure'),
    need('filter', 'astats', 'qc', 'QC audio levels'),
    need('filter', 'showwavespic', 'qc', 'the QC waveform'),
  ];
}

/** The files the spec asks for beside the film (`delivery.outputs`), as the checks count them. */
function outputsAsked(spec: ProductionSpec): { master: boolean; hevc: boolean } {
  const asked = spec.delivery?.outputs ?? [];
  return { master: asked.includes('master-prores@1.0.0'), hevc: asked.includes('hevc@1.0.0') };
}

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
}

/** Whether a narration provider can speak this spec here, and why not. */
export interface NarrationProbe {
  available: boolean;
  detail?: string;
  /** the fix, when the provider knows it better than the generic one */
  remedy?: string;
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
  /** the MakeHuman CC0 assets the body generator reads on every generation (`MAKEHUMAN_INPUTS`): their directory, and those missing from it */
  makehumanAssets(): { dir: string; missing: string[] };
  identityReady(spec: ProductionSpec, castId: string): boolean;
  /** every cast member of the run through the character production contract, read only (`inspectCharacters`) */
  characters(spec: ProductionSpec, opts: CharacterPreparationOptions): CharacterPreparation;
  productionFlags(): Promise<Record<string, boolean>>;
  /** whether `provider` can speak every narration line of `spec` (the project directory: undefined for an invalid id) */
  narration(provider: string, projectDir: string | undefined, spec: ProductionSpec): Promise<NarrationProbe>;
  /** whether the Whisper model is cached, and whether it may be downloaded (the models integration is not offline) */
  asr(env: NodeJS.ProcessEnv): { cached: boolean; downloads: boolean };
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
  /** the kept-frame folders of this project at `quality`, inspected and compared with the project now, without changing them (resources.ts keptFrameSets) */
  keptFrames(projectId: string, spec: ProductionSpec, quality: QualityName): KeptFrameSet[];
  renderConfig(): RenderConfig;
  seriesNarration(): SeriesConfig['narration'];
}

const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 300);

/** Remove the empty directories from `dir` up to `top` (the first directory mkdirSync made for the probe). */
function removeMadeDirs(dir: string, top: string): void {
  const stop = path.resolve(top);
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try {
      fs.rmdirSync(d);
    } catch {
      return; // not empty (something else wrote into it meanwhile), or gone: leave it
    }
    if (d === stop || path.dirname(d) === d) return;
  }
}

/**
 * Write, fsync, rename and remove a probe file in `dir`. A missing `dir` is made for the probe and removed again
 * afterwards, with every directory made for it, so a check leaves nothing behind.
 */
export function probeWritable(dir: string): string | null {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const a = path.join(dir, `.preflight-probe.${tag}.fae-tmp`);
  const b = path.join(dir, `.preflight-probe.${tag}.renamed.fae-tmp`);
  let made: string | undefined;
  try {
    made = fs.mkdirSync(dir, { recursive: true });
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
    for (const f of [a, b])
      try {
        fs.rmSync(f, { force: true });
      } catch {
        // its directory is no directory (ENOTDIR) or cannot be read: there is no probe file to remove
      }
    return errorOf(e);
  } finally {
    if (made) removeMadeDirs(dir, made);
  }
}

/** The narration lines of a spec, named as the audio stage names them (shot id and line index: S03-0). */
export const narrationLineIds = (spec: ProductionSpec): string[] => spec.shots.flatMap((s) => s.narration.map((_, i) => `${s.id}-${i}`));

/**
 * Whether the recorded provider (`file`) has a take for every narration line of `spec`: a file per line
 * (voice/S03-0.wav), or a continuous take (any other recording in voice/) that the audio stage splits and aligns with
 * Whisper, which must then be usable. The folder is read with the audio engine's `voiceRecordings`, as the recorded
 * provider reads it. Reads only.
 */
export function recordedTakes(dir: string | undefined, spec: ProductionSpec, whisperUsable: () => boolean): NarrationProbe {
  const remedy = 'record every line into the project’s voice/ folder (voice/S01-0.wav, …) or one continuous take (voice/take.wav)';
  const recordings = dir ? voiceRecordings(dir) : undefined;
  if (!recordings) return { available: false, detail: 'the project has no voice/ folder', remedy };
  const lines = narrationLineIds(spec);
  const missing = lines.filter((id) => !recordings.lineFile(id));
  if (!missing.length) return { available: true, detail: `a recording for each of the ${lines.length} line(s)` };
  const take = recordings.takes[0];
  const list = `${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', …' : ''}`;
  if (!take) return { available: false, detail: `no recording for ${missing.length} of ${lines.length} line(s) (${list}) and no continuous take`, remedy };
  if (!whisperUsable())
    return {
      available: false,
      detail: `${missing.length} line(s) (${list}) are to be cut from the take ${take}, which needs the Whisper model: it is not cached, and downloads are off`,
      remedy: 'npm run fae -- models fetch (with the network), or record those lines as files of their own',
    };
  return {
    available: true,
    detail: `${lines.length - missing.length} line file(s); the take ${take} is aligned with Whisper to the other ${missing.length} line(s) at the audio stage (a line it cannot find fails that stage)`,
  };
}

const statSize = (f: string) => {
  const st = fs.statSync(f, { throwIfNoEntry: false });
  return st?.isFile() ? st.size : undefined;
};

/** The probes of this machine. */
export const defaultProbes: PreflightProbes = {
  validate: specIssues,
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
      return {
        shots: Object.fromEntries(
          Object.entries(plan.shots).map(([id, b]) => [id, b.backend === 'threejs' ? { backend: 'threejs', ...(b.fallback ? { fallback: b.fallback } : {}) } : { backend: 'cycles' }]),
        ),
      };
    } catch (e) {
      return { shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])), error: errorOf(e) };
    }
  },
  blender: (role, env) => {
    const f = findBlender(loadRenderConfig(), env, role);
    return { install: f.install, tried: f.tried, pinned: f.pinned };
  },
  makehumanAssets: () => {
    const dir = makehumanRoot();
    return { dir, missing: MAKEHUMAN_INPUTS.filter((f) => !fs.existsSync(path.join(dir, f))) };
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
  characters: (spec, opts) => inspectCharacters(spec, opts),
  // the character engine draws in a production run, so its flag is read; the validation-only engines are not loaded by
  // production code at all (the engine registry reads only their manifests: tests/deformation-engine.test.ts and
  // tests/physics-garment-pipeline.test.ts), so their PRODUCTION_STAGES_USE_* flags are not read here
  productionFlags: async () => ({ PRODUCTION_RENDERERS_DRAW_APPEARANCE }),
  narration: async (provider, dir, spec) => {
    // the models integration decides on process.env, as the audio stage does
    if (provider === 'file') return recordedTakes(dir, spec, () => modelCached(MODELS.whisper) || !offline());
    const available = await (await getProvider(provider, dir ?? paths.projects)).available();
    if (provider !== 'kokoro') return { available };
    // as the provider decides (kokoro-js loads; the model is cached or may be downloaded): say which way
    const cached = modelCached(MODELS.kokoro);
    if (available) return { available, detail: cached ? 'the Kokoro model is cached' : `the Kokoro model is not cached: the audio stage downloads it once (about ${MODELS.kokoro.approxMB} MB, free)` };
    if (cached || !offline()) return { available, detail: 'kokoro-js cannot be loaded', remedy: 'npm ci (kokoro-js is a dependency in package.json)' };
    return { available, detail: 'the Kokoro model is not cached, and downloads are off (FAE_OFFLINE=1, or the models integration is disabled)' };
  },
  asr: (env) => ({ cached: modelCached(MODELS.whisper), downloads: !offline(env) }),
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
  // sizes only (hash: false): preflight runs before every run, and the shot render checks every reused file in full
  keptFrames: (projectId, spec, quality) => keptFrameSets(projectId, spec, { quality, hash: false }),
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
  /** what the run would do; `backends` is empty when the run does not reach the render stage */
  plan: { backends: Record<string, 'threejs' | 'cycles'>; frames: 'png' | 'none'; audio: 'mix' | 'none'; narration: string; workers: number; shots: string[] };
  disk: DiskPlan & { free: number | null };
  coverage: readonly BriefCoverage[];
}

const NOT_NEEDED = (last: StageName) => `not needed: the run stops after ${last}`;

/** Remedies for a narration provider that is not available: its own fix, then the alternatives this run allows. */
function narrationRemedy(provider: string, probe: NarrationProbe, alternatives: { flite: boolean; audioNone: boolean }): string {
  const fix =
    probe.remedy ??
    (provider === 'kokoro'
      ? 'npm run fae -- models fetch (downloads the local Kokoro and Whisper models once, free; it needs the network, so FAE_OFFLINE must be unset)'
      : provider === 'flite'
        ? 'an ffmpeg built with libflite (the Ubuntu package has it)'
        : `"${provider}" is not connected (a paid provider needs the owner's explicit approval)`);
  return [
    fix,
    ...(alternatives.flite ? ['--narration flite for a scratch draft (labelled scratch; never allowed at final)'] : []),
    ...(alternatives.audioNone ? ['--audio none (a film without a soundtrack; never approvable)'] : []),
  ].join('; or ');
}

/** Whether an option guard lets the option through (the guards live in the stages that will honour the options). */
const allows = (guardFn: () => void) => {
  try {
    guardFn();
    return true;
  } catch {
    return false;
  }
};

/** Run every check. Never throws for a finding: a check whose probe fails reports that as a warning. */
export async function preflight(
  spec: ProductionSpec,
  opts: PreflightOptions,
  env: NodeJS.ProcessEnv = process.env,
  probes: PreflightProbes = defaultProbes,
  now = new Date(),
): Promise<PreflightReport> {
  const projectId = opts.projectId ?? spec.id;
  const quality = opts.quality;
  const last = lastStage(opts);
  const reached = (stage: StageName) => reaches(last, stage);
  const checks: PreflightCheck[] = [];
  const add = (c: PreflightCheck) => void checks.push(c);
  const cfg = probes.renderConfig();
  const selected = spec.shots.filter((s) => !opts.only || opts.only.includes(s.id)).map((s) => s.id);
  const provider = opts.narration ?? spec.voice.provider;
  const frames = opts.frames ?? cfg.frames.persist[quality];
  const audio = opts.audio ?? 'mix';
  const asked = outputsAsked(spec);
  const idOk = projectIdProblem(projectId) === null;
  // the directories of a project id that is not one are never touched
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
    if (problem) add({ id: 'spec.id', area: 'spec', severity: 'error', subject: projectId, detail: problem, remedy: 'name the project by its id (its directory under projects/ or testbeds/)' });
    else if (projectId !== spec.id)
      add({
        id: 'spec.id',
        area: 'spec',
        severity: 'error',
        subject: projectId,
        detail: `the project "${projectId}" holds the spec of "${spec.id}": a run refuses it`,
        remedy: 'a spec’s id and its project directory’s name must be the same',
      });
    else add({ id: 'spec.id', area: 'spec', severity: 'info', subject: projectId, detail: 'a project id, the same as the spec’s' });
  });
  // the validator's issues, shared by spec.valid, spec.format and protection.optins (undefined: it could not run)
  let issues: ReturnType<PreflightProbes['validate']> | undefined;
  const isFormat = (i: { message: string }) => i.message.startsWith('format ');
  const isProtection = (i: { message: string }) => /\bprotected production\b/.test(i.message);
  await guard('spec.valid', 'spec', () => {
    issues = probes.validate(spec);
    const errors = issues.filter((i) => i.severity === 'error' && !isFormat(i) && !isProtection(i));
    const warnings = issues.filter((i) => i.severity === 'warning');
    const named = (list: NonNullable<typeof issues>) =>
      `${list
        .slice(0, 5)
        .map((i) => `${i.shot ? `${i.shot} ` : ''}${i.message}`)
        .join('; ')}${list.length > 5 ? '; …' : ''}`;
    if (errors.length)
      add({
        id: 'spec.valid',
        area: 'spec',
        severity: 'error',
        detail: `${errors.length} validation error(s): ${named(errors)}`,
        remedy: `fix the spec (npm run fae -- validate ${projectId})`,
        data: { errors: errors.map((i) => i.message), warnings: warnings.length },
      });
    else if (warnings.length)
      add({
        id: 'spec.valid',
        area: 'spec',
        severity: 'info',
        detail: `valid, with ${warnings.length} warning(s) (npm run fae -- validate ${projectId}): ${named(warnings)}`,
        data: { warnings: warnings.map((i) => `${i.shot ? `${i.shot} ` : ''}${i.message}`) },
      });
    else add({ id: 'spec.valid', area: 'spec', severity: 'info', detail: 'valid, no warning' });
  });
  await guard('spec.format', 'spec', () => {
    const { width, height, fps } = spec.format;
    const problems = (issues ?? []).filter((i) => i.severity === 'error' && isFormat(i)).map((i) => i.message);
    if (!fpsLevelOk(width, height, fps))
      problems.push(
        `${width}x${height} at ${fps} fps is ${frameMacroblocks(width, height) * fps} macroblocks a second, more than H.264 level ${DELIVERY_LEVEL.level} allows (${DELIVERY_LEVEL.maxMacroblocksPerSecond})`,
      );
    const rate = `${frameMacroblocks(width, height) * fps} macroblocks a second`;
    if (problems.length) add({ id: 'spec.format', area: 'spec', severity: 'error', detail: problems.join('; '), remedy: 'set spec.format to 1080x1920 (9:16) at a whole frame rate from 24 to 60' });
    else if (!issues)
      add({
        id: 'spec.format',
        area: 'spec',
        severity: 'warn',
        detail: `${width}x${height} at ${fps} fps is within H.264 level ${DELIVERY_LEVEL.level} (${rate}); the validator’s format rules were not checked (it could not run)`,
      });
    else
      add({
        id: 'spec.format',
        area: 'spec',
        severity: 'info',
        detail: `${width}x${height} at ${fps} fps: the aspect every tier renders, even sides, within H.264 level ${DELIVERY_LEVEL.level} (${rate})`,
      });
  });

  // ------------------------------------------------------------------ policy
  const narrationPolicy = () => probes.seriesNarration();
  await guard('policy.script', 'policy', () => {
    if (!scoped('policy.script', 'policy', 'script-approval')) return;
    const approved = opts.scriptApproved ?? (idOk ? probes.scriptApproved(projectId, spec) : false);
    const decide = (scriptApproved: boolean) => decideRun({ quality, scriptApproved, specProvider: spec.voice.provider, override: opts.narration, narration: narrationPolicy() });
    const d = decide(approved);
    // the policy gives one reason at a time: what it says once the script is approved (the narration provider) is
    // reported too, so approving the script does not merely reveal the next refusal
    const onceApproved = approved ? d : decide(true);
    if (!d.allowed && d.reason !== onceApproved.reason)
      add({
        id: 'policy.script',
        area: 'policy',
        severity: 'error',
        detail: d.reason!,
        remedy: `read the project’s script.md (written by npm run fae -- validate ${projectId}), then npm run fae -- approve ${projectId} script`,
      });
    if (!onceApproved.allowed)
      add({
        id: 'policy.script',
        area: 'policy',
        severity: 'error',
        detail: onceApproved.reason!,
        remedy: 'use a narration provider the series allows at this quality (config/series.json narration)',
      });
    if (!d.allowed) return;
    if (d.warnings.length) add({ id: 'policy.script', area: 'policy', severity: 'warn', detail: d.warnings.join('; ') });
    else add({ id: 'policy.script', area: 'policy', severity: 'info', detail: `script approved; narration "${d.provider}" allowed at ${quality}` });
  });
  await guard('policy.options', 'policy', () => {
    let problems = 0;
    const refuse = (detail: string, remedy: string) => (problems++, add({ id: 'policy.options', area: 'policy', severity: 'error', detail, remedy }));
    const notice = (detail: string) => (problems++, add({ id: 'policy.options', area: 'policy', severity: 'warn', detail }));
    try {
      assertFrameOptionsAvailable(opts);
    } catch (e) {
      refuse(errorOf(e), '--frames takes png or none; a frame range a-b needs exactly one --shot and kept frames (not --frames none)');
    }
    try {
      assertAudioOptionsAvailable(opts);
    } catch (e) {
      refuse(errorOf(e), 'run without --audio none');
    }
    if (opts.only && !(opts.stopAfter && STOP_POINTS.includes(opts.stopAfter)))
      refuse(
        '--shot renders only some shots; it must stop after the render stage (the run would fail there)',
        `npm run fae -- render ${projectId} --shot ${opts.only.join(',')} (it stops after the render stage)`,
      );
    // the last stage is where every run ends anyway
    if (opts.stopAfter && !STOP_POINTS.includes(opts.stopAfter) && opts.stopAfter !== STAGES[STAGES.length - 1])
      notice(`--stop-after ${opts.stopAfter} is not honoured: a run ends early only after ${STOP_POINTS.join(', ')}; this one goes on to ${last}`);
    const unknown = (opts.only ?? []).filter((id) => !spec.shots.some((s) => s.id === id));
    if (unknown.length) notice(`--shot ${unknown.join(', ')}: not a shot of this film (${spec.shots.map((s) => s.id).join(', ')}): nothing is rendered for it`);
    if (!problems) add({ id: 'policy.options', area: 'policy', severity: 'info', detail: `frames ${frames}, audio ${audio}${opts.only ? `, shots ${selected.join(', ')}` : ''}` });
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
      add({ id: 'tools.ffmpeg', area: 'tools', severity: 'error', detail: missing.join('; '), remedy: `install ffmpeg ${FFMPEG_PIN} (scripts/setup.sh), or set FAE_FFMPEG and FAE_FFPROBE` });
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
    const needs = ffmpegNeeds({ provider, audio, pitch: !!spec.voice.pitch, outputs: asked });
    const wanted = needs.filter((n) => reached(n.stage));
    if (!wanted.length) {
      add({ id: 'tools.ffmpeg.caps', area: 'tools', severity: 'info', detail: NOT_NEEDED(last) });
      return;
    }
    const caps = await probes.capabilities();
    if ('error' in caps) {
      add({
        id: 'tools.ffmpeg.caps',
        area: 'tools',
        severity: 'error',
        detail: `the encoders, filters and muxers of ffmpeg cannot be listed: ${caps.error}`,
        remedy: `install ffmpeg ${FFMPEG_PIN} (scripts/setup.sh), or set FAE_FFMPEG`,
      });
      return;
    }
    const missing = wanted.filter((n) => !hasCapability(caps, n.kind, n.name));
    const names = (list: CapabilityNeed[]) => [...new Set(list.map((n) => n.name))].join(', ');
    const later = needs.filter((n) => !reached(n.stage));
    // what the run goes on without is a warning that names the downgrade; anything else would fail it later
    const downgrades = [...new Set(missing.map((n) => n.downgrade))];
    if (missing.length)
      add({
        id: 'tools.ffmpeg.caps',
        area: 'tools',
        severity: downgrades.includes(undefined) ? 'error' : 'warn',
        detail: `ffmpeg lacks ${missing.map((n) => `${n.kind} ${n.name} (${n.stage}: ${n.for})`).join(', ')}${downgrades.includes(undefined) ? '' : `: the run goes on without it (downgrade ${downgrades.join(', ')})`}`,
        remedy: 'an ffmpeg with libx264, libass, libflite and rubberband (the Ubuntu 24.04 package; scripts/setup.sh checks it), or FAE_FFMPEG',
        data: { missing: missing.map((n) => n.name) },
      });
    else add({ id: 'tools.ffmpeg.caps', area: 'tools', severity: 'info', detail: `all needed: ${names(wanted)}${later.length ? ` (not needed by this run: ${names(later)})` : ''}` });
  });
  await guard('tools.chromium', 'tools', async () => {
    // the framing stage and the Three.js render draw in Chromium; `--shot` skips the framing stage
    if (!scoped('tools.chromium', 'tools', opts.only ? 'render' : 'framing')) return;
    const c = await probes.chromium();
    if ('error' in c)
      add({ id: 'tools.chromium', area: 'tools', severity: 'error', detail: `Playwright's Chromium cannot be located: ${c.error}`, remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
    else if (!c.exists)
      add({ id: 'tools.chromium', area: 'tools', severity: 'error', detail: `Playwright's Chromium is missing (${c.path})`, remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
    else add({ id: 'tools.chromium', area: 'tools', severity: 'info', detail: 'Playwright’s Chromium is installed' });
  });

  // ------------------------------------------------------------------ renderer
  await guard('renderer.runtime', 'renderer', () => {
    if (!scoped('renderer.runtime', 'renderer', 'runtime')) return;
    add({
      id: 'renderer.runtime',
      area: 'renderer',
      severity: 'info',
      detail: probes.runtimeCurrent() ? 'the runtime bundle is current' : 'the runtime bundle will be rebuilt in stage runtime (its sources changed, or it was never built)',
    });
  });
  const backends: Record<string, 'threejs' | 'cycles'> = Object.fromEntries(spec.shots.map((s) => [s.id, 'threejs' as const]));
  // the plan as the renderer.backends probe made it (with each fallback), for the character contract
  let plannedShots: NonNullable<CharacterPreparationOptions['backends']>['shots'] | undefined;
  let planned = false;
  await guard('renderer.backends', 'renderer', async () => {
    if (!scoped('renderer.backends', 'renderer', 'render')) return;
    const plan = await probes.backends(spec, quality, env);
    for (const [id, b] of Object.entries(plan.shots)) backends[id] = b.backend;
    planned = true;
    if (!plan.error) plannedShots = plan.shots;
    if (plan.error) {
      add({
        id: 'renderer.backends',
        area: 'renderer',
        severity: 'error',
        detail: `the render backends cannot be planned: ${plan.error}`,
        remedy: 'set FAE_CYCLES_DEVICE or cycles.device in config/render.json to auto, cpu or gpu (gpu only on a machine with a GPU)',
      });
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
  // generated bodies (the bodies stage generates a missing one, with the `generation` Blender, whatever --shot selects)
  const bodies: GeneratedBodyInspection[] = [];
  await guard('characters.bodies', 'characters', () => {
    const members = spec.cast.filter((m) => m.body);
    if (!members.length) {
      add({ id: 'characters.bodies', area: 'characters', severity: 'info', detail: 'no generated body in the cast' });
      return;
    }
    if (!scoped('characters.bodies', 'characters', 'bodies')) return;
    let makehuman: { dir: string; missing: string[] } | undefined;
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
          detail: `generated body ${m.body} fails ${r.refused.join(', ')}: a production never draws it (the bodies stage refuses it)`,
          remedy: 'change the character spec until its body passes C1 and C4 (npx tsx src/cli/character.ts generate <spec> reports the gates)',
        });
      else if (r.state === 'to-generate') {
        // the generator reads the MakeHuman assets on every generation: without them the bodies stage fails
        const assets = (makehuman ??= probes.makehumanAssets());
        if (assets.missing.length)
          add({
            id: 'characters.bodies',
            area: 'characters',
            severity: 'error',
            subject: m.id,
            detail: `cannot be generated: the MakeHuman CC0 assets the generator reads are missing in ${assets.dir} (${assets.missing.join(', ')})`,
            remedy: 'scripts/fetch-makehuman.sh (fetches them into assets/cache/makehuman), or FAE_MAKEHUMAN_DIR=<a directory that has them>',
          });
        else {
          const again = r.because && r.because !== 'no earlier result' ? `: ${r.because}` : '';
          add({
            id: 'characters.bodies',
            area: 'characters',
            severity: 'info',
            subject: m.id,
            detail: `will be generated and measured in stage bodies (Blender role generation), then the spec is checked again on its measured foot${again}`,
          });
        }
      } else if (r.c10Fails) add({ id: 'characters.bodies', area: 'characters', severity: 'warn', subject: m.id, detail: 'C10 fails against its reference (reported, not refused)' });
      else add({ id: 'characters.bodies', area: 'characters', severity: 'info', subject: m.id, detail: 'generated; C1 and C4 pass' });
    }
  });
  // identity models (threejs.cinematicIdentities): built by the render stage for Three.js shots, with Blender
  const cinematic = cinematicCast(spec);
  const needModels = reached('render') && selected.some((id) => backends[id] === 'threejs');
  let identities: { on: boolean; toBuild: string[] } | { error: string } = { on: false, toBuild: [] };
  try {
    const on = cinematicIdentitiesEnabled(env);
    identities = { on, toBuild: on && needModels ? cinematic.filter((c) => !probes.identityReady(spec, c)) : [] };
  } catch (e) {
    identities = { error: errorOf(e) };
  }
  await guard('renderer.blender', 'renderer', () => {
    if (!scoped('renderer.blender', 'renderer', 'render')) return;
    if ('error' in identities) throw new Error(`the identity models cannot be planned: ${identities.error}`);
    const cyclesShots = cyclesCandidates(spec, cyclesEnabled(env), cfg.backends.default).wanted.filter((id) => selected.includes(id));
    const toGenerate = bodies.filter((b) => b.state === 'to-generate').map((b) => b.cast);
    const needs: Array<{ role: BlenderRole; why: string; severity: 'error' | 'warn'; consequence: string }> = [
      ...(toGenerate.length ? [{ role: 'generation' as const, why: `generated bodies to make (${toGenerate.join(', ')})`, severity: 'error' as const, consequence: 'the bodies stage fails' }] : []),
      ...(cyclesShots.length
        ? [{ role: 'production' as const, why: `Cycles shots (${cyclesShots.join(', ')})`, severity: 'warn' as const, consequence: 'they fall back to Three.js (a downgrade)' }]
        : []),
      ...(identities.toBuild.length
        ? [{ role: 'production' as const, why: `identity models to build (${identities.toBuild.join(', ')})`, severity: 'warn' as const, consequence: 'they are drawn procedurally (a downgrade)' }]
        : []),
    ];
    if (!needs.length) {
      add({ id: 'renderer.blender', area: 'renderer', severity: 'info', detail: 'not needed: no Cycles shot, no generated body to make, no identity model to build' });
      return;
    }
    // one finding per role: the production Blender serves both Cycles shots and identity models
    for (const role of [...new Set(needs.map((n) => n.role))]) {
      const mine = needs.filter((n) => n.role === role);
      const f = blender(role);
      if (f.install) add({ id: 'renderer.blender', area: 'renderer', severity: 'info', subject: role, detail: `Blender ${f.install.version} for ${mine.map((n) => n.why).join('; ')}` });
      else
        add({
          id: 'renderer.blender',
          area: 'renderer',
          severity: mine.some((n) => n.severity === 'error') ? 'error' : 'warn',
          subject: role,
          detail: `no Blender ${f.pinned} for role ${role}, needed for ${mine.map((n) => `${n.why}: ${n.consequence}`).join('; ')}${f.tried.length ? ` (tried: ${f.tried.join('; ')})` : ''}`,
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
    if ('error' in identities) throw new Error(identities.error);
    if (!identities.on) {
      add({ id: 'characters.identities', area: 'characters', severity: 'info', detail: 'threejs.cinematicIdentities is off: Three.js draws the procedural characters, as before' });
      return;
    }
    if (!needModels) {
      add({ id: 'characters.identities', area: 'characters', severity: 'info', detail: 'not needed: no shot of this run is drawn by Three.js' });
      return;
    }
    const toBuild = identities.toBuild;
    const canBuild = toBuild.length > 0 && !!blender('production').install;
    for (const c of cinematic) {
      if (!toBuild.includes(c)) add({ id: 'characters.identities', area: 'characters', severity: 'info', subject: c, detail: 'identity model built' });
      else if (canBuild) add({ id: 'characters.identities', area: 'characters', severity: 'info', subject: c, detail: 'identity model will be built in stage render (Blender)' });
      else {
        const downgrades: Downgrade[] = [{ kind: 'identity-model-skipped', subject: c, requested: 'identity model', used: 'procedural', reason: 'not built and no usable Blender to build it' }];
        add({
          id: 'characters.identities',
          area: 'characters',
          severity: 'warn',
          subject: c,
          detail: 'identity model not built and no Blender to build it: drawn procedurally (a downgrade)',
          data: { downgrades },
        });
      }
    }
  });
  // every cast member through the character production contract, as the render stage will prepare it (read only)
  await guard('characters.contract', 'characters', () => {
    if (!spec.cast.length) {
      add({ id: 'characters.contract', area: 'characters', severity: 'info', detail: 'no cast member' });
      return;
    }
    if (!scoped('characters.contract', 'characters', 'render')) return;
    const prep = probes.characters(spec, { quality, ...(plannedShots ? { backends: { shots: plannedShots } } : {}), ...(opts.only ? { only: opts.only } : {}), env });
    const record = prep.record;
    const source = record.backends === 'plan' ? 'the backend plan' : 'the shots that ask for Cycles (backends not planned)';
    for (const c of prep.contracts) {
      const cast = c.identity.cast;
      const refusals = record.refusals.filter((r) => r.cast === cast);
      const subs = c.substitutions.map(substitutionText);
      if (refusals.length)
        add({
          id: 'characters.contract',
          area: 'characters',
          severity: 'error',
          subject: cast,
          detail: `refused: ${refusals.map((r) => `${r.field}: ${r.reason}`).join('; ')} (the render stage stops on it)`,
          remedy: [...new Set(refusals.map((r) => r.remedy))].join('; '),
          data: { state: c.validation.state, refusals },
        });
      else
        add({
          id: 'characters.contract',
          area: 'characters',
          severity: 'info',
          subject: cast,
          detail: `${c.validation.state}; ${c.usedBy.length} shot(s) of this run by ${source}${subs.length ? `; substitution: ${subs.join('; ')}` : '; no substitution'}`,
          data: { state: c.validation.state, key: c.key, substitutions: c.substitutions },
        });
    }
    // a cast member no contract could be made for (an unknown library character)
    for (const r of record.refusals.filter((x) => !prep.contracts.some((c) => c.identity.cast === x.cast)))
      add({ id: 'characters.contract', area: 'characters', severity: 'error', subject: r.cast, detail: `refused: ${r.field}: ${r.reason} (the render stage stops on it)`, remedy: r.remedy });
  });
  await guard('characters.flags', 'characters', async () => {
    const flags = await probes.productionFlags();
    const on = Object.entries(flags).filter(([, v]) => v);
    add({
      id: 'characters.flags',
      area: 'characters',
      severity: 'info',
      detail: `${on.length ? `on: ${on.map(([k]) => k).join(', ')}` : `all off (${Object.keys(flags).join(', ')})`}; ${VALIDATION_ONLY_ENGINES}`,
      data: flags,
    });
  });
  // the character-detail switch: reads only the variable's value and PROTECTED_PRODUCTIONS (the engine is not loaded)
  await guard('characters.detail', 'characters', () => {
    const name = detailModeEnvName();
    const raw = (env[name] ?? '').trim();
    if (raw === '' || raw === 'disabled') {
      add({
        id: 'characters.detail',
        area: 'characters',
        severity: 'info',
        detail: `${name} is ${raw ? 'disabled' : 'not set'}: no character plan is computed (the character-detail engine is not loaded)`,
      });
      return;
    }
    if (!scoped('characters.detail', 'characters', 'qc')) return;
    // an error only where the run would fail: in another mode no stage of a run loads the engine (ADR-038)
    if (raw === DETAIL_PLAN_MODE && (PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id))
      add({
        id: 'characters.detail',
        area: 'characters',
        severity: 'error',
        subject: spec.id,
        detail: `${name}=${raw}: ${spec.id} is a protected production; the character-detail engine refuses it, so QC's character plan would fail`,
        remedy: `unset ${name} (or set it to disabled) for this production`,
      });
    else if (raw === DETAIL_PLAN_MODE)
      add({
        id: 'characters.detail',
        area: 'characters',
        severity: 'info',
        detail: `${name}=${raw}: QC computes the character plan of every cast member (check character-detail-plan) and adds it to the run's characters.json; nothing is handed to a renderer and no key changes`,
      });
    else
      add({ id: 'characters.detail', area: 'characters', severity: 'info', detail: `${name}=${raw}: no production stage computes a plan in this mode (QC computes it for ${DETAIL_PLAN_MODE} only)` });
  });

  // ------------------------------------------------------------------ audio
  await guard('audio.narration', 'audio', async () => {
    if (!scoped('audio.narration', 'audio', 'audio')) return;
    if (audio === 'none') {
      add({ id: 'audio.narration', area: 'audio', severity: 'info', detail: 'not needed: --audio none' });
      return;
    }
    // a voice belongs to its provider: a run switched to Kokoro (--narration kokoro) keeps the spec's voice, and Kokoro
    // refuses one that is not its own in the audio stage, after the render (the validator checks the spec's provider)
    if (provider === 'kokoro' && provider !== spec.voice.provider && narrationLineIds(spec).length && !Object.hasOwn(KOKORO_VOICES, spec.voice.voice)) {
      add({
        id: 'audio.narration',
        area: 'audio',
        severity: 'error',
        subject: provider,
        detail: `voice "${spec.voice.voice}" (the spec's voice.voice, a ${spec.voice.provider} voice) is not a Kokoro voice: --narration kokoro keeps it, and the audio stage would fail after the render`,
        remedy: 'set voice.provider to "kokoro" and voice.voice to a Kokoro voice in the spec (the series narrator in config/series.json; npm run fae -- voices lists them)',
      });
      return;
    }
    const r = await probes.narration(provider, idOk ? projectDir(projectId) : undefined, spec);
    if (r.available) {
      add({ id: 'audio.narration', area: 'audio', severity: 'info', subject: provider, detail: `narration provider "${provider}" is available${r.detail ? `: ${r.detail}` : ''}` });
      return;
    }
    const flite = provider !== 'flite' && decideRun({ quality, scriptApproved: true, specProvider: spec.voice.provider, override: 'flite', narration: narrationPolicy() }).allowed;
    add({
      id: 'audio.narration',
      area: 'audio',
      severity: 'error',
      subject: provider,
      detail: `narration provider "${provider}" is not available here${r.detail ? ` (${r.detail})` : ''}: the audio stage would fail after the render (there is no silent fallback)`,
      remedy: narrationRemedy(provider, r, { flite, audioNone: allows(() => assertAudioOptionsAvailable({ audio: 'none' })) }),
    });
  });
  await guard('audio.asr', 'audio', () => {
    if (!scoped('audio.asr', 'audio', 'qc')) return;
    if (audio === 'none') {
      add({ id: 'audio.asr', area: 'audio', severity: 'info', detail: 'not needed: --audio none' });
      return;
    }
    const a = probes.asr(env);
    if (a.cached) add({ id: 'audio.asr', area: 'audio', severity: 'info', detail: 'the Whisper model is cached: QC checks the narration against the script' });
    else if (a.downloads) add({ id: 'audio.asr', area: 'audio', severity: 'info', detail: 'the Whisper model is not cached: QC downloads it once (free) to check the narration against the script' });
    else
      add({
        id: 'audio.asr',
        area: 'audio',
        severity: 'warn',
        detail: 'the Whisper model is not cached, and downloads are off: QC skips the narration intelligibility check, which keeps the film from production readiness',
        remedy: 'npm run fae -- models fetch (with the network)',
      });
  });
  await guard('audio.fonts', 'audio', () => {
    // the runtime bundle draws in-scene text with them; captions and graphics follow
    if (!scoped('audio.fonts', 'audio', 'runtime')) return;
    const { fonts, licences } = probes.fonts();
    if (!fonts.length) {
      add({ id: 'audio.fonts', area: 'audio', severity: 'error', detail: 'no font in assets/fonts: in-scene text, captions and graphics cannot be drawn', remedy: 'restore assets/fonts from git' });
      return;
    }
    const family = (f: string) =>
      f
        .replace(/\.(otf|ttf)$/i, '')
        .split('-')[0]
        .toLowerCase();
    const unlicensed = fonts.filter((f) => !licences.some((l) => l.toLowerCase().includes(family(f))));
    if (unlicensed.length)
      add({
        id: 'audio.fonts',
        area: 'audio',
        severity: 'error',
        detail: `no licence file in assets/fonts/licenses for ${unlicensed.join(', ')}`,
        remedy: 'commit the font’s licence next to it, or remove the font',
      });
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
  let workers = 1;
  try {
    workers = planWorkers({ requested: opts.workers, cpus: probes.cpus(), availableMB: probes.memoryMB(), perWorkerMB: WORKER_MEMORY_MB[quality], pending: Math.max(1, selected.length) }).workers;
  } catch {
    // memory.worker reports the probe; the disk plan assumes one worker
  }
  let plan: DiskPlan = emptyDiskPlan(cfg.frames.reserveMB);
  let free: number | null = null;
  await guard('disk.space', 'disk', () => {
    // a run that stops before the render writes nothing but its report: free space is not its concern
    if (!scoped('disk.space', 'disk', 'render')) return;
    plan = diskPlan(spec, quality, {
      frames,
      retain: cfg.frames.retain,
      workers,
      // the register stage derives a preview of every film; the master is encoded beside the film when the spec asks for it
      outputs: { film: reached('compose'), preview: reached('register'), master: asked.master && reached('compose') },
      audio: reached('audio') && audio !== 'none',
      render: reached('render'),
      shots: selected,
      backends,
      bench: probes.bench(),
      existing: idOk ? probes.existing(projectId, quality) : undefined,
      cfg,
    });
    free = probes.freeBytes(outBase ?? paths.output);
    const d = checkDisk(plan, free, 'the output directory');
    add({
      id: 'disk.space',
      area: 'disk',
      severity: d.severity,
      detail: d.detail,
      ...(d.remedy ? { remedy: d.remedy } : {}),
      data: { free, need: plan.need, confident: plan.confident, target: plan.target },
    });
  });
  await guard('memory.worker', 'memory', () => {
    if (!scoped('memory.worker', 'memory', 'render')) return;
    const mem = probes.memoryMB();
    const want = WORKER_MEMORY_MB[quality] + 1024;
    if (mem >= want)
      add({ id: 'memory.worker', area: 'memory', severity: 'info', detail: `${Math.floor(mem)} MB available ≥ ${want} MB for one ${quality} worker and the reserve; ${workers} worker(s)` });
    else
      add({
        id: 'memory.worker',
        area: 'memory',
        severity: 'warn',
        detail: `${Math.floor(mem)} MB available < ${want} MB for one ${quality} worker and the reserve: the run renders with 1 worker, slowly`,
        remedy: 'close other programs',
      });
  });

  // ------------------------------------------------------------------ resume (ADR-043)
  // what the render will do with the frames kept from earlier runs: reuse them (info), render a shot again from frame 0
  // (info), or discard a stale set (warn). Read without changing anything; the shot render decides with the full key
  const threejsKept = !!opts.frameRange || frames === 'png';
  let kept: KeptFrameSet[] | undefined;
  const keptSets = () => (kept ??= outBase ? probes.keptFrames(projectId, spec, quality) : []);
  const used = (s: KeptFrameSet) => selected.includes(s.shot) && s.backend === backends[s.shot] && (s.backend === 'cycles' || threejsKept);
  const keptCount = (s: KeptFrameSet) => s.inspection.recorded || s.inspection.unrecorded.length;
  let timeline: ReturnType<typeof buildTimeline> | undefined;
  const totalOf = (shot: string) => (timeline ??= buildTimeline(spec)).shots.find((t) => t.id === shot)?.renderFrames ?? 0;
  await guard('resume.frames', 'resume', () => {
    if (!scoped('resume.frames', 'resume', 'render')) return;
    if (!outBase) {
      add({ id: 'resume.frames', area: 'resume', severity: 'info', detail: 'not checked: not a project id (spec.id)' });
      return;
    }
    let n = 0;
    for (const set of keptSets()) {
      if (!selected.includes(set.shot) || set.backend !== backends[set.shot] || set.stale.length) continue; // resume.stale, or not this run's
      n++;
      const subject = set.shot;
      const count = keptCount(set);
      if (set.backend === 'threejs' && !threejsKept) {
        add({ id: 'resume.frames', area: 'resume', severity: 'info', subject, detail: `${count} kept frame(s) not used: this run streams its frames (--frames none); the folder is left as it is` });
        continue;
      }
      const i = set.inspection;
      if (i.released) {
        add({
          id: 'resume.frames',
          area: 'resume',
          severity: 'info',
          subject,
          detail: `the kept frames were released (${i.released.reason}): the shot's intermediate is reused, or the shot is rendered again`,
        });
        continue;
      }
      if (!i.manifest) {
        add({ id: 'resume.frames', area: 'resume', severity: 'info', subject, detail: `${i.unrecorded.length} frame file(s) no manifest records: the render deletes them and draws every frame` });
        continue;
      }
      const total = totalOf(set.shot);
      const summary = frameSummary(set, total);
      const unchecked = set.unchecked.length ? ` (not checked before the render: ${set.unchecked.join(', ')})` : '';
      if (summary && summary.reusable > 0)
        add({
          id: 'resume.frames',
          area: 'resume',
          severity: 'info',
          subject,
          detail: `${summary.reusable} of ${total} frame(s) kept: reused, ${summary.missing.length} to render${unchecked}`,
          data: { reusable: summary.reusable, missing: summary.missing.length, total },
        });
      else if (i.reusable > 0)
        add({
          id: 'resume.frames',
          area: 'resume',
          severity: 'info',
          subject,
          detail: `${i.reusable} of ${total} frame(s) kept, not reused: Three.js frame resume is not enabled at ${quality} (FRAME_RESUME_CAPABLE): the shot renders again from frame 0`,
        });
      else add({ id: 'resume.frames', area: 'resume', severity: 'info', subject, detail: `no usable kept frame (${i.corrupt.length} corrupt, ${i.failed.length} failed): every frame is rendered` });
    }
    if (!n) add({ id: 'resume.frames', area: 'resume', severity: 'info', detail: `no kept frames for the shots of this run at ${quality}: every frame is rendered` });
  });
  await guard('resume.stale', 'resume', () => {
    if (!scoped('resume.stale', 'resume', 'render')) return;
    if (!outBase) {
      add({ id: 'resume.stale', area: 'resume', severity: 'info', detail: 'not checked: not a project id (spec.id)' });
      return;
    }
    let n = 0;
    for (const set of keptSets()) {
      if (!set.stale.length) continue;
      n++;
      const why = set.stale.map((d) => `${d.fact} ${shortFact(d.was)} → ${shortFact(d.now)}`).join(', ');
      if (used(set))
        add({
          id: 'resume.stale',
          area: 'resume',
          severity: 'warn',
          subject: set.shot,
          detail: `${set.shot}: ${keptCount(set)} frames will be discarded: ${why}`,
          remedy: `nothing to do: the render draws the shot again; npm run fae -- clean ${projectId} frames frees them now`,
          data: { stale: set.stale, frames: keptCount(set), bytes: set.inspection.bytes },
        });
      else
        add({
          id: 'resume.stale',
          area: 'resume',
          severity: 'info',
          subject: set.shot,
          detail: `${set.shot} (${set.backend}): ${keptCount(set)} stale kept frame(s) this run does not use (${why}): npm run fae -- clean ${projectId} frames frees them`,
        });
    }
    if (!n) add({ id: 'resume.stale', area: 'resume', severity: 'info', detail: `no stale kept frames at ${quality}` });
  });

  // ------------------------------------------------------------------ protection
  const isProtected = (PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id);
  await guard('protection.archive', 'protection', () => {
    if (!isProtected) {
      add({ id: 'protection.archive', area: 'protection', severity: 'info', detail: 'not a protected production' });
      return;
    }
    const scratch = scratchProjectsDir(env);
    // FAE_PROJECTS_DIR alone proves nothing: `projects` (the tracked tree itself) or a link to it is no copy
    const inCheckout = scratch !== undefined && gitCheckoutOf(path.join(scratch, spec.id)) !== undefined;
    if (scratch && !inCheckout)
      add({
        id: 'protection.archive',
        area: 'protection',
        severity: 'info',
        detail: `${spec.id} is a protected production, here a scratch copy (FAE_PROJECTS_DIR) outside any git checkout: its tracked files are not touched`,
      });
    else
      add({
        id: 'protection.archive',
        area: 'protection',
        severity: 'warn',
        detail: `${spec.id} is a protected production (ARCHIVE 001–003): ${inCheckout ? 'FAE_PROJECTS_DIR is inside a git checkout, so its files may be the tracked ones; ' : ''}a run rewrites its tracked production.json and script.md; work on it in a scratch copy outside the checkout (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR) unless the owner asked for this run`,
      });
  });
  await guard('protection.optins', 'protection', () => {
    // the validator refuses these opt-ins for a protected production: reported here, not again under spec.valid
    if (!issues) throw new Error('the validator could not run (spec.valid)');
    const refused = issues.filter((i) => i.severity === 'error' && isProtection(i)).map((i) => i.message);
    if (refused.length)
      add({
        id: 'protection.optins',
        area: 'protection',
        severity: 'error',
        detail: `opt-ins a protected production refuses: ${refused.join('; ')}`,
        remedy: 'remove them: changing a protected production’s outputs is the owner’s decision',
      });
    else add({ id: 'protection.optins', area: 'protection', severity: 'info', detail: isProtected ? 'no opt-in a protected production refuses' : 'not a protected production' });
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
    plan: { backends: planned ? backends : {}, frames, audio, narration: provider, workers, shots: selected },
    disk: { ...plan, free },
    coverage: BRIEF_COVERAGE,
  };
}

/** The blocking findings as one message: every error with its remedy. */
export function blockingMessage(report: PreflightReport): string {
  const errors = report.checks.filter((c) => c.severity === 'error');
  return `preflight: ${errors.length} blocking problem(s) — ${errors.map((c) => `[${c.id}${c.subject ? ` ${c.subject}` : ''}] ${c.detail}${c.remedy ? ` (remedy: ${c.remedy})` : ''}`).join(' | ')}`;
}
