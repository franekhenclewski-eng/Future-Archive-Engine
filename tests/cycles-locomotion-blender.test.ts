/**
 * Locomotion 2.0.0 in Blender (legs.py), on the production Blender with the MakeHuman assets; skipped without them
 * (CI has neither). Run under the heavy lane: one Blender at a time.
 *
 *   - tests/blender/legs_selftest.py on two body proportions (the researcher and the security officer): the analytic
 *     leg solve puts the evaluated ankle on its target and the foot on the plan's sole orientation, bends the toes about
 *     the MTP line, reports a target beyond reach as a miss, and the measured foot is the rig's own;
 *   - render_contract.py in bake-only mode (FAE_CYCLES_BAKE_ONLY=1: build, key, read the evaluated feet; no render) on a
 *     walk with a 90° corner, measured with the CORE metrics (cyclesFootContact → measureFootContact): the P0 limits
 *     hold on the drawn rig and mesh.
 * The contract side of the same path runs everywhere: tests/cycles-locomotion-contract.test.ts.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PY_DIR, findBlender, profileFor, resolveCharacters } from '../src/engines/cycles/index.js';
import { cyclesFootContact } from '../src/engines/cycles/render-shot.js';
import { identityLegs } from '../src/pipeline/render-backends/cycles.js';
import { loadRenderConfig } from '../src/core/config.js';
import { SceneContract, SCENE_CONTRACT_VERSION } from '../src/core/scene-contract.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { paths } from '../src/core/paths.js';
import type { ShotPlans } from '../src/engines/character/index.js';

const cfg = loadRenderConfig();
const blender = findBlender(cfg, process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const ready = Boolean(blender) && fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));

function run(args: string[], timeout: number, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', 'import sys; sys.dont_write_bytecode = True', ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 1 << 28,
    env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_BUILD_CACHE: '0', FAE_MAKEHUMAN_DIR: MAKEHUMAN, ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

describe.skipIf(!ready)('locomotion 2.0.0 in Blender (legs.py)', () => {
  for (const identity of ['researcher-hb04', 'security-sec02'])
    it(`solves both legs onto the plan exactly: ${identity}`, () => {
      const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'legs_selftest.py'), '--', identity], 280_000);
      for (const t of ['rest_identity', 'ik_exact', 'toe_bend', 'out_of_reach', 'measure']) expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
      expect(out).toContain('FAE_LEGS_SELFTEST OK 5/5');
      expect(status).toBe(0);
    }, 300_000);

  it('the drawn feet of a walk with a corner meet the P0 limits (bake-only, evaluated rig and mesh)', () => {
    // the tablet-grip testbed's lab (flat floor away from the receiver platform), the researcher walking 2.2 m, a 90°
    // corner, 1.6 m, at 1.1 m/s: start, turn and stop in one shot
    const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-tablet-grip', 'project.json'), 'utf8'));
    const shot0 = raw.shots.find((s: { id: string }) => s.id === 'S04');
    shot0.duration = 4.5;
    Object.assign(shot0.characters[0], {
      cast: 'researcher',
      holding: 'none',
      at: [-0.6, 0, -1.0],
      rotationY: 0,
      actions: [
        {
          clip: 'walk',
          start: 0.3,
          speed: 1.1,
          path: [
            [-0.6, 0, 1.2],
            [1.0, 0, 1.2],
          ],
        },
      ],
    });
    delete shot0.characters[0].grip;
    const spec = parseProductionSpec(raw);
    const shotIndex = spec.shots.findIndex((s) => s.id === 'S04');
    const shot = spec.shots[shotIndex];
    const frames = buildTimeline(spec).shots[shotIndex].renderFrames;
    let plans: ShotPlans | undefined;
    const characters = resolveCharacters(spec, shot, frames, { measurements: identityLegs(spec, shot), plans: (p) => (plans = p) });
    expect(characters[0].locomotion.geometry.foot.source).toBe('measured');
    const sample = {
      camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 },
      lights: [],
      exposure: 1,
      background: [0, 0, 0],
      fogDensity: 0,
    };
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
      samples: Array.from({ length: frames }, (_, frame) => ({ frame, ...sample })),
      characters,
      profile: profileFor(cfg, 'draft'),
      device: 'cpu',
      seed: 1,
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-legs-'));
    try {
      fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(contract));
      const { status, out } = run(['--python', path.join(PY_DIR, 'render_contract.py'), '--', path.join(dir, 'scene.json'), path.join(dir, 'frames'), path.join(dir, 'report.json')], 900_000, {
        FAE_CYCLES_BAKE_ONLY: '1',
      });
      expect(out, out.slice(-3000)).toContain('FAE_DONE bake-only');
      expect(status).toBe(0);
      const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')) as {
        warnings: string[];
        motion: Record<string, { legs: { maxMissMm: number; footSource: string } }>;
        footContact: Parameters<typeof cyclesFootContact>[0];
      };
      // the built rig is the measured one (no geometry mismatch) and every ankle target is within reach
      expect(report.warnings.filter((w) => /geometry-mismatch|beyond the leg's reach/.test(w))).toEqual([]);
      expect(report.motion.researcher.legs).toMatchObject({ maxMissMm: 0, footSource: 'measured' });
      expect(report.footContact.researcher).toHaveLength(frames);
      const r = cyclesFootContact(report.footContact, plans!, shot.environment.template, spec.format.fps);
      const at = (d: { max: number; worst?: unknown }) => `${d.max.toFixed(2)} mm at ${JSON.stringify(d.worst)}`;
      expect(r.drift.max, at(r.drift)).toBeLessThanOrEqual(5);
      expect(r.penetration.max, at(r.penetration)).toBeLessThanOrEqual(2);
      expect(r.lift.max, at(r.lift)).toBeLessThanOrEqual(3);
      expect(r.ikError.max, at(r.ikError)).toBeLessThanOrEqual(5);
      expect(r.discontinuities).toEqual([]);
      expect(r.lockLoss.unexplained).toEqual([]);
      expect(r.pass).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 960_000);
});
