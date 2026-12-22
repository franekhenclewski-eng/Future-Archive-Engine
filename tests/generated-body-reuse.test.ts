/**
 * Which generated body a production uses, and what the drawn character says of it (src/pipeline/generated-bodies.ts,
 * src/pipeline/body-generation.ts, src/engines/character/cast.ts): docs/architecture/CROSS_STAGE_WEAKNESSES.md W12 and
 * W21–W24, and the abort of what runs before a shot (W28).
 *
 * Before: a production used any body whose body.blend and report.json existed, whatever it was made from; a changed
 * MakeHuman file or MPFB add-on reused the old body everywhere; a body generated again moved no key downstream of it; the
 * keys depended on where the output directory was; and an abort waited for the Blender that generated.
 *
 * Nothing here runs Blender: a stand-in executable answers its scripts (tests/helpers/generated-body.ts).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { characterSystem as cs, castCharacter, characters, generatedBodyRef, identityHash } from '../src/engines/character/index.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { ensureIdentityAsset, identityAssetName } from '../src/engines/cycles/index.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { Logger, readLog } from '../src/core/logger.js';
import { paths } from '../src/core/paths.js';
import { generateBody } from '../src/pipeline/body-generation.js';
import { DIR_LOCK_FILE } from '../src/pipeline/dir-lock.js';
import { ensureGeneratedBodies, inspectGeneratedBody } from '../src/pipeline/generated-bodies.js';
import { prepareCharacters } from '../src/pipeline/character-production.js';
import { prepareIdentityModels } from '../src/pipeline/identity-models.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { alive } from './cycles-stand-in.js';
import { standInGenerator, type StandInGenerator } from './helpers/generated-body.js';

const OPERATOR = 'config/characters/testbed/testbed-operator-athletic.json';
const MEMBER = { id: 'operator', body: OPERATOR };
const testbed = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds/testbed-generated-body/project.json'), 'utf8')));
/** the testbed with the operator's generated body only, so one body is generated */
const spec: ProductionSpec = { ...testbed, cast: testbed.cast.map(({ body, ...m }) => (m.id === 'operator' ? { ...m, body } : m)) };

let tmp: string;
let blender: StandInGenerator;
let makehuman: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-body-inputs-'));
  blender = standInGenerator(path.join(tmp, 'bin'));
  makehuman = path.join(tmp, 'makehuman');
  fs.mkdirSync(makehuman);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out'));
  vi.stubEnv('FAE_MAKEHUMAN_DIR', makehuman);
  vi.stubEnv('FAE_BLENDER', blender.bin);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const state = () => inspectGeneratedBody(MEMBER).state;
/** other MakeHuman files than the pinned ones: the committed measurements are not of this body */
const otherAssets = () => fs.writeFileSync(path.join(makehuman, 'base.obj'), 'v 0 0 0\n');
const file = (name: string) => path.join(generatedBodyRef(OPERATOR).dir, name);
/** runs `run` with a logger and returns the reason of the generation it logged */
async function because(run: (log: Logger) => Promise<unknown>): Promise<unknown> {
  const f = path.join(tmp, `log-${fs.readdirSync(tmp).length}.jsonl`);
  const log = new Logger('test', { file: f, quiet: true });
  await run(log);
  await log.close();
  return readLog(f).find((r) => r.msg === 'generating body')?.data?.because;
}

