/**
 * Configuration, separated from code:
 *  - config/series.json  — series-wide creative defaults (narrator voice, naming).
 *  - config/engines.json — optional engines switched off.
 *  - environment variables (FAE_*) — machine/session settings. `.env.example` lists them; nothing secret is
 *    read from files in the repository.
 * Every file is validated with zod and fails with a message that names the file and the field.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ROOT } from './paths.js';
import { RenderProfileSpec } from './scene-contract.js';

export const CONFIG_DIR = path.join(ROOT, 'config');

export const SeriesConfig = z.object({
  name: z.string().min(1),
  /** Display label; {nnn} = zero-padded archive number. */
  archiveLabel: z.string().includes('{nnn}'),
  /** Project id pattern; {nnn} = zero-padded archive number, {slug} = kebab-case title or working title. */
  projectIdPattern: z.string().includes('{nnn}'),
  narrator: z.object({
    provider: z.string().min(1),
    voice: z.string().min(1),
    rate: z.number().positive().default(1),
    treatment: z.enum(['none', 'documentary', 'transmission']).default('documentary'),
  }),
  narration: z.object({
    /** Providers allowed for a final-quality production. Scratch voices (flite) and silence never are. */
    finalProviders: z.array(z.string()).min(1),
    /** Providers allowed for draft/preview runs. */
    draftProviders: z.array(z.string()).min(1),
  }),
});
export type SeriesConfig = z.infer<typeof SeriesConfig>;

export const EnginesConfig = z.object({ disabled: z.array(z.string()).default([]) });
export type EnginesConfig = z.infer<typeof EnginesConfig>;

export const RenderBackendName = z.enum(['threejs', 'cycles']);
export type RenderBackendName = z.infer<typeof RenderBackendName>;
export const RenderProfileName = z.enum(['draft', 'review', 'high', 'production']);
export type RenderProfileName = z.infer<typeof RenderProfileName>;

/** How a Three.js shot's frames reach the encoder: kept as PNG files (`png`) or piped (`none`). */
export const FramePersistence = z.enum(['png', 'none']);
export type FramePersistence = z.infer<typeof FramePersistence>;
/** How long kept frames stay: until the shot's intermediate is verified, until the version is delivered, or always. */
export const FrameRetention = z.enum(['until-shot-verified', 'until-delivered', 'always']);
export type FrameRetention = z.infer<typeof FrameRetention>;

export const RenderConfig = z.object({
  backends: z.object({
    default: RenderBackendName.default('threejs'),
    /** Feature flag for the Cycles backend; FAE_CYCLES=1 overrides it for a session. */
    cycles: z.object({ enabled: z.boolean().default(false) }).prefault({}),
  }),
  /**
   * Three.js draws cast members that have a cinematic identity from the identity's shared model (the Blender
   * builder's skinned GLB, src/engines/cycles/identity-assets.ts) instead of the procedural stand-in, so both
   * backends draw the same character. Feature flag: FAE_CINEMATIC_IDENTITIES=1 overrides it for a session.
   */
  threejs: z.object({ cinematicIdentities: z.boolean().default(false) }).prefault({}),
  cycles: z.object({
    /** "auto" (FAE_BLENDER, then PATH, then /opt/blender-*) or a path to the blender binary. */
    blender: z.string().default('auto'),
    minVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    /** auto | cpu | gpu (gpu = the best available of OPTIX, CUDA, HIP, METAL, ONEAPI; refused when none). */
    device: z.enum(['auto', 'cpu', 'gpu']).default('auto'),
    /** run quality → profile; `high` is optional (a run at high quality is refused when it is missing) */
    qualityToProfile: z.object({ draft: RenderProfileName, preview: RenderProfileName, high: RenderProfileName.optional(), final: RenderProfileName }),
    profiles: z.record(RenderProfileName, RenderProfileSpec),
  }),
  /**
   * Frame persistence (docs/production/adr/ADR-044-pipeline-seams.md): whether a Three.js shot keeps its frames as
   * PNG files before the encode (`png`) or pipes them straight into ffmpeg (`none`, the behaviour before Part VI), per
   * run quality; how long kept frames stay; and the disk reserve kept free while they are written. Cycles always keeps
   * its frames. The committed config/render.json sets every tier to `png` (the WP11 activation check passed at draft,
   * preview, high and final: docs/production/adr/ADR-037-frame-persistence.md, amendment 2026-12-21). The defaults
   * here stay `none`: they apply only to a file without the block (or a tier it leaves out), which is a configuration
   * written before Part VI, and such a file keeps streaming, as it did, instead of starting to keep frames on disk.
   */
  frames: z
    .object({
      persist: z
        .object({
          draft: FramePersistence.default('none'),
          preview: FramePersistence.default('none'),
          high: FramePersistence.default('none'),
          final: FramePersistence.default('none'),
        })
        .prefault({}),
      retain: FrameRetention.default('until-shot-verified'),
      reserveMB: z.number().int().nonnegative().default(2048),
    })
    .prefault({}),
});
export type RenderConfig = z.infer<typeof RenderConfig>;

