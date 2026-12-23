/**
 * The Cycles backend (ADR-046): Blender's path tracer, opt-in per shot (`render.backend: "cycles"`) and switched on by
 * config/render.json backends.cycles.enabled or FAE_CYCLES=1. Its scene is exported from the Three.js runtime (the
 * scene contract), Blender renders the frames one Blender at a time, and the frames are always kept
 * (output/<id>/cycles/<quality>/<shot>/frames/) so an interrupted shot resumes. The code moved unchanged from
 * src/pipeline/backends.ts (planning, QC) and src/pipeline/shot-render.ts (the render and its run record).
 */
import path from 'node:path';
import { cyclesEnabled, loadRenderConfig, type RenderConfig } from '../../core/config.js';
import type { RenderProfileSpec } from '../../core/scene-contract.js';
import { FOOT_CONTACT_LIMITS, castCharacter, identityHash } from '../../engines/character/index.js';
import {
  chooseDevice,
  cyclesAssetPinsHash,
  cyclesBlockers,
  cyclesSourceHash,
  gradeSourceHash,
  detectHardware,
  findBlender,
  FOOT_WARNING,
  footContactWarning,
  measureKeptCyclesFeet,
  profileFor,
  renderShotCycles,
  renderSize,
  type BlenderInstall,
} from '../../engines/cycles/index.js';
import { QUALITY, profileHash, type QualityName } from '../../engines/render/index.js';
import type { CheckResult } from '../../engines/qc/index.js';
import { encoderInfo } from '../../lib/media/ffmpeg.js';
import { BLENDER_MEMORY_MB, RENDER_RETRY } from '../jobs.js';
import type { RunContext } from '../run-context.js';
import type { ShotFrameSet, ShotState } from '../state.js';
import { openNondeterminism } from './open-nondeterminism.js';
import type { BackendCapabilities, BackendShotRecord, KeySaltInput, RenderBackend, ShotPlan, ShotRenderRequest } from './types.js';

/** A Cycles shot's plan: the Blender that renders it, the device, the profile of the run's quality and the key salt. */
export interface CyclesShotPlan extends ShotPlan {
  backend: 'cycles';
  blender: BlenderInstall;
  device: string;
  profile: { name: string; spec: RenderProfileSpec };
  salt: Record<string, unknown>;
}

const DEVICES = ['auto', 'cpu', 'gpu'] as const;

/** Contact error (fingertip to target, while fully reached) that QC accepts, the limit of every IK contact, / still tolerates. */
export const CONTACT_PASS_MM = FOOT_CONTACT_LIMITS.ikErrorMm;
export const CONTACT_WARN_MM = 30;

/**
 * The key salt of a Cycles shot. The device is not part of it: CPU and GPU Cycles draw the same image (noise pattern
 * aside), so switching hardware does not invalidate finished shots. The profile, the Blender-side sources, the pinned
 * assets and the Blender minor version are; for a graded shot also the post stage that writes its file (keySalt).
 */
export function cyclesSalt(profile: { name: string; spec: RenderProfileSpec }, blenderVersion: string): Record<string, unknown> {
  return { backend: 'cycles', source: cyclesSourceHash(), assets: cyclesAssetPinsHash(), profile, blender: blenderVersion.split('.').slice(0, 2).join('.') };
}

/** The shot's frames go through the shared post stage on their way to its file (render-shot.ts): a look, or a post track. */
const isGraded = ({ shot, look }: KeySaltInput) => !!look || !!shot.look || Object.keys(shot.tracks ?? {}).some((t) => t.startsWith('post.'));

/** The folder a Cycles shot is rendered in: its scene, its kept frames and the report of its render. */
const cyclesWorkDir = (ctx: Pick<RunContext, 'dirs' | 'opts'>, shotId: string) => path.join(ctx.dirs.base, 'cycles', ctx.opts.quality, shotId);

/**
 * The adapter's warnings of a shot. The one about its feet is taken from the shot's measurement, not from its render: the
 * feet of a finished shot can have been measured again since, with other metrics.
 */
function adapterWarnings(shot: BackendShotRecord): string[] {
  const recorded = shot.cycles?.warnings ?? [];
  if (!shot.footContact) return recorded;
  const feet = footContactWarning(shot.footContact);
  return [...recorded.filter((w) => !w.startsWith(FOOT_WARNING)), ...(feet ? [feet] : [])];
}

