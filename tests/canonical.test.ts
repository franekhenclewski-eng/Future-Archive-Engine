// The canonical encodings and content hashes of src/core/canonical.ts (ADR-049). Every recorded hash depends on their
// exact bytes, so the new module is pinned against frozen copies of the code it replaced (taken verbatim from
// part6-xbase 204d120): every tracked project and testbed spec, every published look component and quality profile,
// the character snapshots, the script hashes recorded for ARCHIVE 001–003 (read only), and edge cases.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENCODINGS, hashOf, sha256Hex, sortedJson, stableJson } from '../src/core/canonical.js';
import { hash16, stableJson as artifactStableJson } from '../src/core/generation/artifact.js';
import { allComponents, componentHash, refOf } from '../src/core/look/index.js';
import { loadRenderConfig } from '../src/core/config.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { COMPONENTS, PROPS } from '../src/engines/character/system/index.js';
import { sha256 as deformationSha256 } from '../src/engines/deformation/fingerprint.js';
import { canonicalJson, sha256 as physicsSha256 } from '../src/engines/physics/fingerprint.js';
import { QUALITY, QUALITY_ORDER, profileHash } from '../src/engines/render/profiles.js';
import { hashJson, scriptHash } from '../src/pipeline/production.js';

const ROOT = path.join(import.meta.dirname, '..');

// ---- frozen copies of the replaced code (part6-xbase 204d120); never edit these ----------------------------------

/** src/pipeline/production.ts hashJson; profileHash (src/engines/render/profiles.ts) and componentHash
 * (src/core/look/index.ts) were the same algorithm, written out twice more. */
function OLD_hashJson(v: unknown): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.keys(x as object)
              .sort()
              .map((k) => [k, canon((x as Record<string, unknown>)[k])]),
          )
        : x;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canon(v)))
    .digest('hex')
    .slice(0, 16);
}
/** the text OLD_hashJson hashed */
function OLD_sortedText(v: unknown): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.keys(x as object)
              .sort()
              .map((k) => [k, canon((x as Record<string, unknown>)[k])]),
          )
        : x;
  return JSON.stringify(canon(v));
}

