/**
 * The acting of a standing character in Blender (acting.py, grip.py, render_contract.py), on the production Blender with
 * the MakeHuman assets; skipped without them (CI has neither). Run under the heavy lane: one Blender at a time.
 *
 * tests/blender/acting_selftest.py builds the operator once and keys short shots with render_contract.build_character: two
 * keys low in front, a target straight behind, a pointing arm, a turn past straight ahead, two actions that overlap, a recoil and both tablet grips.
 * It reads the keyed frames as a render does: no bone end jumps, the fingertip meets the key, the acting hand stays the
 * acting hand, the hands stay off the thighs and off a chest they reach past, the arms of a recoil out of the helmet, the fingers bend about their hinge,
 * the belt keeps its vertices, the carried board stands upright and the drawn hand holds both boards.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findBlender } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';
import { paths } from '../src/core/paths.js';

const blender = findBlender(loadRenderConfig(), process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const ready = Boolean(blender) && fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));

describe.skipIf(!ready)('acting in Blender', () => {
  it('moves without jumps, meets its targets and holds the tablet', () => {
    const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', path.join(paths.root, 'tests', 'blender', 'acting_selftest.py')], {
      encoding: 'utf8',
      timeout: 1_100_000,
      maxBuffer: 1 << 28,
      env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_MAKEHUMAN_DIR: MAKEHUMAN },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    for (const t of [
      'press_low_key',
      'eyes_low_key',
      'eyes_behind',
      'breath_steady',
      'type_steady',
      'one_warning',
      'point_steady',
      'one_hand',
      'overlapping',
      'hands_clear',
      'chest_clear',
      'high_target',
      'recoil_clear',
      'finger_hinge',
      'belt_topology',
      'carry_upright',
      'read_contact',
    ])
      expect(out, out.slice(-4000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
    expect(out).toContain('FAE_ACTING_SELFTEST OK 17/17');
    expect(r.status).toBe(0);
  }, 1_200_000);
});