/**
 * QC checks of the Cycles shots: whether Cycles kept every character's identity, how close hands came to their
 * targets, and the adapter's warnings. Technical checks only: a pass says nothing about how a shot looks.
 */
export function cyclesChecks(spec: Parameters<RenderBackend['checks']>[0], shots: Readonly<Record<string, BackendShotRecord | undefined>>): CheckResult[] {
  const out: CheckResult[] = [];
  const cyc = spec.shots.filter((s) => shots[s.id]?.backend === 'cycles');
  if (!cyc.length) return out;
  const drift: string[] = [];
  for (const shot of cyc) {
    const got = shots[shot.id]!.cycles?.identities ?? {};
    for (const c of shot.characters) {
      // the definition the cast member is drawn as: a generated body (cast `body`) has its own identity hash
      const def = castCharacter(spec, c.cast);
      if (!def) continue;
      if (got[c.cast] !== identityHash(def)) drift.push(`${shot.id} ${c.cast}: built ${got[c.cast] ?? 'nothing'}, expected ${identityHash(def)}`);
    }
  }
  out.push({
    id: 'cycles-identity',
    title: 'Cycles characters built from the current library definitions',
    status: drift.length ? 'fail' : 'pass',
    detail: drift.length ? drift.join('; ') : `${cyc.length} shot(s), identity hashes match`,
  });
  const contacts = cyc.map((s) => [s.id, shots[s.id]!.cycles?.contactMaxMm] as const).filter((x): x is readonly [string, number] => typeof x[1] === 'number');
  if (contacts.length) {
    const worst = Math.max(...contacts.map((c) => c[1]));
    out.push({
      id: 'cycles-contact',
      title: `Hands reach their targets (fingertip error ≤ ${CONTACT_PASS_MM} mm)`,
      status: worst <= CONTACT_PASS_MM ? 'pass' : worst <= CONTACT_WARN_MM ? 'warn' : 'fail',
      detail: contacts.map(([id, mm]) => `${id} ${mm} mm`).join(', '),
    });
  }
  const warnings = cyc.flatMap((s) => adapterWarnings(shots[s.id]!).map((w) => `${s.id}: ${w}`));
  out.push({ id: 'cycles-adapter', title: 'Cycles adapter performed everything the contract asked', status: warnings.length ? 'warn' : 'pass', detail: warnings.join(' | ') || 'no warnings' });
  return out;
}

/**
 * What the Cycles adapter reproduces (src/engines/cycles/blender/render_contract.py): motion blur when a profile or the
 * look's shutter asks for it, depth of field from the camera samples, a volume domain for fog when the profile allows
 * volumetrics, OpenImageDenoise, path-traced occlusion, bounces and transmission (materials.py); hair is not in the
 * scene contract, so no hair on the production path.
 */
export const CYCLES_CAPABILITIES: BackendCapabilities = Object.freeze({
  motionBlur: 'native',
  depthOfField: 'native',
  volumetrics: 'native',
  denoising: 'native',
  ambientOcclusion: 'native',
  bounceLight: 'native',
  refraction: 'native',
  hair: 'none',
});

