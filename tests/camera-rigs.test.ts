/**
 * The camera-rig matrix: one draft still per rig type of the spec (static, dolly, orbit, track, crane, pov), each from
 * a shot of a fixture spec built here (lab interior, two cast members, never an archive spec and never written to
 * disk as a project). Each still must not be blank (the shot-QC blank-frame check) and must hold the shot's subject:
 * the runtime's own inspection (the one the framing preflight and QC use) puts the subject's head and chest inside
 * the frame, with nothing in front of the head. For `pov` the camera is the researcher's eyes and the subject is the
 * operator it looks at; for `track` the subject is the walking researcher the camera follows. Needs Chromium (skipped
 * without it, as in CI until it has a Chromium job).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CameraRig, parseProductionSpec, type ProductionSpec, type ShotSpec } from '../src/core/schema.js';
import { validateSpec } from '../src/engines/story/index.js';
import { HAS_CHROMIUM } from './frame-helpers.js';

const RIGS = ['static', 'dolly', 'orbit', 'track', 'crane', 'pov'] as const;
type RigType = (typeof RIGS)[number];
const BEATS = ['hook', 'setup', 'development', 'escalation', 'climax', 'resolution'] as const;
/** The still: the middle frame of a one-second shot at 30 fps (the track shot's walk is under way). */
const FRAME = 15;

/** Where the cast stands: the researcher walks in the track shot only, the operator stands for the pov shot. */
const RESEARCHER_AT: [number, number, number] = [1.2, 0, 1.6];
const OPERATOR_AT: [number, number, number] = [-0.6, 0, -0.4];

