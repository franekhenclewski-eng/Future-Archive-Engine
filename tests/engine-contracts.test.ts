import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCompatibility, compareSemVer, featureFlag, runModeActivation, satisfies, type EngineActivation, type EngineManifest } from '../src/core/engine.js';
import { cyclesEnabled, formatArchive, loadRenderConfig, loadSeriesConfig, slugify } from '../src/core/config.js';
import { RUN_MODES } from '../src/core/run-mode.js';
import { activationReport, ENGINES, engineStatus } from '../src/pipeline/engines.js';
import { DETAIL_MODE_ENV, DETAIL_RUN_MODE, PRODUCTION_STAGES_USE_CHARACTER_DETAIL } from '../src/engines/character-detail/modes.js';
import { DEFORMATION_MODE_ENV, DEFORMATION_RUN_MODE, PRODUCTION_STAGES_USE_DEFORMATION } from '../src/engines/deformation/modes.js';
import { MOTION_MODE_ENV, MOTION_RUN_MODE, PRODUCTION_STAGES_USE_MOTION } from '../src/engines/motion/modes.js';
import { GARMENT_MODE_ENV, GARMENT_RUN_MODE, PRODUCTION_STAGES_USE_GARMENT_PHYSICS } from '../src/engines/physics/garment/modes.js';
import { PRODUCTION_RENDERERS_DRAW_APPEARANCE } from '../src/engines/character/index.js';

