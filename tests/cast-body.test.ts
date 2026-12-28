/**
 * Generated bodies in productions (cast[].body, docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md): the drawn
 * character, validation, contract, cache keys and identity-asset names. The Blender side (body.blend appended by the
 * builder) is exercised by the testbed render, not here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { castAppearanceIssues, castBodyIssues, castCharacter, characters, generatedBodyRef, identityHash } from '../src/engines/character/index.js';
import { identityAssetName, staleIdentityAssets } from '../src/engines/cycles/index.js';
import { resolveCharacters } from '../src/engines/cycles/contract.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { validateSpec } from '../src/engines/story/index.js';
import { loadArchive001 } from './helpers.js';

const load = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(id), 'project.json'), 'utf8')));
const OPERATOR_BODY = 'config/characters/testbed/testbed-operator-athletic.json';
const APPEARANCE = 'config/characters/e2e/runs/e2e-01.json';

describe('cast body: the drawn character', () => {
  it('is the library definition without a body, and a generated variant with one', () => {
    const plain = load('testbed-material-parity');
    expect(castCharacter(plain, 'operator')).toBe(characters['operator-ops11']);
    const gen = load('testbed-generated-body');
    const def = castCharacter(gen, 'operator')!;
    const ref = generatedBodyRef(OPERATOR_BODY);
    expect(def.id).toBe('operator-ops11');
    expect(def.cinematic!.generated).toEqual({
      spec: OPERATOR_BODY,
      requestHash: ref.requestHash,
      generator: `mh-skeletal@1.5.0+${ref.sourceKey}.${ref.assetsKey}`,
      blend: `output/_characters/testbed-operator-athletic/${ref.requestHash}/body.blend`,
    });
    expect(identityHash(def)).not.toBe(identityHash(characters['operator-ops11']));
    // the library itself is untouched
    expect(characters['operator-ops11'].cinematic!.generated).toBeUndefined();
    expect(castCharacter(gen, 'researcher')).toBe(characters['researcher-hb04']);
  });

  it('names the body by its request hash, which is stable for an unchanged spec', () => {
    const a = generatedBodyRef(OPERATOR_BODY);
    const b = generatedBodyRef(OPERATOR_BODY);
    expect(a.requestHash).toMatch(/^[0-9a-f]{16}$/);
    expect(b).toEqual(a);
    expect(a.blend.endsWith(path.join('_characters', 'testbed-operator-athletic', a.requestHash, 'body.blend'))).toBe(true);
  });
});

describe('cast body: validation', () => {
  it('accepts the testbed and warns that Three.js needs the shared model', () => {
    const issues = validateSpec(load('testbed-generated-body'));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(issues.some((i) => i.severity === 'warning' && /draws generated body/.test(i.message))).toBe(true);
  });

  it('refuses a body in a protected production', () => {
    const spec = loadArchive001();
    const withBody = { ...spec, cast: spec.cast.map((m, i) => (i === 0 ? { ...m, body: OPERATOR_BODY } : m)) };
    expect(castBodyIssues(withBody, PROTECTED_PRODUCTIONS).join(' ')).toMatch(/protected production/);
    expect(castBodyIssues(spec, PROTECTED_PRODUCTIONS)).toEqual([]);
  });

  it('refuses a stature that differs from the character height, a missing spec and a character without a cinematic build', () => {
    const base = load('testbed-material-parity');
    const swap = (character: string, body: string) => ({ ...base, cast: [{ id: 'x', character, role: 'r', body }] });
    expect(castBodyIssues(swap('researcher-hb04', OPERATOR_BODY), [])[0]).toMatch(/stature 1.79 m differs from researcher-hb04's height 1.66 m/);
    expect(castBodyIssues(swap('operator-ops11', 'config/characters/testbed/missing.json'), [])[0]).toMatch(/ENOENT|no such file/);
    expect(castBodyIssues(swap('ilse-maren', OPERATOR_BODY), [])[0]).toMatch(/no cinematic build/);
    expect(castBodyIssues(swap('operator-ops11', OPERATOR_BODY), [])).toEqual([]);
  });

  it('says in one line what is wrong with a character file (regression: the first line of a page of JSON)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cast-body-'));
    try {
      const file = path.join(dir, 'bad.json');
      const good = JSON.parse(fs.readFileSync(OPERATOR_BODY, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...good, colour: 'red', body: { ...good.body, height: 'tall' } }));
      const said = /not a valid character spec: body\.height: [^\n]*; the file: [^\n]*"?colour"?[^\n]*$/;
      const base = load('testbed-material-parity');
      expect(castBodyIssues({ ...base, cast: [{ id: 'x', character: 'operator-ops11', role: 'r', body: file }] }, [])).toEqual([expect.stringMatching(said)]);
      // the check of the backends prints the exception itself (spec-issues.ts)
      expect(() => generatedBodyRef(file)).toThrow(said);
      // the look approval reads the same file, for a cast member who has an appearance too
      const dressed = (body: string, appearance: string) => castAppearanceIssues({ ...base, cast: [{ id: 'x', character: 'operator-ops11', role: 'r', body, appearance }] }, []);
      expect(dressed(file, APPEARANCE)).toEqual([expect.stringMatching(said)]);

      // a file that is no JSON: the parser's message quotes the lines around the fault
      const noJson = path.join(dir, 'no.json');
      fs.writeFileSync(noJson, JSON.stringify(good, null, 2).replace(/"height": [^\n]*/, '"height": tall,'));
      const parser = /not valid JSON: Unexpected token [^\n]*is not valid JSON$/;
      expect(castBodyIssues({ ...base, cast: [{ id: 'x', character: 'operator-ops11', role: 'r', body: noJson }] }, [])).toEqual([expect.stringMatching(parser)]);
      expect(dressed(noJson, APPEARANCE)).toEqual([expect.stringMatching(parser)]);
      expect(dressed(OPERATOR_BODY, noJson)).toEqual([expect.stringMatching(parser)]);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
});