describe('a production uses a body only by the generator’s own reuse rule (W12)', () => {
  it('a body made from other generator sources is generated again, and says why', async () => {
    expect(inspectGeneratedBody(MEMBER)).toMatchObject({ state: 'to-generate' });
    await ensureGeneratedBodies(spec);
    expect([state(), blender.generations()]).toEqual(['ready', 1]);
    await ensureGeneratedBodies(spec);
    expect(blender.generations()).toBe(1); // unchanged: used as it is
    fs.writeFileSync(file('source.key'), '0123456789abcdef\n');
    expect(state(), 'used although the generator has other sources now').toBe('to-generate');
    expect(inspectGeneratedBody(MEMBER)).toMatchObject({ because: expect.stringMatching(/other generator sources \(key 0123456789abcdef, now/), refused: [] });
    expect(await because((log) => ensureGeneratedBodies(spec, log))).toMatch(/other generator sources/);
    expect([state(), blender.generations()]).toEqual(['ready', 2]);
  });

  it('so is one whose generation did not finish, and the report of the earlier body is not read for it', async () => {
    await ensureGeneratedBodies(spec);
    // what a failed generation over an earlier body leaves: its body.blend and report.json, without result and keys
    for (const f of ['result.json', 'source.key', 'assets.key']) fs.rmSync(file(f), { force: true });
    fs.writeFileSync(file('report.json'), JSON.stringify({ c1: { pass: false, checks: [] } }));
    const found = inspectGeneratedBody(MEMBER);
    expect(found).toMatchObject({ state: 'to-generate', because: 'no earlier result', refused: [] });
    expect(found.report).toBeUndefined();
    await ensureGeneratedBodies(spec);
    expect([state(), blender.generations()]).toEqual(['ready', 2]);
  });

  it('and one another Blender made; without a Blender to make it again the run stops, it does not use the old body', async () => {
    await ensureGeneratedBodies(spec);
    // no explicit choice: the role's pin decides, and no Blender is started to ask
    vi.stubEnv('FAE_BLENDER', '');
    expect(inspectGeneratedBody(MEMBER)).toMatchObject({ state: 'to-generate', because: expect.stringMatching(/made with Blender 9\.9\.9, not 5\.0\.1/) });
    vi.stubEnv('FAE_BLENDER', path.join(tmp, 'no-such-blender'));
    await expect(ensureGeneratedBodies(spec)).rejects.toThrow(/no Blender .*no-such-blender/s);
  });
});

describe('two runs that need the same body: two films that share a character, or a film and `character generate` (W12)', () => {
  /** a log and what is in it so far */
  const logged = () => {
    const f = path.join(tmp, `log-${fs.readdirSync(tmp).length}.jsonl`);
    const log = new Logger('test', { file: f, quiet: true });
    return { log, has: (text: RegExp) => fs.existsSync(f) && readLog(f).some((r) => text.test(r.msg)) };
  };
  const until = async (done: () => boolean) => {
    for (const t0 = Date.now(); !done() && Date.now() - t0 < 10_000;) await new Promise((r) => setTimeout(r, 5));
  };
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: Error) => `failed: ${e.message}`,
    );

  for (const [name, prepare] of [
    ['a body made from other sources', () => ensureGeneratedBodies(spec).then(() => fs.writeFileSync(file('source.key'), '0123456789abcdef\n'))],
    ['a body never generated', async () => {}],
  ] as const)
    it(`${name}: one generates it, the other waits and uses it`, async () => {
      await prepare();
      const before = blender.generations();
      blender.pause(true);
      const first = outcome(ensureGeneratedBodies(spec));
      // its Blender has written the result, and is still running
      await until(() => blender.generations() > before && fs.existsSync(file('result.json')));
      const { log, has } = logged();
      const second = outcome(ensureGeneratedBodies(spec, log));
      await until(() => has(/^waiting for another run/) || !fs.existsSync(file('result.json')));
      blender.pause(false);
      expect(await Promise.all([first, second])).toEqual(['ok', 'ok']);
      expect([state(), blender.generations() - before]).toEqual(['ready', 1]);
      const left = fs.readdirSync(generatedBodyRef(OPERATOR).dir);
      expect(left).toEqual(expect.arrayContaining(['assets.key', 'body.blend', 'report.json', 'request.json', 'result.json', 'source.key']));
      expect(left.filter((f) => /^\.|tmp|partial/.test(f))).toEqual([]); // no lock, nothing half written
      await log.close();
    }, 30_000);

  it('the other run may be in another process; cancelling the run that waits ends the wait at once', async () => {
    const dir = generatedBodyRef(OPERATOR).dir;
    fs.mkdirSync(dir, { recursive: true });
    const lock = path.join(dir, DIR_LOCK_FILE);
    const other = JSON.stringify({ pid: process.ppid, host: os.hostname(), token: '01234567-89ab-cdef-0123-456789abcdef', since: 'test' });
    fs.writeFileSync(lock, other);
    const stop = new AbortController();
    const reason = new Error('cancelled by the test');
    const { log, has } = logged();
    const waiting = ensureGeneratedBodies(spec, log, stop.signal).then(
      () => 'finished',
      (e: unknown) => e,
    );
    await until(() => has(/^waiting for another run/) || blender.generations() > 0);
    expect(blender.runs(), 'generated in a directory another process holds').toEqual([]);
    const at = Date.now();
    stop.abort(reason);
    expect(await waiting).toBe(reason);
    expect(Date.now() - at).toBeLessThan(5_000);
    expect([blender.runs(), fs.readFileSync(lock, 'utf8')]).toEqual([[], other]);
    fs.rmSync(lock);
    await ensureGeneratedBodies(spec);
    expect([state(), blender.generations()]).toEqual(['ready', 1]);
    await log.close();
  }, 30_000);

  it('a result cut short (a Blender killed while it wrote it, or one writing it now) is no earlier result, not an error', async () => {
    await ensureGeneratedBodies(spec);
    // the keys are removed before Blender starts and written after it has ended
    for (const f of ['source.key', 'assets.key']) fs.rmSync(file(f));
    fs.writeFileSync(file('result.json'), '{"requestHash": "');
    expect(inspectGeneratedBody(MEMBER)).toMatchObject({ state: 'to-generate', because: 'no earlier result' });
    await ensureGeneratedBodies(spec);
    expect([state(), blender.generations()]).toEqual(['ready', 2]);
  });

  it('a run that reads the report while another writes it again reads it whole', async () => {
    await ensureGeneratedBodies(spec);
    // a hard link is what a reader that opened the file before has
    const opened = path.join(tmp, 'opened-report.json');
    fs.linkSync(file('report.json'), opened);
    const report = fs.readFileSync(opened, 'utf8');
    expect((await generateBody(JSON.parse(fs.readFileSync(path.join(paths.root, OPERATOR), 'utf8')), { views: false })).cached).toBe(true);
    expect(fs.readFileSync(file('report.json'), 'utf8')).not.toBe(report);
    expect(fs.readFileSync(opened, 'utf8')).toBe(report);
  });
});

