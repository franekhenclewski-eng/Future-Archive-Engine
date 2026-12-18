/**
 * Unified character preparation with real generated bodies (docs/production/CHARACTER_PIPELINE.md): bodies A, B and A
 * again, prepared one after another in one process, each into its own empty output directory. A's geometry hash is
 * the same both times and differs from B's; each contract is ready and passes the rig check on the real MakeHuman
 * skeleton. Identity models stay off (env {}), so no identity asset is built.
 * A body that is ready and fails C1 or C4 is refused before any other body is generated (with Blender at hand, the
 * render stage's order would generate the others first).
 * Skipped without the generation Blender or without the MakeHuman assets (FAE_MAKEHUMAN_DIR or assets/cache/makehuman),
 * as in CI. Three body generations: a heavy test (tests/tiers.json).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { loadRenderConfig } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { findBlender } from '../src/engines/cycles/index.js';
import { generatedBodyRef } from '../src/engines/character/index.js';
import { makehumanRoot } from '../src/pipeline/appearance.js';
import { CharacterPreparationError, prepareCharacters } from '../src/pipeline/character-production.js';

const blender = findBlender(loadRenderConfig(), process.env, 'generation').install;
const assets = fs.existsSync(path.join(makehumanRoot(), 'base.obj'));
const A = { cast: 'operator', body: 'config/characters/testbed/testbed-operator-athletic.json' };
const B = { cast: 'security', body: 'config/characters/testbed/testbed-security-heavy.json' };

const base = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'testbeds', 'testbed-generated-body', 'project.json'), 'utf8')));
/** testbed-generated-body with one generated body only (the others keep their library cinematic build) */
const only = (which: { cast: string; body: string }): ProductionSpec => ({
  ...base,
  cast: base.cast.map((m) => {
    const { body: _b, ...rest } = m;
    return m.id === which.cast ? { ...rest, body: which.body } : rest;
  }),
});

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!blender || !assets)('character preparation with generated bodies (Blender)', () => {
  it('A, B, A in one process: A reproduces its geometry hash, B differs; ready, rig checked, nothing else built', async () => {
    const prepare = async (which: { cast: string; body: string }) => {
      const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-char-prep-blender-'));
      dirs.push(out);
      vi.stubEnv('FAE_OUTPUT_DIR', out);
      const p = await prepareCharacters(only(which), { env: {}, log: new Logger('test', { quiet: true }) });
      const c = p.contracts.find((x) => x.identity.cast === which.cast)!;
      expect(c.validation.state).toBe('ready');
      expect(c.body.generated).toMatchObject({ spec: which.body, state: 'ready', requestHash: generatedBodyRef(which.body).requestHash, generator: 'mh-skeletal@1.5.0' });
      expect(c.validation.gates.filter((g) => g.id !== 'C10').map((g) => g.verdict)).toEqual(['pass', 'pass']);
      expect(c.rig.cinematic).toMatchObject({ check: 'pass', issues: [] });
      expect(p.models).toEqual({});
      // the generated body is the only thing written: no identity asset, no other cast member's body
      expect(fs.readdirSync(path.join(out, '_characters'))).toEqual([path.basename(generatedBodyRef(which.body).id)]);
      vi.unstubAllEnvs();
      return c;
    };
    const a1 = await prepare(A);
    const b = await prepare(B);
    const a2 = await prepare(A);
    expect(a1.body.generated!.geometryHash).toMatch(/^[0-9a-f]{8,}$/);
    expect(a2.body.generated!.geometryHash).toBe(a1.body.generated!.geometryHash);
    expect(b.body.generated!.geometryHash).not.toBe(a1.body.generated!.geometryHash);
    expect(a2.body.generated!.requestHash).toBe(a1.body.generated!.requestHash);
    expect(b.body.generated!.requestHash).not.toBe(a1.body.generated!.requestHash);
    // not compared: the contract keys of A1 and A2. Each run has its own output directory outside the checkout, and the
    // drawn definition (castCharacter, hashed by visualShotKey too) names body.blend by its path there, so the keys
    // differ exactly as the shot keys would (tests/character-production.test.ts holds key ⇔ shot key)
    expect(b.key).not.toBe(a1.key);
  }, 1_500_000);

  it('a ready body that fails C4 is refused before any other body is generated', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-char-prep-blender-'));
    dirs.push(out);
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    // B as the generator would leave a body that fails C4: its report and body.blend
    const ref = generatedBodyRef(B.body);
    fs.mkdirSync(ref.dir, { recursive: true });
    fs.writeFileSync(path.join(ref.dir, 'report.json'), JSON.stringify({ c1: { pass: true, checks: [] }, c4: { pass: false, checks: [] }, result: { geometryHash: 'fixture' } }));
    fs.writeFileSync(ref.blend, 'blend placeholder');
    // A (cast before B) still has to be generated
    const spec: ProductionSpec = { ...base, cast: base.cast.map((m) => (m.id === A.cast ? { ...m, body: A.body } : m.id === B.cast ? { ...m, body: B.body } : m)) };
    const err = await prepareCharacters(spec, { env: {}, log: new Logger('test', { quiet: true }) }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CharacterPreparationError);
    expect((err as CharacterPreparationError).refusals).toEqual([expect.objectContaining({ cast: B.cast, field: 'cast[].body', reason: expect.stringMatching(/fails C4/) })]);
    expect(fs.readdirSync(path.join(out, '_characters'))).toEqual([path.basename(ref.id)]);
  }, 600_000);
});
