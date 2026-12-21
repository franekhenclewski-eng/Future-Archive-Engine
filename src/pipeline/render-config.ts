/**
 * The render configuration of a run and what the run used that is not what was asked for
 * (docs/production/adr/ADR-042-quality-downgrades-metadata.md).
 *
 * resolveRenderConfig resolves every setting that decides what a run makes once, at the start of the run, each with
 * the place its value came from: the spec (per production), the quality tier, config/render.json, an environment
 * variable or the command line (per run), or the code itself (fixed). The runner writes it to
 * `runs/<runId>/render-config.json` and records its version and hash in the run's history entry; the catalogue keeps
 * a copy in the version directory and a summary in the version's entry. With the spec hash, the engine and the
 * encoder, the hash identifies how a film was made (reproducibility is that 4-tuple).
 *
 * Sampling, denoising and motion blur are settings of the tier (Three.js) or of the Cycles profile the tier maps to,
 * never of a production: no spec field changes them. They are recorded here, not chosen here.
 *
 * downgradesOf lists what a run used that is not what was asked for: a tier below final, a shot drawn by Three.js
 * although it asked for Cycles, a cast member drawn procedurally although its identity model was asked for, a
 * scratch narration voice, a film without sound, frames streamed although the configuration keeps them, a master that
 * was asked for and not made, and a format larger than the final tier renders (an upscale). Pure: the run collects
 * the outcomes (downgradesOfRun) and passes them in. No code path lowers a setting to finish faster: a downgrade is
 * only ever what an operator asked for or what a missing tool forced, and it is recorded.
 */
import { hashOf } from '../core/canonical.js';
import type { DeliveryColor } from '../core/delivery.js';
import { withoutLocalPaths } from '../core/paths.js';
import type { ProductionSpec } from '../core/schema.js';
import { loadSeriesConfig, type FramePersistence, type FrameRetention, type RenderBackendName, type RenderConfig, type RenderProfileName } from '../core/config.js';
import { QUALITY, QUALITY_VERSIONS, profileHash, type QualityName } from '../engines/render/index.js';
import { castCharacter } from '../engines/character/index.js';
import { identityAsset, identityAssetReady } from '../engines/cycles/index.js';
import { validateSpec } from '../engines/story/index.js';
import { PermanentError } from './cache.js';
import type { CatalogueEntry } from './catalogue.js';
import { cinematicCast } from './identity-models.js';
import { writeRunFile } from './journal.js';
import { whyNoNarration, type Downgrade, type HistoryEntry } from './production.js';
import type { RunContext, RunOptions } from './run-context.js';

declare module './run-context.js' {
  interface RunContext {
    /** the run's render configuration, resolved when the run starts (runner.ts; runs/<runId>/render-config.json) */
    renderConfig?: ResolvedRenderConfig;
    /** set by the compose stage when the master the spec asks for was not made: why */
    masterSkipped?: string;
  }
}

/** The version of the resolved render configuration's content (bump it when a setting is added, removed or renamed). */
export const RENDER_CONFIG_VERSION = 'render-config@1.0.0';
export const RENDER_CONFIG_SCHEMA = 'fae.render-config/1';

/** Where a setting's value came from. */
export type SettingSource = 'spec' | 'tier' | 'config' | 'env' | 'cli' | 'fixed';

export interface Setting<T> {
  value: T;
  source: SettingSource;
}

const set = <T>(value: T, source: SettingSource): Setting<T> => ({ value, source });