/** src/core/generation/artifact.ts stableJson and hash16 */
function OLD_stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(OLD_stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${OLD_stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
const OLD_hash16 = (v: unknown) => crypto.createHash('sha256').update(OLD_stableJson(v)).digest('hex').slice(0, 16);

/** src/engines/physics/fingerprint.ts canonicalJson */
function OLD_canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number ${v}`);
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(OLD_canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${OLD_canonicalJson(o[k])}`)
    .join(',')}}`;
}

/** the sha256 helpers of physics, deformation and motion */
const OLD_sha256 = (s: string | Uint8Array): string => crypto.createHash('sha256').update(s).digest('hex');

// ---- helpers ------------------------------------------------------------------------------------------------------

/** The result of `f(v)`, or `throws` when it throws. */
function outcome(f: (v: unknown) => unknown, v: unknown): unknown {
  try {
    return f(v);
  } catch {
    return 'throws';
  }
}

/** Asserts that the new code gives exactly what the frozen code gave, for every encoding and hash of `v`. */
function expectSameAsBefore(v: unknown, label: string): void {
  expect(sortedJson(v), `${label}: sortedJson`).toBe(OLD_sortedText(v));
  expect(hashJson(v), `${label}: hashJson`).toBe(OLD_hashJson(v));
  expect(hashOf('sorted', v, 16), `${label}: hashOf sorted`).toBe(OLD_hashJson(v));
  expect(stableJson(v), `${label}: stableJson`).toBe(OLD_stableJson(v));
  expect(artifactStableJson(v), `${label}: artifact stableJson`).toBe(OLD_stableJson(v));
  expect(hash16(v), `${label}: hash16`).toBe(OLD_hash16(v));
  expect(outcome(canonicalJson, v), `${label}: physics canonicalJson`).toEqual(outcome(OLD_canonicalJson, v));
}

/** True when `v` holds something on which sortedJson and stableJson are documented to differ (header of canonical.ts). */
function hasDocumentedDifference(v: unknown): boolean {
  const isIndex = (k: string) => String(Number(k) >>> 0) === k && Number(k) < 2 ** 32 - 1;
  const notData = (x: unknown) => x === undefined || typeof x === 'function' || typeof x === 'symbol';
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) if (!(i in v) || notData(v[i]) || hasDocumentedDifference(v[i])) return true;
    return false;
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.keys(o).some((k) => isIndex(k) || (o[k] !== undefined && notData(o[k])) || hasDocumentedDifference(o[k]));
  }
  return false;
}

const trackedJson = (dir: string) =>
  execFileSync('git', ['ls-files', '--', `${dir}/*.json`], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .sort();
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as unknown;

// ---- edge cases, with the bytes written out -------------------------------------------------------------------------

const sparse = new Array<number>(2);
sparse[1] = 1;
const twelve = Float32Array.from({ length: 12 }, (_, i) => i);
const EDGE: Array<{ name: string; v: unknown; sorted: string | undefined; stable: string | undefined }> = [
  {
    name: 'nested objects and arrays',
    v: { b: { d: [3, { f: 1, e: 2 }], c: null }, a: true },
    sorted: '{"a":true,"b":{"c":null,"d":[3,{"e":2,"f":1}]}}',
    stable: '{"a":true,"b":{"c":null,"d":[3,{"e":2,"f":1}]}}',
  },
  {
    name: 'integer-like keys',
    v: { 10: 'a', 2: 'b', a: 1, '01': 2, '4294967295': 3, '4294967294': 4 },
    sorted: '{"2":"b","10":"a","4294967294":4,"01":2,"4294967295":3,"a":1}',
    stable: '{"01":2,"10":"a","2":"b","4294967294":4,"4294967295":3,"a":1}',
  },
  {
    name: 'a typed array (an object with integer-like keys)',
    v: twelve,
    sorted: `{${[...twelve].map((x, i) => `"${i}":${x}`).join(',')}}`,
    stable: `{${[...twelve.keys()]
      .map(String)
      .sort()
      .map((k) => `"${k}":${k}`)
      .join(',')}}`,
  },
  {
    name: 'unicode keys',
    v: { é: 1, e: 2, Z: 3, '\u{1F600}': 4, '\uFFFF': 5, '\uD800': 6, '\n': 7 },
    sorted: '{"\\n":7,"Z":3,"e":2,"é":1,"\\ud800":6,"😀":4,"\uFFFF":5}',
    stable: '{"\\n":7,"Z":3,"e":2,"é":1,"\\ud800":6,"😀":4,"\uFFFF":5}',
  },
  { name: 'undefined in an object', v: { a: undefined, b: 1 }, sorted: '{"b":1}', stable: '{"b":1}' },
  { name: 'undefined in an array', v: [1, undefined, 2], sorted: '[1,null,2]', stable: '[1,,2]' },
  { name: 'only undefined in an array', v: [undefined], sorted: '[null]', stable: '[]' },
  { name: 'an array hole', v: sparse, sorted: '[null,1]', stable: '[,1]' },
  { name: 'a function as an object value', v: { f: () => 1, b: 1 }, sorted: '{"b":1}', stable: '{"b":1,"f":undefined}' },
  { name: 'a function in an array', v: [() => 1], sorted: '[null]', stable: '[]' },
  { name: 'a symbol as an object value', v: { s: Symbol('x') }, sorted: '{}', stable: '{"s":undefined}' },
  { name: 'an own toJSON', v: { toJSON: () => 'X', a: 1 }, sorted: '"X"', stable: '{"a":1,"toJSON":undefined}' },
  { name: 'null', v: null, sorted: 'null', stable: 'null' },
  { name: 'null in an object', v: { a: null }, sorted: '{"a":null}', stable: '{"a":null}' },
  { name: '-0', v: { a: -0, b: [-0] }, sorted: '{"a":0,"b":[0]}', stable: '{"a":0,"b":[0]}' },
  { name: 'NaN and Infinity', v: { a: NaN, b: [Infinity, -Infinity] }, sorted: '{"a":null,"b":[null,null]}', stable: '{"a":null,"b":[null,null]}' },
  {
    name: 'numbers',
    v: [0.1 + 0.2, 1e21, 5e-324, -1e-7, 2 ** 53 + 2],
    sorted: '[0.30000000000000004,1e+21,5e-324,-1e-7,9007199254740994]',
    stable: '[0.30000000000000004,1e+21,5e-324,-1e-7,9007199254740994]',
  },
  { name: 'a string', v: 'x"y\\', sorted: '"x\\"y\\\\"', stable: '"x\\"y\\\\"' },
  { name: 'a Date', v: { d: new Date(0) }, sorted: '{"d":{}}', stable: '{"d":{}}' },
  { name: 'a Map', v: new Map([[1, 2]]), sorted: '{}', stable: '{}' },
  { name: 'an own __proto__ key', v: JSON.parse('{"__proto__": 1, "a": 2}'), sorted: '{"__proto__":1,"a":2}', stable: '{"__proto__":1,"a":2}' },
  { name: 'empty containers', v: { a: {}, b: [] }, sorted: '{"a":{},"b":[]}', stable: '{"a":{},"b":[]}' },
  { name: 'a top-level undefined', v: undefined, sorted: undefined, stable: undefined },
];

describe('canonical encodings: golden vectors against the frozen code', () => {
  it('edge cases: the bytes of each encoding, equal to the frozen code', () => {
    for (const e of EDGE) {
      expect(OLD_sortedText(e.v), `${e.name}: frozen sortedJson`).toBe(e.sorted);
      expect(OLD_stableJson(e.v), `${e.name}: frozen stableJson`).toBe(e.stable);
      expect(sortedJson(e.v), `${e.name}: sortedJson`).toBe(e.sorted);
      expect(stableJson(e.v), `${e.name}: stableJson`).toBe(e.stable);
      if (e.sorted !== undefined) expectSameAsBefore(e.v, e.name);
    }
  });

  it('a value whose encoding is not a string cannot be hashed, as before', () => {
    for (const v of [undefined, () => 1, Symbol('x')]) {
      expect(outcome(OLD_hashJson, v)).toBe('throws');
      expect(outcome(OLD_hash16, v)).toBe('throws');
      expect(outcome(hashJson, v)).toBe('throws');
      expect(outcome(hash16, v)).toBe('throws');
      for (const e of ENCODINGS)
        expect(
          outcome((x) => hashOf(e, x), v),
          e,
        ).toBe('throws');
    }
  });

  it('every tracked project and testbed JSON file, raw and (for a spec) parsed', () => {
    const files = [...trackedJson('projects'), ...trackedJson('testbeds')];
    const specs = files.filter((f) => f.endsWith('/project.json'));
    // three ARCHIVE specs and at least the eight testbed specs of the base
    expect(specs.filter((f) => f.startsWith('projects/')).length).toBeGreaterThanOrEqual(3);
    expect(specs.filter((f) => f.startsWith('testbeds/')).length).toBeGreaterThanOrEqual(8);
    for (const f of files) expectSameAsBefore(readJson(f), f);
    for (const f of specs) {
      const spec = parseProductionSpec(readJson(f));
      expectSameAsBefore(spec, `${f} (parsed)`);
      expect(scriptHash(spec), f).toBe(OLD_hashJson(spec));
      for (const s of spec.shots) expectSameAsBefore(s, `${f} ${s.id}`);
    }
  });

  it('every published look component: componentHash as before and as in src/core/look/snapshots.json', () => {
    const saved = readJson('src/core/look/snapshots.json') as Record<string, string>;
    const all = allComponents();
    expect(all.length).toBeGreaterThan(20);
    for (const c of all) {
      const key = `${c.kind}:${refOf(c)}`;
      expect(componentHash(c), key).toBe(OLD_hashJson(c));
      expect(componentHash(c), key).toBe(saved[key]);
      expectSameAsBefore(c, key);
    }
  });

  it('every quality profile: profileHash as before and as the newest entry of quality-snapshots.json', () => {
    const saved = readJson('src/engines/render/quality-snapshots.json') as { threejs: Record<string, { hash: string }[]>; cycles: Record<string, { hash: string }[]> };
    for (const q of QUALITY_ORDER) {
      expect(profileHash(QUALITY[q]), q).toBe(OLD_hashJson(QUALITY[q]));
      expect(profileHash(QUALITY[q]), q).toBe(saved.threejs[q].at(-1)!.hash);
      expectSameAsBefore(QUALITY[q], `threejs ${q}`);
    }
    const cycles = Object.entries(loadRenderConfig().cycles.profiles).filter(([, p]) => p);
    expect(cycles.length).toBeGreaterThan(0);
    for (const [name, p] of cycles) {
      expect(profileHash(p!), name).toBe(OLD_hashJson(p));
      expect(profileHash(p!), name).toBe(saved.cycles[name].at(-1)!.hash);
    }
  });

  it('the character snapshots: hash16 of every component and prop as before and as in snapshots.json', () => {
    const saved = readJson('src/engines/character/system/snapshots.json') as Record<string, string>;
    const now: Record<string, string> = {};
    for (const c of COMPONENTS) {
      now[`component:${c.id}@${c.version}`] = hash16(c);
      expect(hash16(c)).toBe(OLD_hash16(c));
      expectSameAsBefore(c, c.id);
    }
    for (const p of PROPS) {
      now[`prop:${p.id}@${p.version}`] = hash16(p);
      expect(hash16(p)).toBe(OLD_hash16(p));
    }
    expect(now).toEqual(saved);
  });

  it('ARCHIVE 001–003: the script hash of each spec is as before and is a hash its production.json recorded (read only)', () => {
    for (const id of ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature']) {
      const spec = parseProductionSpec(readJson(`projects/${id}/project.json`));
      const record = readJson(`projects/${id}/production.json`) as { approvals?: { script?: { hash?: string } }; history?: Array<{ specHash?: string }> };
      // the approval (where there is one) and every run that recorded the spec hash it ran with
      const recorded = new Set([record.approvals?.script?.hash, ...(record.history ?? []).map((h) => h.specHash)].filter((h): h is string => !!h));
      expect(recorded.size, id).toBeGreaterThan(0);
      expect(scriptHash(spec), id).toBe(OLD_hashJson(spec));
      expect(recorded, id).toContain(scriptHash(spec));
    }
  });
});

describe('canonical encodings: the two encodings and the non-finite rule', () => {
  it('sortedJson and stableJson differ only where the header says', () => {
    const files = [...trackedJson('projects'), ...trackedJson('testbeds')];
    const values: Array<[string, unknown]> = [
      ...files.map((f): [string, unknown] => [f, readJson(f)]),
      ...allComponents().map((c): [string, unknown] => [refOf(c), c]),
      ...COMPONENTS.map((c): [string, unknown] => [c.id, c]),
      ...EDGE.filter((e) => e.sorted !== undefined).map((e): [string, unknown] => [e.name, e.v]),
    ];
    for (const [name, v] of values) if (!hasDocumentedDifference(v)) expect(sortedJson(v), name).toBe(stableJson(v));
    // and each documented case does differ
    for (const name of ['integer-like keys', 'undefined in an array', 'an array hole', 'a function as an object value', 'an own toJSON']) {
      const e = EDGE.find((x) => x.name === name)!;
      expect(hasDocumentedDifference(e.v), name).toBe(true);
      expect(e.sorted, name).not.toBe(e.stable);
    }
  });

  it('strict stableJson refuses a non-finite number and names its path (the first in key order)', () => {
    const strict = (v: unknown) => () => stableJson(v, { nonFinite: 'throw' });
    expect(strict({ a: { b: [1, NaN] } })).toThrow('stableJson: non-finite number NaN at $.a.b[1]');
    expect(strict({ z: NaN, a: [{ 'x y': -Infinity }] })).toThrow('non-finite number -Infinity at $.a[0]["x y"]');
    expect(strict(Infinity)).toThrow('non-finite number Infinity at $ ');
    // lenient (the default and 'null'): written as null, as before
    expect(stableJson({ a: NaN })).toBe('{"a":null}');
    expect(stableJson({ a: NaN }, { nonFinite: 'null' })).toBe('{"a":null}');
    expect(hashOf('stable', { a: NaN })).toBe(hashOf('stable', { a: null }));
    expect(() => hashOf('stable-strict', { a: NaN })).toThrow('at $.a');
    // finite values: strict and lenient write the same bytes (every spec, component and edge case)
    for (const f of [...trackedJson('projects'), ...trackedJson('testbeds')]) expect(stableJson(readJson(f), { nonFinite: 'throw' }), f).toBe(stableJson(readJson(f)));
    for (const e of EDGE.filter((x) => x.sorted !== undefined && x.name !== 'NaN and Infinity')) expect(stableJson(e.v, { nonFinite: 'throw' }), e.name).toBe(e.stable);
    expect(() => stableJson({}, { nonFinite: 'zero' as never })).toThrow("nonFinite must be 'null' or 'throw'");
  });

  it('the physics canonicalJson is the strict encoding: same text, refuses non-finite numbers with the path', () => {
    const v = { b: 1, a: [1, { d: 2, c: 3 }] };
    expect(canonicalJson(v)).toBe(OLD_canonicalJson(v));
    expect(canonicalJson(v)).toBe(stableJson(v, { nonFinite: 'throw' }));
    expect(() => OLD_canonicalJson({ a: [NaN] })).toThrow('non-finite number NaN');
    expect(() => canonicalJson({ a: [NaN] })).toThrow('non-finite number NaN at $.a[0]');
  });

  it('hashOf: the three encodings, hex length 1–64', () => {
    const v = { b: [1, 2], a: 'x' };
    expect(hashOf('sorted', v)).toBe(OLD_sha256(OLD_sortedText(v)));
    expect(hashOf('stable', v)).toBe(OLD_sha256(OLD_stableJson(v)));
    expect(hashOf('stable-strict', v)).toBe(OLD_sha256(OLD_stableJson(v)));
    expect(hashOf('sorted', v)).toHaveLength(64);
    expect(hashOf('sorted', v, 16)).toBe(OLD_hashJson(v));
    expect(hashOf('stable', v, 16)).toBe(OLD_hash16(v));
    expect(hashOf('stable', v, 1)).toMatch(/^[0-9a-f]$/);
    for (const n of [0, 65, 1.5, NaN]) expect(() => hashOf('sorted', v, n), String(n)).toThrow('hexLength');
    expect(() => hashOf('json' as never, v)).toThrow('unknown encoding "json"');
  });

  it('sha256Hex: strings as UTF-8 and bytes, as the three helpers it replaced', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const bytes = new Uint8Array(new Float64Array([1, -0, NaN, 2.5]).buffer);
    for (const s of ['', 'abc', 'é😀', bytes, Buffer.from('abc'), bytes.subarray(3, 11)]) {
      expect(sha256Hex(s)).toBe(OLD_sha256(s));
      expect(physicsSha256(s)).toBe(OLD_sha256(s));
      expect(deformationSha256(s)).toBe(OLD_sha256(s));
    }
  });

  it('no private copy of the encodings comes back under src/ (one definition each, in core/canonical.ts)', () => {
    const files = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
    const src = path.join(ROOT, 'src');
    const ts = files(src).map((f) => [path.relative(src, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as const);
    const where = (re: RegExp) => ts.filter(([, text]) => re.test(text)).map(([f]) => f);
    // Key-sorting copies that only compare two values and hash nothing, in files this module does not own: the
    // catalogue's immutability check (`canon` in src/pipeline/catalogue.ts, a JSON.stringify replacer that sorts keys).
    // It is listed for the weakness register; it may stay apart only while it hashes nothing.
    const COMPARE_ONLY = ['pipeline/catalogue.ts'];
    for (const [f, text] of ts.filter(([p]) => COMPARE_ONLY.includes(p))) expect(text, f).not.toMatch(/createHash\(|sha256Hex\(|hashOf\(|hash16\(|hashJson\(/);
    // sortedJson: a copy whose keys were inserted in sorted order (hashJson, profileHash and componentHash had one each)
    expect(where(/Object\.fromEntries\(\s*Object\.keys\([^)]*\)\s*\.sort\(\)/).filter((f) => !COMPARE_ONLY.includes(f))).toEqual(['core/canonical.ts']);
    // stableJson: `"key":value` written by hand (artifact.ts and the physics fingerprint had one each)
    expect(where(/JSON\.stringify\(\w*\)\}:\$\{/)).toEqual(['core/canonical.ts']);
    // the name `stableJson` keeps one declaration (tests/shared-helpers.test.ts), a one-line call to core
    const artifact = ts.find(([f]) => f === 'core/generation/artifact.ts')![1];
    expect(artifact).toMatch(/export function stableJson\(v: unknown\): string \{\n\s*return canonicalStableJson\(v\);\n\}/);
  });
});
