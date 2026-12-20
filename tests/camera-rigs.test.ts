/**
 * The camera-rig matrix: one draft still per rig type of the spec (static, dolly, orbit, track, crane, pov), each from
 * a shot of the fixture spec of tests/camera-rig-fixture.ts (lab interior, two cast members, never an archive spec and
 * never written to disk as a project). Each still must not be blank (the shot-QC blank-frame check) and must hold the
 * shot's subject: the runtime's own inspection (the one the framing preflight and QC use) puts the subject's head and
 * chest inside the frame, with nothing in front of the head. For `pov` the camera is the researcher's eyes and the
 * subject is the operator it looks at; for `track` the subject is the walking researcher the camera follows. Needs
 * Chromium: skipped without it (static-and-unit has none); CI's integration-render job runs it with Chromium and fails
 * on a skip. Its browser session is the test's own and closes when vitest aborts the test
 * (tests/runtime-test-session.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CameraRig, type ShotSpec } from '../src/core/schema.js';
import { validateSpec } from '../src/engines/story/index.js';
import { HAS_CHROMIUM } from './frame-helpers.js';
import { CAMERAS, FRAME, RIGS, rigMatrixSpec } from './camera-rig-fixture.js';
import { withOwnSession } from './runtime-test-session.js';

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

  it('every rig draws a frame that is not blank, with its subject inside the frame', async ({ signal }) => {
    const { RuntimeSession, buildPayload } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    const { analyseShot } = await import('../src/engines/qc/index.js');
    const { readRgb } = await import('../src/lib/media/image.js');
    const results: Array<{ rig: string; blank: boolean; subject: string; head: boolean; chest: boolean; occluded: boolean }> = [];
    let control: Array<[string, boolean]> = [];
    await withOwnSession(
      signal,
      () => RuntimeSession.open(QUALITY.draft),
      async (session) => {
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
      },
    );
    console.log(`camera-rigs: ${results.map((r) => `${r.rig} ${r.blank ? 'BLANK' : 'drawn'} ${r.subject} head ${r.head} chest ${r.chest} occluded ${r.occluded}`).join('; ')}`);
    expect(results).toEqual(RIGS.map((rig) => ({ rig, blank: false, subject: CAMERAS[rig].subject, head: true, chest: true, occluded: false })));
    expect(control).toEqual([
      ['researcher', false],
      ['operator', false],
    ]);
  }, 600_000);
});