function readJson<T>(file: string, schema: z.ZodType<T>, fallback?: T): T {
  if (!fs.existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`config file missing: ${path.relative(ROOT, file)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${path.relative(ROOT, file)}: invalid JSON (${(e as Error).message})`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(`${path.relative(ROOT, file)}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  return r.data;
}

const cache = new Map<string, unknown>();
function cached<T>(key: string, load: () => T): T {
  if (!cache.has(key)) cache.set(key, load());
  return cache.get(key) as T;
}

export const loadSeriesConfig = (dir = CONFIG_DIR): SeriesConfig => cached(`series:${dir}`, () => readJson(path.join(dir, 'series.json'), SeriesConfig));
export const loadRenderConfig = (dir = CONFIG_DIR): RenderConfig => cached(`render:${dir}`, () => readJson(path.join(dir, 'render.json'), RenderConfig));
export const loadEnginesConfig = (dir = CONFIG_DIR): EnginesConfig => cached(`engines:${dir}`, () => readJson(path.join(dir, 'engines.json'), EnginesConfig, { disabled: [] }));

/** Format "ARCHIVE {nnn}" / "archive-{nnn}-{slug}" patterns. */
export function formatArchive(pattern: string, archiveNumber: number, slug = ''): string {
  return pattern.replace('{nnn}', String(archiveNumber).padStart(3, '0')).replace('{slug}', slug);
}

/** kebab-case slug of a title ("Nothing Ever Happened Here" → "nothing-ever-happened-here"). */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Environment variables the engine reads. All optional; none is a secret. Documented in .env.example and
 * docs/CONFIGURATION.md. Read lazily so tests can change process.env.
 */
export const ENV_VARS = {
  FAE_OUTPUT_DIR: 'Where productions write output (default ./output). Point it at persistent storage to keep renders.',
  FAE_LOG_LEVEL: 'debug | info | warn | error (default info).',
  FAE_OFFLINE: '1 = never download models; checks that need an uncached model are skipped with a warning.',
  FAE_MODEL_CACHE: 'Model cache directory (default assets/cache/hf, not committed).',
  FAE_OPERATOR:
    'Name recorded with approvals and reviews (unset or blank: operator). It is written into the committed projects/<id>/production.json, so it is public: use a handle, not a personal name.',
  FAE_LLM_URL: 'Optional OpenAI-compatible server on loopback for narration refinement (http://127.0.0.1:<port>/v1).',
  FAE_LLM_MODEL: 'Model name for FAE_LLM_URL.',
  FAE_CYCLES: '1 = enable the Cycles render backend for this session (config/render.json backends.cycles.enabled).',
  FAE_BLENDER: 'Path to the blender binary for the Cycles backend (default: PATH, then /opt/blender-*).',
  FAE_CYCLES_DEVICE: 'auto | cpu | gpu — overrides config/render.json cycles.device for this session.',
  FAE_CINEMATIC_IDENTITIES: '1 = Three.js draws cinematic identities with the shared identity asset (config/render.json threejs.cinematicIdentities); needs Blender to build it once.',
  FAE_TTS_APPROVED:
    'Reserved; no code reads it: external TTS providers are stubs that always refuse (src/engines/audio/tts/provider.ts). Kept for the approval of a paid provider once one is implemented. Never set it on your own.',
  FAE_PROJECTS_DIR:
    'A scratch projects tree: specs and records are read and written in $FAE_PROJECTS_DIR/<id> instead of projects/ and testbeds/ (no fallback to them). Needs FAE_OUTPUT_DIR; an output directory is bound to the tree that first used it (output/<id>/.origin).',
  FAE_FFMPEG: 'The ffmpeg binary to run (default: ffmpeg on PATH). Used as a separate process, never linked.',
  FAE_FFPROBE: 'The ffprobe binary to run (default: ffprobe on PATH).',
  FAE_BUILD_CACHE:
    'Scene-build cache of the Blender builder (builder.py; default <FAE_OUTPUT_DIR or output>/_cache/blender-build, set for every Blender run of runBlender). 0 or empty = every build fresh.',
  FAE_PHYSICS_CACHE: 'off = always re-simulate; anything else (default) reuses output/_physics results whose fingerprint matches.',
  FAE_MAKEHUMAN_DIR: 'The MakeHuman CC0 assets (default assets/cache/makehuman, fetched by scripts/fetch-makehuman.sh, not committed). In a git worktree, point it at the copy in the main checkout.',
  FAE_DEFORMATION: 'disabled | preview | validation (default disabled): run mode of the deformation engine for this session; production-opt-in is refused from the environment (ADR-048).',
  FAE_MOTION: 'disabled | preview | validation (default disabled): run mode of the motion engine for this session; production-opt-in is refused from the environment (ADR-048).',
  FAE_CHARACTER_DETAIL:
    'disabled | preview | validation (default disabled): run mode of the character-detail engine for this session; production-opt-in is refused from the environment (ADR-048). With validation, QC computes the character plan (check character-detail-plan); preflight refuses validation for ARCHIVE 001–003.',
  FAE_GARMENT_PHYSICS: 'disabled | preview | validation (default disabled): run mode of the garment physics engine for this session; production-opt-in is refused from the environment (ADR-048).',
} as const;

/**
 * Who approvals and creative reviews are recorded as: FAE_OPERATOR (trimmed), else, when it is unset or blank, the
 * neutral 'operator'. Never the OS user name: the value is written into the committed projects/<id>/production.json,
 * which is public.
 */
export function operatorName(env: NodeJS.ProcessEnv = process.env): string {
  return env.FAE_OPERATOR?.trim() || 'operator';
}

/** True when no model may be downloaded: FAE_OFFLINE=1 or the `models` integration is disabled. */
export function offline(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FAE_OFFLINE === '1' || loadEnginesConfig().disabled.includes('models');
}

/** Does the Three.js backend draw cinematic identities with their shared Blender-built model (identity asset)? */
export function cinematicIdentitiesEnabled(env: NodeJS.ProcessEnv = process.env, dir = CONFIG_DIR): boolean {
  return env.FAE_CINEMATIC_IDENTITIES === '1' || loadRenderConfig(dir).threejs.cinematicIdentities;
}

/** Is the Cycles backend switched on (config flag or FAE_CYCLES=1)? */
export function cyclesEnabled(env: NodeJS.ProcessEnv = process.env, dir = CONFIG_DIR): boolean {
  return env.FAE_CYCLES === '1' || loadRenderConfig(dir).backends.cycles.enabled;
}
