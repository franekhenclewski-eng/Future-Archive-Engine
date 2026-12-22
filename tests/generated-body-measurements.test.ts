/**
 * When a production measures a generated body (src/pipeline/generated-bodies.ts): never while a record of the current
 * build exists, in the committed file or beside the body; again when both are of an older build; and without Blender
 * when the body's identity asset is already built. Blender does not run here: the body and the asset are placeholders.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { castCharacter, cinematicFootSource, generatedBodyRef, identityHash, loadMeasurements } from '../src/engines/character/index.js';
import { identityAsset, identityAssetName } from '../src/engines/cycles/index.js';
import { ensureGeneratedBodies } from '../src/pipeline/generated-bodies.js';
import { writeGeneratedBody } from './helpers/generated-body.js';

// the front of the knee and the soles are read from the model: a placeholder has none
const { KNEE, SOLES } = vi.hoisted(() => {
  const boot = { heel: Array(2).fill([0.02, 0, -0.07]), foot: Array(4).fill([0.02, 0, 0.1]), toe: Array(4).fill([0.02, 0, 0.18]) } as Record<string, Array<[number, number, number]>>;
  return {
    KNEE: [
      [0, 0.06],
      [0.1, 0.05],
    ] as Array<[number, number]>,
    SOLES: { sole: { L: boot, R: boot }, kneeOut: { L: 1, R: 2 } },
  };
});
vi.mock('../src/engines/cycles/identity-knee.js', () => ({ identityKnee: () => KNEE }));
vi.mock('../src/engines/cycles/identity-sole.js', () => ({ identitySole: () => SOLES }));

const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-generated-body', 'project.json'), 'utf8'));
let out: string;
let spec: ReturnType<typeof parseProductionSpec>;

/** The testbed with the operator alone, in a body of his own that no committed spec names. */
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-body-measured-'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(out, 'output'));
  vi.stubEnv('FAE_BLENDER', path.join(out, 'no-blender'));
  const athletic = JSON.parse(fs.readFileSync(path.join(paths.root, 'config', 'characters', 'testbed', 'testbed-operator-athletic.json'), 'utf8'));
  athletic.identity = { ...athletic.identity, id: 'operator-of-this-film', name: 'operator-of-this-film' };
  athletic.body.muscularity = 0.68;
  const file = path.join(out, 'operator.json');
  fs.writeFileSync(file, JSON.stringify(athletic));
  const s = structuredClone(raw);
  for (const m of s.cast) delete m.body;
  s.cast.find((m: { id: string }) => m.id === 'operator').body = file;
  spec = parseProductionSpec(s);
  writeGeneratedBody(file, { c1: { pass: true }, c4: { pass: true } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(out, { recursive: true, force: true });
});

const def = () => castCharacter(spec, 'operator')!;
const key = () => `${def().id}-gen-${def().cinematic!.generated!.requestHash}`;
const file = () => path.join(generatedBodyRef(spec.cast.find((m) => m.id === 'operator')!.body!).dir, 'measurements.json');
const ankleOf = (f: string) => loadMeasurements(f).generated[key()].metres.foot!.ankleSole;
const library = () => structuredClone(loadMeasurements().characters[def().id]);
/** the asset Blender would build, with an ankle height of its own */
const buildAsset = (ankle: number) => {
  const a = identityAsset(def());
  const metres = library().metres;
  metres.foot!.ankleSole = ankle;
  fs.mkdirSync(a.dir, { recursive: true });
  fs.writeFileSync(a.glb, 'placeholder');
  fs.writeFileSync(a.measurements, JSON.stringify({ identityHash: identityHash(def()), referencePose: 'P0', blender: '5.0.1', measurements: metres }));
};
const besideRecord = (asset: string) => fs.writeFileSync(file(), JSON.stringify({ $comment: '', schema: 1, pose: 'P0', characters: {}, generated: { [key()]: { ...library(), asset } } }));
const prepare = async () => {
  const log = new Logger('test', { quiet: true });
  const warn = vi.spyOn(log, 'warn');
  await ensureGeneratedBodies(spec, log);
  return warn.mock.calls.map(([m]) => m);
};

describe('measuring a generated body', () => {
  it('without a record and without Blender: not measured, and the log says that the foot stays an estimate', async () => {
    expect(await prepare()).toContainEqual(expect.stringMatching(/not measured \(no usable Blender\): its locomotion is planned on an estimated foot/));
    expect(fs.existsSync(file())).toBe(false);
    expect(cinematicFootSource(def())).toBe('procedural-fallback');
  });

  it('its identity asset is built already: measured from it, without Blender', async () => {
    buildAsset(0.111);
    expect(await prepare()).toEqual([]);
    expect(ankleOf(file())).toBe(0.111);
    expect(loadMeasurements(file()).generated[key()]).toMatchObject({ asset: identityAssetName(def()), metres: { knee: KNEE, ...SOLES } });
    expect(cinematicFootSource(def())).toBe('measured');
  });

  it('a record of the current build beside it is kept; one of an older build, or one that cannot be read, is measured again', async () => {
    buildAsset(0.111);
    besideRecord(identityAssetName(def()));
    const kept = ankleOf(file());
    await prepare();
    expect(ankleOf(file())).toBe(kept);
    besideRecord(identityAssetName(def(), 'feedfacecafe'));
    expect(cinematicFootSource(def())).toBe('estimated');
    await prepare();
    expect(ankleOf(file())).toBe(0.111);
    fs.writeFileSync(file(), '{ "schema": 1, ');
    expect(cinematicFootSource(def())).toBe('procedural-fallback');
    await prepare();
    expect(ankleOf(file())).toBe(0.111);
  });
});
