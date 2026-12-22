/**
 * Build the scene contract for one shot from the spec and the Three.js runtime that resolved it
 * (src/core/scene-contract.ts). The runtime session must be open; the shot is loaded here.
 *
 * What comes from where:
 *  - camera, lights, exposure, fog per frame: RuntimeSession.sample(frame) — exactly what Three.js renders;
 *  - the static set: RuntimeSession.exportSet(frame) → set.glb (environment + props, no characters or lights);
 *  - characters: the library definition (identity, cinematic build) + the shot's locomotion plan (planShot, scene
 *    contract 2.0.0), sampled per frame for the identity drawer: root, heading, pelvis, both feet and toes. The Three.js
 *    rig and the footstep audio read the same plan, so all three agree on where a character and each foot are.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { TimelineShot } from '../../core/timeline.js';
import { SceneContract, SCENE_CONTRACT_VERSION, type ContractCharacter, type FrameSample, type LocomotionFrame, type RenderProfileSpec } from '../../core/scene-contract.js';
import type { Vec3 } from '../../core/schema.js';
import { locomotionModeFor } from '../../core/locomotion-pin.js';
import { buildPayload, type RuntimeSession } from '../render/host/index.js';
import { environments, resolveAnchor, resolveTarget, type QualityProfile } from '../render/index.js';
import { grade } from '../../core/style.js';
import { castCharacter, identityHash, planShot, sampleAt, type CharacterPlan, type ShotPlans } from '../character/index.js';
import type { MeasuredLeg } from '../character/gait/index.js';
import { glbContentHash } from './resume.js';
import { lookPost } from '../../core/look/index.js';

export class UnsupportedShotError extends Error {}

/**
 * Actions the Blender acting library performs (render_contract.py). Anything else is refused rather than drawn
 * wrongly: the shot stays on Three.js and the validator says why.
 */
export const SUPPORTED_ACTIONS = ['idle', 'walk', 'turn', 'look', 'look-around', 'point', 'press', 'reach', 'type', 'sit'] as const;
export const SUPPORTED_HOLDING = ['none', 'tablet'] as const;
/** Plan samples per frame when the shot has motion blur (a profile's motionBlur or a look's shutter): subframe keys. */
export const MOTION_BLUR_SAMPLES = 4;

const PINNED = 'pinned to legacy locomotion; Cycles draws locomotion 2 only';

/** Why a shot cannot be rendered by the Cycles backend (empty = it can). Pure: used by the validator too. */
export function cyclesBlockers(spec: ProductionSpec, shot: ShotSpec): string[] {
  const out: string[] = [];
  if (shot.characters.length && locomotionModeFor(spec.id) === 'legacy') out.push(`${spec.id}: ${PINNED}`);
  const env = shot.environment.template;
  const ctx = { props: shot.props, cast: shot.characters.map((c) => ({ cast: c.cast, holding: c.holding })) };
  for (const c of shot.characters) {
    const def = castCharacter(spec, c.cast);
    if (!def) out.push(`${c.cast}: unknown character`);
    else if (!def.cinematic) out.push(`${c.cast}: character "${def.id}" has no cinematic build (Three.js only)`);
    const odd = c.actions.filter((a) => !(SUPPORTED_ACTIONS as readonly string[]).includes(a.clip)).map((a) => a.clip);
    if (odd.length) out.push(`${c.cast}: actions not implemented in the Blender acting library: ${[...new Set(odd)].join(', ')}`);
    if (!(SUPPORTED_HOLDING as readonly string[]).includes(c.holding)) out.push(`${c.cast}: held prop "${c.holding}" not built for Cycles (tablet only)`);
    for (const a of c.actions) {
      if (typeof a.target !== 'string' || !a.target.startsWith('@')) continue;
      try {
        const t = resolveTarget(env, a.target, ctx);
        if (t.kind === 'cast') out.push(`${c.cast}: ${a.clip} target "${a.target}": targets on characters are runtime-only (Three.js)`);
        else if (t.kind === 'moving') out.push(`${c.cast}: ${a.clip} target "${a.target}": moving targets are runtime-only (Three.js)`);
      } catch (e) {
        out.push(`${c.cast}: ${a.clip} target "${a.target}": ${(e as Error).message}`);
      }
    }
  }
  return out;
}

