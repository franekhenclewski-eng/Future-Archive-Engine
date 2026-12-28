/**
 * W12 (Part VI X9): a generated body is reused only if it was made from the generator sources there are now
 * (src/pipeline/body-generation.ts). Before X9 a result was reused when its request hash, provider version and Blender
 * version matched: an edit of body_gen.py, of mh.py or of a module they import, without a version bump, kept the old
 * body. The source key follows the rule of the Cycles render key (static imports, followed, and the data beside them).
 * Nothing here runs Blender: the generateBody tests use a stand-in executable named by FAE_BLENDER.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PY_DIR, cyclesSourceFiles } from '../src/engines/cycles/index.js';
import { characterSystem as cs, generatedBodyRef, lookApprovalKey, readAppearanceFile } from '../src/engines/character/index.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { paths } from '../src/core/paths.js';
import { Logger, readLog } from '../src/core/logger.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import {
  GENERATOR_SOURCE_KEY_FILE,
  bodyReuseRefusal,
  generateBody,
  generatorSourceFiles,
  generatorSourceKey,
  readStoredBody,
  type BodyReuseWant,
  type StoredBody,
} from '../src/pipeline/body-generation.js';

// the shot keys below are read with a fixed locomotion plan: the plan has its own tests, and its hash changes with every
// change of the planner or of a measured body
const locomotion = vi.hoisted(() => ({ fixed: false }));
/** Whether castCharacter leaves the keys of a body's inputs (`+<source key>.<assets key>`) out of the generator it records. */
const drawn = vi.hoisted(() => ({ withoutInputKeys: false }));
vi.mock('../src/engines/character/index.js', async (original) => {
  const real = await original<typeof import('../src/engines/character/index.js')>();
  const castCharacter: typeof real.castCharacter = (...a) => {
    const def = real.castCharacter(...a);
    const g = def?.cinematic?.generated;
    if (!g || !drawn.withoutInputKeys) return def;
    return { ...def, cinematic: { ...def.cinematic!, generated: { ...g, generator: g.generator.replace(/\+.*$/, '') } } };
  };
  return { ...real, castCharacter, planShot: ((...a) => (locomotion.fixed ? { version: '2.0.0', plans: {}, unresolved: [] } : real.planShot(...a))) as typeof real.planShot };
});

const GEN_DIR = path.join(paths.root, 'src/engines/character/generation/blender');
const BODY_GEN = path.join(paths.root, cs.BODY_PROVIDERS['mh-skeletal']!.script);
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const append = (file: string, text: string) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + text);

