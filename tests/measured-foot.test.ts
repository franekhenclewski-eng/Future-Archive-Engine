/**
 * One measured foot for every reader of the locomotion plan (LX-05): planShot and planInputs read the committed
 * measurements of the drawn identities themselves, so the footsteps of the sound, the validator, the shot key, the
 * Three.js host and the Cycles contract of every caller plan the same feet. Before, each caller passed the measured legs
 * or forgot to: 10 of 96 walks were heard, checked and keyed with other steps than Blender drew.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import {
  castCharacter,
  footstepEvents,
  generatedBodyRef,
  loadMeasurements,
  planInputs,
  planShot,
  sampleAt,
  staleMeasurements,
  type CharacterDef,
  type ShotPlans,
} from '../src/engines/character/index.js';
import { planCacheStats, PLANS_KEPT } from '../src/engines/character/locomotion-shot.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { shotFootsteps } from '../src/engines/audio/footsteps.js';
import { identityAssetName, resolveCharacters } from '../src/engines/cycles/index.js';
import { shotLocomotion } from '../src/engines/render/host/render-shot.js';
import { locomotionIssues } from '../src/engines/story/locomotion.js';
import { measuredCharacters } from '../src/pipeline/reference-measurements.js';

const testbed = (id: string) => JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', id, 'project.json'), 'utf8'));
const tablet = testbed('testbed-tablet-grip');

/** A straight walk of `cast` in the tablet testbed's S04 (lab-interior, flat floor), as the audit of the lanes drew them. */
function walk(cast: string, len: number, speed: number): { spec: ProductionSpec; i: number } {
  const raw = structuredClone(tablet);
  const i = raw.shots.findIndex((s: { id: string }) => s.id === 'S04');
  const shot = raw.shots[i];
  Object.assign(shot.characters[0], { cast, holding: 'none', at: [1.6, 0, -1], rotationY: 0, actions: [{ clip: 'walk', start: 0.3, speed, path: [[1.6, 0, -1 + len]] }] });
  delete shot.characters[0].grip;
  shot.duration = Math.max(3, 0.3 + len / speed + 1.8);
  return { spec: parseProductionSpec(raw), i };
}

/** The ten walks whose step count, step times or arrival depended on who planned them. */
const WALKS: Array<[string, number, number]> = [
  ['researcher', 2.5, 1.4],
  ['researcher', 2.5, 1.6],
  ['researcher', 3.2, 1.4],
  ['researcher', 3.2, 1.6],
  ['researcher', 4.2, 1.4],
  ['researcher', 4.2, 1.6],
  ['operator', 1.5, 1.25],
  ['operator', 1.5, 1.3],
  ['operator', 1.5, 1.4],
  ['operator', 1.5, 1.6],
];