/** A world point of the spec (anchor, literal point or fixed `@` target) as Blender draws it. */
function staticPoint(env: string, ref: Vec3 | string, ctx: Parameters<typeof resolveTarget>[2]): Vec3 {
  if (typeof ref !== 'string' || !ref.startsWith('@')) return resolveAnchor(env, ref);
  const t = resolveTarget(env, ref, ctx);
  if (t.kind !== 'static') throw new UnsupportedShotError(`"${ref}": only fixed targets are drawn by Cycles`);
  return t.position;
}

const r7 = (v: number): number => Math.round(v * 1e7) / 1e7 + 0;
const v7 = <T extends number[]>(v: T): T => v.map(r7) as T;

/** The plan sampled for Blender: frames 0 … frames-1, `samplesPerFrame` samples each (drawer 'identity'). */
export function locomotionFrames(plan: CharacterPlan, frames: number, fps: number, samplesPerFrame = 1): LocomotionFrame[] {
  const out: LocomotionFrame[] = [];
  for (let f = 0; f < frames; f++)
    for (let k = 0; k < samplesPerFrame; k++) {
      const fr = f + k / samplesPerFrame;
      const s = sampleAt(plan, fr / fps, 'identity');
      const foot = (side: 'L' | 'R'): LocomotionFrame['feet']['L'] => {
        const p = s.feet[side];
        return {
          sole: { origin: v7(p.sole.origin), quat: v7(p.sole.quat) },
          toe: r7(p.toe),
          ankleTarget: v7(p.ankleTarget),
          phase: p.phase,
          contact: [...p.contact],
          ...(p.reason ? { reason: p.reason } : {}),
        };
      };
      out.push({
        f: fr,
        root: v7(s.root),
        heading: r7(s.heading),
        pelvis: { offset: v7(s.pelvis.offset), yaw: r7(s.pelvis.yaw), list: r7(s.pelvis.list) },
        feet: { L: foot('L'), R: foot('R') },
        cyclePhase: r7(s.cyclePhase),
        speed: r7(Math.max(0, s.speed)),
        walking: s.walking,
      });
    }
  return out;
}

export interface ResolveOptions {
  /** measured identity legs and feet by character id (identity assets); without them the plan's identity drawer
   *  falls back to the procedural geometry and Blender reports the mismatch */
  measurements?: Record<string, MeasuredLeg>;
  /** plan samples per frame (MOTION_BLUR_SAMPLES with motion blur); default 1 */
  samplesPerFrame?: number;
  /** receives the shot's plans (the reader of Blender's foot-contact report needs their contact schedules) */
  plans?: (plans: ShotPlans) => void;
}

export function resolveCharacters(spec: ProductionSpec, shot: ShotSpec, frames: number, opts: ResolveOptions = {}): ContractCharacter[] {
  const env = shot.environment.template;
  if (!shot.characters.length) return [];
  const blockers = cyclesBlockers(spec, shot);
  if (blockers.length) throw new UnsupportedShotError(blockers.join('; '));
  const shotIndex = spec.shots.findIndex((s) => s.id === shot.id);
  const plans = planShot(spec, shotIndex, { measurements: opts.measurements });
  if (plans.mode !== 'plan') throw new UnsupportedShotError(`${spec.id}: ${PINNED}`);
  if (plans.unresolved.length) throw new UnsupportedShotError(plans.unresolved.map((u) => `${u.cast}: "${u.ref}": ${u.reason}`).join('; '));
  opts.plans?.(plans);
  const spf = Math.max(1, Math.round(opts.samplesPerFrame ?? 1));
  const ctx = { props: shot.props, cast: shot.characters.map((c) => ({ cast: c.cast, holding: c.holding })) };
  return shot.characters.map((c) => {
    const def = castCharacter(spec, c.cast)!;
    const plan = plans.plans[c.cast];
    if (!plan) throw new UnsupportedShotError(`${c.cast}: no locomotion plan`);
    const geo = plan.drawers.identity;
    return {
      cast: c.cast,
      characterId: def.id,
      identityHash: identityHash(def),
      height: def.height,
      gait: def.gait,
      cinematic: def.cinematic!,
      holding: c.holding,
      ...(c.grip ? { grip: c.grip } : {}),
      actions: c.actions.map((a) => ({
        type: a.clip,
        start: a.start,
        end: a.end,
        path: a.path?.map((p) => staticPoint(env, p as Vec3 | string, ctx)),
        target: a.target !== undefined ? staticPoint(env, a.target as Vec3 | string, ctx) : undefined,
        speed: a.speed,
        intensity: a.intensity,
      })),
      locomotion: {
        version: '2.0.0',
        drawer: 'identity',
        samplesPerFrame: spf,
        frames: locomotionFrames(plan, frames, spec.format.fps, spf),
        geometry: {
          leg: { ...geo.leg },
          foot: { ...geo.foot, envelope: { foot: geo.foot.envelope.foot.map((p) => [...p] as [number, number]), toe: geo.foot.envelope.toe.map((p) => [...p] as [number, number]) } },
        },
      },
    };
  });
}