/** A copy of the generator folder and of the Cycles adapter folder (sources and data, no bytecode). */
function sourcesCopy(): { root: string; gen: string; cycles: string; script: string } {
  const root = tmp('fae-gen-sources-');
  const gen = path.join(root, 'generation');
  const cycles = path.join(root, 'cycles');
  for (const [from, to] of [
    [GEN_DIR, gen],
    [PY_DIR, cycles],
  ] as const) {
    fs.mkdirSync(to);
    for (const f of fs.readdirSync(from)) if (/\.(py|json)$/.test(f)) fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
  return { root, gen, cycles, script: path.join(gen, 'body_gen.py') };
}

const names = (script: string, dirs?: string[]) => generatorSourceFiles(script, dirs).map((f) => `${f.dir}/${f.name}`);

describe('generator source key: what a provider script runs', () => {
  it('covers the script, the Cycles modules it imports (followed) and the data beside them, nothing else', () => {
    const body = names(BODY_GEN);
    for (const f of ['0/body_gen.py', '1/mh.py', '1/identity_asset.py', '1/pose.py', '1/builder.py', '1/identities.json']) expect(body, f).toContain(f);
    // render-only, parity-only and other generation scripts are not run by body_gen.py
    for (const f of ['1/render_contract.py', '1/parity.py', '1/pose_source.py', '0/appearance_gen.py', '0/mpfb_gen.py']) expect(body, f).not.toContain(f);
    // the comparison provider runs body_gen.py through its own script
    const mpfb = names(path.join(paths.root, cs.BODY_PROVIDERS.mpfb!.script));
    for (const f of ['0/mpfb_gen.py', '0/body_gen.py', '1/mh.py']) expect(mpfb, f).toContain(f);
  });

  it('is the rule of the Cycles render key (cyclesSourceFiles) on the Cycles entry script', () => {
    const rc = generatorSourceFiles(path.join(PY_DIR, 'render_contract.py'), []).map((f) => f.name);
    expect(rc).toEqual(cyclesSourceFiles());
  });

  it('is the same for a copy of the sources elsewhere, and changes with one comment line in any file it covers', () => {
    const c = sourcesCopy();
    const dirs = [c.cycles];
    const base = generatorSourceKey(c.script, dirs);
    expect(base).toBe(generatorSourceKey(BODY_GEN)); // independent of where the checkout is
    for (const f of [path.join(c.gen, 'body_gen.py'), ...['mh.py', 'identity_asset.py', 'costume.py', 'identities.json'].map((n) => path.join(c.cycles, n))]) {
      const orig = fs.readFileSync(f);
      append(f, f.endsWith('.json') ? ' ' : '\n# a comment line\n');
      expect(generatorSourceKey(c.script, dirs), f).not.toBe(base);
      fs.writeFileSync(f, orig);
      expect(generatorSourceKey(c.script, dirs), f).toBe(base);
    }
    // files the script does not run
    for (const f of [path.join(c.cycles, 'render_contract.py'), path.join(c.cycles, 'parity.py'), path.join(c.gen, 'appearance_gen.py'), path.join(c.gen, 'mpfb_gen.py')]) {
      append(f, '\n# a comment line\n');
      expect(generatorSourceKey(c.script, dirs), f).toBe(base);
    }
    fs.rmSync(c.root, { recursive: true, force: true });
  });

  it('follows a module newly imported by a module it covers', () => {
    const c = sourcesCopy();
    const dirs = [c.cycles];
    fs.writeFileSync(path.join(c.cycles, 'newmod.py'), 'X = 1\n');
    const before = generatorSourceKey(c.script, dirs);
    append(path.join(c.cycles, 'newmod.py'), 'Y = 2\n');
    expect(generatorSourceKey(c.script, dirs)).toBe(before); // not imported: not run
    append(path.join(c.cycles, 'mh.py'), '\nimport newmod  # noqa\n');
    const imported = generatorSourceKey(c.script, dirs);
    append(path.join(c.cycles, 'newmod.py'), 'Z = 3\n');
    expect(generatorSourceKey(c.script, dirs)).not.toBe(imported);
    fs.rmSync(c.root, { recursive: true, force: true });
  });
});

/**
 * The import walk is a regex over the source text (the rule of the Cycles render key). Forms it cannot see (a one-line
 * `try: import x`, a backslash continuation, a package directory) would leave a module out of the key without a sign.
 * Python's own parser lists every import statement at any depth; every module of the two folders it finds must be in
 * the key. Skipped without a python3.
 */
const PY_WALK = `
import ast, json, os, sys
req = json.load(sys.stdin)
dirs = [os.path.dirname(os.path.abspath(req['script']))] + req['dirs']
def local(name):
    top = name.split('.')[0]
    found = []
    for i, d in enumerate(dirs):
        if os.path.isfile(os.path.join(d, top + '.py')):
            found.append((i, top + '.py'))
        elif os.path.isfile(os.path.join(d, top, '__init__.py')):
            found.append((i, top + '/'))
    return found
seen = {(0, os.path.basename(req['script']))}
queue = [os.path.abspath(req['script'])]
while queue:
    with open(queue.pop(), 'rb') as f:
        tree = ast.parse(f.read())
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            names = [node.module]
        else:
            names = []
        for n in names:
            for i, f in local(n):
                if (i, f) not in seen:
                    seen.add((i, f))
                    if f.endswith('.py'):
                        queue.append(os.path.join(dirs[i], f))
print(json.dumps(sorted('%d/%s' % (i, f) for i, f in seen)))
`;
const PYTHON = spawnSync('python3', ['-I', '-c', 'import ast, json'], { encoding: 'utf8' }).status === 0 ? 'python3' : undefined;
/** The modules Python's parser sees `script` run (from its folder and `dirs`) that the source key leaves out. */
function unkeyedImports(script: string, dirs: string[]): string[] {
  const r = spawnSync(PYTHON!, ['-I', '-c', PY_WALK], { input: JSON.stringify({ script, dirs }), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python import walk failed: ${r.stderr}`);
  const parsed = JSON.parse(r.stdout) as string[];
  expect(parsed.length, 'the python walk found the script').toBeGreaterThan(0);
  const keyed = names(script, dirs);
  return parsed.filter((f) => !keyed.includes(f));
}

describe.skipIf(!PYTHON)("generator source key: every module Python's parser sees imported is keyed", () => {
  it.each(Object.keys(cs.BODY_PROVIDERS))('provider %s', (id) => {
    expect(unkeyedImports(path.join(paths.root, cs.BODY_PROVIDERS[id]!.script), [PY_DIR])).toEqual([]);
  });

  it('negative control: an import the text walk cannot see (a package directory) is reported', () => {
    const c = sourcesCopy();
    fs.mkdirSync(path.join(c.cycles, 'newpkg'));
    fs.writeFileSync(path.join(c.cycles, 'newpkg', '__init__.py'), 'X = 1\n');
    expect(unkeyedImports(c.script, [c.cycles])).toEqual([]);
    append(path.join(c.cycles, 'mh.py'), '\nimport newpkg  # noqa\n');
    expect(unkeyedImports(c.script, [c.cycles])).toEqual(['1/newpkg/']);
    fs.rmSync(c.root, { recursive: true, force: true });
  });
});

describe('reuse decision (bodyReuseRefusal)', () => {
  const result = { requestHash: 'r1', generatorVersion: '1.5.0', blender: '5.0.1', files: { views: { front: 'front.png' } } };
  const want = (o: Partial<BodyReuseWant> = {}): BodyReuseWant => ({ requestHash: 'r1', generatorVersion: '1.5.0', blender: '5.0.1', views: false, sourceKey: 'k1', ...o });
  const stored = (o: Partial<StoredBody> = {}): StoredBody => ({ result, sourceKey: 'k1', ...o });

  it('W12: same request, provider version, Blender and views, other generator sources: generated again', () => {
    // two keys of the same generator, before and after one comment line (the key test above shows they differ)
    const refusal = bodyReuseRefusal(stored({ sourceKey: '7165f85cea642535' }), want({ sourceKey: '3f0a9c1d2e4b5a69' }));
    expect(refusal, 'reused: the decision does not compare the generator sources').toBeDefined();
    expect(refusal).toMatch(/other generator sources/);
  });

  it('the same request, versions, views and sources: reused', () => {
    expect(bodyReuseRefusal(stored(), want())).toBeUndefined();
    expect(bodyReuseRefusal(stored(), want({ views: true }))).toBeUndefined();
  });

  it('a result without a source key (made before the key, or not finished): generated again', () => {
    const refusal = bodyReuseRefusal({ result }, want());
    expect(refusal, 'reused without a key').toBeDefined();
    expect(refusal).toMatch(/no source\.key/);
  });

  it('keeps the earlier rules: no result, another request, generator version, Blender, or missing views', () => {
    expect(bodyReuseRefusal(undefined, want())).toMatch(/no earlier result/);
    expect(bodyReuseRefusal(stored(), want({ requestHash: 'r2' }))).toMatch(/request/);
    expect(bodyReuseRefusal(stored(), want({ generatorVersion: '1.6.0' }))).toMatch(/generator 1\.5\.0/);
    expect(bodyReuseRefusal(stored(), want({ blender: '4.5.17' }))).toMatch(/Blender/);
    expect(bodyReuseRefusal(stored({ result: { ...result, files: { views: {} } } }), want({ views: true }))).toMatch(/views/);
  });

  it('readStoredBody reads result.json and the key beside it (source.key)', () => {
    expect(GENERATOR_SOURCE_KEY_FILE).toBe('source.key');
    const dir = tmp('fae-stored-body-');
    expect(readStoredBody(dir)).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
    expect(readStoredBody(dir)).toEqual({ result });
    fs.writeFileSync(path.join(dir, GENERATOR_SOURCE_KEY_FILE), 'k1\n');
    expect(readStoredBody(dir)).toEqual({ result, sourceKey: 'k1' });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/**
 * A stand-in for Blender: `--version` prints a version; a run counts itself in <dir>/runs.log and writes a result.json
 * whose measurements are the request's targets. With <dir>/fail-once present it writes the result and exits 1.
 */
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('Blender 9.9.9'); process.exit(0); }
const [reqFile, dir] = a.slice(a.indexOf('--') + 1);
const r = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
const p = r.proportions, side = (s) => ({ ...p.sides[s] });
fs.appendFileSync(path.join(dir, 'runs.log'), 'run\\n');
const measurements = { stature: r.height, eyeHeight: p.heights.eye, shoulderHeight: p.heights.shoulder, hipHeight: p.heights.hip,
  kneeHeight: p.heights.knee, ankleHeight: p.heights.ankle, footLength: p.sides.L.foot, sides: { L: side('L'), R: side('R') },
  feet: { L: { footLength: p.sides.L.foot }, R: { footLength: p.sides.R.foot } } };
fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ id: r.id, requestHash: r.requestHash, generatorVersion: r.providerVersion,
  blender: '9.9.9', geometryHash: 'stand-in', measurements, integrity: {}, files: { views: {} } }));
const fail = path.join(dir, 'fail-once');
if (fs.existsSync(fail)) { fs.rmSync(fail); console.log('FAE_GEN_ERROR stand-in failure'); process.exit(1); }
`;

describe('generateBody: the key is written with a complete result and checked before reuse (stand-in Blender)', () => {
  let root: string;
  let out: string;
  let env: NodeJS.ProcessEnv;
  const spec = () => JSON.parse(fs.readFileSync(path.join(paths.root, 'config/characters/testbed/testbed-operator-athletic.json'), 'utf8'));
  const runs = () => (fs.existsSync(path.join(out, 'runs.log')) ? fs.readFileSync(path.join(out, 'runs.log'), 'utf8').trim().split('\n').length : 0);
  const keyFile = () => path.join(out, 'source.key');
  const generate = () => generateBody(spec(), { outDir: out, views: false, env });

  beforeAll(() => {
    root = tmp('fae-body-reuse-');
    out = path.join(root, 'body');
    const bin = path.join(root, 'blender');
    fs.writeFileSync(bin, STAND_IN);
    fs.chmodSync(bin, 0o755);
    env = { ...process.env, FAE_BLENDER: bin };
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('generates once, writes the provider sources key, and reuses the result while the sources are the same', async () => {
    const first = await generate();
    expect([first.cached, runs()]).toEqual([false, 1]);
    expect(fs.existsSync(keyFile()), 'no source.key beside the result').toBe(true);
    expect(fs.readFileSync(keyFile(), 'utf8').trim()).toBe(generatorSourceKey(BODY_GEN));
    const second = await generate();
    expect([second.cached, runs()]).toEqual([true, 1]);
  });

  it('a result made from other generator sources is generated again, and its key replaced', async () => {
    fs.writeFileSync(keyFile(), '0123456789abcdef\n');
    const r = await generate();
    expect([r.cached, runs()]).toEqual([false, 2]);
    expect(fs.readFileSync(keyFile(), 'utf8').trim()).toBe(generatorSourceKey(BODY_GEN));
  });

  it('a result without a key beside it is generated again', async () => {
    fs.rmSync(keyFile());
    const r = await generate();
    expect([r.cached, runs()]).toEqual([false, 3]);
    expect(fs.existsSync(keyFile())).toBe(true);
  });

  it('a failed generation leaves no key, so its result.json is never reused', async () => {
    fs.writeFileSync(keyFile(), '0123456789abcdef\n');
    fs.writeFileSync(path.join(out, 'fail-once'), '');
    await expect(generate()).rejects.toThrow(/body generation failed \(exit 1\)/);
    expect([fs.existsSync(path.join(out, 'result.json')), fs.existsSync(keyFile()), runs()]).toEqual([true, false, 4]);
    const r = await generate();
    expect([r.cached, runs()]).toEqual([false, 5]);
  });
});

/**
 * X19 O7: the reason a generation logs (`because`). A forced generation of a body that had no earlier result logged
 * 'forced' (generated-bodies.ts forces one when body.blend is missing, which it is for a body never generated); it is a
 * first generation. A caller's reason is logged as given.
 */
describe('generateBody: the reason it logs for generating (stand-in Blender)', () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  const spec = () => JSON.parse(fs.readFileSync(path.join(paths.root, 'config/characters/testbed/testbed-operator-athletic.json'), 'utf8'));
  /** generates into `out` with `force` and returns the `because` of its 'generating body' line */
  async function because(out: string, force: boolean | string): Promise<unknown> {
    const file = path.join(root, `log-${fs.readdirSync(root).length}.jsonl`);
    const log = new Logger('test', { file, quiet: true });
    await generateBody(spec(), { outDir: out, views: false, env, force, log });
    await log.close();
    return readLog(file).find((r) => r.msg === 'generating body')?.data?.because;
  }

  beforeAll(() => {
    root = tmp('fae-body-because-');
    const bin = path.join(root, 'blender');
    fs.writeFileSync(bin, STAND_IN);
    fs.chmodSync(bin, 0o755);
    env = { ...process.env, FAE_BLENDER: bin };
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('a forced generation of a body with no earlier result says so, not "forced"', async () => {
    const out = path.join(root, 'fresh');
    expect(await because(out, true)).toBe('no earlier result');
    // with an earlier result, forcing it is the reason; a caller's reason is logged as given
    expect(await because(out, true)).toBe('forced');
    expect(await because(out, 'no body.blend beside it')).toBe('no body.blend beside it');
    expect(await because(path.join(root, 'fresh-2'), 'no body.blend beside it')).toBe('no earlier result');
  });
});

describe('what X9 does not change: testbed-generated-body (values computed at part6-xbase 204d120)', () => {
  const testbed = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds/testbed-generated-body/project.json'), 'utf8')));
  const appearance = readAppearanceFile('config/characters/e2e/runs/e2e-01.json');

  it('request hashes, fingerprints and look approval keys of its generated bodies', () => {
    const got = Object.fromEntries(
      testbed.cast
        .filter((m) => m.body)
        .map((m) => {
          const raw = JSON.parse(fs.readFileSync(path.join(paths.root, m.body!), 'utf8'));
          const fp = cs.fingerprints(cs.parseCharacterSpec(raw));
          return [m.id, [generatedBodyRef(m.body!).requestHash, fp.identity, fp.spec, lookApprovalKey(raw, appearance)]];
        }),
    );
    // the look keys were 8494e3d9b3f0ee37 and 203f2871df87cf54 until appearance 0.5.0: they name the appearance version,
    // and 0.5.1 changed nothing else in them
    expect(got).toEqual({
      operator: ['f56baecc404eaba0', '8e02f5d1ef60a52d', '5c707ea94f80a2ee', '33c0d015c0f744aa'],
      security: ['0e1c8e2afb406ad4', '39fff6f2023d0c33', 'a39e36ef23993923', 'b3ce18c8a330a9d2'],
    });
  });

  it('visualShotKey of every shot (fixed runtime hash and locomotion plan, every quality), the keys of the body inputs aside', () => {
    const keys = () => Object.fromEntries(testbed.shots.map((s) => [s.id, (['draft', 'preview', 'final'] as const).map((q) => visualShotKey(testbed, s.id, 'x9-fixed-runtime', q))]));
    // locomotion 2.0.0 (design D10) added the `loco` entry, the one intended key change since 204d120; without it the
    // keys were S01 b88f6f6fcd07b598 8058d205013b9ad2 8a98fd202de29aae, S02 b9cc926cf233ac98 a2211ad0add9fac5
    // 14a31a01e361406c, S03 627d105336356ef2 852909517062d82e c52a85ea78b2bd13 (stripping `loco` from the key gives them
    // back; checked when the entry was added)
    // The values are those of 5bcaa32, computed there with the same fixed plan. S02 and S03 have since got `setOf`, the shot
    // that gives their scene its seed (core/scenes.ts); without it they are 2ddf5575752d982c 45c796f83ea55883
    // 6e98a0e761e7e76e and 254d1fbd73d992da 78c2d7a62379c76d 9e81e8c9e3b41a46 (checked when the entry was added)
    const FIXED: Record<string, string[]> = {
      S01: ['7cb896c755d63f9a', '072e7a5c88de6461', '06789831f4fa850b'],
      S02: ['9869c5a35b2713fa', 'e95dc433176f0929', 'e0d8e203d3f5b1c6'],
      S03: ['f1d98a8aca01fa89', 'b49248cfc8194445', '97ea027978c7a594'],
    };
    locomotion.fixed = true;
    try {
      // the drawn character records the keys of the generator's sources and assets, which move the shots that show a
      // generated body and no other (tests/generated-body-reuse.test.ts); they are the only thing that did
      const own = keys();
      expect(testbed.shots.filter((s) => own[s.id]!.every((k, i) => k !== FIXED[s.id]![i])).map((s) => s.id)).toEqual(['S02', 'S03']);
      drawn.withoutInputKeys = true;
      expect(keys()).toEqual(FIXED);
    } finally {
      locomotion.fixed = false;
      drawn.withoutInputKeys = false;
    }
    // the plan is part of every key
    for (const [id, own] of Object.entries(keys())) expect(own.filter((k, i) => k === FIXED[id][i])).toEqual([]);
  });
});