const CAMERAS: Record<RigType, { size: ShotSpec['camera']['size']; lens: number; rig: CameraRig; subject: 'researcher' | 'operator' }> = {
  static: { size: 'medium-wide', lens: 32, rig: { type: 'static', position: [2.6, 1.5, 4.6], target: [0.8, 1.1, 1.4] }, subject: 'researcher' },
  dolly: {
    size: 'medium-wide',
    lens: 32,
    rig: { type: 'dolly', from: { position: [2.9, 1.6, 4.9], target: [0.8, 1.1, 1.4] }, to: { position: [2.4, 1.5, 4.2], target: [0.8, 1.1, 1.4] }, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  orbit: {
    size: 'medium-wide',
    lens: 32,
    rig: { type: 'orbit', center: RESEARCHER_AT, radius: 2.6, height: 1.5, fromAngle: 20, toAngle: 50, targetHeight: 1.1, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  track: { size: 'medium-wide', lens: 32, rig: { type: 'track', subject: 'researcher', offset: [0.4, 1.5, 2.6], targetOffset: [0, 1.2, 0], lag: 0.15 }, subject: 'researcher' },
  crane: {
    size: 'medium-wide',
    lens: 30,
    rig: { type: 'crane', from: { position: [2.4, 0.8, 4.6], target: [0.9, 1.0, 1.4] }, to: { position: [2.7, 2.2, 4.8], target: [0.8, 1.2, 1.4] }, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  pov: { size: 'pov', lens: 24, rig: { type: 'pov', subject: 'researcher', lookAt: '@operator.head' }, subject: 'operator' },
};

/** The fixture: six one-second shots in the lab, one per rig type, the same cast and light in each. */
function rigMatrixSpec(): ProductionSpec {
  const shots = RIGS.map((rig, i) => {
    const cam = CAMERAS[rig];
    const walk = rig === 'track' ? [{ clip: 'walk', start: 0, path: [[-0.8, 0, 1.6]], speed: 1 }] : [];
    return {
      id: `S0${i + 1}`,
      beat: BEATS[i],
      duration: 1,
      description: `Camera-rig matrix: the ${rig} rig.`,
      environment: { template: 'lab-interior', params: {} },
      props: [],
      characters: [
        { cast: 'researcher', at: RESEARCHER_AT, rotationY: -Math.PI / 2 + 0.35, holding: 'none', expression: 'neutral', actions: walk },
        { cast: 'operator', at: OPERATOR_AT, rotationY: 1.0, holding: 'none', expression: 'neutral', actions: [] },
      ],
      camera: { size: cam.size, lens: cam.lens, rig: cam.rig, handheld: 0, roll: 0, dof: 'off' },
      lighting: { preset: 'work', exposure: 1 },
      audio: { ambience: ['lab-room-tone'], footsteps: false },
    };
  });
  return parseProductionSpec({
    schemaVersion: 1,
    id: 'testbed-camera-rig-matrix',
    archiveNumber: 999,
    title: 'Testbed Camera Rig Matrix',
    topic: 'Test fixture: one shot per camera rig type',
    logline: 'Two crew members in the lab, filmed once by every camera rig. A test fixture, not a film.',
    format: { width: 1080, height: 1920, fps: 30, minDuration: 5, maxDuration: 45 },
    concept: { title: 'Testbed Camera Rig Matrix', premise: 'Every rig once.', hook: 'Six cameras.', twist: 'One room.', ending: 'The stills are checked.' },
    setting: { location: 'Signal laboratory (procedural)', era: '2031', description: 'The lab-interior environment template.' },
    cast: [
      { id: 'researcher', character: 'researcher-hb04', role: 'Researcher' },
      { id: 'operator', character: 'operator-ops11', role: 'Operator' },
    ],
    voice: { provider: 'kokoro', voice: 'af_heart' },
    music: { cue: 'quiet-hours', seed: 9 },
    seed: 999,
    shots,
  });
}

describe('camera-rig matrix fixture', () => {
  it('names every rig type of the schema once and validates without errors', () => {
    const spec = rigMatrixSpec();
    // the schema's own list: a rig type added to CameraRig fails here until the matrix films it too
    expect([...RIGS].sort()).toEqual(CameraRig.options.map((o) => o.shape.type.value).sort());
    expect(spec.shots.map((s) => s.camera.rig.type)).toEqual([...RIGS]);
    expect(validateSpec(spec).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('the blank check the stills go through flags a flat frame (negative control)', async () => {
    const { analyseShot } = await import('../src/engines/qc/index.js');
    const flat = { width: 16, height: 16, data: new Uint8Array(16 * 16 * 3).fill(40) };
    expect(analyseShot([flat]).findings.map((f) => f.check)).toContain('blank-frame');
  });
});

describe.skipIf(!HAS_CHROMIUM)('camera-rig matrix: one draft still per rig (Chromium)', () => {
  const spec = rigMatrixSpec();
  // made in beforeAll, not here: vitest runs a skipped suite's body to collect it, and its afterAll never runs
  let dir = '';
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-camera-rigs-'));
    const { ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
    await ensureRuntimeBuilt();
  }, 300_000);
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('every rig draws a frame that is not blank, with its subject inside the frame', async () => {
    const { RuntimeSession, buildPayload } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    const { analyseShot } = await import('../src/engines/qc/index.js');
    const { readRgb } = await import('../src/lib/media/image.js');
    const session = await RuntimeSession.open(QUALITY.draft);
    const results: Array<{ rig: string; blank: boolean; subject: string; head: boolean; chest: boolean; occluded: boolean }> = [];
    let control: Array<[string, boolean]> = [];
    try {
      for (const [i, rig] of RIGS.entries()) {
        const shot = spec.shots[i];
        await session.load(buildPayload(spec, shot, QUALITY.draft));
        const file = path.join(dir, `${shot.id}-${rig}.png`);
        fs.writeFileSync(file, await session.renderPng(FRAME));
        const img = await readRgb(file, { alpha: 'drop' });
        const blank = analyseShot([img]).findings.some((f) => f.check === 'blank-frame');
        const subject = CAMERAS[rig].subject;
        const view = (await session.inspect(FRAME)).find((v) => v.cast === subject);
        results.push({ rig, blank, subject, head: !!view?.head, chest: !!view?.chest, occluded: view?.headOccluded ?? true });
      }
      // negative control: the static shot with its camera turned round has neither cast member in the frame
      const away: ShotSpec = { ...spec.shots[0], camera: { ...spec.shots[0].camera, rig: { type: 'static', position: [2.6, 1.5, 4.6], target: [4.4, 1.5, 7.8] } } };
      await session.load(buildPayload(spec, away, QUALITY.draft));
      control = (await session.inspect(FRAME)).map((v) => [v.cast, v.head || v.chest]);
    } finally {
      await session.close();
    }
    console.log(`camera-rigs: ${results.map((r) => `${r.rig} ${r.blank ? 'BLANK' : 'drawn'} ${r.subject} head ${r.head} chest ${r.chest} occluded ${r.occluded}`).join('; ')}`);
    expect(results).toEqual(RIGS.map((rig) => ({ rig, blank: false, subject: CAMERAS[rig].subject, head: true, chest: true, occluded: false })));
    expect(control).toEqual([
      ['researcher', false],
      ['operator', false],
    ]);
  }, 600_000);
});