/** Every setting a run is made with, each with its source (runs/<runId>/render-config.json). */
export interface ResolvedRenderConfig {
  schema: typeof RENDER_CONFIG_SCHEMA;
  version: typeof RENDER_CONFIG_VERSION;
  project: string;
  quality: Setting<QualityName>;
  /** the Three.js tier's published version and content hash (HistoryEntry.profile) */
  profile: Setting<{ version: string; hash: string }>;
  /** the film: its size, frame rate and aspect */
  format: { width: Setting<number>; height: Setting<number>; fps: Setting<number>; aspect: Setting<'9:16'> };
  /** the size Three.js draws a shot at (the tier's; compose scales it to the format) and whether that is an upscale */
  render: { width: Setting<number>; height: Setting<number>; upscale: Setting<boolean> };
  /** Three.js MSAA samples (tier); Cycles path-tracing samples (the profile; null: no Cycles profile for the tier) */
  sampling: { threejs: Setting<number>; cycles: Setting<number | null> };
  denoise: { threejs: Setting<'not-applicable'>; cycles: Setting<boolean | null> };
  motionBlur: { threejs: Setting<'unsupported'>; cycles: Setting<boolean | null> };
  ambientOcclusion: Setting<boolean>;
  depthOfField: Setting<boolean>;
  /** the delivery colour pipeline (legacy when the spec names none) */
  color: Setting<DeliveryColor>;
  /** the film's pixels: 8-bit 4:2:0 (a ProRes master is a 10-bit 4:2:2 container of the same 8-bit picture) */
  bitDepth: Setting<'8-bit 4:2:0'>;
  encode: { video: Setting<'delivery-h264@1.0.0' | 'review-h264@1.0.0'>; audio: Setting<'audio-aac@1.0.0' | null> };
  /** the delivery opt-ins of the spec */
  metadata: Setting<string | null>;
  outputs: Setting<string[]>;
  posterAt: Setting<number | null>;
  backends: {
    default: Setting<RenderBackendName>;
    cyclesEnabled: Setting<boolean>;
    cyclesDevice: Setting<string>;
    /** the Cycles profile the tier maps to (null: none for this tier) */
    cyclesProfile: Setting<RenderProfileName | null>;
    /**
     * the content hash of that profile (profileHash, as quality-snapshots.json records it): every setting Blender gets
     * from it (resolution scale, bounces, adaptive threshold, volumetrics, …), not only the three recorded above
     */
    cyclesProfileHash: Setting<string | null>;
    cinematicIdentities: Setting<boolean>;
    /** the backend each shot asks for (its render.backend, else backends.default); what drew it is an outcome */
    shots: Record<string, Setting<RenderBackendName>>;
  };
  /** whether a Three.js shot keeps its frames (`--frames`, else the tier's config), what the config says, for how long */
  frames: { persist: Setting<FramePersistence>; configured: Setting<FramePersistence>; retain: Setting<FrameRetention>; reserveMB: Setting<number> };
  audio: Setting<'mix' | 'none'>;
  /** the spec's narration voice, and the provider the run asks for (`--narration`, else that voice) */
  voice: Setting<string>;
  narration: Setting<string>;
  /** parallel render workers: not part of the hash (they change the time a run takes, never what it makes) */
  workers: Setting<number | 'auto'>;
  /** first 16 hex digits of the SHA-256 of the settings' values (stable-strict canonical JSON), sources and workers left out */
  hash: string;
}

/** What resolveRenderConfig reads besides the spec and the options. */
export interface RenderConfigInputs {
  /** config/render.json (loadRenderConfig) */
  render: RenderConfig;
  env?: NodeJS.ProcessEnv;
}

type Unhashed = Omit<ResolvedRenderConfig, 'hash'>;

/** The values of the settings, without their sources (what the hash covers). */
function valuesOf(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(valuesOf);
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 2 && 'value' in o && 'source' in o) return valuesOf(o.value);
    return Object.fromEntries(keys.map((k) => [k, valuesOf(o[k])]));
  }
  return x;
}

/** The hash of a resolved configuration: its settings' values, without the sources, the workers or the hash itself. */
export function renderConfigHash(c: Unhashed | ResolvedRenderConfig): string {
  const values: Record<string, unknown> = { ...c };
  delete values.workers;
  delete values.hash;
  return hashOf('stable-strict', valuesOf(values), 16);
}

/** Whether an environment flag switches its feature on for the session (set to '1'). */
const envOn = (env: NodeJS.ProcessEnv, name: string): boolean => env[name] === '1';

