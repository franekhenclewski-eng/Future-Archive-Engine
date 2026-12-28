/**
 * The Cycles adapter on the production Blender (config/blender.json role `production`, 5.0.1).
 *
 * Blender 5.0 removed `Action.fcurves` (slotted actions: the F-curves live in layers → strips → the channelbag of a
 * slot). The adapter read it in the old locomotion.animate and parity._neutral, so every Cycles shot with a walking
 * character and the parity `neutral` pass crashed on 5.0.1; nothing caught it because the Blender-side tests were
 * not run. Now every script reads F-curves only through anim_compat.py, and this file runs, when Blender is
 * installed:
 *   - tests/blender/anim_compat.py: the helper on slotted and empty actions and without is_action_layered (no assets);
 *   - render_contract.configure: the sampling pattern is the adapter's, not the default of the Blender (no assets);
 *   - the PoC tests that walk a character with the PoC's own planner (poc/character-visual/blender/locomotion_v1.py,
 *     which reads F-curves) and run the parity passes (poc/character-visual/blender/tests.py; needs the MakeHuman
 *     assets);
 *   - render_contract.py on a small contract with one walking character from the hybrid testbed's S02 (locomotion
 *     2.0.0 drawn by legs.py; one frame, draft profile; needs the MakeHuman assets).
 * The static check below runs everywhere (CI has no Blender).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PY_DIR, findBlender, profileFor, resolveCharacters } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';
import { SceneContract, SCENE_CONTRACT_VERSION } from '../src/core/scene-contract.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { paths, projectDir } from '../src/core/paths.js';

const cfg = loadRenderConfig();
const blender = findBlender(cfg, process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const assets = fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));
const POC = path.join(paths.root, 'poc', 'character-visual', 'blender');

function run(args: string[], timeout: number, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', ...args], {
    encoding: 'utf8',
    timeout,
    env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_BUILD_CACHE: '0', ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

describe('cycles adapter: F-curves only through anim_compat', () => {
  it('no Blender-side script reads Action.fcurves directly (removed in Blender 5.0)', () => {
    // every Python file of the repository (adapter, other engines' Blender scripts, PoC, scripts, Blender test
    // harnesses), whatever the action variable is called (`act.fcurves`, `ad.action.fcurves`, ...): `.fcurves` is read
    // in anim_compat.py only
    const helper = path.join(PY_DIR, 'anim_compat.py');
    const files = ['src', 'poc', 'scripts', path.join('tests', 'blender')]
      .flatMap((d) => fs.readdirSync(path.join(paths.root, d), { recursive: true, encoding: 'utf8' }).map((f) => path.join(paths.root, d, f)))
      .filter((f) => f.endsWith('.py') && f !== helper);
    expect(files).toContain(path.join(PY_DIR, 'locomotion.py'));
    expect(files).toContain(path.join(PY_DIR, 'legs.py'));
    expect(files).toContain(path.join(POC, 'scenes.py'));
    expect(files).toContain(path.join(POC, 'locomotion_v1.py'));
    const hits = files.flatMap((f) =>
      fs
        .readFileSync(f, 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${path.relative(paths.root, f)}:${i + 1}` }))
        .filter(({ line }) => /\.fcurves\b/.test(line))
        .map(({ at, line }) => `${at}: ${line.trim()}`),
    );
    expect(hits).toEqual([]);
  });
});

describe.skipIf(!blender)('cycles adapter on the production Blender', () => {
  it('anim_compat reads the F-curves of slotted actions, per slot', () => {
    const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'anim_compat.py')], 110_000);
    for (const t of ['keyed_object_curves_are_live', 'scene_exposure_curve', 'only_the_assigned_slot', 'empty_and_missing', 'without_the_layered_flag'])
      expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
    expect(out).toContain('FAE_ANIM_COMPAT OK 5/5');
    expect(status).toBe(0);
  }, 120_000);

  it('names the sampling pattern, whose default differs between Blender 4.5 and 5.0', () => {
    const contract = { width: 108, height: 192, fps: 30, frames: 1, seed: 1, samples: [{ frame: 0, exposure: 1 }] };
    const lines = [
      `import json, sys; sys.dont_write_bytecode = True; sys.path.insert(0, ${JSON.stringify(PY_DIR)})`,
      'import bpy, render_contract as rc; cy = bpy.context.scene.cycles',
      "cy.sampling_pattern = 'BLUE_NOISE'  # what 4.5 draws 16 samples with",
      `rc.configure(json.loads(${JSON.stringify(JSON.stringify(contract))}), json.loads(${JSON.stringify(JSON.stringify(profileFor(cfg, 'preview').spec))}))`,
      "print('FAE_PATTERN', cy.sampling_pattern)",
    ];
    const { status, out } = run(['--python-expr', lines.join('\n')], 110_000);
    expect(out, out.slice(-3000)).toContain('FAE_PATTERN TABULATED_SOBOL');
    expect(status).toBe(0);
  }, 120_000);

  it.skipIf(!assets)(
    'walks a character along a driven path and undoes every parity pass (PoC tests)',
    () => {
      // the PoC's planner (locomotion_v1.py; production draws locomotion 2.0.0 with legs.py since scene contract 2.0.0):
      // test_locomotion_planned_walk (the full walk with turns and a stop, ~220 s) crosses the same code as the driven
      // walk (~70 s). The timeouts leave room for a loaded host: this run took 135–180 s alone on 4 vCPU and 331 s beside
      // other Blender jobs (render_contract.py below: 58 s and 163 s)
      const tests = ['test_version_compatibility', 'test_locomotion_drive_partial_walk', 'test_parity_passes_restore'];
      const { status, out } = run(['--python-expr', 'import sys; sys.dont_write_bytecode = True', '--python', path.join(POC, 'tests.py'), '--', ...tests], 600_000, {
        FAE_MAKEHUMAN_DIR: MAKEHUMAN,
      });
      for (const t of tests) expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
      expect(out).toContain(`RESULT ${tests.length}/${tests.length} passed`);
      expect(status).toBe(0);
    },
    610_000,
  );

  it.skipIf(!assets)(
    'render_contract.py renders a walking character (hybrid testbed S02, one frame, draft)',
    () => {
      const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir('testbed-hybrid-control'), 'project.json'), 'utf8')));
      const shot = spec.shots.find((s) => s.id === 'S02')!;
      const frames = 12;
      const characters = resolveCharacters(spec, shot, frames);
      expect(characters.map((c) => c.actions.some((a) => a.type === 'walk'))).toEqual([true]);
      const sample = {
        camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 },
        lights: [{ id: 'L0:key', type: 'spot', color: [1, 1, 1], intensity: 40, position: [2, 4, 7], direction: [0, -1, -0.5], angle: 0.8, penumbra: 0.4, distance: 0, castShadow: true }],
        exposure: 1.0,
        background: [0.05, 0.05, 0.05],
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
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-walk-'));
      try {
        fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(contract));
        fs.writeFileSync(path.join(dir, 'set.glb'), emptyGlb());
        const last = frames - 1;
        const { status, out } = run(
          [
            '--python-expr',
            'import sys; sys.dont_write_bytecode = True',
            '--python',
            path.join(PY_DIR, 'render_contract.py'),
            '--',
            path.join(dir, 'scene.json'),
            path.join(dir, 'frames'),
            path.join(dir, 'report.json'),
            String(last),
          ],
          480_000,
          { FAE_MAKEHUMAN_DIR: MAKEHUMAN },
        );
        expect(out, out.slice(-3000)).toContain('FAE_DONE');
        expect(status).toBe(0);
        const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')) as {
          blender: string;
          frameSeconds: number[];
          motion: Record<string, { legs: { maxMissMm: number; footSource: string } }>;
          footContact: Record<string, Array<{ frame: number; feet: Record<'L' | 'R', { miss: number }> }>>;
        };
        expect(report.blender.split(' ')[0]).toBe(blender!.version); // '4.5.17 LTS' on 4.5
        expect(report.frameSeconds).toHaveLength(1);
        const cast = characters[0].cast;
        expect(report.motion[cast].legs).toMatchObject({ maxMissMm: 0, footSource: 'measured' });
        // the evaluated feet of every frame, not only the rendered one (a resumed shot is measured whole)
        expect(report.footContact[cast].map((s) => s.frame)).toEqual(Array.from({ length: frames }, (_, f) => f));
        expect(fs.statSync(path.join(dir, 'frames', `f${String(last).padStart(4, '0')}.png`)).size).toBeGreaterThan(100);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    490_000,
  );
});

/** A glTF binary with one empty scene: the set of a contract that tests only the character. */
function emptyGlb(): Buffer {
  let json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }] }));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0); // glTF
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16); // JSON
  return Buffer.concat([head, json]);
}