describe('every reader plans the same measured foot', () => {
  it.each(WALKS)('%s %d m at %d m/s: sound, plan inputs, Three.js and Cycles agree on every step', (cast, len, speed) => {
    const { spec, i } = walk(cast, len, speed);
    const shot = spec.shots[i];
    const rec = loadMeasurements().characters[spec.cast.find((m) => m.id === cast)!.character].metres;

    // Cycles, called as the command line tools call it (no option): the plan its contract is sampled from
    let drawn: ShotPlans | undefined;
    const [contract] = resolveCharacters(spec, shot, buildTimeline(spec).shots[i].renderFrames, { plans: (p) => (drawn = p) });
    const plan = drawn!.plans[cast];
    expect(contract.locomotion.geometry.foot).toMatchObject({ source: 'measured', ankle: rec.foot!.ankleSole, mtp: rec.foot!.mtp, sole: rec.sole });
    expect(contract.locomotion.geometry.leg).toEqual({
      hipHeight: rec.restLeg!.hipHeight,
      hipHalfWidth: rec.restLeg!.hipHalfWidth,
      thigh: rec.restLeg!.thigh,
      shin: rec.restLeg!.shin,
      knee: expect.any(Number),
      kneeOut: { L: expect.closeTo((rec.kneeOut!.L * Math.PI) / 180, 12), R: expect.closeTo((rec.kneeOut!.R * Math.PI) / 180, 12) },
    });

    // the validator's inputs, the shot key's and the sound's plan, the Three.js host with and without identity models
    expect(planInputs(spec, i).inputs[0].drawers.identity.foot.source).toBe('measured');
    expect(planShot(spec, i).plans[cast].stances).toEqual(plan.stances);
    expect(shotFootsteps(spec, i, shot.duration)[cast]).toEqual(
      footstepEvents(plan)
        .map((e) => e.t)
        .filter((t) => t >= 0 && t <= shot.duration),
    );
    const three = shotLocomotion(spec, i).plans[cast];
    expect(three.stances).toEqual(plan.stances);
    expect(three.walks.map((w) => w.tArrive)).toEqual(plan.walks.map((w) => w.tArrive));
    expect(sampleAt(three, 1.5, 'procedural').root).toEqual(sampleAt(plan, 1.5, 'procedural').root);
  });

  it('the validator reports a stride the drawn legs cannot reach', () => {
    const check = (cast: string, len: number, speed: number) => {
      const { spec, i } = walk(cast, len, speed);
      const { identity, procedural } = planShot(spec, i).plans[cast].reach;
      return { identity: identity.maxDropFrac, procedural: procedural.maxDropFrac, errors: strideErrors(locomotionIssues(spec)) };
    };
    // operator 1.6 m at 1.8 m/s: the pelvis drop of the procedural legs is 4.2 % of the height (limit 4 %), that of the measured legs 3.7 %
    const far = check('operator', 1.6, 1.8);
    expect(far.procedural).toBeGreaterThan(0.041);
    expect(far.identity).toBeLessThan(0.039);
    expect(far.errors).toEqual([expect.stringMatching(/needs a pelvis drop of 4\.\d % of the height to reach its footprints \(limit 4 %\)/)]);
    // regression: at 2.2 m the hips of the half seated walk came down by 4.1 and 4.9 %; on straight legs both feet are in reach
    for (const speed of [1.6, 1.8]) {
      const near = check('operator', 2.2, speed);
      expect(Math.max(near.identity, near.procedural), `${speed} m/s`).toBeLessThan(0.039);
      expect(near.errors, `${speed} m/s`).toEqual([]);
    }
  });

  it('no caller hands the plan a foot: the option does not exist and no source file passes one', () => {
    const offenders: string[] = [];
    const walkDir = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) walkDir(f);
        else if (/\.m?ts$/.test(e.name)) {
          const src = fs.readFileSync(f, 'utf8');
          for (const m of src.matchAll(/\b(planShot|planInputs|resolveCharacters|buildSceneContract|renderShotCycles)\(/g)) {
            // the call's text up to its closing parenthesis
            let depth = 0;
            let end = m.index! + m[0].length - 1;
            for (; end < src.length; end++) {
              if (src[end] === '(') depth++;
              else if (src[end] === ')' && --depth === 0) break;
            }
            if (/\bmeasurements\b/.test(src.slice(m.index!, end))) offenders.push(`${path.relative(paths.root, f)}: ${m[1]}`);
          }
        }
      }
    };
    walkDir(path.join(paths.root, 'src'));
    expect(offenders).toEqual([]);
  });
});

/** The errors of shot S04, as messages. */
function strideErrors(issues: ReturnType<typeof locomotionIssues>): string[] {
  return issues.filter((x) => x.shot === 'S04' && x.severity === 'error').map((x) => x.message);
}

/** The modules with another committed measurements file (every module that reads it loaded afresh). */
async function withMeasurements(edit: (file: ReturnType<typeof loadMeasurements>) => void) {
  const file = structuredClone(loadMeasurements());
  edit(file);
  vi.resetModules();
  vi.doMock('node:fs', async (orig) => {
    const real = (await orig()) as typeof fs & { default: typeof fs };
    const readFileSync = ((f: fs.PathOrFileDescriptor, ...rest: unknown[]) =>
      String(f).endsWith(path.join('src', 'engines', 'character', 'measurements.json'))
        ? JSON.stringify(file)
        : (real.readFileSync as (...a: unknown[]) => unknown)(f, ...rest)) as typeof fs.readFileSync;
    return { ...real, readFileSync, default: { ...real.default, readFileSync } };
  });
  return import('../src/pipeline/cache.js');
}

describe('the shot key contains the measured geometry of the cast it uses', () => {
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  it('a foot measured again changes the key of the shots with that identity and of no other', async () => {
    const { spec, i } = walk('operator', 3.2, 1.2);
    const other = walk('researcher', 3.2, 1.2);
    const key = async (edit: (f: ReturnType<typeof loadMeasurements>) => void) => {
      const { visualShotKey } = await withMeasurements(edit);
      return [visualShotKey(spec, spec.shots[i].id, 'runtime', 'final'), visualShotKey(other.spec, other.spec.shots[other.i].id, 'runtime', 'final')];
    };
    const operator = spec.cast.find((m) => m.id === 'operator')!.character;
    const [op, re] = await key(() => {});
    const [op2, re2] = await key((f) => (f.characters[operator].metres.foot!.ankleSole += 0.01));
    expect(op2).not.toBe(op);
    expect(re2).toBe(re);
    // the resting toe envelope too: the ground clearance of the drawn sole depends on it
    const [op3] = await key((f) => (f.characters[operator].metres.foot!.tip[0] += 0.004));
    expect(op3).not.toBe(op);
  });
});