describe('two runs that need the same identity model', () => {
  const root = () => path.join(tmp, 'out', '_assets', 'identities');

  it('both get it: neither draws the character procedurally because the other was building it', async () => {
    const library: ProductionSpec = { ...testbed, cast: testbed.cast.filter((m) => m.id === 'operator').map(({ body: _body, ...m }) => m) };
    const env = { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' };
    const prepare = () => prepareIdentityModels(library, new Logger('test', { quiet: true }), env);
    blender.pause(true);
    const runs = [prepare(), prepare()];
    for (const t0 = Date.now(); blender.runs().length < 2 && Date.now() - t0 < 10_000;) await new Promise((r) => setTimeout(r, 5));
    blender.pause(false);
    const name = identityAssetName(characters['operator-ops11']!);
    expect(await Promise.all(runs)).toEqual([0, 1].map(() => ({ models: { operator: name }, skipped: {} })));
    expect(fs.readdirSync(root())).toEqual([name]);
  }, 30_000);

  it('the one finished first stays: a shot may be reading it', async () => {
    const def = characters['operator-ops11']!;
    blender.pause(true);
    const slow = ensureIdentityAsset(def, blender.bin);
    for (const t0 = Date.now(); !blender.runs().length && Date.now() - t0 < 10_000;) await new Promise((r) => setTimeout(r, 5));
    // another process finishes the same asset meanwhile
    const dir = path.join(root(), identityAssetName(def));
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['model.glb', 'measurements.json']) fs.writeFileSync(path.join(dir, f), 'the other run');
    blender.pause(false);
    expect((await slow).dir).toBe(dir);
    expect(fs.readFileSync(path.join(dir, 'model.glb'), 'utf8')).toBe('the other run');
    expect(fs.readdirSync(root())).toEqual([path.basename(dir)]);
  }, 30_000);
});