/**
 * Resolve the run's render configuration: pure (the configuration file and the environment are passed in). The rules
 * are the ones the stages apply: a shot asks for its `render.backend`, else `backends.default`; FAE_CYCLES=1 and
 * FAE_CINEMATIC_IDENTITIES=1 switch their feature on for the session; FAE_CYCLES_DEVICE overrides cycles.device;
 * `--frames` overrides the tier's `frames.persist`; `--narration` overrides the spec's voice.
 */
export function resolveRenderConfig(spec: ProductionSpec, opts: Pick<RunOptions, 'quality' | 'frames' | 'audio' | 'narration' | 'workers'>, inputs: RenderConfigInputs): ResolvedRenderConfig {
  const { render: cfg } = inputs;
  const env = inputs.env ?? process.env;
  const q = opts.quality;
  const tier = QUALITY[q];
  const profileName = cfg.cycles.qualityToProfile[q] ?? null;
  const profile = profileName ? (cfg.cycles.profiles[profileName] ?? null) : null;
  const upscale = spec.format.width > QUALITY.final.width || spec.format.height > QUALITY.final.height;
  const silent = opts.audio === 'none';
  const color: DeliveryColor = spec.delivery?.color ?? 'legacy';
  const c: Unhashed = {
    schema: RENDER_CONFIG_SCHEMA,
    version: RENDER_CONFIG_VERSION,
    project: spec.id,
    quality: set(q, 'cli'),
    profile: set({ version: QUALITY_VERSIONS[q], hash: profileHash(tier) }, 'tier'),
    format: { width: set(spec.format.width, 'spec'), height: set(spec.format.height, 'spec'), fps: set(spec.format.fps, 'spec'), aspect: set('9:16', 'fixed') },
    render: { width: set(tier.width, 'tier'), height: set(tier.height, 'tier'), upscale: set(upscale, 'spec') },
    sampling: { threejs: set(tier.samples, 'tier'), cycles: set(profile?.samples ?? null, 'config') },
    denoise: { threejs: set('not-applicable', 'fixed'), cycles: set(profile?.denoise ?? null, 'config') },
    motionBlur: { threejs: set('unsupported', 'fixed'), cycles: set(profile?.motionBlur ?? null, 'config') },
    ambientOcclusion: set(tier.ao, 'tier'),
    depthOfField: set(tier.dof, 'tier'),
    color: set(color, spec.delivery?.color ? 'spec' : 'fixed'),
    bitDepth: set('8-bit 4:2:0', 'fixed'),
    encode: {
      video: set(q === 'final' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0', 'tier'),
      audio: set(silent ? null : 'audio-aac@1.0.0', silent ? 'cli' : 'fixed'),
    },
    metadata: set(spec.delivery?.metadata ?? null, 'spec'),
    outputs: set([...(spec.delivery?.outputs ?? [])], 'spec'),
    posterAt: set(spec.delivery?.poster?.at ?? null, 'spec'),
    backends: {
      default: set(cfg.backends.default, 'config'),
      cyclesEnabled: envOn(env, 'FAE_CYCLES') ? set(true, 'env') : set(cfg.backends.cycles.enabled, 'config'),
      cyclesDevice: env.FAE_CYCLES_DEVICE !== undefined ? set(env.FAE_CYCLES_DEVICE, 'env') : set(cfg.cycles.device, 'config'),
      cyclesProfile: set(profileName, 'config'),
      cyclesProfileHash: set(profile ? profileHash(profile) : null, 'config'),
      cinematicIdentities: envOn(env, 'FAE_CINEMATIC_IDENTITIES') ? set(true, 'env') : set(cfg.threejs.cinematicIdentities, 'config'),
      shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.render?.backend ? set(s.render.backend, 'spec') : set(cfg.backends.default, 'config')])),
    },
    frames: {
      persist: opts.frames ? set(opts.frames, 'cli') : set(cfg.frames.persist[q], 'config'),
      configured: set(cfg.frames.persist[q], 'config'),
      retain: set(cfg.frames.retain, 'config'),
      reserveMB: set(cfg.frames.reserveMB, 'config'),
    },
    audio: silent ? set('none', 'cli') : set('mix', opts.audio ? 'cli' : 'fixed'),
    voice: set(spec.voice.provider, 'spec'),
    narration: opts.narration !== undefined ? set(opts.narration, 'cli') : set(spec.voice.provider, 'spec'),
    workers: opts.workers !== undefined ? set(opts.workers, 'cli') : set('auto', 'fixed'),
  };
  return { ...c, hash: renderConfigHash(c) };
}

