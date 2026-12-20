/**
 * Build the scene contract for one shot from the spec and the Three.js runtime that resolved it
 * (src/core/scene-contract.ts). The runtime session must be open; the shot is loaded here.
 *
 * What comes from where:
 *  - camera, lights, exposure, fog per frame: RuntimeSession.sample(frame) — exactly what Three.js renders;
 *  - the static set: RuntimeSession.exportSet(frame) → set.glb (environment + props, no characters or lights);
 *  - characters: the library definition (identity, cinematic build) + root motion from the same locomotion solver
 *    the Three.js rig and the audio footsteps use (evaluateLocomotion), so all three agree on where a character is.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { TimelineShot } from '../../core/timeline.js';
import { SceneContract, SCENE_CONTRACT_VERSION, type ContractCharacter, type FrameSample, type RenderProfileSpec } from '../../core/scene-contract.js';
import { buildPayload, type RuntimeSession } from '../render/host/index.js';
import { environments, resolveAnchor, type QualityProfile } from '../render/index.js';
import { grade } from '../../core/style.js';
import { castCharacter, evaluateLocomotion, identityHash } from '../character/index.js';
import { glbContentHash } from './resume.js';
import { lookPost } from '../../core/look/index.js';

export class UnsupportedShotError extends Error {}

/**
 * Actions the Blender acting library performs (render_contract.py). Anything else is refused rather than drawn
 * wrongly: the shot stays on Three.js and the validator says why.
 */
export const SUPPORTED_ACTIONS = ['idle', 'walk', 'look', 'look-around', 'point', 'press', 'reach', 'type', 'sit'] as const;
export const SUPPORTED_HOLDING = ['none', 'tablet'] as const;

/** Why a shot cannot be rendered by the Cycles backend (empty = it can). Pure: used by the validator too. */
export function cyclesBlockers(spec: ProductionSpec, shot: ShotSpec): string[] {
  const out: string[] = [];
  for (const c of shot.characters) {
    const def = castCharacter(spec, c.cast);
    if (!def) out.push(`${c.cast}: unknown character`);
    else if (!def.cinematic) out.push(`${c.cast}: character "${def.id}" has no cinematic build (Three.js only)`);
    const odd = c.actions.filter((a) => !(SUPPORTED_ACTIONS as readonly string[]).includes(a.clip)).map((a) => a.clip);
    if (odd.length) out.push(`${c.cast}: actions not implemented in the Blender acting library: ${[...new Set(odd)].join(', ')}`);
    if (c.actions.filter((a) => a.clip === 'walk').length > 1) out.push(`${c.cast}: more than one walk in a shot (one planned walk per shot is implemented)`);
    if (!(SUPPORTED_HOLDING as readonly string[]).includes(c.holding)) out.push(`${c.cast}: held prop "${c.holding}" not built for Cycles (tablet only)`);
  }
  return out;
}

export function resolveCharacters(spec: ProductionSpec, shot: ShotSpec, frames: number): ContractCharacter[] {
  const env = shot.environment.template;
  return shot.characters.map((c) => {
    const def = castCharacter(spec, c.cast);
    if (!def?.cinematic) throw new UnsupportedShotError(cyclesBlockers(spec, shot).join('; '));
    const track = [];
    for (let f = 0; f < frames; f++) {
      const s = evaluateLocomotion(env, c, f / spec.format.fps, def.gait);
      track.push({ frame: f, position: s.position, heading: s.heading, walking: s.walking, speed: s.speed });
    }
    return {
      cast: c.cast,
      characterId: def.id,
      identityHash: identityHash(def),
      height: def.height,
      gait: def.gait,
      cinematic: def.cinematic,
      holding: c.holding,
      ...(c.grip ? { grip: c.grip } : {}),
      actions: c.actions.map((a) => ({
        type: a.clip,
        start: a.start,
        end: a.end,
        path: a.path?.map((p) => resolveAnchor(env, p)),
        target: a.target !== undefined ? resolveAnchor(env, a.target) : undefined,
        speed: a.speed,
        intensity: a.intensity,
      })),
      track,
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
}): Promise<BuiltContract> {
  const { session, spec, shot, timing, dir } = opts;
  fs.mkdirSync(dir, { recursive: true });
  const characters = resolveCharacters(spec, shot, timing.renderFrames); // throws first: no work for an unsupported shot
  const diagnostics = await session.load(buildPayload(spec, shot, opts.threeQuality));
  const samples: FrameSample[] = [];
  for (let f = 0; f < timing.renderFrames; f++) samples.push(await session.sample(f));
  const setFrame = 0;
  const set = await session.exportSet(setFrame);
  const setFile = path.join(dir, 'set.glb');
  fs.writeFileSync(setFile, set.glb);
  const shotIndex = spec.shots.findIndex((s) => s.id === shot.id);
  const look = buildPayload(spec, shot, opts.threeQuality).look;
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
  return { contract, file, setFile, diagnostics };
}