describe('the files a body is built from are part of its key (W21, W22)', () => {
  const input = () => JSON.parse(fs.readFileSync(path.join(paths.root, OPERATOR), 'utf8'));

  it('a MakeHuman file changed at the same path: generated again; a file the request does not name: reused', async () => {
    const out = path.join(tmp, 'body');
    const generate = (log?: Logger) => generateBody(input(), { outDir: out, views: false, log });
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(makehuman, rel)), { recursive: true });
      fs.writeFileSync(path.join(makehuman, rel), text);
    };
    write('base.obj', 'v 0 0 0\n');
    expect((await generate()).cached).toBe(false);
    expect((await generate()).cached).toBe(true);
    write('base.obj', 'v 0 0 1\n');
    expect(await because((log) => generate(log)), 'reused although base.obj changed').toMatch(/other asset files/);
    const weighted = Object.keys(cs.bodyRequest(cs.parseCharacterSpec(input()), { skeletalForm: cs.resolve(cs.parseCharacterSpec(input())).body.skeletalForm }).targetWeights)[0]!;
    for (const [rel, cached] of [
      [`targets/${weighted}.target`, false],
      ['targets/of-no-request.target', true],
      ['proxies/eyes/high-poly/high-poly.obj', false],
      ['proxies/clothes/shirt/shirt.obj', true],
    ] as const) {
      write(rel, `other bytes of ${rel}`);
      expect((await generate()).cached, rel).toBe(cached);
    }
  });

  it('another version of the MPFB add-on: the comparison provider generates again', async () => {
    const manifest = path.join(tmp, 'extensions', 'user_default', 'mpfb', 'blender_manifest.toml');
    const install = (version: string) => {
      fs.mkdirSync(path.dirname(manifest), { recursive: true });
      fs.writeFileSync(manifest, `schema_version = "1.0.0"\nid = "mpfb"\nversion = "${version}"\nblender_version_min = "4.2.0"\n`);
    };
    const env = { ...process.env, BLENDER_USER_EXTENSIONS: path.join(tmp, 'extensions') };
    const generate = () => generateBody(input(), { outDir: path.join(tmp, 'mpfb'), views: false, provider: 'mpfb', env });
    install('2.0.18');
    expect((await generate()).cached).toBe(false);
    expect((await generate()).cached).toBe(true);
    install('2.0.19');
    expect((await generate()).cached, 'reused although another add-on version is installed').toBe(false);
  });
});

describe('what the drawn character says of its body', () => {
  const draw = () => castCharacter(spec, 'operator')!;
  const shotKey = () => visualShotKey(spec, 'S02', 'fixed-runtime', 'draft');

  it('a body made from other assets moves the identity, the identity model and the shot (W23)', () => {
    fs.writeFileSync(path.join(makehuman, 'base.obj'), 'v 0 0 0\n');
    const before = [identityHash(draw()), identityAssetName(draw()), shotKey()];
    expect([identityHash(draw()), identityAssetName(draw()), shotKey()]).toEqual(before);
    fs.writeFileSync(path.join(makehuman, 'base.obj'), 'v 0 0 1\n');
    const after = [identityHash(draw()), identityAssetName(draw()), shotKey()];
    for (const i of [0, 1, 2]) expect(after[i]).not.toBe(before[i]);
    // the request, and so the body's directory, is the same
    expect(draw().cinematic!.generated!.requestHash).toBe(generatedBodyRef(OPERATOR).requestHash);
  });

  it('nothing in it, and no key made from it, depends on where the output directory is (W24)', () => {
    const at = (dir: string | undefined) => {
      vi.stubEnv('FAE_OUTPUT_DIR', dir);
      return { drawn: draw(), identity: identityHash(draw()), shot: shotKey() };
    };
    const inside = at(undefined);
    expect(inside.drawn.cinematic!.generated!.blend).toBe(`output/_characters/testbed-operator-athletic/${generatedBodyRef(OPERATOR).requestHash}/body.blend`);
    expect(at(path.join(tmp, 'a'))).toEqual(inside);
    expect(at(path.join(tmp, 'b', 'c'))).toEqual(inside);
    // the pipeline still reads and writes the body where the output directory is
    expect(generatedBodyRef(OPERATOR).blend.startsWith(path.join(tmp, 'b', 'c') + path.sep)).toBe(true);
  });
});