describe('cast body: contract, cache keys and identity assets', () => {
  it('passes the generated body to the Cycles contract with its own identity hash', () => {
    const spec = load('testbed-generated-body');
    const shot = spec.shots.find((s) => s.characters.some((c) => c.cast === 'operator'))!;
    const [c] = resolveCharacters(spec, shot, 2);
    expect(c.cinematic.generated?.requestHash).toBe(generatedBodyRef(OPERATOR_BODY).requestHash);
    expect(c.identityHash).toBe(identityHash(castCharacter(spec, 'operator')!));
  });

  it('changes the shot key only for shots with a generated body', () => {
    const plain = load('testbed-material-parity');
    const gen = { ...plain, cast: plain.cast.map((m) => (m.id === 'operator' ? { ...m, body: OPERATOR_BODY } : m)) };
    const shotOf = (cast: string) => plain.shots.find((s) => s.characters.some((c) => c.cast === cast))!.id;
    expect(visualShotKey(gen, shotOf('researcher'), 'rt', 'draft')).toBe(visualShotKey(plain, shotOf('researcher'), 'rt', 'draft'));
    expect(visualShotKey(gen, shotOf('operator'), 'rt', 'draft')).not.toBe(visualShotKey(plain, shotOf('operator'), 'rt', 'draft'));
  });

  it('gives the variant its own asset name, and neither prunes the other (exact base match)', () => {
    const lib = characters['operator-ops11'];
    const gen = castCharacter(load('testbed-generated-body'), 'operator')!;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-ids-'));
    const libCur = identityAssetName(lib, 'aaaaaaaaaaaa');
    const libOld = identityAssetName(lib, 'bbbbbbbbbbbb');
    const genCur = identityAssetName(gen, 'aaaaaaaaaaaa');
    expect(genCur).toMatch(/^operator-ops11-gen-[0-9a-f]{8}-[0-9a-f]{16}-a{12}$/);
    for (const n of [libCur, libOld, genCur]) fs.mkdirSync(path.join(root, n));
    // regression: a prefix test took every `operator-ops11-…` directory, the generated variant included, for stale
    expect(staleIdentityAssets(lib, root, libCur)).toEqual([libOld]);
    expect(staleIdentityAssets(gen, root, genCur)).toEqual([]);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