/** What HistoryEntry.renderConfig keeps of it. */
export const renderConfigRef = (c: ResolvedRenderConfig): NonNullable<HistoryEntry['renderConfig']> => ({ version: c.version, hash: c.hash });

/** What the catalogue keeps of it: the reference, the film's format and how many shots each backend drew. */
export function catalogueRenderConfig(c: ResolvedRenderConfig, drawn: Record<string, RenderBackendName>): NonNullable<CatalogueEntry['renderConfig']> {
  const used = Object.values(drawn);
  return {
    version: c.version,
    hash: c.hash,
    width: c.format.width.value,
    height: c.format.height.value,
    fps: c.format.fps.value,
    aspect: '9:16',
    backends: { threejs: used.filter((b) => b === 'threejs').length, cycles: used.filter((b) => b === 'cycles').length },
    frames: c.frames.persist.value,
  };
}

/** What a run ended up using, as the stages found it (the input of downgradesOf). */
export interface RunOutcomes {
  /** per shot: the backend that drew it and, for a fallback, why (the shot states) */
  shots?: Record<string, { backend: RenderBackendName; fallback?: string }>;
  /** cinematic cast members drawn procedurally although their model was asked for, and why */
  identitiesSkipped?: Record<string, string>;
  /** the narration as the run made it (HistoryEntry.narration) */
  narration?: { provider: string; override: boolean; tiers: string[]; production: boolean };
  /** the providers a final film may use (config/series.json narration.finalProviders) */
  finalProviders?: readonly string[];
  /** why the film has no soundtrack (`--audio none`) */
  audioReason?: string;
  /** the master asked for and not made, and why */
  masterSkipped?: string;
}

/**
 * Everything a run used that is not what was asked for. Pure, and in a fixed order (by kind, then subject), so the
 * same run gives the same list.
 */
