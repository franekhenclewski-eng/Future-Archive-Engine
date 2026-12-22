/**
 * The acting of a standing character in Blender (acting.py, grip.py, render_contract.py), on the production Blender with
 * the MakeHuman assets; skipped without them (CI has neither). Run under the heavy lane: one Blender at a time.
 *
 * tests/blender/acting_selftest.py builds the operator once, keys it with render_contract.build_character and bends its
 * waist, pelvis and thighs: the belt keeps its vertices.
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
  it('keeps the belt at one vertex count', () => {
    const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', path.join(paths.root, 'tests', 'blender', 'acting_selftest.py')], {
      encoding: 'utf8',
      timeout: 1_100_000,
      maxBuffer: 1 << 28,
      env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_MAKEHUMAN_DIR: MAKEHUMAN },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    for (const t of ['belt_topology']) expect(out, out.slice(-4000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
    expect(out).toContain('FAE_ACTING_SELFTEST OK 1/1');
    expect(r.status).toBe(0);
  }, 1_200_000);
});