describe('an abort stops what runs before the shots (W28)', () => {
  /** Prepares the characters as the render stage does, and aborts once the stand-in has written the files of `script`. */
  async function abortOnceWritten(script: string, written: () => boolean, env: Record<string, string> = {}) {
    blender.pause(true);
    const stop = new AbortController();
    const reason = new Error('cancelled by the test');
    let ended = false;
    const outcome = prepareCharacters(spec, { signal: stop.signal, log: new Logger('test', { quiet: true }), env: { ...process.env, ...env } })
      .then(
        () => 'finished',
        (e: unknown) => e,
      )
      .finally(() => (ended = true));
    while (!ended && !(blender.runs().at(-1)?.script === script && written())) await new Promise((r) => setTimeout(r, 25));
    const at = Date.now();
    stop.abort(reason);
    // a run the signal does not reach waits for its Blender: let that one end after 10 s
    const release = setTimeout(() => blender.pause(false), 10_000);
    const got = await outcome;
    clearTimeout(release);
    blender.pause(false);
    return { got, reason, ms: Date.now() - at, pid: blender.runs().at(-1)!.pid };
  }

  it('a body generation: Blender is gone, the abort reason is thrown, and what it had written is not used', async () => {
    const r = await abortOnceWritten('body_gen.py', () => fs.existsSync(file('body.blend')));
    expect(r.got).toBe(r.reason);
    expect(r.ms).toBeLessThan(10_000);
    expect(alive(r.pid)).toBe(false);
    expect(fs.existsSync(file('source.key'))).toBe(false);
    expect(state()).toBe('to-generate');
    await ensureGeneratedBodies(spec);
    expect([state(), blender.generations()]).toEqual(['ready', 2]);
  }, 30_000);

  it('an identity model build: no half-built asset is left, and the run ends instead of drawing the character procedurally', async () => {
    await ensureGeneratedBodies(spec);
    const root = path.join(tmp, 'out', '_assets', 'identities');
    fs.rmSync(root, { recursive: true, force: true });
    const partial = () => fs.existsSync(root) && fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, 'measurements.json')));
    const r = await abortOnceWritten('identity_asset.py', partial, { FAE_CINEMATIC_IDENTITIES: '1' });
    expect(r.got).toBe(r.reason);
    expect(r.ms).toBeLessThan(10_000);
    expect(alive(r.pid)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  }, 30_000);

  it('the measurement of a generated body: the run ends, and the body stays unmeasured', async () => {
    otherAssets();
    await ensureGeneratedBodies(spec);
    const root = path.join(tmp, 'out', '_assets', 'identities');
    fs.rmSync(root, { recursive: true });
    fs.rmSync(file('measurements.json'));
    const partial = () => fs.existsSync(root) && fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, 'measurements.json')));
    const r = await abortOnceWritten('identity_asset.py', partial);
    expect(r.got).toBe(r.reason);
    expect(r.ms).toBeLessThan(10_000);
    expect(alive(r.pid)).toBe(false);
    expect([fs.readdirSync(root), fs.existsSync(file('measurements.json'))]).toEqual([[], false]);
  }, 30_000);
});

/**
 * builder.py without Blender: its modules and bpy are stand-ins, so only what the Python itself does runs. Skipped
 * without a python3.
 */
