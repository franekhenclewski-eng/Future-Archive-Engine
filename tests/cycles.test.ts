import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { loadRenderConfig, cyclesEnabled, RenderConfig, type RenderBackendName } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { SceneContract, SCENE_CONTRACT_VERSION } from '../src/core/scene-contract.js';
import {
  PY_DIR,
  chooseDevice,
  cyclesBlockers,
  cyclesSourceFiles,
  identityAssetName,
  parseBlenderVersion,
  profileFor,
  renderSize,
  resolveCharacters,
  versionAtLeast,
} from '../src/engines/cycles/index.js';
import { backendChecks, backendIssues, cyclesCandidates, planBackends } from '../src/pipeline/backends.js';
import { specIssues } from '../src/pipeline/spec-issues.js';
import { BODY, BODY_SOURCE, measuredBody, reachIssues } from '../src/pipeline/staging.js';
import { MEASUREMENTS_FILE, loadMeasurements, measuredCharacters, staleMeasurements } from '../src/pipeline/reference-measurements.js';
import { castCharacter, characters, identityHash } from '../src/engines/character/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { diskSummary, estimateFilm, loadBenchmarks, type RenderBenchmarks } from '../src/pipeline/estimate.js';
import { projectDir } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import { clone, loadArchive001 } from './helpers.js';

const TESTBED = 'testbed-hybrid-control';
const loadTestbed = (id = TESTBED): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(id), 'project.json'), 'utf8')));
/** The testbed with S01 and S02 naming no backend (they take backends.default) and S03 asking for Three.js. */
const inheritsDefault = (): ProductionSpec => {
  const s = clone(loadTestbed());
  delete s.shots[1].render;
  s.shots[2].render = { backend: 'threejs' };
  return s;
};
const quiet = new Logger('test', { quiet: true });

describe('testbeds', () => {
  it('resolve after projects/, and films keep their own directory', () => {
    expect(projectDir(TESTBED)).toMatch(/testbeds[/\\]testbed-hybrid-control$/);
    expect(projectDir('archive-001-the-last-signal')).toMatch(/projects[/\\]archive-001-the-last-signal$/);
    expect(projectDir('does-not-exist')).toMatch(/projects[/\\]does-not-exist$/); // new projects are created in projects/
  });
});

describe('cycles: configuration and profiles', () => {
  const cfg = loadRenderConfig();

  it('ships switched off, with Three.js as the default backend', async () => {
    expect(cfg.backends.cycles.enabled).toBe(false);
    expect(cyclesEnabled({})).toBe(false);
    expect(cyclesEnabled({ FAE_CYCLES: '1' })).toBe(true);
    expect(cyclesEnabled({ FAE_CYCLES: '0' })).toBe(false);
    // the committed default: a shot that names no backend is drawn by Three.js even with the Cycles flag on, and
    // nothing is nominated for Cycles (so nothing falls back)
    const plan = await planBackends(inheritsDefault(), 'draft', quiet, { FAE_CYCLES: '1' });
    expect(plan).toEqual({ shots: { S01: { backend: 'threejs' }, S02: { backend: 'threejs' }, S03: { backend: 'threejs' } }, fallbacks: [] });
  });

  it('maps every run quality to a defined profile, cheapest for draft', () => {
    const d = profileFor(cfg, 'draft');
    const p = profileFor(cfg, 'preview');
    const f = profileFor(cfg, 'final');
    expect([d.name, p.name, f.name]).toEqual(['draft', 'review', 'production']);
    expect(d.spec.samples).toBeLessThanOrEqual(p.spec.samples);
    expect(p.spec.samples).toBeLessThanOrEqual(f.spec.samples);
    expect(d.spec.resolutionScale).toBeLessThanOrEqual(f.spec.resolutionScale);
  });

  it('refuses a quality mapped to an undefined profile', () => {
    // the schema already rejects this; profileFor must still not return undefined for a hand-built config
    const broken = { ...clone(cfg), cycles: { ...clone(cfg.cycles), qualityToProfile: { draft: 'nope', preview: 'review', final: 'production' } } } as unknown as RenderConfig;
    expect(RenderConfig.safeParse(broken).success).toBe(false);
    expect(() => profileFor(broken, 'draft')).toThrow(/not defined/);
  });

  it('render sizes are even and scaled', () => {
    expect(renderSize(1080, 1920, { ...profileFor(cfg, 'draft').spec, resolutionScale: 0.3 })).toEqual({ width: 324, height: 576 });
    const s = renderSize(1080, 1920, { ...profileFor(cfg, 'draft').spec, resolutionScale: 0.333 });
    expect(s.width % 2).toBe(0);
    expect(s.height % 2).toBe(0);
  });
});