describe('the validator checks the measured legs, not only the procedural ones', () => {
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  it('refuses a stride that only the measured legs cannot reach (it passed walks that Blender drew with a crouch)', async () => {
    const { spec, i } = walk('researcher', 1.4, 1.6);
    const id = spec.cast.find((m) => m.id === 'researcher')!.character;
    /** the same walk with measured legs whose thigh and shin are `cut` metres shorter */
    const check = async (cut: number) => {
      await withMeasurements((f) => {
        f.characters[id].metres.restLeg!.thigh -= cut;
        f.characters[id].metres.restLeg!.shin -= cut;
      });
      const engine = await import('../src/engines/character/index.js');
      const story = await import('../src/engines/story/locomotion.js');
      const { identity, procedural } = engine.planShot(spec, i).plans.researcher.reach;
      return { identity: identity.maxDropFrac, procedural: procedural.maxDropFrac, errors: strideErrors(story.locomotionIssues(spec)) };
    };
    const own = await check(0);
    expect(Math.max(own.identity, own.procedural)).toBeLessThan(0.039);
    expect(own.errors).toEqual([]);
    const short = await check(0.05);
    expect(short.identity).toBeGreaterThan(0.041);
    expect(short.procedural).toBeLessThan(0.039);
    expect(short.errors).toEqual([expect.stringMatching(/needs a pelvis drop of 4\.\d % of the height/)]);
  });
});

describe('measurements that no longer hold are reported (characters check, tests/cycles.test.ts)', () => {
  const file = loadMeasurements();
  const id = Object.keys(file.characters)[0];
  const stale = (edit: (f: typeof file) => void, asset = identityAssetName): string[] => {
    const f = structuredClone(file);
    edit(f);
    return staleMeasurements(asset, f).filter((x) => x.startsWith(`${id}:`));
  };

  it('a record without the foot or the rest leg of the plan', () => {
    expect(stale((f) => delete f.characters[id].metres.foot)).toEqual([expect.stringMatching(/measured without foot$/)]);
    expect(stale((f) => delete f.characters[id].metres.restLeg)).toEqual([expect.stringMatching(/measured without restLeg$/)]);
    expect(stale((f) => (delete f.characters[id].metres.foot, delete f.characters[id].metres.restLeg))).toEqual([expect.stringMatching(/measured without foot and restLeg$/)]);
  });

  it('a record taken from another build (an edited costume.py gives another source hash)', () => {
    const found = stale(
      () => {},
      (d) => identityAssetName(d, 'feedfacecafe'),
    );
    expect(found).toEqual([expect.stringContaining(`measured on ${file.characters[id].asset}, the current build is ${file.characters[id].asset.slice(0, -12)}feedfacecafe`)]);
  });

  it('a record of another definition, and none at all', () => {
    expect(stale((f) => (f.characters[id].identityHash = '0000000000000000'))).toEqual([expect.stringMatching(/measured for identity 0000000000000000, now/)]);
    expect(stale((f) => delete f.characters[id])).toEqual([`${id}: not measured`]);
  });
});