const PYTHON = spawnSync('python3', ['-I', '-c', ''], { encoding: 'utf8' }).status === 0 ? 'python3' : undefined;
const BUILDER = `
import os, sys
from unittest.mock import MagicMock
for m in ('bpy', 'costume', 'mh', 'pose'):
    sys.modules[m] = MagicMock()
sys.modules['mh'].REPO = '/checkout'
sys.path.insert(0, sys.argv[1])
import builder
`;
const python = (code: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
  const r = spawnSync(PYTHON!, ['-I', '-c', BUILDER + code, path.join(paths.root, 'src/engines/cycles/blender'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  if (r.status !== 0 && r.signal === null) throw new Error(`python failed: ${r.stderr}`);
  return r;
};

describe.skipIf(!PYTHON)('the scene builder (builder.py)', () => {
  it('finds the body a record names under output/ in the run’s output directory (W24)', () => {
    const missing = `
try:
    builder.generated_body({'spec': 's', 'requestHash': 'r', 'blend': sys.argv[2]}, 'x')
except FileNotFoundError as e:
    print(e)
`;
    const looked = (blend: string, env: NodeJS.ProcessEnv = {}) => /not built: (\S+) is missing/.exec(python(missing, [blend], env).stdout)?.[1];
    const recorded = castCharacter(spec, 'operator')!.cinematic!.generated!.blend;
    expect(looked(recorded, { FAE_OUTPUT_DIR: '/elsewhere/out' })).toBe(`/elsewhere/out/${recorded.slice('output/'.length)}`);
    // without the variable (Blender started by hand), and for a file outside output/: relative to the checkout
    expect(looked(recorded)).toBe(`/checkout/${recorded}`);
    expect(looked('assets/body.blend', { FAE_OUTPUT_DIR: '/elsewhere/out' })).toBe('/checkout/assets/body.blend');
    expect(looked('/abs/body.blend', { FAE_OUTPUT_DIR: '/elsewhere/out' })).toBe('/abs/body.blend');
  });

  it('a build stopped while it writes to the cache leaves a file the next write removes; one being written now stays (W28)', () => {
    const cache = path.join(tmp, 'build-cache');
    // Blender writes <name>@ and renames it; this one is stopped (SIGTERM, as an abort stops it) in between
    const save = (after: string) => `
import signal
def write(path, *a, **k):
    open(path + '@', 'w').write('half')
    ${after}
    os.replace(path + '@', path)
builder.bpy.data.libraries.write = write
builder.bpy.context.view_layer.objects.active = None
rig, suit = MagicMock(), MagicMock()
rig.name, suit.name, rig.select_get.return_value, suit.select_get.return_value = 'rig', 'suit', False, False
builder._save(os.path.join(sys.argv[2], sys.argv[3] + '.blend'), rig, suit, [], [])
`;
    expect(python(save('os.kill(os.getpid(), signal.SIGTERM)'), [cache, 'stopped']).signal).toBe('SIGTERM');
    expect(fs.readdirSync(cache).length, 'the stopped write left its file').toBeGreaterThan(0);
    const mine = `tmp-${process.pid}-live.blend`;
    fs.writeFileSync(path.join(cache, mine), 'another build is writing this');
    fs.writeFileSync(path.join(cache, 'an-earlier-build.blend'), 'kept');
    python(save('pass'), [cache, 'whole']);
    expect(fs.readdirSync(cache).sort()).toEqual(['an-earlier-build.blend', mine, 'whole.blend', 'whole.blend.json'].sort());
  });
});

/** The stand-in answers with the library character's measurements, so a leg read from the file beside a body is the library's (but for the sole and the knee, which are read from the stand-in's model). */
describe('the measured foot of a generated body on the join with the locomotion plan', () => {
  const leg = (s: ProductionSpec, cast: string) => measuredLegFor(castCharacter(s, cast)!);
  const libraryLeg = (s: ProductionSpec, cast: string) => {
    const { otherBuild: _, ...own } = measuredLegFor(characters[s.cast.find((m) => m.id === cast)!.character])!;
    return { ...own, foot: { ...own.foot, sole: expect.anything() }, knee: expect.any(Array), kneeOut: expect.anything() };
  };
  const measured = () => blender.runs().filter((r) => r.script === 'identity_asset.py').length;

  it('a body no committed spec names is found beside its body.blend in any output directory', async () => {
    const own = path.join(tmp, 'own-body.json');
    const body = JSON.parse(fs.readFileSync(path.join(paths.root, OPERATOR), 'utf8'));
    fs.writeFileSync(own, JSON.stringify({ ...body, identity: { ...body.identity, id: 'own-body' } }));
    const s: ProductionSpec = { ...spec, cast: spec.cast.map((m) => (m.id === 'operator' ? { ...m, body: own } : m)) };
    await ensureGeneratedBodies(s);
    expect(measured()).toBe(1);
    expect(leg(s, 'operator'), 'measured, but planned on the procedural foot').toEqual(libraryLeg(s, 'operator'));
  });

  it('a body made from other inputs than the committed record was taken from is planned on its own measurement', async () => {
    otherAssets();
    expect(leg(spec, 'operator')).not.toEqual(libraryLeg(spec, 'operator')); // the committed record of this body
    await ensureGeneratedBodies(spec);
    expect(measured()).toBe(1);
    expect(leg(spec, 'operator'), 'planned on the foot of another build').toEqual(libraryLeg(spec, 'operator'));
  });

  it('two characters with one body are both measured, once', async () => {
    otherAssets(); // the committed file has a record of this body for the operator
    const s: ProductionSpec = { ...spec, cast: spec.cast.map((m) => (m.id === 'researcher' ? { ...m, body: OPERATOR } : m)) };
    await ensureGeneratedBodies(s);
    await ensureGeneratedBodies(s);
    expect([blender.generations(), measured()]).toEqual([1, 2]);
    for (const c of ['researcher', 'operator']) expect(leg(s, c), c).toEqual(libraryLeg(s, c));
  });
});
