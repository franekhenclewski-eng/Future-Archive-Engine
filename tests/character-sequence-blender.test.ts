// The production-path character sequence probe (Stage III Part VI, global stage 4; X10): src/cli/character-sequence.ts
// and tests/blender/character_sequence_probe.py. The rule (sequenceVerdict) on synthetic probe reports, the exit code,
// the refusal of the protected productions; where the production Blender exists, what the probe measures on a small
// synthetic character (tests/blender/character_sequence_probe_selftest.py: the objects a render draws, at the render's
// subdivision levels; no assets, about a second); and, where Blender, Chromium and the MakeHuman assets exist (heavy: a
// Blender build of a cinematic identity and three passes over every frame of one shot), the probe on a scratch copy of
// testbed-hybrid-control S02 (one character walking with a tablet): the evaluated character meshes are the same bit
// for bit in order, in a seeded random order and in order after a scene reset.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STILL_STEP_M, refuseProtected, sequenceVerdict, shotsExitCode, type ProbeCharacter, type ProbeReport } from '../src/cli/character-sequence.js';
import { findBlender } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';
import { paths } from '../src/core/paths.js';
import { HAS_CHROMIUM } from './frame-helpers.js';

const blender = findBlender(loadRenderConfig(), process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const ASSETS = fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));

/** A character of a synthetic probe report: n frames, constant steps unless overridden. */
function character(n: number, over: Partial<ProbeCharacter> = {}, steps: Partial<ProbeCharacter['steps']> = {}): ProbeCharacter {
  const d = Array.from({ length: n }, (_, i) => `d${i}`);
  return {
    cast: 'a',
    objects: [
      { name: 'aBody', vertices: 100, rigidHelmet: false },
      { name: 'aHelmet', vertices: 50, rigidHelmet: true },
    ],
    sameObjectsAfterReset: true,
    digests: { inOrder: d, randomOrder: [...d], afterReset: [...d] },
    steps: {
      vertexStep: Array(n - 1).fill(0.01),
      vertexAt: Array(n - 1).fill(['aBody', 7]),
      boneStep: Array(n - 1).fill(0.01),
      rootStep: Array(n - 1).fill(0.005),
      helmetStep: Array(n - 1).fill(0.012),
      ...steps,
    },
    ...over,
  };
}
const report = (n: number, chars: ProbeCharacter[]): ProbeReport => ({ probe: '1.0.0', blender: '5.0.1', frames: Array.from({ length: n }, (_, i) => i), seed: 1, characters: chars });