describe('a generated body has its own measured foot', () => {
  const spec = parseProductionSpec(testbed('testbed-generated-body'));
  const drawn = spec.cast.filter((m) => m.body).map((m) => castCharacter(spec, m.id)!);

  it('the bodies the committed specs name are in the committed file, each with its own legs', () => {
    expect(drawn.length).toBeGreaterThan(1);
    const bodies = measuredCharacters().filter((d) => d.cinematic!.generated);
    expect(bodies.map((d) => d.id)).toEqual(expect.arrayContaining(drawn.map((d) => d.id)));
    for (const d of drawn) {
      const own = measuredLegFor(d);
      expect(own, d.id).not.toBeNull();
      const { generated: _body, ...cinematic } = d.cinematic!;
      expect(own, d.id).not.toEqual(measuredLegFor({ ...d, cinematic }));
    }
    for (const [i, shot] of spec.shots.entries())
      for (const c of shot.characters) if (spec.cast.find((m) => m.id === c.cast)!.body) expect(planShot(spec, i).plans[c.cast].drawers.identity.foot.source, `${shot.id} ${c.cast}`).toBe('measured');
  });

  it('a body no committed spec names is measured into a file beside it, which the plan reads; its namesake keeps the library foot', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-measured-'));
    try {
      const lib = castCharacter(spec, 'operator')!;
      const { generated, ...cinematic } = lib.cinematic!;
      const library: CharacterDef = { ...lib, cinematic };
      const body: CharacterDef = { ...lib, cinematic: { ...cinematic, generated: { ...generated!, requestHash: 'ffffffffffffffff', blend: path.join(dir, 'body.blend') } } };
      expect(measuredLegFor(body)).toBeNull(); // never measured: the procedural foot
      const record = { ...structuredClone(loadMeasurements().characters[lib.id]), asset: identityAssetName(body) };
      record.metres.foot!.ankleSole = 0.123;
      fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify({ $comment: '', schema: 1, pose: 'P0', characters: {}, generated: { [`${lib.id}-gen-ffffffffffffffff`]: record } }));
      expect(measuredLegFor(body)!.foot!.ankle).toBe(0.123);
      expect(measuredLegFor(library)!.foot!.ankle).toBe(loadMeasurements().characters[lib.id].metres.foot!.ankleSole);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the record of the build that is drawn is the one the plan stands on', () => {
  const spec = parseProductionSpec(testbed('testbed-generated-body'));
  const i = spec.shots.findIndex((s) => s.characters.some((c) => c.cast === 'operator'));
  let out: string;
  beforeEach(() => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-measured-build-'));
    vi.stubEnv('FAE_OUTPUT_DIR', out);
  });
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
    vi.unstubAllEnvs();
    fs.rmSync(out, { recursive: true, force: true });
  });
  /** the engine as it reads the committed file after its builder changed: every record is of the build before */
  const afterAnEditOfTheBuilder = async () => {
    await withMeasurements((f) => {
      for (const r of [...Object.values(f.characters), ...Object.values(f.generated)]) r.asset = r.asset.replace(/[0-9a-f]{12}$/, 'feedfacecafe');
    });
    const engine = await import('../src/engines/character/index.js');
    const { validateSpec } = await import('../src/engines/story/index.js');
    const { prepareCharacters } = await import('../src/pipeline/character-production.js');
    const said = (s: ProductionSpec) => validateSpec(s).flatMap((x) => (/only estimated/.test(x.message) ? [x.message] : []));
    return { ...engine, said, prepareCharacters };
  };

  it('a body measured again beside it is preferred to the committed record of an older build', async () => {
    const { castCharacter, planShot, identityAssetName, loadMeasurements, staleMeasurements, said } = await afterAnEditOfTheBuilder();
    const def = castCharacter(spec, 'operator')!;
    const g = def.cinematic!.generated!;
    const key = `${def.id}-gen-${g.requestHash}`;
    const committed = loadMeasurements().generated[key];
    const foot = () => planShot(spec, i).plans.operator.drawers.identity.foot;
    // the old build's foot is the best there is, and it is not called measured
    expect(foot()).toMatchObject({ source: 'estimated', ankle: committed.metres.foot!.ankleSole });
    expect(said(spec)).toContainEqual(expect.stringMatching(/^cast "operator": .* \(measured on another build of the character than the one that is drawn\): a run makes and measures the body/));

    const beside = path.join(generatedBodyRef(spec.cast.find((m) => m.id === 'operator')!.body!).dir, 'measurements.json');
    fs.mkdirSync(path.dirname(beside), { recursive: true });
    const fresh = structuredClone(committed);
    fresh.asset = identityAssetName(def);
    fresh.metres.foot!.ankleSole += 0.004;
    fs.writeFileSync(beside, JSON.stringify({ $comment: '', schema: 1, pose: 'P0', characters: {}, generated: { [key]: fresh } }));
    expect(foot()).toMatchObject({ source: 'measured', ankle: fresh.metres.foot!.ankleSole });
    expect(said(spec).filter((m) => m.startsWith('cast "operator"'))).toEqual([]);
    // what this machine measured does not answer for the committed file
    expect(staleMeasurements(identityAssetName, undefined, [def])).toEqual([expect.stringContaining(`measured on ${committed.asset}, the current build is ${fresh.asset}`)]);

    // a file that cannot be read is no measurement (the next run writes it again)
    fs.writeFileSync(beside, '{ "schema": 1, ');
    expect(foot()).toMatchObject({ source: 'estimated', ankle: committed.metres.foot!.ankleSole });
  });

  it('a library character of an older build: the plan says "estimated", the validator what to run, and no run draws its body', async () => {
    const { planShot, said, prepareCharacters } = await afterAnEditOfTheBuilder();
    const film = parseProductionSpec(tablet);
    const S = film.shots.find((s) => s.characters.some((c) => c.cast === 'operator'))!;
    expect(planShot(film, film.shots.indexOf(S)).plans.operator.drawers.identity.foot).toMatchObject({
      source: 'estimated',
      ankle: loadMeasurements().characters['operator-ops11'].metres.foot!.ankleSole,
    });
    expect(said(film)).toContainEqual(
      'cast "operator": the foot of "operator-ops11" is only estimated here (measured on another build of the character than the one that is drawn): run `npm run fae -- characters measure` (needs Blender); until then no run draws its cinematic body',
    );
    const prepare = (backend: 'cycles' | 'threejs') =>
      prepareCharacters(film, { only: [S.id], backends: { shots: { [S.id]: { backend } } }, env: { FAE_CINEMATIC_IDENTITIES: '0' }, log: new Logger('test', { quiet: true }) });
    // Cycles draws the body: refused before Blender starts, with what to do; the procedural figure has its own boot
    await expect(prepare('cycles')).rejects.toThrow(
      `cast "operator" cast[].character: the foot of "operator-ops11" was measured on another build of it than the one that is drawn (drawn from its cinematic body in ${S.id}). Remedy: npm run fae -- characters measure`,
    );
    expect((await prepare('threejs')).record.refusals).toEqual([]);
  });
});