describe('cycles: Blender version and device choice', () => {
  it('parses Blender --version output', () => {
    expect(parseBlenderVersion('Blender 4.5.17 LTS\n\tbuild date: ...')).toBe('4.5.17');
    expect(parseBlenderVersion('Blender 4.2')).toBe('4.2.0');
    expect(parseBlenderVersion('not blender')).toBeNull();
  });

  it('compares versions numerically', () => {
    expect(versionAtLeast('4.5.17', '4.2.0')).toBe(true);
    expect(versionAtLeast('4.2.0', '4.2.0')).toBe(true);
    expect(versionAtLeast('4.10.0', '4.9.9')).toBe(true);
    expect(versionAtLeast('3.6.9', '4.2.0')).toBe(false);
  });

  it('picks the preferred GPU backend, else the CPU; refuses an explicit GPU without one', () => {
    const none = { gpus: [] };
    const both = {
      gpus: [
        { backend: 'CUDA', name: 'card' },
        { backend: 'OPTIX', name: 'card' },
      ],
    };
    expect(chooseDevice('auto', none)).toBe('cpu');
    expect(chooseDevice('auto', both)).toBe('gpu:OPTIX');
    expect(chooseDevice('cpu', both)).toBe('cpu');
    expect(chooseDevice('gpu', { gpus: [{ backend: 'HIP', name: 'card' }] })).toBe('gpu:HIP');
    expect(() => chooseDevice('gpu', none)).toThrow(/no GPU/);
  });
});

describe('cycles: which shots it may draw', () => {
  it('the testbed asks for Cycles on S02 and S03 and nothing blocks them', () => {
    const spec = loadTestbed();
    expect(spec.shots.filter((s) => s.render?.backend === 'cycles').map((s) => s.id)).toEqual(['S02', 'S03']);
    for (const s of spec.shots) expect(cyclesBlockers(spec, s)).toEqual(s.id === 'S01' ? ['operator: actions not implemented in the Blender acting library: operate'] : []);
  });

  it('switched off, every requested shot falls back with the reason', () => {
    const spec = loadTestbed();
    const off = cyclesCandidates(spec, false, 'threejs');
    expect(off.wanted).toEqual([]);
    expect(Object.keys(off.refused)).toEqual(['S02', 'S03']);
    expect(off.refused.S02).toMatch(/switched off/);
    expect(cyclesCandidates(spec, true, 'threejs')).toEqual({ wanted: ['S02', 'S03'], refused: {} });
  });

  it('a shot that names no backend takes backends.default; an explicit render.backend wins', () => {
    const s = inheritsDefault();
    expect(cyclesCandidates(s, true, 'threejs')).toEqual({ wanted: [], refused: {} });
    const on = cyclesCandidates(s, true, 'cycles');
    expect(on.wanted).toEqual(['S02']);
    expect(Object.keys(on.refused)).toEqual(['S01']); // inherits Cycles, but its action is not in the Blender library
    expect(on.refused.S01).toMatch(/not supported by the Cycles backend: .*operate/);
    const off = cyclesCandidates(s, false, 'cycles');
    expect(off.wanted).toEqual([]);
    expect(Object.keys(off.refused)).toEqual(['S01', 'S02']);
    expect(off.refused.S02).toMatch(/switched off/);
  });

  it('refuses characters without a cinematic build, unknown actions and unbuilt props', () => {
    const spec = loadArchive001(); // legacy cast: no cinematic build
    const shot = spec.shots.find((s) => s.characters.length)!;
    expect(cyclesBlockers(spec, shot).join(' ')).toMatch(/no cinematic build/);
    const tb = loadTestbed();
    const s = clone(tb.shots[1]);
    s.characters[0].holding = 'flashlight';
    s.characters[0].actions.push({ clip: 'examine', start: 1 } as (typeof s.characters)[0]['actions'][0]);
    s.characters[0].actions.push(clone(s.characters[0].actions[0]));
    const b = cyclesBlockers(tb, s).join(' | ');
    expect(b).toMatch(/examine/);
    expect(b).toMatch(/flashlight/);
    // locomotion 2.0.0: the shared plan chains any number of walks (one planned walk per shot was the 1.x limit)
    expect(b).not.toMatch(/more than one walk/);
  });

  it('the validator warns about a requested shot the backend cannot draw', () => {
    const s = loadTestbed();
    s.shots[0].render = { backend: 'cycles' };
    const issues = backendIssues(s).filter((i) => !/the picture changes/.test(i.message));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'warning', shot: 'S01' });
    expect(issues[0].message).toMatch(/operate/);
  });

  it('the validator warns when a film mixes ungraded Cycles shots with Three.js shots', () => {
    const mix = (s: ProductionSpec) => backendIssues(s).filter((i) => /the picture changes/.test(i.message));
    const spec = loadTestbed(); // S01 by Three.js, S02 and S03 by Cycles, no look
    expect(backendIssues(spec)).toEqual([
      {
        severity: 'warning',
        shot: 'S02',
        message:
          'with Cycles on, it draws S02, S03 without a graded look (AgX, no grade) and Three.js draws S01: the picture changes at the cut. Give the Cycles shots a look with a grade, or draw the film with one renderer',
      },
    ]);
    // one renderer, or one graded look for the Cycles shots, is one picture; a look without a grade is not
    expect(mix({ ...spec, shots: spec.shots.slice(1) })).toEqual([]);
    expect(mix({ ...spec, shots: spec.shots.map((s) => ({ ...s, render: { backend: 'threejs' } })) })).toEqual([]);
    expect(mix({ ...spec, look: { preset: 'lab-clean@1.1.0' } })).toEqual([]);
    expect(mix({ ...spec, shots: spec.shots.map((s) => (s.id === 'S02' ? { ...s, look: { preset: 'lab-clean@1.1.0' } } : s)) })[0].message).toMatch(/^with Cycles on, it draws S03 without/);
    expect(mix({ ...spec, look: { lighting: 'laboratory@1.1.0' } })).toHaveLength(1);
    // regression: a look that does not exist is an error of the story validator, and this check threw before anybody saw it
    for (const look of [{ preset: 'no-such-look@1.0.0' }, { lighting: 'no-such-rig@1.0.0' }]) {
      expect(mix({ ...spec, look })).toEqual([]);
      expect(specIssues({ ...spec, look }).filter((i) => i.severity === 'error')[0]?.message).toMatch(/no-such-/);
    }
    // a Cycles shot that Three.js has to draw instead leaves the film in one hand
    const refused = clone(spec);
    refused.shots = [refused.shots[0], { ...clone(refused.shots[0]), id: 'S02', render: { backend: 'cycles' } }];
    expect(mix(refused)).toEqual([]);
  });

  it('no existing film asks for Cycles', () => {
    for (const d of fs.readdirSync(path.join(import.meta.dirname, '..', 'projects'))) {
      const f = path.join(import.meta.dirname, '..', 'projects', d, 'project.json');
      if (!fs.existsSync(f)) continue;
      const spec = parseProductionSpec(JSON.parse(fs.readFileSync(f, 'utf8')));
      expect(spec.shots.filter((s) => s.render?.backend).map((s) => s.id)).toEqual([]);
    }
  });
});

