import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCompatibility, compareSemVer, satisfies, type EngineManifest } from '../src/core/engine.js';
import { formatArchive, loadSeriesConfig, slugify } from '../src/core/config.js';
import { ENGINES, engineStatus } from '../src/pipeline/engines.js';

const m = (id: string, contract: string, dependsOn: Record<string, string> = {}, required = true): EngineManifest => ({
  id,
  kind: 'engine',
  name: id,
  version: '1.0.0',
  contract,
  purpose: '',
  entry: '',
  inputs: [],
  outputs: [],
  dependsOn,
  required,
  config: [],
  docs: '',
});

describe('SemVer ranges', () => {
  it('caret, tilde, exact and >=', () => {
    expect(satisfies('1.4.2', '^1.0.0')).toBe(true);
    expect(satisfies('2.0.0', '^1.0.0')).toBe(false);
    expect(satisfies('0.3.1', '^0.3.0')).toBe(true);
    expect(satisfies('0.4.0', '^0.3.0')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfies('1.2.3', '1.2.3')).toBe(true);
    expect(satisfies('3.0.0', '>=2.1.0')).toBe(true);
    expect(compareSemVer('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(() => satisfies('1.0', '^1.0.0')).toThrow(/SemVer/);
  });
});

describe('engine compatibility', () => {
  it('the shipped engine set is compatible', () => {
    expect(engineStatus([]).problems).toEqual([]);
    expect(new Set(ENGINES.map((e) => e.id)).size).toBe(ENGINES.length);
  });

  it('detects a breaking contract bump, a missing engine and disabling a required engine', () => {
    const set = [m('a', '2.0.0'), m('b', '1.0.0', { a: '^1.0.0', c: '^1.0.0' })];
    const msgs = checkCompatibility(set, ['a']).map((p) => p.message);
    expect(msgs).toContain('required engine cannot be disabled');
    expect(msgs).toContain('depends on missing engine "c"');
    expect(checkCompatibility(set).map((p) => p.message)).toContain('needs a contract ^1.0.0, found 2.0.0');
  });

  it('an optional engine can be disabled', () => {
    expect(checkCompatibility([m('opt', '1.0.0', {}, false), m('x', '1.0.0')], ['opt'])).toEqual([]);
  });
});

describe('configuration', () => {
  it('series config loads and names one narrator', () => {
    const s = loadSeriesConfig();
    expect(s.narrator.provider).toBe('kokoro');
    expect(s.narration.finalProviders).not.toContain('flite');
    expect(s.narration.finalProviders).not.toContain('silent');
  });

  it('invalid config fails with the file and field', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cfg-'));
    fs.writeFileSync(
      path.join(dir, 'series.json'),
      JSON.stringify({ name: 'X', archiveLabel: 'A', projectIdPattern: 'p-{nnn}', narrator: { provider: 'kokoro', voice: 'v' }, narration: { finalProviders: ['kokoro'], draftProviders: ['flite'] } }),
    );
    expect(() => loadSeriesConfig(dir)).toThrow(/series\.json: archiveLabel/);
  });

  it('archive labels and slugs', () => {
    expect(formatArchive('ARCHIVE {nnn}', 3)).toBe('ARCHIVE 003');
    expect(formatArchive('archive-{nnn}-{slug}', 12, slugify('Nothing Ever Happened Here'))).toBe('archive-012-nothing-ever-happened-here');
    expect(slugify('  Café — Signal #2 ')).toBe('cafe-signal-2');
  });
});

describe('render cache key component', () => {
  it('bundle hash depends on built file contents and names, not on the stamp', async () => {
    const { runtimeBundleHash } = await import('../src/engines/render/host/runtime-build.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-rt-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'main.js'), 'console.log(1)');
    const h1 = runtimeBundleHash(dir);
    fs.writeFileSync(path.join(dir, '.build-hash'), 'anything');
    expect(runtimeBundleHash(dir)).toBe(h1);
    fs.writeFileSync(path.join(dir, 'assets', 'main.js'), 'console.log(2)');
    expect(runtimeBundleHash(dir)).not.toBe(h1);
  });
});
