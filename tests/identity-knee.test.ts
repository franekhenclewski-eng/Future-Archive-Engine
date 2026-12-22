/**
 * The front of an identity's bent knee, read from its model (cycles/identity-knee.ts), and what the plan makes of it: a
 * hard knee guard over the trousers went 14 to 20 mm into the floor, because the plan knew one share of the body's height
 * for every identity.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '../src/core/logger.js';
import { kneelingKnee } from '../src/engines/character/body-geometry.js';
import { characters } from '../src/engines/character/characters.js';
import { loadMeasurements } from '../src/pipeline/reference-measurements.js';
import { ensureIdentityAsset, identityAsset } from '../src/engines/cycles/index.js';
import { identityKnee } from '../src/engines/cycles/identity-knee.js';
import { modelLegs } from '../src/engines/render/host/render-shot.js';
import { buildShot } from './helpers/character-harness.js';
import { drawnLeg, lowestY } from './helpers/drawn-sole.js';
import { KNEE_GUARD, SKINNED_LEG, SKINNED_MEASUREMENTS, skinnedGlb, skinnedModel } from './helpers/skinned-rig.js';

/** the model without its knee guards: the trousers touch the floor */
const bare = () => {
  const m = skinnedModel();
  for (const side of ['L', 'R']) m.getObjectByName(`KneeGuard${side}`)!.removeFromParent();
  return m;
};
const outline = (model: ReturnType<typeof skinnedModel>) => identityKnee('model.glb', skinnedGlb(model));

describe('identityKnee', () => {
  it('is the hard guard over the trousers', () => {
    const k = outline(skinnedModel());
    for (const ankle of [0.1, 0.18, 0.25]) expect(kneelingKnee(k, SKINNED_LEG.shin, ankle)).toBeCloseTo(kneelingKnee(KNEE_GUARD, SKINNED_LEG.shin, ankle), 4);
  });

  it('is the trousers of the bent knee without a guard: a plan with it rests them on the floor', { timeout: 60_000 }, () => {
    const s = buildShot([{ character: 'operator-hale', placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip: 'kneel', start: 0.5, end: 4 }] } }], {
      horizon: 5,
      models: { c: bare() },
      measurements: { c: { ...SKINNED_LEG, knee: outline(bare()) } },
    });
    s.step(2);
    expect(Math.abs(lowestY(drawnLeg(s.rigs[0], 'R')) * 1000)).toBeLessThan(2);
  });

  it('refuses a model without the bones of a leg', () => {
    const m = skinnedModel();
    m.getObjectByName('lowerleg01R')!.name = 'shin';
    expect(() => outline(m)).toThrow(/no bone lowerleg01\.R/);
  });

  it('is recorded for every measured identity (else: fae characters measure)', () => {
    for (const [id, c] of Object.entries(loadMeasurements().characters)) {
      const { knee, restLeg } = c.metres;
      expect(knee, id).toBeDefined();
      // the knee guards of the library stand 100 to 110 mm in front of the knee joint
      const h = kneelingKnee(knee!, restLeg!.shin, 0.2);
      expect(h, id).toBeGreaterThan(0.095);
      expect(h, id).toBeLessThan(0.115);
    }
  });
});

describe('an identity asset records its knee', () => {
  const before = process.env.FAE_OUTPUT_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-knee-'));
  beforeAll(() => {
    process.env.FAE_OUTPUT_DIR = root;
  });
  afterAll(() => {
    if (before === undefined) delete process.env.FAE_OUTPUT_DIR;
    else process.env.FAE_OUTPUT_DIR = before;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('also one that was built before, without Blender, and the plan of the runtime gets it', async () => {
    const def = characters['operator-ops11'];
    const a = identityAsset(def);
    fs.mkdirSync(a.dir, { recursive: true });
    fs.writeFileSync(a.glb, skinnedGlb(skinnedModel()));
    const { knee: _knee, ...built } = SKINNED_MEASUREMENTS;
    fs.writeFileSync(a.measurements, JSON.stringify({ id: def.id, measurements: built }));
    expect(modelLegs(a.name).knee).toBeUndefined();
    const log = {} as Logger;
    await ensureIdentityAsset(def, '/no/blender', log);
    const knee = outline(skinnedModel());
    expect(JSON.parse(fs.readFileSync(a.measurements, 'utf8'))).toEqual({ id: def.id, measurements: { ...built, knee } });
    expect(modelLegs(a.name).knee).toEqual(knee);
    // an asset that has it is left alone
    const { mtimeMs, ino } = fs.statSync(a.measurements);
    await ensureIdentityAsset(def, '/no/blender', log);
    expect(fs.statSync(a.measurements)).toMatchObject({ mtimeMs, ino });
    expect(fs.readdirSync(a.dir).sort()).toEqual(['measurements.json', 'model.glb']);
  });
});