export function downgradesOf(c: ResolvedRenderConfig, o: RunOutcomes = {}): Downgrade[] {
  const out: Downgrade[] = [];
  const q = c.quality.value;
  if (q !== 'final')
    out.push({ kind: 'quality-tier', requested: 'final', used: q, reason: `a ${q} run: ${c.render.width.value}x${c.render.height.value} and the ${q} tier's effects, for review only` });
  for (const [id, s] of Object.entries(o.shots ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const asked = c.backends.shots[id]?.value;
    if (asked && asked !== s.backend) out.push({ kind: 'backend-fallback', subject: id, requested: asked, used: s.backend, reason: s.fallback ?? `${asked} was not available` });
  }
  for (const [cast, why] of Object.entries(o.identitiesSkipped ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    out.push({ kind: 'identity-model-skipped', subject: cast, requested: 'identity model', used: 'procedural stand-in', reason: why });
  const n = o.narration;
  // a scratch voice is a downgrade when the run overrode the spec's voice, or when the spec's voice is a production
  // voice that fell back (a spec that names a scratch voice gets what it asked for); a film with no narration at all (no
  // narration line, or --audio none, its own downgrade) made no voice, scratch or other: QC's narration check reports it
  if (n && !whyNoNarration(n) && !n.production && (n.override || (o.finalProviders ?? []).includes(c.voice.value)))
    out.push({
      kind: 'narration-scratch',
      requested: c.voice.value,
      used: `${n.provider} (${n.tiers.join('+')})`,
      reason: n.override ? 'narration provider overridden for this run (--narration)' : 'the narration fell back to a scratch voice',
    });
  if (c.audio.value === 'none') out.push({ kind: 'audio-none', requested: 'mix', used: 'none', reason: o.audioReason ?? 'requested with --audio none' });
  // streaming is a downgrade only where the configuration keeps the frames (what the tier says is not one)
  if (c.frames.persist.value === 'none' && c.frames.configured.value === 'png')
    out.push({ kind: 'frames-none', requested: 'png', used: 'none', reason: 'frames streamed into the encoder (--frames none): nothing to resume from' });
  if (o.masterSkipped !== undefined) out.push({ kind: 'master-skipped', subject: 'master-prores@1.0.0', requested: 'master-prores@1.0.0', used: 'none', reason: o.masterSkipped });
  if (c.render.upscale.value) {
    const threejs = Object.entries(o.shots ?? {})
      .filter(([, s]) => s.backend === 'threejs')
      .map(([id]) => id)
      .sort();
    const all = Object.keys(o.shots ?? {}).length;
    // Cycles renders at the format's size scaled by its profile; Three.js at the tier's fixed size: only its shots are scaled up
    if (!o.shots || threejs.length)
      out.push({
        kind: 'upscale',
        ...(o.shots && threejs.length < all ? { subject: threejs.join(',') } : {}),
        requested: `${c.format.width.value}x${c.format.height.value}`,
        used: `${c.render.width.value}x${c.render.height.value} upscaled`,
        reason: `the format is larger than the final tier renders (${QUALITY.final.width}x${QUALITY.final.height})`,
      });
  }
  return out;
}

/** One line of downgrades for the film's `fae_downgrades` tag: `kind:requested>used` (with `subject ` before them), `;` between. */
export function formatDowngrades(list: readonly Downgrade[]): string {
  if (!list.length) return 'none';
  return list.map((d) => `${d.kind}:${d.subject ? `${d.subject} ` : ''}${d.requested}>${d.used}`.replace(/\s*[;\r\n]+\s*/g, ', ')).join(';');
}

/** The `fae_*` tags of a film (spec delivery.metadata fae-tags@1.0.0); the catalogue version is not known yet. */
export function metadataTags(a: {
  projectId: string;
  runId: string;
  config: ResolvedRenderConfig;
  specHash: string;
  engine?: HistoryEntry['engine'];
  downgrades: readonly Downgrade[];
}): Record<string, string> {
  const { config: c } = a;
  const e = a.engine;
  return {
    fae_project: a.projectId,
    fae_run: a.runId,
    fae_quality: c.quality.value,
    fae_profile: `${c.quality.value}@${c.profile.value.version}#${c.profile.value.hash}`,
    fae_spec: a.specHash,
    fae_engine: e ? `${e.engine}+${e.git}${e.dirty ? '-dirty' : ''}` : 'unknown',
    fae_render_config: `${c.version}#${c.hash}`,
    fae_downgrades: formatDowngrades(a.downgrades),
    fae_audio: c.audio.value,
    fae_color: c.color.value,
  };
}

/** The journal file of the resolved configuration (copied into the version directory by the register stage). */
export const RENDER_CONFIG_FILE = 'render-config.json';

/** Write runs/<runId>/render-config.json. */
export function writeRenderConfig(run: Pick<RunContext, 'journal' | 'projectId' | 'runId'>, c: ResolvedRenderConfig): string {
  return writeRunFile(run, RENDER_CONFIG_FILE, c);
}

/**
 * The validation that depends on the run's quality (the validate stage checks the spec without one): a final run
 * refuses what only a final film may not have, an upscale (story/validate.ts formatUpscaleIssues). Only a final run
 * has such errors, so only a final run is validated again.
 */
export function assertValidAtQuality(ctx: Pick<RunContext, 'spec' | 'opts' | 'log'>): void {
  if (ctx.opts.quality !== 'final') return;
  const errors = validateSpec(ctx.spec, { quality: ctx.opts.quality }).filter((i) => i.severity === 'error');
  for (const i of errors) ctx.log.error(`story: ${i.message}`, { shot: i.shot });
  if (errors.length) throw new PermanentError(`${errors.length} story validation error(s) at final quality: ${errors.map((i) => i.message).join('; ')}`);
}

/**
 * Cinematic cast members drawn procedurally by Three.js although the run asked for their shared model
 * (threejs.cinematicIdentities on): those of the shots Three.js drew whose identity model is not built. With the flag
 * off nothing was asked for, so nothing is skipped.
 */
export function identitiesSkipped(spec: ProductionSpec, drawnByThree: readonly string[], asked: boolean): Record<string, string> {
  if (!asked) return {};
  const inThree = new Set(spec.shots.filter((s) => drawnByThree.includes(s.id)).flatMap((s) => s.characters.map((c) => c.cast)));
  const out: Record<string, string> = {};
  for (const cast of cinematicCast(spec).filter((c) => inThree.has(c))) {
    try {
      const def = castCharacter(spec, cast);
      if (def && !identityAssetReady(identityAsset(def))) out[cast] = 'identity model not built (no usable Blender, or its build failed: see the run log)';
    } catch (e) {
      out[cast] = `identity model not checked: ${(e as Error).message.slice(0, 200)}`;
    }
  }
  return out;
}

/**
 * What the run used so far, from its context: the states of the shots its render stage drew or reused (none before
 * that stage: a shot state of an earlier run says nothing about this one), the narration, the soundtrack, the master.
 */
export function runOutcomes(ctx: Pick<RunContext, 'spec' | 'opts' | 'state' | 'entry' | 'renderStats' | 'renderConfig' | 'masterSkipped'>): RunOutcomes {
  const { spec, opts, state, entry } = ctx;
  const states = state.shots[opts.quality] ?? {};
  const touched = new Set([...ctx.renderStats.rendered, ...ctx.renderStats.cached]);
  let shots: RunOutcomes['shots'];
  for (const s of spec.shots) {
    const st = states[s.id];
    if (!st || !touched.has(s.id)) continue;
    (shots ??= {})[s.id] = { backend: st.backend ?? 'threejs', ...(st.fallback ? { fallback: st.fallback } : {}) };
  }
  let finalProviders: readonly string[] = [];
  try {
    finalProviders = loadSeriesConfig().narration.finalProviders;
  } catch {
    // without the series configuration no voice is known to be a production voice: a fallback is not reported
  }
  const drawnByThree = Object.entries(shots ?? {})
    .filter(([, s]) => s.backend === 'threejs')
    .map(([id]) => id);
  return {
    ...(shots ? { shots } : {}),
    identitiesSkipped: identitiesSkipped(spec, drawnByThree, ctx.renderConfig?.backends.cinematicIdentities.value ?? false),
    ...(entry.narration ? { narration: entry.narration } : {}),
    finalProviders,
    ...(entry.audio?.reason ? { audioReason: entry.audio.reason } : {}),
    ...(ctx.masterSkipped !== undefined ? { masterSkipped: ctx.masterSkipped } : {}),
  };
}

/** The longest reason a recorded downgrade keeps. */
export const DOWNGRADE_REASON_MAX = 500;

/**
 * A downgrade as the committed records keep it (production.json, catalogue.json): its reason is tool text (a backend
 * plan naming the Blender paths it tried, an ffmpeg error naming the files it wrote), so it is written on one line,
 * with no local directory in it (withoutLocalPaths: the checkout `.`, the output `$FAE_OUTPUT_DIR`, the home `~`) and
 * at most DOWNGRADE_REASON_MAX characters, as the runner writes a stage's error.
 */
export function recordedDowngrade(d: Downgrade): Downgrade {
  return { ...d, reason: withoutLocalPaths(d.reason).replace(/\s+/g, ' ').trim().slice(0, DOWNGRADE_REASON_MAX) };
}

/**
 * The run's downgrades so far, recorded on its history entry (HistoryEntry.downgrades, the render report, the
 * catalogue): computed again from the context each time, so the last call has them all. Nothing without a resolved
 * configuration (a run that failed before it started). Their reasons are written as a committed record may hold them
 * (recordedDowngrade).
 */
export function noteDowngrades(ctx: Pick<RunContext, 'spec' | 'opts' | 'state' | 'entry' | 'renderStats' | 'renderConfig' | 'masterSkipped'>): Downgrade[] {
  if (!ctx.renderConfig) return ctx.entry.downgrades ?? [];
  const list = downgradesOf(ctx.renderConfig, runOutcomes(ctx)).map(recordedDowngrade);
  ctx.entry.downgrades = list;
  return list;
}
