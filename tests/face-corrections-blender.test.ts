/**
 * The face correction profile's rig parts, run in Blender on a small armature (tests/blender/face_corrections.py):
 * the lid follow survives every pose reset (identity_asset pose.reset removes constraints), ignores yaw and is written
 * as data on the rig; measure_lid_follow is signed; axis_for scores against the rest pose even when a previous state
 * left the eyes posed; head_export counts the driven lid bones as eye-driven; the lid-lining correction keeps the skin
 * (vertices and the middle of its triangles) outside the eye over the gaze sweep, where a rest-only correction does
 * not; the socket pull (1.4.0) brings the nasal lining to its target gap and stops short where a turn of the eye would
 * reach it.
 * Skipped without the generation Blender.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { findBlender } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';

const blender = findBlender(loadRenderConfig(), process.env, 'generation').install;
const TESTS = [
  'lid_follow_survives_pose_reset',
  'lid_follow_ignores_yaw',
  'measure_lid_follow_is_signed',
  'axis_for_reads_the_rest_pose',
  'head_export_counts_driven_lids_as_eye_driven',
  'dominant_labels_is_shared',
  'lid_follow_rule_is_data_on_the_rig',
  'sweep_poses_carry_the_lid_follow',
  'lid_lining_clears_the_eye_over_the_sweep',
  'socket_pull_closes_the_nasal_gap_within_the_sweep',
  'socket_pull_holds_the_lid_margin',
];

describe.skipIf(!blender)('face corrections in Blender', () => {
  it('lid follow, signed measurement, axis search and eye drivers behave on a test rig', () => {
    const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', 'tests/blender/face_corrections.py'], { encoding: 'utf8', timeout: 170_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    for (const t of TESTS) expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
    expect(out).toContain(`FAE_FACE_CORRECTIONS OK ${TESTS.length}/${TESTS.length}`);
    expect(r.status).toBe(0);
  }, 180_000);
});