export const cyclesBackend: RenderBackend<CyclesShotPlan> = Object.freeze<RenderBackend<CyclesShotPlan>>({
  name: 'cycles' as const,
  label: 'Cycles',
  capabilities: CYCLES_CAPABILITIES,
  frames: 'always' as const,
  // its scene contract is exported from the browser (a chromium slot), then the one Blender renders it (the Blender slot)
  job: Object.freeze({ slots: Object.freeze({ chromium: 1 as const, blender: 1 as const, memMB: BLENDER_MEMORY_MB }), retry: RENDER_RETRY.cycles }),
  models: false,
  switch: Object.freeze({
    on: (env: NodeJS.ProcessEnv) => cyclesEnabled(env),
    off: 'Cycles backend is switched off (config/render.json backends.cycles.enabled; FAE_CYCLES=1 for one session)',
  }),
  settings(quality: QualityName, cfg?: RenderConfig) {
    const c = cfg ?? loadRenderConfig();
    const p = profileFor(c, quality);
    const size = renderSize(QUALITY[quality].width, QUALITY[quality].height, p.spec);
    return { backend: 'cycles' as const, quality, profile: { name: p.name, hash: profileHash(p.spec) }, values: { ...p.spec, width: size.width, height: size.height } };
  },
  blockers: (spec, shot) => cyclesBlockers(spec, shot),
  async prepare({ quality, shots, log, env, cfg }) {
    const found = findBlender(cfg, env);
    if (!found.install) return { refused: `no usable Blender ≥ ${cfg.cycles.minVersion} (tried: ${found.tried.join(', ') || 'nothing'}; set FAE_BLENDER)` };
    const requested = env.FAE_CYCLES_DEVICE ?? cfg.cycles.device;
    if (!(DEVICES as readonly string[]).includes(requested)) throw new Error(`FAE_CYCLES_DEVICE / cycles.device must be one of ${DEVICES.join(', ')}, got "${requested}"`);
    const hw = await detectHardware(found.install.path);
    const device = chooseDevice(requested as (typeof DEVICES)[number], hw);
    const profile = profileFor(cfg, quality);
    const salt = cyclesSalt(profile, found.install.version);
    log.info('cycles backend', { shots, blender: found.install.version, device, profile: profile.name, cpu: hw.cpu, gpus: hw.gpus });
    return { plan: { backend: 'cycles' as const, blender: found.install, device, profile, salt } };
  },
  keySalt: (plan: CyclesShotPlan, extra: KeySaltInput) => (isGraded(extra) ? { ...plan.salt, grade: gradeSourceHash() } : plan.salt),
  async render(req: ShotRenderRequest, plan: CyclesShotPlan) {
    const { ctx, shotId, frameRange } = req;
    const { opts } = ctx;
    // frames an earlier render found to draw differently, before it failed (the encode, a full disk)
    const open = openNondeterminism(req);
    const earlier = open.frames() ?? [];
    const c = await req.blender(() =>
      renderShotCycles({
        session: req.session,
        spec: ctx.spec,
        shot: req.shot,
        timing: req.timing,
        quality: ctx.quality,
        runQuality: opts.quality,
        blender: plan.blender,
        device: plan.device,
        outFile: req.outFile,
        workDir: cyclesWorkDir(ctx, shotId),
        log: req.log,
        onFrame: req.onFrame,
        runId: req.runTag,
        signal: ctx.signal,
        ...(frameRange ? { frameRange } : {}),
        onNondeterministic: (frames) => {
          open.found([...new Set([...earlier, ...frames])].sort((a, b) => a - b));
          req.event({ type: 'frames.nondeterministic', shot: shotId, backend: 'cycles', frames });
        },
        verify: req.verify,
      }),
    );
    const rep = c.report;
    const cycles: ShotState['cycles'] = {
      profile: c.profile,
      device: rep.device,
      blender: rep.blender,
      samples: rep.samples,
      renderSize: [rep.width, rep.height],
      buildSeconds: Math.round(rep.buildSeconds * 10) / 10,
      secondsPerFrame: Math.round((rep.frameSeconds.reduce((a, b) => a + b, 0) / Math.max(1, rep.frameSeconds.length)) * 100) / 100,
      identities: rep.identities,
      contactMaxMm: rep.contactMaxMm ?? null,
      warnings: rep.warnings,
    };
    const nondeterministic = open.frames() ?? [];
    const frameSet: ShotFrameSet = {
      mode: 'png',
      key: c.frameSet.key,
      ...(c.frameSet.manifestSha256 ? { manifestSha256: c.frameSet.manifestSha256 } : {}),
      count: c.frameSet.count,
      reused: c.frameSet.reused,
      rendered: c.frameSet.rendered,
      discarded: c.frameSet.discarded,
      ...(nondeterministic.length ? { nondeterministic } : {}),
      encoder: await encoderInfo(),
    };
    open.finished();
    // what QC decides on: without the summary the film fails `foot-contact` (no measurement), whatever the feet did
    return { result: c, frameSet, record: { cycles, ...(c.footContact ? { footContact: c.footContact } : {}) } };
  },
  // no page draws a Cycles shot: its feet are the ones Blender recorded while it drew it
  feetFromKept: true,
  async measureFeet({ ctx, shot, timing, log }) {
    const got = measureKeptCyclesFeet({
      spec: ctx.spec,
      shot,
      frames: timing.renderFrames,
      key: ctx.state.shots[ctx.opts.quality]?.[shot.id]?.frameSet?.key,
      workDir: cyclesWorkDir(ctx, shot.id),
      outputDir: ctx.dirs.base,
    });
    if ('summary' in got) return got.summary;
    log.warn('the foot contact of a cached Cycles shot cannot be measured again', { shot: shot.id, reason: got.missing, remedy: `render it again (--force=${shot.id})` });
    return undefined;
  },
  checks: cyclesChecks,
});
