/**
 * The drawn feet of a shot in Blender without a picture: build the characters, key them from the locomotion plan and read
 * the evaluated feet of every frame (render_contract.py with FAE_CYCLES_BAKE_ONLY=1), then measure them as a render's are
 * (cyclesFootContact). No browser, set, light or sample is needed, so it takes about a minute where a render takes hours.
 * Used by src/cli/foot-contact.ts --backend cycles and tests/cycles-locomotion-blender.test.ts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRenderConfig } from '../../core/config.js';
import type { Logger } from '../../core/logger.js';
import { shotSeed } from '../../core/math.js';
import { setSeedOf } from '../../core/scenes.js';
import { SCENE_CONTRACT_VERSION, SceneContract } from '../../core/scene-contract.js';
import type { ProductionSpec } from '../../core/schema.js';
import { buildTimeline } from '../../core/timeline.js';
import type { ContactReport, ShotPlans } from '../character/index.js';
import { PY_DIR, runBlender } from './blender.js';
import { resolveCharacters } from './contract.js';
import { profileFor } from './profiles.js';
import { cyclesFootContact, type CyclesReport } from './render-shot.js';

/** The scene contract of a shot for a bake: its characters as a render has them, and a stand-in camera and set. */
export function bakeContract(spec: ProductionSpec, shotIndex: number): { contract: SceneContract; plans: ShotPlans } {
  const shot = spec.shots[shotIndex];
  const frames = buildTimeline(spec).shots[shotIndex].renderFrames;
  let plans: ShotPlans | undefined;
  const characters = resolveCharacters(spec, shot, frames, { plans: (p) => (plans = p) });
  const view = { camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 }, lights: [], exposure: 1, background: [0, 0, 0], fogDensity: 0 };
  const contract = SceneContract.parse({
    contractVersion: SCENE_CONTRACT_VERSION,
    project: spec.id,
    shot: shot.id,
    fps: spec.format.fps,
    frames,
    width: 108,
    height: 192,
    environment: { template: shot.environment.template, params: {}, setFile: 'set.glb', setSha256: 'none', setFrame: 0, space: 'interior' },
    lighting: { preset: shot.lighting.preset },
    samples: Array.from({ length: frames }, (_, frame) => ({ frame, ...view })),
    characters,
    profile: profileFor(loadRenderConfig(), 'draft'),
    device: 'cpu',
    seed: shotSeed(spec.seed, shotIndex),
  });
  return { contract, plans: plans! };
}

/** Bake a shot and measure its feet. `blender`: the executable of the production role. */
export async function bakeShotFeet(
  spec: ProductionSpec,
  shotIndex: number,
  blender: string,
  opts: { log?: Logger; signal?: AbortSignal } = {},
): Promise<{ report: ContactReport; frames: number; warnings: string[] }> {
  const { contract, plans } = bakeContract(spec, shotIndex);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-bake-'));
  try {
    const at = (f: string) => path.join(dir, f);
    fs.writeFileSync(at('scene.json'), JSON.stringify(contract));
    const run = await runBlender(blender, path.join(PY_DIR, 'render_contract.py'), [at('scene.json'), at('frames'), at('report.json')], {
      ...opts,
      timeoutMs: 900_000,
      env: { FAE_CYCLES_BAKE_ONLY: '1' },
    });
    opts.signal?.throwIfAborted();
    if (run.code !== 0 || !fs.existsSync(at('report.json'))) throw new Error(`Blender could not bake ${spec.id} ${contract.shot} (exit ${run.code}):\n${run.lines.slice(-12).join('\n')}`);
    const { footContact, warnings } = JSON.parse(fs.readFileSync(at('report.json'), 'utf8')) as CyclesReport;
    return { report: cyclesFootContact(footContact ?? {}, plans, contract.environment.template, contract.fps, contract.frames, setSeedOf(spec, shotIndex)), frames: contract.frames, warnings };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