describe('character sequence probe: the pre-registered rule', () => {
  it('passes when the three passes agree and every vertex step stays within the helmet factor', () => {
    const v = sequenceVerdict(report(5, [character(5)]));
    expect(v.status).toBe('PASS');
    expect(v.characters[0]).toMatchObject({ identical: true, rigidFactor: 1.2, largestFactor: 1, violations: [], largestVertexStepMm: 10, largestVertexStepFrame: 1 });
  });

  it('fails on a digest that differs in random order or after the reset, naming the frames', () => {
    const c = character(5);
    c.digests.randomOrder[3] = 'x';
    c.digests.afterReset[0] = 'y';
    const v = sequenceVerdict(report(5, [c]));
    expect(v.status).toBe('FAIL');
    expect(v.characters[0].mismatches).toEqual({ randomOrder: [3], afterReset: [0] });
    expect(sequenceVerdict(report(5, [character(5, { sameObjectsAfterReset: false })])).characters[0].reason).toMatch(/other objects/);
    const short = character(5);
    short.digests.afterReset.pop();
    expect(sequenceVerdict(report(5, [short])).characters[0].reason).toMatch(/missing frames/);
  });

  it('fails on a vertex step above the helmet factor, with the frame and the vertex; a step equal to it passes', () => {
    const steps = {
      vertexStep: [0.01, 0.012, 0.0121, 0.01],
      vertexAt: [
        ['aBody', 1],
        ['aBody', 2],
        ['aSuit', 4242],
        ['aBody', 3],
      ] as Array<[string, number]>,
    };
    const v = sequenceVerdict(report(5, [character(5, {}, steps)]));
    expect(v.status).toBe('FAIL');
    expect(v.characters[0].violations).toEqual([{ frame: 3, vertexStepMm: 12.1, boneStepMm: 10, factor: 1.21, object: 'aSuit', vertex: 4242 }]);
    expect(v.characters[0].reason).toMatch(/frame 3: aSuit vertex 4242 moved 12.1 mm/);
  });

  it('a vertex on a long lever passes when its bone carries it, a stretched one fails even when a carried one moves further (CF11)', () => {
    // frame 2: a sole vertex moves 1.5 times the largest bone step, as its bone turns it
    const lever = { vertexStep: [0.01, 0.015, 0.01, 0.01], vertexAt: Array(4).fill(['aSole', 11]) as Array<[string, number]> };
    // a report that does not say what its bone gives a vertex (probe 1.x): the step counts
    expect(sequenceVerdict(report(5, [character(5, {}, lever)])).status).toBe('FAIL');
    const carried = { ...lever, vertexCarried: [0.01, 0.015, 0.01, 0.01], strayStep: [0, 0, 0, 0], strayAt: Array(4).fill(null), strayCarried: Array(4).fill(null) };
    const v = sequenceVerdict(report(5, [character(5, {}, carried)]));
    expect(v.status).toBe('PASS');
    expect(v.characters[0]).toMatchObject({ largestFactor: 1.5, rigidFactor: 1.2, violations: [] });
    expect(v.characters[0].reason).toMatch(/largest factor 1.5 over the helmet's 1.2, on vertices that their bone carries/);
    // in the same frame a suit vertex moves 13 mm where its bone gives it 9 mm: hidden behind the sole's larger step
    const stretched = { ...carried, strayStep: [0, 0.013, 0, 0], strayAt: [null, ['aSuit', 42], null, null] as Array<[string, number] | null>, strayCarried: [null, 0.009, null, null] };
    const f = sequenceVerdict(report(5, [character(5, {}, stretched)]));
    expect(f.status).toBe('FAIL');
    expect(f.characters[0].violations).toEqual([{ frame: 2, vertexStepMm: 13, boneStepMm: 10, factor: 1.3, object: 'aSuit', vertex: 42, carriedMm: 9 }]);
    expect(f.characters[0].reason).toMatch(/aSuit vertex 42 moved 13 mm against a bone step of 10 mm \(its bones carry it 9 mm\)/);
    // a stray step within the helmet's factor is within the rule, as it always was
    expect(sequenceVerdict(report(5, [character(5, {}, { ...stretched, strayStep: [0, 0.012, 0, 0] })])).status).toBe('PASS');
  });

  it('a swinging part is held to the largest turn its swing can make in a frame (CF10)', () => {
    const swing = (deg: number[]) => sequenceVerdict({ ...report(5, [character(5, {}, { swingDeg: deg })]), swingLimitDeg: 4.189 });
    expect(swing([0, 1, 4.1, 2]).status).toBe('PASS');
    const v = swing([0, 1, 4.3, 2]);
    expect(v.status).toBe('FAIL');
    expect(v.characters[0]).toMatchObject({ largestSwingDeg: 4.3, swingViolations: [{ frame: 3, deg: 4.3 }] });
    expect(v.characters[0].reason).toMatch(/turns 4.3° at frame 3, more than its swing can in a frame \(4.189°\)/);
  });

  it('bones at rest: the vertices must rest too (below STILL_STEP_M)', () => {
    const still = { boneStep: [0.01, 0, 0.01, 0.01], helmetStep: [0.012, 0, 0.012, 0.012] };
    expect(sequenceVerdict(report(5, [character(5, {}, { ...still, vertexStep: [0.01, STILL_STEP_M / 2, 0.01, 0.01] })])).status).toBe('PASS');
    const moved = sequenceVerdict(report(5, [character(5, {}, { ...still, vertexStep: [0.01, 0.002, 0.01, 0.01] })]));
    expect(moved.status).toBe('FAIL');
    expect(moved.characters[0].violations[0]).toMatchObject({ frame: 2, factor: null, vertexStepMm: 2 });
  });

  it('a character without a rigid helmet part: the step rule is NOT TESTED, the digest rule still decides', () => {
    const bare = character(5, { objects: [{ name: 'aBody', vertices: 100, rigidHelmet: false }] }, { vertexStep: Array(4).fill(1) });
    const v = sequenceVerdict(report(5, [bare]));
    expect(v.status).toBe('NOT TESTED');
    expect(v.characters[0]).toMatchObject({ rigidFactor: null, violations: [] });
    bare.digests.randomOrder[1] = 'x';
    expect(sequenceVerdict(report(5, [bare])).status).toBe('FAIL');
    // one character passing and one not tested: the shot is not tested as a whole
    expect(sequenceVerdict(report(5, [character(5), character(5, { cast: 'b', objects: [{ name: 'bBody', vertices: 9, rigidHelmet: false }] })])).status).toBe('NOT TESTED');
  });

  it('an evaluated vertex count that changes between frames fails, naming the frame, the object and both counts', () => {
    const change = { frame: 3, object: 'aCable', from: 872, to: 864, modifiers: ['WELD'] };
    const v = sequenceVerdict(report(5, [character(5, {}, { topologyChanges: [change, { ...change, frame: 4, from: 864, to: 872 }] })]));
    expect(v.status).toBe('FAIL');
    expect(v.characters[0].topologyChanges).toHaveLength(2);
    expect(v.characters[0].reason).toBe('the evaluated vertex count changes between frames 2 time(s) on aCable; first at frame 3: aCable 872 → 864 vertices');
    // also without a rigid helmet part (where the step rule alone would be NOT TESTED)
    const bare = character(5, { objects: [{ name: 'aBody', vertices: 100, rigidHelmet: false }] }, { topologyChanges: [change] });
    expect(sequenceVerdict(report(5, [bare])).status).toBe('FAIL');
    // a report without the field (or with none found) is unaffected
    expect(sequenceVerdict(report(5, [character(5, {}, { topologyChanges: [] })])).status).toBe('PASS');
    expect(sequenceVerdict(report(5, [character(5)])).characters[0].topologyChanges).toEqual([]);
  });

  it('a report whose in-order pass lacks steps fails: a step that was never measured is never passed', () => {
    // 5 frames need 4 steps; the last step (frame 3 -> 4) is missing from every step list
    const cut = character(5);
    for (const k of ['vertexStep', 'vertexAt', 'boneStep', 'rootStep', 'helmetStep'] as const) cut.steps[k].pop();
    const v = sequenceVerdict(report(5, [cut]));
    expect(v.status).toBe('FAIL');
    expect(v.characters[0].identical).toBe(false);
    expect(v.characters[0].reason).toBe('a pass is missing frames (5 frames: digests 5 / 5 / 5, steps 3)');
    // one list short is enough
    const one = character(5);
    one.steps.boneStep.pop();
    expect(sequenceVerdict(report(5, [one])).status).toBe('FAIL');
  });

  it('exits 0 only when every shot passes: a shot that fails or is not tested exits 1', () => {
    expect(shotsExitCode(['PASS'])).toBe(0);
    expect(shotsExitCode(['PASS', 'PASS'])).toBe(0);
    expect(shotsExitCode(['PASS', 'NOT TESTED'])).toBe(1);
    expect(shotsExitCode(['NOT TESTED'])).toBe(1);
    expect(shotsExitCode(['PASS', 'FAIL'])).toBe(1);
    expect(shotsExitCode([])).toBe(1);
  });

  it('refuses the protected productions, by argument and from the command line', () => {
    for (const id of ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature']) expect(() => refuseProtected(id)).toThrow(/protected production/);
    expect(() => refuseProtected('testbed-hybrid-control')).not.toThrow();
    const r = spawnSync(path.join(paths.root, 'node_modules', '.bin', 'tsx'), [path.join(paths.root, 'src', 'cli', 'character-sequence.ts'), 'archive-001-the-last-signal', 'S01'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
      timeout: 60_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/archive-001-the-last-signal is a protected production/);
  }, 70_000);
});

describe.skipIf(!blender)('character sequence probe: what it measures, on the production Blender (no assets)', () => {
  it('measures the objects a render draws (no render-hidden body; curves and text included) at the render subdivision levels', () => {
    const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', path.join(paths.root, 'tests', 'blender', 'character_sequence_probe_selftest.py')], {
      encoding: 'utf8',
      timeout: 110_000,
      env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_BUILD_CACHE: '0' },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    for (const t of [
      'draws_what_the_render_draws',
      'evaluates_at_the_render_levels',
      'the_digest_follows_the_curve_and_the_text',
      'a_long_lever_is_carried',
      'a_stretched_vertex_strays',
      'a_weight_on_a_wrong_bone_strays',
      'skin_at_a_joint_is_carried',
      'a_swinging_part_is_measured_by_its_hinge',
    ])
      expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
    expect(out).toContain('FAE_PROBE_SELFTEST OK 8/8');
    expect(r.status).toBe(0);
  }, 120_000);
});

describe.skipIf(!blender || !HAS_CHROMIUM || !ASSETS)('character sequence probe on the production Blender (heavy)', () => {
  it('testbed-hybrid-control S02 (scratch copy): (a) in order = (b) random order = (c) after a reset, every frame, bit for bit', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-charseq-'));
    try {
      const projects = path.join(tmp, 'projects', 'testbed-hybrid-control');
      fs.mkdirSync(projects, { recursive: true });
      fs.copyFileSync(path.join(paths.testbeds, 'testbed-hybrid-control', 'project.json'), path.join(projects, 'project.json'));
      const out = path.join(tmp, 'sequence');
      const r = spawnSync(path.join(paths.root, 'node_modules', '.bin', 'tsx'), [path.join(paths.root, 'src', 'cli', 'character-sequence.ts'), 'testbed-hybrid-control', 'S02', '--out', out], {
        encoding: 'utf8',
        env: { ...process.env, NODE_NO_WARNINGS: '1', FAE_PROJECTS_DIR: path.join(tmp, 'projects'), FAE_OUTPUT_DIR: path.join(tmp, 'output'), FAE_MAKEHUMAN_DIR: MAKEHUMAN },
        timeout: 1_700_000,
      });
      const file = path.join(out, 'S02.json');
      expect(fs.existsSync(file), `${r.stdout}\n${r.stderr}`.slice(-3000)).toBe(true);
      const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { probe: ProbeReport; verdict: ReturnType<typeof sequenceVerdict> };
      expect(rec.probe.frames.length).toBe(75);
      expect(rec.verdict.characters.map((c) => c.cast)).toEqual(['researcher']);
      for (const c of rec.verdict.characters) {
        expect(c.mismatches, c.reason).toEqual({ randomOrder: [], afterReset: [] });
        expect(c.identical).toBe(true);
      }
      for (const c of rec.probe.characters) {
        expect(c.objects.length).toBeGreaterThan(2);
        // the MakeHuman body (named after the cast) is hidden from the render under the suit: not a drawn object
        expect(c.objects.map((o) => o.name)).not.toContain(c.cast);
      }
      console.info(`character-sequence S02: ${rec.verdict.status}: ${rec.verdict.characters.map((c) => `${c.cast} ${c.reason}`).join('; ')}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 1_800_000);
});
