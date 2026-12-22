/**
 * The Cycles backend (ADR-046): Blender's path tracer, opt-in per shot (`render.backend: "cycles"`) and switched on by
 * config/render.json backends.cycles.enabled or FAE_CYCLES=1. Its scene is exported from the Three.js runtime (the
 * scene contract), Blender renders the frames one Blender at a time, and the frames are always kept
 * (output/<id>/cycles/<quality>/<shot>/frames/) so an interrupted shot resumes. The code moved unchanged from
 * src/pipeline/backends.ts (planning, QC) and src/pipeline/shot-render.ts (the render and its run record).
 */
import path from 'node:path';
import { cyclesEnabled, loadRenderConfig, type RenderConfig } from '../../core/config.js';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { RenderProfileSpec } from '../../core/scene-contract.js';
import { castCharacter, identityHash, type MeasuredLeg } from '../../engines/character/index.js';
import { loadMeasurements, type MeasurementsFile } from '../reference-measurements.js';
import {
  chooseDevice,
  cyclesAssetPinsHash,
  cyclesBlockers,
  cyclesSourceHash,
  detectHardware,
  findBlender,
  profileFor,
  renderShotCycles,
  renderSize,
  type BlenderInstall,
} from '../../engines/cycles/index.js';
import { QUALITY, profileHash, type QualityName } from '../../engines/render/index.js';
import type { CheckResult } from '../../engines/qc/index.js';
import { encoderInfo } from '../../lib/media/ffmpeg.js';
import { BLENDER_MEMORY_MB, RENDER_RETRY } from '../jobs.js';
import type { ShotFrameSet, ShotState } from '../state.js';
import type { BackendCapabilities, BackendShotRecord, RenderBackend, ShotPlan, ShotRenderRequest } from './types.js';

/** A Cycles shot's plan: the Blender that renders it, the device, the profile of the run's quality and the key salt. */
export interface CyclesShotPlan extends ShotPlan {
  backend: 'cycles';
  blender: BlenderInstall;
  device: string;
  profile: { name: string; spec: RenderProfileSpec };
  salt: Record<string, unknown>;
}

const DEVICES = ['auto', 'cpu', 'gpu'] as const;

/**
 * The measured legs and feet the shot's locomotion plan is built for (identity drawer), by character id: the committed
 * reference measurements of each cast member's identity, when they were taken for the current identity and carry the
 * rest-pose foot (`foot`, `restLeg`). A generated body (cast[].body) is a different build: it gets none, so the plan
 * uses the procedural foot and Blender reports the geometry mismatch it measures on the built rig.
 */
export function identityLegs(spec: ProductionSpec, shot: ShotSpec, file: MeasurementsFile = loadMeasurements()): Record<string, MeasuredLeg> {
  const out: Record<string, MeasuredLeg> = {};
  const defs = shot.characters.map((c) => castCharacter(spec, c.cast)).filter((d) => d?.cinematic);
  // the plan keys measurements by character id: an id that is drawn as a generated body anywhere in the shot gets none
  const generated = new Set(defs.filter((d) => d!.cinematic!.generated).map((d) => d!.id));
  for (const def of defs) {
    if (!def || generated.has(def.id)) continue;
    const m = file.characters[def.id];
    if (!m || m.identityHash !== identityHash(def) || !m.metres.foot || !m.metres.restLeg) continue;
    const { foot, restLeg } = m.metres;
    out[def.id] = {
      hipHeight: restLeg.hipHeight,
      hipHalfWidth: restLeg.hipHalfWidth,
      thigh: restLeg.thigh,
      shin: restLeg.shin,
      ankleHeight: foot.ankleSole,
      foot: { ankle: foot.ankleSole, heelPivot: foot.heelPivot, mtp: foot.mtp, ball: foot.ball, tip: foot.tip, halfWidth: foot.halfWidth, toeLimit: foot.toeLimit, envelope: foot.envelope },
    };
  }
  return out;
}

/** Contact error (fingertip to target, while fully reached) that QC accepts / still tolerates. */
export const CONTACT_PASS_MM = 10;
export const CONTACT_WARN_MM = 30;

/**
 * The key salt of a Cycles shot. The device is not part of it: CPU and GPU Cycles draw the same image (noise pattern
 * aside), so switching hardware does not invalidate finished shots. The profile, the Blender-side sources, the pinned
 * assets and the Blender minor version are.
 */
export function cyclesSalt(profile: { name: string; spec: RenderProfileSpec }, blenderVersion: string): Record<string, unknown> {
  return { backend: 'cycles', source: cyclesSourceHash(), assets: cyclesAssetPinsHash(), profile, blender: blenderVersion.split('.').slice(0, 2).join('.') };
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
  const warnings = cyc.flatMap((s) => (shots[s.id]!.cycles?.warnings ?? []).map((w) => `${s.id}: ${w}`));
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
  keySalt: (plan: CyclesShotPlan) => plan.salt,
  async render(req: ShotRenderRequest, plan: CyclesShotPlan) {
    const { ctx, shotId, frameRange } = req;
    const { opts, dirs } = ctx;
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
        workDir: path.join(dirs.base, 'cycles', opts.quality, shotId),
        log: req.log,
        onFrame: req.onFrame,
        runId: req.runTag,
        signal: ctx.signal,
        ...(frameRange ? { frameRange } : {}),
        verify: req.verify,
        measurements: identityLegs(ctx.spec, req.shot),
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
    if (c.nondeterministic.length) req.event({ type: 'frames.nondeterministic', shot: shotId, backend: 'cycles', frames: c.nondeterministic });
    const frameSet: ShotFrameSet = {
      mode: 'png',
      key: c.frameSet.key,
      ...(c.frameSet.manifestSha256 ? { manifestSha256: c.frameSet.manifestSha256 } : {}),
      count: c.frameSet.count,
      reused: c.frameSet.reused,
      rendered: c.frameSet.rendered,
      discarded: c.frameSet.discarded,
      ...(c.nondeterministic.length ? { nondeterministic: c.nondeterministic } : {}),
      encoder: await encoderInfo(),
    };
    return { result: c, frameSet, record: { cycles } };
  },
  checks: cyclesChecks,
});