const m = (id: string, contract: string, dependsOn: Record<string, string> = {}, required = true, activation?: EngineActivation): EngineManifest => ({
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
  activation: activation ?? (required ? { switch: 'always' } : { switch: 'engines-config', off: 'nothing' }),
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

describe('engine activation (ADR-048)', () => {
  const RUN_MODE_ENGINES = { physics: GARMENT_RUN_MODE, deformation: DEFORMATION_RUN_MODE, motion: MOTION_RUN_MODE, 'character-detail': DETAIL_RUN_MODE };

  it('every manifest says how its engine is switched, and required engines are the always-on ones', () => {
    const by = Object.fromEntries(ENGINES.map((e) => [e.id, e.activation.switch]));
    expect(by).toEqual({
      story: 'always',
      render: 'always',
      character: 'always',
      cycles: 'render-config',
      physics: 'run-mode',
      deformation: 'run-mode',
      motion: 'run-mode',
      'character-detail': 'run-mode',
      audio: 'always',
      editing: 'always',
      qc: 'always',
      models: 'engines-config',
    });
    for (const e of ENGINES) expect(e.required, e.id).toBe(e.activation.switch === 'always');
  });

  it('the four production values and the appearance feature are false, each written once in its manifest', () => {
    expect([
      PRODUCTION_STAGES_USE_GARMENT_PHYSICS,
      PRODUCTION_STAGES_USE_DEFORMATION,
      PRODUCTION_STAGES_USE_MOTION,
      PRODUCTION_STAGES_USE_CHARACTER_DETAIL,
      PRODUCTION_RENDERERS_DRAW_APPEARANCE,
    ]).toEqual([false, false, false, false, false]);
    for (const e of ENGINES.filter((x) => x.activation.switch === 'run-mode')) expect(runModeActivation(e).production, e.id).toBe(false);
    for (const e of ENGINES) for (const f of e.features ?? []) expect(f.production, `${e.id}/${f.id}`).toBe(false);
    expect(
      featureFlag(
        ENGINES.find((e) => e.id === 'character')!,
        'production-appearance',
      ),
    ).toBe(PRODUCTION_RENDERERS_DRAW_APPEARANCE);
    // the files that used to hold the literals now read the manifest
    for (const f of [
      'src/engines/motion/modes.ts',
      'src/engines/deformation/modes.ts',
      'src/engines/character-detail/modes.ts',
      'src/engines/physics/garment/modes.ts',
      'src/engines/character/look-approval.ts',
    ])
      expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/export const PRODUCTION_\w+ = (true|false)/);
  });

  it("each run-mode engine's gate reads its manifest: the same variable, all four modes, the manifest's production value", () => {
    expect(Object.keys(RUN_MODE_ENGINES).sort()).toEqual(
      ENGINES.filter((e) => e.activation.switch === 'run-mode')
        .map((e) => e.id)
        .sort(),
    );
    for (const [id, def] of Object.entries(RUN_MODE_ENGINES)) {
      const a = runModeActivation(ENGINES.find((e) => e.id === id)!);
      expect(def.env, id).toBe(a.env);
      expect(def.productionConsumer, id).toBe(a.production);
      expect([...def.modes], id).toEqual([...RUN_MODES]);
      expect(ENGINES.find((e) => e.id === id)!.config.join(' '), id).toContain(a.env);
    }
    expect([GARMENT_MODE_ENV, DEFORMATION_MODE_ENV, MOTION_MODE_ENV, DETAIL_MODE_ENV]).toEqual(['FAE_GARMENT_PHYSICS', 'FAE_DEFORMATION', 'FAE_MOTION', 'FAE_CHARACTER_DETAIL']);
  });

  it('every gate document an activation or a feature names exists', () => {
    const docs = ENGINES.flatMap((e) => [...(e.activation.switch === 'run-mode' ? [e.activation.opensWith] : []), ...(e.features ?? []).map((f) => f.opensWith)]);
    expect(docs.length).toBe(5);
    for (const d of docs) expect(fs.existsSync(d), d).toBe(true);
  });

  it('the render-config switch names a real boolean of config/render.json', () => {
    const cycles = ENGINES.find((e) => e.id === 'cycles')!;
    expect(cycles.activation).toEqual({ switch: 'render-config', key: 'backends.cycles.enabled', env: 'FAE_CYCLES' });
    expect(typeof loadRenderConfig().backends.cycles.enabled).toBe('boolean');
  });

  it('a configuration that switches an engine the wrong way is refused, naming the right switch', () => {
    const msg = (disabled: string[]) => engineStatus(disabled).problems.map((p) => `${p.engine}: ${p.message}`);
    expect(msg(['cycles'])).toEqual([
      'cycles: "disabled" in config/engines.json does not switch this engine: it is switched by config/render.json backends.cycles.enabled or, for a session, FAE_CYCLES=1; remove "cycles" from "disabled"',
    ]);
    expect(msg(['motion'])).toEqual([
      'motion: "disabled" in config/engines.json does not switch this engine: it runs only in a run mode asked for with a command\'s --mode or FAE_MOTION (default disabled); remove "motion" from "disabled"',
    ]);
    for (const id of ['physics', 'deformation', 'character-detail']) expect(msg([id]), id).toEqual([expect.stringMatching(/does not switch this engine: it runs only in a run mode/)]);
    expect(msg(['render'])[0]).toBe('render: required engine cannot be disabled');
    // the one engine config/engines.json does switch: downloads off, audio and qc keep using cached models
    expect(msg(['models'])).toEqual([]);
    expect(msg([])).toEqual([]);
  });

  it('a manifest whose activation disagrees with required, or that has none, is a problem', () => {
    const optAlways = m('o', '1.0.0', {}, false, { switch: 'always' });
    const reqRunMode = m('r', '1.0.0', {}, true, { switch: 'run-mode', env: 'FAE_R', production: false, opensWith: 'x.md' });
    const none = { ...m('n', '1.0.0'), activation: undefined } as unknown as EngineManifest;
    expect(checkCompatibility([optAlways, reqRunMode, none]).map((p) => `${p.engine}: ${p.message}`)).toEqual([
      'o: required is false but activation is "always": a required engine is always on, an optional one names its switch',
      'r: required is true but activation is "run-mode": a required engine is always on, an optional one names its switch',
      'n: the manifest does not say how the engine is switched (activation, ADR-048)',
    ]);
    expect(() => runModeActivation(m('a', '1.0.0'))).toThrow('a: activation is "always", not "run-mode"');
    expect(() => featureFlag(m('a', '1.0.0'), 'x')).toThrow('a: the manifest declares no feature "x"');
  });

  it('the activation report: one row per engine and per feature, its state now, from the manifests and the configuration only', () => {
    const rows = activationReport({ disabled: [], env: {} });
    expect(rows.map((r) => r.id)).toEqual([...ENGINES.map((e) => e.id).slice(0, 3), 'character/production-appearance', 'character/locomotion', ...ENGINES.map((e) => e.id).slice(3)]);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.story).toMatchObject({ switch: 'always', state: 'on', production: true });
    expect(by.models).toMatchObject({ switch: 'engines-config', state: 'on', production: true });
    expect(by.cycles).toMatchObject({ switch: 'render-config', state: cyclesEnabled({}) ? 'on (config/render.json backends.cycles.enabled)' : 'off', production: true });
    expect(by.motion).toEqual({
      id: 'motion',
      switch: 'run-mode',
      how: "runs only in a run mode asked for with a command's --mode or FAE_MOTION (default disabled)",
      state: 'disabled (default)',
      production: false,
      gate: 'docs/motion/README.md',
    });
    expect(by['character/production-appearance']).toMatchObject({ switch: 'constant', state: 'off', production: false, gate: 'docs/character-system/PRODUCTION_APPEARANCE.md' });
    // the sixth mechanism: locomotion 2.0.0 is on in production, for every production the pin does not name
    expect(by['character/locomotion']).toEqual({
      id: 'character/locomotion',
      switch: 'production-pin',
      how: 'runs locomotion 2.0.0; pinned to 1.0.0: archive-001-the-last-signal, archive-002-the-unsent-reply, archive-003-the-third-signature (src/core/locomotion-pin.ts, narrowed by the owner only)',
      state: 'on',
      production: true,
    });
    expect(rows.filter((r) => r.production === false).map((r) => r.id)).toEqual(['character/production-appearance', 'physics', 'deformation', 'motion', 'character-detail']);

    const env = { FAE_CYCLES: '1', FAE_MOTION: ' validation ', FAE_DEFORMATION: 'production-opt-in', FAE_GARMENT_PHYSICS: 'on' };
    const now = Object.fromEntries(activationReport({ disabled: ['models'], env, render: { backends: { cycles: { enabled: false } } } }).map((r) => [r.id, r.state]));
    expect(now.models).toBe('off (config/engines.json "disabled")');
    expect(now.cycles).toBe('on (FAE_CYCLES=1)');
    expect(now.motion).toBe('validation (FAE_MOTION)');
    expect(now.deformation).toBe("refused at run time: FAE_DEFORMATION: production use cannot be switched on from the environment; it needs the project's own opt-in");
    expect(now.physics).toBe('refused at run time: FAE_GARMENT_PHYSICS: unknown mode "on" (disabled, preview, validation, production-opt-in)');
    expect(activationReport({ env: {}, render: { backends: { cycles: { enabled: true } } } }).find((r) => r.id === 'cycles')!.state).toBe('on (config/render.json backends.cycles.enabled)');
    expect(() => activationReport({ env: {}, render: { backends: {} } })).toThrow('cycles: config/render.json has no boolean backends.cycles.enabled');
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