describe('cycles: shot cache key', () => {
  it('leaves Three.js keys unchanged and separates backends', () => {
    const spec = loadTestbed();
    const plain = visualShotKey(spec, 'S02', 'rt', 'draft');
    expect(visualShotKey(spec, 'S02', 'rt', 'draft', undefined)).toBe(plain);
    const a = visualShotKey(spec, 'S02', 'rt', 'draft', { backend: 'cycles', source: 'a', profile: { name: 'draft' } });
    const b = visualShotKey(spec, 'S02', 'rt', 'draft', { backend: 'cycles', source: 'b', profile: { name: 'draft' } });
    expect(a).not.toBe(plain);
    expect(a).not.toBe(b);
  });
  it('keys production renders on the static import closure of render_contract.py, not on parity-only code', () => {
    const files = cyclesSourceFiles();
    for (const f of ['render_contract.py', 'builder.py', 'acting.py', 'locomotion.py', 'legs.py', 'materials.py', 'identities.json']) expect(files).toContain(f);
    // parity-only modules are loaded by name (importlib) and only with FAE_PARITY_PASSES
    expect(files).not.toContain('parity.py');
    expect(files).not.toContain('pose_source.py');
    const contract = fs.readFileSync(path.join(PY_DIR, 'render_contract.py'), 'utf8');
    expect(contract).not.toMatch(/^\s*(import|from)\s+(parity|pose_source)\b/m);
    expect(contract).toMatch(/importlib\.import_module\('parity'\)/);
    expect(contract).toMatch(/if os\.environ\.get\('FAE_PARITY_PASSES'\):\s*\n\s*parity = importlib/);
  });

  it('follows imports transitively, at any indentation and in every form', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-py-'));
    fs.writeFileSync(path.join(dir, 'main.py'), 'import a, b as bee\nfrom c import x\ndef f():\n    import d\nmod = importlib.import_module("e")\n');
    for (const m of ['a', 'b', 'c', 'e', 'unused']) fs.writeFileSync(path.join(dir, `${m}.py`), '');
    fs.writeFileSync(path.join(dir, 'd.py'), 'from a import y\nimport f2\n');
    fs.writeFileSync(path.join(dir, 'f2.py'), '');
    fs.writeFileSync(path.join(dir, 'data.json'), '{}');
    expect(cyclesSourceFiles(dir, 'main.py')).toEqual(['a.py', 'b.py', 'c.py', 'd.py', 'data.json', 'f2.py', 'main.py']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('cycles: scene contract characters', () => {
  it('resolves anchors, identity and the per-frame locomotion plan', () => {
    const spec = loadTestbed();
    const timeline = buildTimeline(spec);
    const shot = spec.shots.find((s) => s.id === 'S02')!;
    const frames = timeline.shots.find((t) => t.id === 'S02')!.renderFrames;
    const [c] = resolveCharacters(spec, shot, frames);
    expect(c.characterId).toBe('researcher-hb04');
    expect(c.identityHash).toMatch(/^[0-9a-f]{16}$/);
    const lf = c.locomotion.frames;
    expect(lf).toHaveLength(frames);
    expect(lf[0].root[2]).toBeCloseTo(5.3, 1);
    const last = lf[frames - 1];
    expect(last.root[2]).toBeLessThan(4); // walked from z 5.3 towards the first waypoint [2, 0.7, 3.4]
    expect(lf.some((t) => t.walking)).toBe(true);
    const s3 = spec.shots.find((s) => s.id === 'S03')!;
    const sec = resolveCharacters(spec, s3, 10).find((x) => x.cast === 'security')!;
    expect(sec.actions.find((a) => a.type === 'point')!.target).toEqual([0, 2.42, -9.8]); // mainDisplay anchor
  });

  it('a contract built from those characters parses at the current version', () => {
    const spec = loadTestbed();
    const shot = spec.shots.find((s) => s.id === 'S03')!;
    const chars = resolveCharacters(spec, shot, 2);
    const sample = {
      camera: { position: [0, 1.6, 0], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 3, fStop: 2.8 },
      lights: [{ id: 'L0:key', type: 'spot', color: [1, 1, 1], intensity: 40, position: [0, 3, 0], direction: [0, -1, 0], angle: 0.6, penumbra: 0.4, distance: 0, castShadow: true }],
      exposure: 1.35,
      background: [0, 0, 0],
      fogDensity: 0.01,
    };
    const contract = SceneContract.parse({
      contractVersion: SCENE_CONTRACT_VERSION,
      project: spec.id,
      shot: shot.id,
      fps: 30,
      frames: 2,
      width: 1080,
      height: 1920,
      environment: { template: 'control-center', params: {}, setFile: 'set.glb', setSha256: 'x', setFrame: 0, space: 'interior' },
      lighting: { preset: 'operations' },
      samples: [0, 1].map((frame) => ({ frame, ...sample })),
      characters: chars,
      profile: profileFor(loadRenderConfig(), 'draft'),
      device: 'cpu',
      seed: 1,
    });
    expect(contract.characters.map((c) => c.cast)).toEqual(['operator', 'security']);
  });
});

describe('render estimate', () => {
  const bench: RenderBenchmarks = {
    machine: 'test',
    measuredAt: '2026-12-04',
    gpuAssumption: { speedup: 10, basis: 'assumed' },
    costs: [
      { backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, source: 't' },
      { backend: 'cycles', quality: 'draft', secondsPerFrame: 5, buildSeconds: 60, characters: 2, pixels: 324 * 576, samples: 8, source: 't' },
    ],
  };

  it('marks benchmark-based, measured and theoretical numbers separately', () => {
    const spec = loadTestbed();
    const draft = estimateFilm(spec, { quality: 'draft', cyclesOn: true, bench });
    expect(draft.shots.map((s) => [s.shot, s.backend, s.basis])).toEqual([
      ['S01', 'threejs', 'measured (benchmark)'],
      ['S02', 'cycles', 'measured (benchmark)'],
      ['S03', 'cycles', 'measured (benchmark)'],
    ]);
    const s2 = draft.shots[1];
    expect(s2.seconds).toBe(Math.round(s2.frames * 5 + 30)); // one character: half the two-character build
    // preview: no Cycles measurement → scaled by pixels × samples, labelled theoretical
    const prev = estimateFilm(spec, { quality: 'preview', cyclesOn: true, bench });
    expect(prev.shots[1].basis).toBe('theoretical');
    expect(prev.shots[0].basis).toBe('unknown');
    expect(prev.totalSeconds).toBeNull();
    // GPU is never "measured" here
    const gpu = estimateFilm(spec, { quality: 'draft', cyclesOn: true, device: 'gpu', bench });
    expect(gpu.shots[1].basis).toBe('theoretical');
    expect(gpu.shots[1].seconds!).toBeLessThan(s2.seconds!);
    expect(gpu.assumptions.join(' ')).toMatch(/GPU/);
    // a shot already rendered here with the same backend wins
    const m = estimateFilm(spec, { quality: 'draft', cyclesOn: true, bench, measured: { S03: { backend: 'cycles', frames: 90, seconds: 400, msPerFrame: 4400 } } });
    expect(m.shots[2]).toMatchObject({ basis: 'measured (this shot)', seconds: 400 });
    // flag off: everything Three.js
    expect(estimateFilm(spec, { quality: 'draft', cyclesOn: false, bench }).shots.every((s) => s.backend === 'threejs')).toBe(true);
  });

  it('reports a disk size no measurement backs as unknown, never as 0 MB', () => {
    const spec = loadTestbed();
    const threejsDraft = { backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, mp4BytesPerSecond: 1_000_000, source: 't' } as const;
    const cyclesDraft = { backend: 'cycles', quality: 'draft', secondsPerFrame: 5, buildSeconds: 60, characters: 2, pixels: 324 * 576, samples: 8, mp4BytesPerSecond: 200_000, source: 't' } as const;
    const sized: RenderBenchmarks = {
      ...bench,
      costs: [threejsDraft, { backend: 'threejs', quality: 'preview', secondsPerFrame: 0.5, buildSeconds: 0, source: 't' }, { ...cyclesDraft, frameBytes: 200_000 }],
    };
    const seconds = (shot: string) => spec.shots.find((s) => s.id === shot)!.duration;
    // every size measured: the MP4 rate × the shot's length, plus the PNG frames of a Cycles shot
    const draft = estimateFilm(spec, { quality: 'draft', cyclesOn: true, bench: sized });
    const expected = draft.shots.map((s) => (s.backend === 'cycles' ? 200_000 * seconds(s.shot) + 200_000 * s.frames : 1_000_000 * seconds(s.shot)));
    expect(draft.shots.map((s) => s.diskBytes)).toEqual(expected);
    expect(draft.diskBytes).toBe(expected.reduce((a, b) => a + b, 0));
    expect(diskSummary(draft)).toBe(`${(draft.diskBytes! / 1e6).toFixed(0)} MB`);
    // the time is measured at preview, the size is not: unknown, not 0 MB
    const preview = estimateFilm(spec, { quality: 'preview', cyclesOn: false, bench: sized });
    expect(preview.shots.map((s) => s.diskBytes)).toEqual([null, null, null]);
    expect(preview.diskBytes).toBeNull();
    expect(diskSummary(preview)).toBe('unknown: no size measured for threejs at preview (S01, S02, S03)');
    // Cycles at a profile nobody measured: the sizes of the measured (draft) profile are not this one's
    expect(estimateFilm(spec, { quality: 'preview', cyclesOn: true, bench: sized }).shots[1]).toMatchObject({ basis: 'theoretical', diskBytes: null });
    // a Cycles shot without measured frame sizes is unknown, not counted as its MP4 alone; the known part is reported
    const partial = estimateFilm(spec, { quality: 'draft', cyclesOn: true, bench: { ...bench, costs: [threejsDraft, cyclesDraft] } });
    expect(partial.shots.map((s) => s.diskBytes)).toEqual([1_000_000 * seconds('S01'), null, null]);
    expect(partial.diskBytes).toBeNull();
    expect(diskSummary(partial)).toBe(`unknown: no size measured for cycles at draft (S02, S03); the other shots ${((1_000_000 * seconds('S01')) / 1e6).toFixed(0)} MB`);
  });

  it('the committed benchmark file parses', () => {
    expect(loadBenchmarks().costs.length).toBeGreaterThan(0);
  });
});

describe('backends.default (config/render.json) decides for shots that name no backend', () => {
  /** backends.ts, estimate.ts and shot-qc.ts loaded against the committed render config with only backends.default changed. */
  async function withDefault(backend: RenderBackendName) {
    vi.resetModules();
    vi.doMock('../src/core/config.js', async (importOriginal) => {
      const real = await importOriginal<typeof import('../src/core/config.js')>();
      return {
        ...real,
        loadRenderConfig: (dir?: string) => {
          const cfg = real.loadRenderConfig(dir);
          return { ...cfg, backends: { ...cfg.backends, default: backend } };
        },
      };
    });
    try {
      return { ...(await import('../src/pipeline/backends.js')), ...(await import('../src/pipeline/estimate.js')), ...(await import('../src/pipeline/shot-qc.js')) };
    } finally {
      vi.doUnmock('../src/core/config.js');
    }
  }
  const byShot = (shots: Array<{ shot: string; backend: string }>) => Object.fromEntries(shots.map((s) => [s.shot, s.backend]));
  const bench: RenderBenchmarks = {
    machine: 'test',
    measuredAt: '2026-12-14',
    gpuAssumption: { speedup: 10, basis: 'assumed' },
    costs: [
      { backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, source: 't' },
      { backend: 'cycles', quality: 'draft', secondsPerFrame: 5, buildSeconds: 60, characters: 1, source: 't' },
    ],
  };

  it('"cycles" with the flag off: each shot that names no backend falls back to Three.js with the reason', async () => {
    const { planBackends: plan } = await withDefault('cycles');
    const p = await plan(inheritsDefault(), 'draft', quiet, {});
    expect(p.shots).toEqual({
      S01: { backend: 'threejs', fallback: expect.stringMatching(/switched off/) },
      S02: { backend: 'threejs', fallback: expect.stringMatching(/switched off/) },
      S03: { backend: 'threejs' },
    });
    expect(p.fallbacks).toHaveLength(2);
  });

  it('"cycles" with the flag on: shots that name no backend are nominated for Cycles', async () => {
    const { planBackends: plan } = await withDefault('cycles');
    // FAE_BLENDER names a missing binary, so the nominated shot stops at the Blender step without starting Blender
    const p = await plan(inheritsDefault(), 'draft', quiet, { FAE_CYCLES: '1', FAE_BLENDER: '/nonexistent/blender' });
    expect(p.shots).toEqual({
      S01: { backend: 'threejs', fallback: expect.stringMatching(/not supported by the Cycles backend: .*operate/) },
      S02: { backend: 'threejs', fallback: expect.stringMatching(/no usable Blender .*FAE_BLENDER/) },
      S03: { backend: 'threejs' },
    });
  });

  it('"threejs": nothing is nominated, whatever the flag', async () => {
    const { planBackends: plan, estimateFilm: estimate } = await withDefault('threejs');
    for (const env of [{}, { FAE_CYCLES: '1' }])
      expect(await plan(inheritsDefault(), 'draft', quiet, env)).toEqual({ shots: { S01: { backend: 'threejs' }, S02: { backend: 'threejs' }, S03: { backend: 'threejs' } }, fallbacks: [] });
    expect(byShot(estimate(inheritsDefault(), { quality: 'draft', cyclesOn: true, bench }).shots)).toEqual({ S01: 'threejs', S02: 'threejs', S03: 'threejs' });
  });

  it('fae estimate and fae validate follow the same default', async () => {
    const { estimateFilm: estimate, backendIssues: issues } = await withDefault('cycles');
    expect(byShot(estimate(inheritsDefault(), { quality: 'draft', cyclesOn: true, bench }).shots)).toEqual({ S01: 'threejs', S02: 'cycles', S03: 'threejs' });
    expect(byShot(estimate(inheritsDefault(), { quality: 'draft', cyclesOn: false, bench }).shots)).toEqual({ S01: 'threejs', S02: 'threejs', S03: 'threejs' });
    expect(issues(inheritsDefault())).toEqual([
      { severity: 'warning', shot: 'S01', message: expect.stringMatching(/^backends\.default "cycles" → Three\.js: not supported .*operate/) },
      { severity: 'warning', shot: 'S02', message: expect.stringMatching(/^with Cycles on, it draws S02 without a graded look .*Three\.js draws S01, S03/) },
    ]);
    // an explicit request keeps its own wording
    const s = inheritsDefault();
    s.shots[0].render = { backend: 'cycles' };
    expect(issues(s)[0].message).toMatch(/^render\.backend "cycles" → Three\.js/);
  });

  it('production shot QC judges a shot that names no backend by the same default', async () => {
    // regression: shot QC read only render.backend, so a shot Cycles drew through backends.default was judged as
    // Three.js frames (fireflies classed as content instead of path-tracing noise)
    const analysis = { width: 360, height: 640 };
    const renderers = async (backend: RenderBackendName) => {
      const { shotQcContext: ctx } = await withDefault(backend);
      const s = inheritsDefault();
      return Object.fromEntries(s.shots.map((shot) => [shot.id, ctx(s, shot.id, 0, 'draft', analysis).renderer]));
    };
    expect(await renderers('cycles')).toEqual({ S01: 'cycles', S02: 'cycles', S03: 'threejs' });
    expect(await renderers('threejs')).toEqual({ S01: 'threejs', S02: 'threejs', S03: 'threejs' });
  });

  it('production shot QC judges a shot that fell back by the backend that drew it, not by the default it asked for', async () => {
    // regression (Graphify review 15, R15-2): the renderer came from the request alone, so a shot that asked for Cycles
    // through backends.default and fell back was judged as Cycles frames although Three.js drew it
    const analysis = { width: 360, height: 640 };
    const { planBackends: plan, shotQcContext: ctx } = await withDefault('cycles');
    const s = inheritsDefault();
    const p = await plan(s, 'draft', quiet, {}); // the Cycles flag is off: S01 and S02 fall back to Three.js
    expect(p.fallbacks.map((f) => f.split(':')[0])).toEqual(['S01', 'S02']);
    const judged = (drawn: (id: string) => 'threejs' | 'cycles' | undefined) => Object.fromEntries(s.shots.map((shot) => [shot.id, ctx(s, shot.id, 0, 'draft', analysis, drawn(shot.id)).renderer]));
    expect(judged((id) => p.shots[id].backend)).toEqual({ S01: 'threejs', S02: 'threejs', S03: 'threejs' });
    // what drew the shot wins over what it asked for; without it (no record of the run), the request decides as before
    expect(judged(() => 'cycles')).toEqual({ S01: 'cycles', S02: 'cycles', S03: 'cycles' });
    expect(judged(() => undefined)).toEqual({ S01: 'cycles', S02: 'cycles', S03: 'threejs' });
  });
});

describe('production shot QC: the backend that drew each shot', () => {
  /** Isolated bright pixels on a dark frame: path-tracing fireflies from Cycles, content (stars) from Three.js. */
  const stars = (width: number, height: number) => {
    const data = new Uint8Array(width * height * 3).fill(20);
    for (let y = 5; y < height; y += 12) for (let x = 5; x < width; x += 12) data.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
    return { width, height, data };
  };

  it('classes isolated bright pixels in a shot that fell back to Three.js as content, by the shot state of the run', async () => {
    // regression (Graphify review 15, R15-2): runShotQc never saw the run's shot state, so S02 and S03, which ask for
    // Cycles (render.backend) and fall back with the committed config (the Cycles flag off), were judged as Cycles
    // frames: their isolated bright pixels were path-tracing fireflies (anomaly) although Three.js drew them
    vi.resetModules();
    vi.doMock('../src/lib/media/image.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../src/lib/media/image.js')>()),
      readFramesRgb: async (_file: string, o: { width: number; height: number }) => [0, 1, 2].map(() => stars(o.width, o.height)),
    }));
    let runShotQc: typeof import('../src/pipeline/shot-qc.js').runShotQc;
    try {
      ({ runShotQc } = await import('../src/pipeline/shot-qc.js'));
    } finally {
      vi.doUnmock('../src/lib/media/image.js');
    }
    const spec = loadTestbed();
    const plan = await planBackends(spec, 'draft', quiet, {});
    expect(plan.fallbacks.map((f) => f.split(':')[0])).toEqual(['S02', 'S03']);
    // the shot state the render stage writes: backend, and the fallback reason (shot-render.ts)
    const states = Object.fromEntries(Object.entries(plan.shots).map(([id, b]) => [id, { backend: b.backend, ...(b.backend === 'threejs' && b.fallback ? { fallback: b.fallback } : {}) }]));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-shot-qc-'));
    try {
      const files = spec.shots.map((s) => {
        const f = path.join(dir, `${s.id}.mp4`);
        fs.writeFileSync(f, '');
        return f;
      });
      const fireflies = async (records: Record<string, { backend?: 'threejs' | 'cycles' }>) =>
        Object.fromEntries(Object.entries(await runShotQc(spec, files, 'draft', records)).map(([id, r]) => [id, r.findings.find((f) => f.check === 'fireflies')?.class]));
      expect(await fireflies(states)).toEqual({ S01: 'artistic', S02: 'artistic', S03: 'artistic' });
      // the same frames from a shot Cycles drew are path-tracing fireflies
      expect(await fireflies({ ...states, S03: { backend: 'cycles' } })).toEqual({ S01: 'artistic', S02: 'artistic', S03: 'anomaly' });
      // a record written before the hybrid pipeline names no backend: Three.js drew it
      expect(await fireflies({ S01: {}, S02: {}, S03: {} })).toEqual({ S01: 'artistic', S02: 'artistic', S03: 'artistic' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('backend QC checks', () => {
  const spec = loadTestbed();
  const hashes = (shot: string) =>
    Object.fromEntries(spec.shots.find((s) => s.id === shot)!.characters.map((c) => [c.cast, identityHash(characters[spec.cast.find((m) => m.id === c.cast)!.character])]));

  it('pass when every shot got its backend, identities match and hands reached', () => {
    const r = backendChecks(spec, {
      S01: { backend: 'threejs' },
      S02: { backend: 'cycles', cycles: { identities: hashes('S02'), contactMaxMm: null, warnings: [] } },
      S03: { backend: 'cycles', cycles: { identities: hashes('S03'), contactMaxMm: 4.2, warnings: [] } },
    });
    expect(Object.fromEntries(r.map((c) => [c.id, c.status]))).toEqual({ 'render-backends': 'pass', 'cycles-identity': 'pass', 'cycles-contact': 'pass', 'cycles-adapter': 'pass' });
  });

  it('flag fallbacks, identity drift, missed contacts and adapter warnings', () => {
    const r = backendChecks(spec, {
      S01: { backend: 'threejs' },
      S02: { backend: 'threejs', fallback: 'switched off' },
      S03: { backend: 'cycles', cycles: { identities: { ...hashes('S03'), security: 'deadbeefdeadbeef' }, contactMaxMm: 185.1, warnings: ['operator: press target out of reach'] } },
    });
    const by = Object.fromEntries(r.map((c) => [c.id, c]));
    expect(by['render-backends'].status).toBe('warn');
    expect(by['render-backends'].detail).toMatch(/S02: switched off/);
    expect(by['cycles-identity'].status).toBe('fail');
    expect(by['cycles-contact'].status).toBe('fail');
    expect(by['cycles-adapter'].status).toBe('warn');
  });

  // regression: 10 mm, twice the owner's limit for an IK contact, passed: an operator pressed 8.6 mm beside the button
  it('hands reach their targets within the limit of every IK contact, 5 mm', () => {
    const status = (contactMaxMm: number) =>
      backendChecks(spec, { S03: { backend: 'cycles', cycles: { identities: hashes('S03'), contactMaxMm, warnings: [] } } }).find((c) => c.id === 'cycles-contact')!.status;
    expect([status(5), status(5.1), status(8.6)]).toEqual(['pass', 'warn', 'warn']);
  });

  it('a film without Cycles gets only the backend summary', () => {
    expect(backendChecks(loadArchive001(), {}).map((c) => [c.id, c.status])).toEqual([['render-backends', 'pass']]);
  });

  it('a cast member with a generated body is checked against the definition drawn (castCharacter), not the library one', () => {
    const gen = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir('testbed-generated-body'), 'project.json'), 'utf8')));
    const of = (pick: (cast: string) => string) => (shot: string) => Object.fromEntries(gen.shots.find((s) => s.id === shot)!.characters.map((c) => [c.cast, pick(c.cast)]));
    const drawn = of((cast) => identityHash(castCharacter(gen, cast)!));
    const library = of((cast) => identityHash(characters[gen.cast.find((m) => m.id === cast)!.character]));
    const record = (ids: (shot: string) => Record<string, string>) =>
      Object.fromEntries(gen.shots.map((s) => [s.id, { backend: 'cycles' as const, cycles: { identities: ids(s.id), contactMaxMm: null, warnings: [] } }]));
    const identity = (ids: (shot: string) => Record<string, string>) => backendChecks(gen, record(ids)).find((c) => c.id === 'cycles-identity')!;
    // the builder writes the hash of the definition it built: the generated body's for operator and security
    expect(identity(drawn).status, identity(drawn).detail).toBe('pass');
    // a library-body asset drawn for a member whose spec asks for a generated body is the drift
    const drift = identity(library);
    expect(drift.status).toBe('fail');
    expect(drift.detail).toMatch(/S02 operator/);
    expect(drift.detail).toMatch(/S03 security/);
    expect(drift.detail).not.toMatch(/S01/);
  });
});

describe('staging: reach', () => {
  /** The testbed with the operator of S03 on his feet at the desk, as he was staged until he got his stool. */
  const standingPress = (clip: 'press' | 'operate' = 'press'): ProductionSpec => {
    const s = clone(loadTestbed());
    const op = s.shots[2].characters.find((c) => c.cast === 'operator')!;
    op.at = [0.8, 0, -4.45];
    op.actions = op.actions.filter((a) => a.clip !== 'sit');
    Object.assign(
      op.actions.find((a) => a.clip === 'press')!,
      { clip, target: [0.8, 0.815, -4.83] },
    );
    return s;
  };

  /** S03 alone: the operator of S01 stands at a desk that he does not reach, which has a test of its own. */
  const deskIssues = (s: ProductionSpec) => reachIssues(s).filter((i) => i.shot === 'S03');

  it('a standing press on a 0.79 m desk is out of reach with the measured rig, as the Cycles adapter reported', () => {
    const issues = deskIssues(standingPress());
    // S03: the adapter measured the target 0.74 m from the shoulder against a 0.74 m reach and drew the fingertip
    // 75 mm short; the validator must not call that reachable
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'warning', shot: 'S03' });
    expect(issues[0].message).toMatch(/operator \(1\.79 m\): press target is 0\.7\d m .* reaches about 0\.74 m — the shoulder is 0\.6\d m above it, too low to reach standing/);
  });

  it('a target at standing height is within reach; moving the operator back is reported', () => {
    const s = standingPress();
    const op = s.shots[2].characters.find((c) => c.cast === 'operator')!;
    const press = op.actions.find((a) => a.clip === 'press')!;
    press.target = [0.8, 1.15, -4.85];
    expect(deskIssues(s)).toEqual([]);
    op.at = [0.8, 0, -3.9];
    expect(deskIssues(s)).toHaveLength(1);
  });

  it('two hands that operate a panel are checked like one that presses a key', () => {
    const issues = deskIssues(standingPress('operate'));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'warning', shot: 'S03' });
    expect(issues[0].message).toMatch(/operator \(1\.79 m\): operate target is 0\.7\d m .* reaches about 0\.74 m — the shoulder is 0\.6\d m above it, too low to reach standing/);
    // S01 of this testbed, 0.6 m in front of a panel at 0.84 m: drawn up to 76 mm short of it, and nobody said so
    expect(reachIssues(loadTestbed()).map((i) => [i.shot, /operate target is 0\.\d+ m/.test(i.message)])).toEqual([['S01', true]]);
    // each hand works 15 cm beside the point, in front of its own shoulder: the seated operator reaches 0.74 m to it
    expect(reachIssues(loadTestbed('testbed-production-film'))).toEqual([]);
  });

  it('the seated operator of the testbed reaches the key', () => {
    expect(loadTestbed().shots[2].characters.some((c) => c.actions.some((a) => a.clip === 'sit'))).toBe(true);
    expect(deskIssues(loadTestbed())).toEqual([]);
  });

  it('uses the neutral-pose reference measurements per identity', () => {
    const r = measuredBody(characters['researcher-hb04'])!;
    const o = measuredBody(characters['operator-ops11'])!;
    expect(r.reach).toBeLessThan(o.reach); // the researcher body has proportionally shorter arms
    for (const b of [r, o]) {
      expect(b.shoulderHeight).toBeGreaterThan(0.78);
      expect(b.shoulderHeight).toBeLessThan(0.86);
      expect(b.reach).toBeGreaterThan(0.36);
      expect(b.reach).toBeLessThan(0.45);
    }
    expect(measuredBody(characters['ilse-maren'])).toBeNull(); // no cinematic build: the fallback BODY applies
    expect(BODY.reach).toBeGreaterThan(0.36);
    expect(BODY_SOURCE).toMatch(/P0/);
  });

  it(`${MEASUREMENTS_FILE} is measured for the current identities (else: fae characters measure)`, () => {
    expect(staleMeasurements(identityAssetName, undefined, measuredCharacters())).toEqual([]);
    const m = loadMeasurements();
    expect(m.pose).toMatch(/^P0/);
    for (const [id, c] of Object.entries(m.characters)) {
      expect(c.metres.height).toBe(characters[id].height);
      expect(Math.abs(c.metres.bodyMeshHeight - c.metres.height)).toBeLessThan(0.03);
      expect(c.metres.reach).toBeCloseTo(c.metres.upperArm + c.metres.forearm + c.metres.handIndex, 3);
    }
  });

  it('ignores walking characters and actions without contact', () => {
    const spec = loadTestbed();
    const s = clone(spec);
    s.shots[2].characters[1].actions.push({ clip: 'look', start: 0, target: [0, 0, -40] } as (typeof s.shots)[0]['characters'][0]['actions'][0]);
    expect(reachIssues(s)).toEqual(reachIssues(spec)); // the far look target adds nothing; S02's walker is never checked
    expect(reachIssues(s).map((i) => i.shot)).not.toContain('S02');
  });
});