describe('the plan of a shot is built once per different input', () => {
  it('sound, validator, key and renderers ask for the same plan object; another input is another plan', () => {
    const { spec, i } = walk('operator', 2.9, 1.1);
    const before = planCacheStats().built;
    const plan = planShot(spec, i).plans.operator;
    expect(planCacheStats().built).toBe(before + 1);
    shotFootsteps(spec, i, 3);
    planInputs(spec, i);
    shotLocomotion(spec, i);
    resolveCharacters(spec, spec.shots[i], 4);
    expect(planShot(structuredClone(spec), i).plans.operator).toBe(plan);
    expect(planCacheStats().built).toBe(before + 1);
    // what the plan reads: the walk, the cast, the set, the shot's length
    const edits: Array<(s: ProductionSpec) => void> = [
      (s) => (s.shots[i].characters[0].actions[0].speed = 1.11),
      (s) => (s.shots[i].characters[0].rotationY = 0.2),
      (s) => (s.cast.find((m) => m.id === 'operator')!.character = 'researcher-hb04'),
      (s) => (s.shots[i].duration += 0.5),
    ];
    for (const [k, edit] of edits.entries()) {
      const other = structuredClone(spec);
      edit(other);
      expect(planShot(other, i).plans.operator, `edit ${k}`).not.toBe(plan);
    }
    expect(planCacheStats().built).toBe(before + 1 + edits.length);
    // what it does not read (narration, camera, title) does not plan again
    const same = structuredClone(spec);
    same.title = 'another title';
    same.shots[i].description = 'another description';
    expect(planShot(same, i).plans.operator).toBe(plan);
  });

  it('a kept plan cannot be changed: not by a caller, nor by an edit of the spec it was planned from', () => {
    const { spec, i } = walk('researcher', 2.9, 1.1);
    const plan = planShot(spec, i).plans.researcher;
    const text = JSON.stringify(plan);
    expect(() => ((plan.stances[0] as { hs: number }).hs = 9)).toThrow(TypeError);
    expect(() => ((plan.stances[0].footprint.origin as number[])[0] = 9)).toThrow(TypeError);
    // the spec, the catalog and the measurements stay writable: the plan holds copies
    spec.shots[i].characters[0].at = [9, 0, 9];
    (spec.shots[i].characters[0].actions[0].path![0] as number[])[0] = 9;
    expect(JSON.stringify(plan)).toBe(text);
    expect(Object.isFrozen(loadMeasurements().characters['researcher-hb04'].metres.foot!.mtp)).toBe(false);
  });

  it('keeps a bounded number of plans', () => {
    for (let k = 0; k < PLANS_KEPT + 3; k++) {
      const { spec, i } = walk('security', 0.6, 1);
      spec.shots[i].characters[0].actions = [];
      spec.shots[i].characters[0].rotationY = k / 100;
      planShot(spec, i);
    }
    expect(planCacheStats().kept).toBe(PLANS_KEPT);
  });
});
