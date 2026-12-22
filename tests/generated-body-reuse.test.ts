/**
 * Which generated body a production uses, and what the drawn character says of it (src/pipeline/generated-bodies.ts,
 * src/pipeline/body-generation.ts, src/engines/character/cast.ts): docs/architecture/CROSS_STAGE_WEAKNESSES.md W12 and
 * W21–W24.
 *
 * Before: a production used any body whose body.blend and report.json existed, whatever it was made from; a changed
 * MakeHuman file or MPFB add-on reused the old body everywhere; a body generated again moved no key downstream of it; and
 * the keys depended on where the output directory was.
 *
 * Nothing here runs Blender: a stand-in executable answers its scripts (tests/helpers/generated-body.ts).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { characterSystem as cs, castCharacter, generatedBodyRef, identityHash } from '../src/engines/character/index.js';
import { identityAssetName } from '../src/engines/cycles/index.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { Logger, readLog } from '../src/core/logger.js';
import { paths } from '../src/core/paths.js';
import { generateBody } from '../src/pipeline/body-generation.js';
import { ensureGeneratedBodies, inspectGeneratedBody } from '../src/pipeline/generated-bodies.js';
import { visualShotKey } from '../src/pipeline/cache.js';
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
    expect([state(), blender.runs().length]).toEqual(['ready', 1]);
    await ensureGeneratedBodies(spec);
    expect(blender.runs()).toHaveLength(1); // unchanged: used as it is
    fs.writeFileSync(file('source.key'), '0123456789abcdef\n');
    expect(state(), 'used although the generator has other sources now').toBe('to-generate');
    expect(inspectGeneratedBody(MEMBER)).toMatchObject({ because: expect.stringMatching(/other generator sources \(key 0123456789abcdef, now/), refused: [] });
    expect(await because((log) => ensureGeneratedBodies(spec, log))).toMatch(/other generator sources/);
    expect([state(), blender.runs().length]).toEqual(['ready', 2]);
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
    expect([state(), blender.runs().length]).toEqual(['ready', 2]);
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
});
