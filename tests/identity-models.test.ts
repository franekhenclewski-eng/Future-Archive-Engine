/**
 * Shared cinematic identity models in the Three.js backend: feature flag, which cast members use them, payload,
 * served files, cache key. The Blender build itself is covered by poc/character-visual/blender/tests.py
 * (test_material_spec, test_identity_reference_pose).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { cinematicIdentitiesEnabled } from '../src/core/config.js';
import { projectDir } from '../src/core/paths.js';
import { Logger } from '../src/core/logger.js';
import { QUALITY } from '../src/engines/render/index.js';
import { ASSET_PREFIX, buildPayload, resolveServedFile } from '../src/engines/render/host/render-shot.js';
import { characters } from '../src/engines/character/index.js';
import { IDENTITY_SOURCES, identityAsset, identityAssetName, identitySourceHash, pruneSuperseded, staleIdentityAssets } from '../src/engines/cycles/index.js';
import { PY_DIR } from '../src/engines/cycles/blender.js';
import { cinematicCast, prepareIdentityModels, shotModels } from '../src/pipeline/identity-models.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { loadArchive001 } from './helpers.js';
import { SKINNED_MEASUREMENTS } from './helpers/skinned-rig.js';

const loadTestbed = (): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir('testbed-hybrid-control'), 'project.json'), 'utf8')));

describe('identity models: feature flag', () => {
  it('is off by default and switched on per session', () => {
    expect(cinematicIdentitiesEnabled({})).toBe(false);
    expect(cinematicIdentitiesEnabled({ FAE_CINEMATIC_IDENTITIES: '1' })).toBe(true);
    expect(cinematicIdentitiesEnabled({ FAE_CINEMATIC_IDENTITIES: '0' })).toBe(false);
  });

  it('off: every cinematic cast member stays procedural, nothing is built', async () => {
    const spec = loadTestbed();
    const r = await prepareIdentityModels(spec, new Logger('test'), {});
    expect(r.models).toEqual({});
    expect(Object.keys(r.skipped).sort()).toEqual(['operator', 'researcher', 'security']);
  });
});

describe('identity models: cast and shots', () => {
  it('only cast members with a cinematic identity are candidates; ARCHIVE 001 has none', () => {
    expect(cinematicCast(loadTestbed()).sort()).toEqual(['operator', 'researcher', 'security']);
    expect(cinematicCast(loadArchive001())).toEqual([]);
  });

  it('a shot uses the models of its own characters only', () => {
    const spec = loadTestbed();
    const models = { operator: 'op-a', researcher: 'rs-a', security: 'sec-a' };
    expect(shotModels(spec, 'S02', models)).toEqual({ researcher: 'rs-a' });
    expect(shotModels(spec, 'S03', models)).toEqual({ operator: 'op-a', security: 'sec-a' });
    expect(shotModels(spec, 'S02', {})).toBeUndefined();
    expect(() => shotModels(spec, 'S99', models)).toThrow(/unknown shot/);
  });
});

describe('identity models: runtime payload and served files', () => {
  it('payload carries model URLs only when models are given', () => {
    const spec = loadTestbed();
    const shot = spec.shots.find((s) => s.id === 'S02')!;
    expect(buildPayload(spec, shot, QUALITY.draft).models).toBeUndefined();
    expect(buildPayload(spec, shot, QUALITY.draft, {}).models).toBeUndefined();
    // the plan walks on the foot measured on the model, so the asset is there with its measurements
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-identity-payload-'));
    vi.stubEnv('FAE_OUTPUT_DIR', root);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    });
    expect(() => buildPayload(spec, shot, QUALITY.draft, { researcher: 'researcher-hb04-x-y' })).toThrow(/no measured leg and foot/);
    const dir = path.join(root, '_assets', 'identities', 'researcher-hb04-x-y');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify({ measurements: SKINNED_MEASUREMENTS }));
    const p = buildPayload(spec, shot, QUALITY.draft, { researcher: 'researcher-hb04-x-y' });
    expect(p.models).toEqual({ researcher: expect.stringMatching(new RegExp(`/${ASSET_PREFIX}researcher-hb04-x-y/model\\.glb$`)) });
  });

  it('serves the runtime bundle and identity assets, never a path outside them', () => {
    const roots = { runtime: path.join(os.tmpdir(), 'rt'), identities: path.join(os.tmpdir(), 'ids') };
    expect(resolveServedFile('/', roots)).toBe(path.join(roots.runtime, 'index.html'));
    expect(resolveServedFile('/assets/index-abc.js', roots)).toBe(path.join(roots.runtime, 'assets', 'index-abc.js'));
    expect(resolveServedFile(`/${ASSET_PREFIX}op-1-2/model.glb`, roots)).toBe(path.join(roots.identities, 'op-1-2', 'model.glb'));
    expect(resolveServedFile(`/${ASSET_PREFIX}..%2F..%2Fsecret`, roots)).toBeNull();
    expect(resolveServedFile('/..%2F..%2Fetc%2Fpasswd', roots)).toBeNull();
    expect(resolveServedFile(`/${ASSET_PREFIX}`, roots)).toBeNull();
  });
});

describe('identity models: asset naming and cache key', () => {
  it('asset name = identity + identity hash + builder source hash', () => {
    const def = characters['operator-ops11'];
    const h = identitySourceHash();
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    expect(identitySourceHash()).toBe(h);
    // regression: the production Blender was not part of the key, so moving the role would have reused old models
    expect(identitySourceHash('4.5.17')).not.toBe(identitySourceHash('5.0.1'));
    expect(identityAssetName(def, 'abc')).toMatch(/^operator-ops11-[0-9a-f]+-abc$/);
    expect(identityAsset(def, 'abc').glb).toMatch(/operator-ops11-[0-9a-f]+-abc[/\\]model\.glb$/);
    for (const f of IDENTITY_SOURCES) expect(fs.existsSync(path.join(PY_DIR, f)), f).toBe(true);
  });

  it('procedural shots keep their key; a model (or a rebuilt one) changes it', () => {
    const spec = loadTestbed();
    const plain = visualShotKey(spec, 'S02', 'rt', 'draft');
    const a = visualShotKey(spec, 'S02', 'rt', 'draft', { models: { researcher: 'researcher-hb04-h-src1' } });
    const b = visualShotKey(spec, 'S02', 'rt', 'draft', { models: { researcher: 'researcher-hb04-h-src2' } });
    expect(a).not.toBe(plain);
    expect(a).not.toBe(b);
    expect(visualShotKey(spec, 'S02', 'rt', 'draft', { models: { researcher: 'researcher-hb04-h-src1' } })).toBe(a);
  });
});

describe('identity models: superseded assets', () => {
  it('lists complete older assets of the same identity only', () => {
    const def = characters['operator-ops11'];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-ids-'));
    const cur = identityAssetName(def, 'aaaaaaaaaaaa');
    const old = identityAssetName(def, 'bbbbbbbbbbbb');
    const other = identityAssetName(characters['researcher-hb04'], 'bbbbbbbbbbbb');
    for (const n of [cur, old, other, `${old}.partial-123`, 'test']) fs.mkdirSync(path.join(root, n));
    expect(staleIdentityAssets(def, root, cur)).toEqual([old]);
    expect(staleIdentityAssets(def, path.join(root, 'missing'), cur)).toEqual([]);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps the asset just built even when the sources changed during the build', () => {
    // regression: the pruning after a build recomputed the current name from the (edited) sources and deleted the
    // model the same run then requested (HTTP 404 in lookdev-cycles, 2026-12-04)
    const def = characters['operator-ops11'];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-ids-'));
    const built = identityAssetName(def, 'cccccccccccc');
    const older = identityAssetName(def, 'dddddddddddd');
    for (const n of [built, older]) fs.mkdirSync(path.join(root, n));
    expect(built).not.toBe(identityAssetName(def)); // the sources "moved on"
    expect(pruneSuperseded(def, built, root)).toEqual([older]);
    expect(fs.readdirSync(root)).toEqual([built]);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