/** What the runtime reports when it loads a shot (RuntimeSession.load): meshes, triangles, lights, unknown tracks, errors. */
export type SceneDiagnostics = Awaited<ReturnType<RuntimeSession['load']>>;

export interface BuiltContract {
  contract: SceneContract;
  file: string;
  setFile: string;
  /**
   * The runtime's diagnostics of the shot this contract was resolved from (the scene the set, camera and lights were
   * sampled from): the Cycles shot's scene diagnostics, as the Three.js backend reports its own (QC check `scene`).
   */
  diagnostics: SceneDiagnostics;
  /** the shot's locomotion plans the characters were sampled from (absent: no characters) */
  plans?: ShotPlans;
}

/** Load the shot in the runtime, sample every frame, export the set and write scene.json + set.glb into `dir`. */
export async function buildSceneContract(opts: {
  session: RuntimeSession;
  spec: ProductionSpec;
  shot: ShotSpec;
  timing: TimelineShot;
  threeQuality: QualityProfile;
  profile: { name: string; spec: RenderProfileSpec };
  device: string;
  dir: string;
  /** measured identity legs and feet (resolveCharacters) */
  measurements?: Record<string, MeasuredLeg>;
}): Promise<BuiltContract> {
  const { session, spec, shot, timing, dir } = opts;
  fs.mkdirSync(dir, { recursive: true });
  const look = buildPayload(spec, shot, opts.threeQuality).look;
  const blur = opts.profile.spec.motionBlur || (look?.camera?.shutter ?? 0) > 0;
  let plans: ShotPlans | undefined;
  // throws first: no work for an unsupported shot
  const characters = resolveCharacters(spec, shot, timing.renderFrames, { measurements: opts.measurements, samplesPerFrame: blur ? MOTION_BLUR_SAMPLES : 1, plans: (p) => (plans = p) });
  const diagnostics = await session.load(buildPayload(spec, shot, opts.threeQuality));
  const samples: FrameSample[] = [];
  for (let f = 0; f < timing.renderFrames; f++) samples.push(await session.sample(f));
  const setFrame = 0;
  const set = await session.exportSet(setFrame);
  const setFile = path.join(dir, 'set.glb');
  fs.writeFileSync(setFile, set.glb);
  const shotIndex = spec.shots.findIndex((s) => s.id === shot.id);
  const post = lookPost(look);
  const contract = SceneContract.parse({
    contractVersion: SCENE_CONTRACT_VERSION,
    project: spec.id,
    shot: shot.id,
    fps: spec.format.fps,
    frames: timing.renderFrames,
    width: spec.format.width,
    height: spec.format.height,
    environment: {
      template: shot.environment.template,
      params: shot.environment.params,
      setFile: 'set.glb',
      setSha256: glbContentHash(set.glb),
      setFrame,
      space: environments[shot.environment.template]?.space ?? 'interior',
      exportNotes: { substituted: set.substituted, skipped: set.skipped },
    },
    lighting: { preset: shot.lighting.preset, intent: shot.lighting.intent },
    // Cycles has one bloom (the compositor Glare): the Three.js bloom model is not part of the contract
    post: { bloom: post ? { strength: post.bloom.strength, radius: post.bloom.radius, threshold: post.bloom.threshold } : { ...grade.bloom } },
    ...(look
      ? {
          look: {
            refs: look.refs,
            view: look.grade?.view ?? 'legacy',
            shadowPolicy: look.lighting?.shadowPolicy ?? 'all',
            ambientScale: 1 / (look.lighting?.ambient.threejsOcclusion ?? 1),
            ...(look.atmosphere ? { atmosphere: { ...look.atmosphere.volume } } : {}),
            shutter: look.camera?.shutter ?? 0,
            ...(post ? { grade: post.params } : {}),
          },
        }
      : {}),
    samples,
    characters,
    profile: opts.profile,
    device: opts.device,
    seed: spec.seed * 1000 + shotIndex + 1,
  });
  const file = path.join(dir, 'scene.json');
  fs.writeFileSync(file, JSON.stringify(contract));
  return { contract, file, setFile, diagnostics, plans };
}
