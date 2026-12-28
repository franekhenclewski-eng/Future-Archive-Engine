// The production plan (src/pipeline/production-plan.ts, docs/production/SCENES_AND_SHOTS.md): every item of brief §5.1
// and §5.2 for every shot of every testbed and of ARCHIVE 001–003 (spec files read, nothing rendered or written), the
// scene and sequence derivation, the scene keys, byte-identical JSON, every number equal to its single source, and the
// failure paths. Pure, apart from two runs of the CLI (child processes, about 2 s each).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { loadRenderConfig } from '../src/core/config.js';
import { shotSeed } from '../src/core/math.js';
import { outDir } from '../src/core/paths.js';
import { QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, floorAt } from '../src/engines/render/index.js';
import { profileFor, renderSize } from '../src/engines/cycles/index.js';
import { NOT_AUTOMATED, VIDEO_CHECKS } from '../src/engines/qc/index.js';
import { BRIEF_COVERAGE, PREFLIGHT_CHECKS } from '../src/pipeline/preflight.js';
import { scriptHash } from '../src/pipeline/production.js';
import { shotFile } from '../src/pipeline/state.js';
import { threeFramesDir } from '../src/pipeline/shot-render.js';
import {
  PLAN_SOURCES,
  PRODUCTION_PLAN_SCHEMA,
  SCENE_ITEMS,
  SHOT_ITEMS,
  SHOT_QC_DETECTORS,
  deriveScenes,
  deriveSequences,
  isPlanned,
  planJson,
  planShots,
  plannedValues,
  productionPlan,
} from '../src/pipeline/production-plan.js';

const REPO = path.join(import.meta.dirname, '..');
type Raw = Record<string, any>;
const read = (file: string): Raw => JSON.parse(fs.readFileSync(path.join(REPO, file), 'utf8'));
const specFiles = () =>
  ['projects', 'testbeds'].flatMap((tree) =>
    fs
      .readdirSync(path.join(REPO, tree), { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(REPO, tree, d.name, 'project.json')))
      .map((d) => `${tree}/${d.name}/project.json`),
  );
const TEMPORAL = 'testbeds/testbed-temporal-reference/project.json';
const HYBRID = 'testbeds/testbed-hybrid-control/project.json';
const ARCHIVE_001 = 'projects/archive-001-the-last-signal/project.json';
const spec = (raw: Raw): ProductionSpec => parseProductionSpec(structuredClone(raw));
const plan = (raw: Raw, quality = 'draft', cyclesEnabled = false) => productionPlan(spec(raw), { quality, cyclesEnabled });

describe('production plan: every item for every shot', () => {
  const files = specFiles();

  it('covers ARCHIVE 001–003 and every testbed', () => {
    for (const id of ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature']) expect(files).toContain(`projects/${id}/project.json`);
    expect(files.filter((f) => f.startsWith('testbeds/')).length).toBeGreaterThanOrEqual(8);
  });

  it('gives each §5.1 and §5.2 item a value or a reason, with a known source, at every quality and both Cycles switches', () => {
    const shotFields = [...new Set([...Object.values(SHOT_ITEMS), ...Object.values(SCENE_ITEMS)].filter((f) => f !== 'simulation'))];
    const problems: string[] = [];
    let shots = 0;
    for (const file of files) {
      const raw = read(file);
      for (const quality of QUALITY_ORDER)
        for (const cycles of [false, true]) {
          const p = plan(raw, quality, cycles);
          expect(p.schema).toBe(PRODUCTION_PLAN_SCHEMA);
          expect(p.shots.map((s) => s.id.value)).toEqual(raw.shots.map((s: Raw) => s.id));
          for (const s of p.shots) {
            shots++;
            for (const f of shotFields) if (!isPlanned((s as unknown as Record<string, unknown>)[f])) problems.push(`${file} ${quality} ${s.id.value}: ${f} is not a planned value`);
          }
          for (const sc of p.scenes) if (!sc.simulation.reason || sc.simulation.required !== false) problems.push(`${file} ${sc.id}: simulation without its reason`);
          for (const { path: at, planned } of plannedValues(p)) {
            if (!PLAN_SOURCES.includes(planned.source)) problems.push(`${file} ${quality} ${at}: source ${planned.source}`);
            if (!planned.from) problems.push(`${file} ${quality} ${at}: no "from"`);
            if (planned.value === null && !planned.reason) problems.push(`${file} ${quality} ${at}: null without a reason`);
            if (planned.value === undefined) problems.push(`${file} ${quality} ${at}: undefined`);
          }
        }
    }
    expect(problems).toEqual([]);
    expect(shots).toBeGreaterThan(8 * (12 + 11 + 10 + 10));
  });

  it('every planned value of a shot is reachable from the brief item lists (no item without a field)', () => {
    const p = plan(read(ARCHIVE_001));
    const s = p.shots[2] as unknown as Record<string, unknown>;
    for (const f of [...Object.values(SHOT_ITEMS), ...Object.values(SCENE_ITEMS)]) if (f !== 'simulation') expect(s, f).toHaveProperty(f);
    expect(p.scenes[0]).toHaveProperty('simulation');
  });
});

describe('scenes and sequences', () => {
  it('a scene is the shots with one environment template and equal params, adjacent or not', () => {
    const raw = read(TEMPORAL); // S01 lab-interior, S02 control-center, S03 lab-interior
    const scenes = deriveScenes(spec(raw));
    expect(scenes.map((s) => [s.id, s.shots])).toEqual([
      ['lab-interior#1', ['S01', 'S03']],
      ['control-center#1', ['S02']],
    ]);
    expect(scenes[0].cast).toEqual(['researcher']);
    // a changed param makes a second scene of the same template
    raw.shots[2].environment.params = { variant: 'b' };
    expect(deriveScenes(spec(raw)).map((s) => [s.id, s.shots])).toEqual([
      ['lab-interior#1', ['S01']],
      ['control-center#1', ['S02']],
      ['lab-interior#2', ['S03']],
    ]);
  });

  it('the plan names each shot’s scene', () => {
    const p = plan(read(TEMPORAL));
    expect(p.shots.map((s) => s.scene.value)).toEqual(['lab-interior#1', 'control-center#1', 'lab-interior#1']);
  });

  it('a sequence is two or more consecutive shots of one scene joined by cuts', () => {
    const raw = read(TEMPORAL);
    let s = spec(raw);
    expect(deriveSequences(s, deriveScenes(s))).toEqual([]); // the scene changes at every cut
    raw.shots[1] = { ...structuredClone(raw.shots[0]), id: 'S02', transitionOut: raw.shots[1].transitionOut }; // S02 in S01's place
    s = spec(raw);
    expect(deriveSequences(s, deriveScenes(s))).toEqual([{ id: 'S01-S03', scene: 'lab-interior#1', shots: ['S01', 'S02', 'S03'] }]);
    raw.shots[1].transitionOut = { type: 'dissolve', duration: 0.5 };
    s = spec(raw);
    expect(deriveSequences(s, deriveScenes(s))).toEqual([{ id: 'S01-S02', scene: 'lab-interior#1', shots: ['S01', 'S02'] }]);
    const p = productionPlan(s, { quality: 'draft', cyclesEnabled: false });
    expect(p.shots.map((x) => x.sequence.value)).toEqual(['S01-S02', 'S01-S02', null]);
    expect(p.shots[2].sequence.reason).toMatch(/no cut joins/);
  });

  it('ARCHIVE 001: two scenes, one sequence S03–S10 (the dissolves end it)', () => {
    const p = plan(read(ARCHIVE_001));
    expect(p.scenes.map((s) => s.id)).toEqual(['lab-interior#1', 'station-exterior#1']);
    expect(p.sequences).toEqual([{ id: 'S03-S10', scene: 'lab-interior#1', shots: ['S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09', 'S10'] }]);
  });

  it('simulation: not required, with the preflight’s reason (the job model has no simulation kind)', () => {
    const want = BRIEF_COVERAGE.find((c) => c.item === 'simulation data')!;
    expect(want.status).toBe('n/a');
    for (const sc of plan(read(HYBRID)).scenes) expect(sc.simulation).toEqual({ required: false, reason: want.note });
  });
});

describe('scene keys', () => {
  it('a non-visual edit (narration, overlays, description, audio, beat) changes no scene key', () => {
    const raw = read(ARCHIVE_001);
    const before = plan(raw);
    const edited = structuredClone(raw);
    for (const shot of edited.shots) {
      shot.description = `${shot.description} (edited)`;
      shot.narration = [{ text: 'An edited line.', at: 0.2 }];
      shot.overlays = [{ kind: 'timestamp', text: '00:00', at: 0, duration: 1 }];
      shot.audio = { ...(shot.audio ?? {}), musicIntensity: 0.9 };
      shot.beat = shot.beat === 'hook' ? 'setup' : 'hook';
    }
    for (const m of edited.cast) m.role = `${m.role} (edited)`;
    const after = plan(edited);
    expect(after.specHash).not.toBe(before.specHash); // the edit is real
    expect(after.scenes.map((s) => s.sceneKey)).toEqual(before.scenes.map((s) => s.sceneKey));
  });

  it('another character for a cast member changes the keys of the scenes that show it, and only those', () => {
    const raw = read(TEMPORAL); // the researcher appears in S01 (lab-interior#1); S02 shows the security officer
    const base = Object.fromEntries(plan(raw).scenes.map((s) => [s.id, s.sceneKey]));
    const edited = structuredClone(raw);
    edited.cast.find((m: Raw) => m.id === 'researcher').character = edited.cast.find((m: Raw) => m.id === 'operator').character;
    const after = Object.fromEntries(plan(edited).scenes.map((s) => [s.id, s.sceneKey]));
    expect(after['lab-interior#1']).not.toBe(base['lab-interior#1']);
    expect(after['control-center#1']).toBe(base['control-center#1']);
  });

  it('a scene key is a property of the spec: the same at every quality and either Cycles switch', () => {
    const raw = read(HYBRID);
    const keys = (q: string, c: boolean) => plan(raw, q, c).scenes.map((s) => s.sceneKey);
    for (const q of QUALITY_ORDER) for (const c of [false, true]) expect(keys(q, c)).toEqual(keys('draft', false));
  });

  it('a lighting edit changes exactly the key of that shot’s scene', () => {
    const raw = read(TEMPORAL);
    const keys = (r: Raw) => Object.fromEntries(plan(r).scenes.map((s) => [s.id, s.sceneKey]));
    const base = keys(raw);
    const a = structuredClone(raw);
    a.shots[1].lighting.exposure = 1.2;
    const ka = keys(a);
    expect(ka['control-center#1']).not.toBe(base['control-center#1']);
    expect(ka['lab-interior#1']).toBe(base['lab-interior#1']);
    const b = structuredClone(raw);
    b.shots[2].lighting = { ...b.shots[2].lighting, intent: 'low-key' };
    const kb = keys(b);
    expect(kb['lab-interior#1']).not.toBe(base['lab-interior#1']);
    expect(kb['control-center#1']).toBe(base['control-center#1']);
  });

  it('a transition edit changes the key of that shot’s scene: the handle it adds is rendered (renderFrames)', () => {
    const raw = read(TEMPORAL); // every transition is a cut
    const keys = (r: Raw) => Object.fromEntries(plan(r).scenes.map((s) => [s.id, s.sceneKey]));
    const base = keys(raw);
    const e = structuredClone(raw);
    e.shots[1].transitionOut = { type: 'dissolve', duration: 1 }; // S02, control-center#1
    expect(buildTimeline(spec(e)).shots[1].renderFrames).toBeGreaterThan(buildTimeline(spec(raw)).shots[1].renderFrames);
    const k = keys(e);
    expect(k['control-center#1']).not.toBe(base['control-center#1']);
    expect(k['lab-interior#1']).toBe(base['lab-interior#1']);
  });

  it('a scene key follows the locomotion that draws the feet', async () => {
    const raw = read(TEMPORAL);
    const keys = plan(raw).scenes.map((s) => s.sceneKey);
    vi.resetModules();
    vi.doMock('../src/engines/character/index.js', async (original) => ({
      ...(await original<typeof import('../src/engines/character/index.js')>()),
      LOCOMOTION_VERSION: '9.0.0',
    }));
    try {
      const other = await import('../src/pipeline/production-plan.js');
      const next = other.deriveScenes(spec(raw)).map((s) => s.sceneKey);
      expect(next).toHaveLength(keys.length);
      next.forEach((k, i) => expect(k).not.toBe(keys[i]));
    } finally {
      vi.doUnmock('../src/engines/character/index.js');
      vi.resetModules();
    }
  });

  it('a scene key does not depend on the output folder (where a generated body file lies)', () => {
    const raw = read('testbeds/testbed-generated-body/project.json'); // operator and security have generated bodies
    const saved = process.env.FAE_OUTPUT_DIR;
    const keysWith = (dir: string) => {
      process.env.FAE_OUTPUT_DIR = path.join(os.tmpdir(), dir);
      return plan(raw).scenes.map((s) => s.sceneKey);
    };
    try {
      expect(keysWith('fae-plan-output-a')).toEqual(keysWith('fae-plan-output-b'));
    } finally {
      if (saved === undefined) delete process.env.FAE_OUTPUT_DIR;
      else process.env.FAE_OUTPUT_DIR = saved;
    }
  });
});

/** The same JSON with the keys of every object in reverse order. */
const reversed = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(reversed)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .reverse()
            .map((k) => [k, reversed((v as Raw)[k])]),
        )
      : v;

describe('determinism', () => {
  it('the plan JSON is byte-identical over two calls and with the spec’s keys in another order', () => {
    for (const file of [ARCHIVE_001, HYBRID, 'testbeds/testbed-cinematic-reference/project.json']) {
      const raw = read(file);
      const one = planJson(plan(raw, 'preview'));
      expect(planJson(plan(raw, 'preview'))).toBe(one);
      const shuffled = reversed(raw) as Raw;
      expect(JSON.stringify(shuffled)).not.toBe(JSON.stringify(raw));
      expect(planJson(plan(shuffled, 'preview'))).toBe(one);
    }
  });

  it('the plan is deep-frozen', () => {
    const p = plan(read(HYBRID));
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.shots[1].camera.value.rig.value)).toBe(true);
    expect(Object.isFrozen(p.scenes[0].environment.params)).toBe(true);
    expect(() => {
      (p as unknown as Raw).project = 'other';
    }).toThrow(TypeError);
  });

  it('the plan key covers the quality, the spec hash is the run history’s', () => {
    const raw = read(HYBRID);
    expect(plan(raw, 'draft').planKey).not.toBe(plan(raw, 'preview').planKey);
    expect(plan(raw).specHash).toBe(scriptHash(spec(raw)));
  });
});

describe('every number from its single source', () => {
  it('frame range from buildTimeline, sizes and settings from QUALITY, the output paths from shotFile', () => {
    for (const file of [ARCHIVE_001, 'projects/archive-002-the-unsent-reply/project.json', TEMPORAL]) {
      const s = spec(read(file));
      const tl = buildTimeline(s);
      for (const quality of QUALITY_ORDER) {
        const p = productionPlan(s, { quality, cyclesEnabled: false });
        expect(p.quality.value).toEqual({ tier: quality, version: QUALITY_VERSIONS[quality] });
        p.shots.forEach((shot, i) => {
          const t = tl.shots[i];
          expect(shot.frameRange.value).toEqual({ startFrame: t.startFrame, frames: t.frames, renderFrames: t.renderFrames, handleSeconds: t.handle, start: t.start, end: t.end });
          expect(shot.fps.value).toBe(tl.fps);
          expect(shot.resolution.value.intermediate.value).toEqual([QUALITY[quality].width, QUALITY[quality].height]);
          expect(shot.resolution.value.render.value).toEqual([QUALITY[quality].width, QUALITY[quality].height]);
          expect(shot.resolution.value.delivery.value).toEqual([s.format.width, s.format.height]);
          expect(shot.renderQuality.value.settings).toEqual({ ...QUALITY[quality] });
          expect(shot.camera.value.depthOfFieldRendered.value).toBe(QUALITY[quality].dof);
          expect(path.join(outDir(s.id).base, shot.output.value.shot.value)).toBe(shotFile(outDir(s.id).shots, quality, shot.id.value));
        });
      }
    }
  });

  it('kept Three.js frames at threeFramesDir when the tier keeps them; Cycles size from its profile', () => {
    const cfg = loadRenderConfig();
    const keep = { ...cfg, frames: { ...cfg.frames, persist: { ...cfg.frames.persist, draft: 'png' as const } } };
    const s = spec(read(TEMPORAL));
    const kept = productionPlan(s, { quality: 'draft', cyclesEnabled: false, renderConfig: keep });
    for (const shot of kept.shots) expect(path.join(outDir(s.id).base, shot.output.value.frames.value!)).toBe(threeFramesDir(outDir(s.id).frames, 'draft', shot.id.value));
    const piped = productionPlan(s, { quality: 'draft', cyclesEnabled: false, renderConfig: { ...cfg, frames: { ...cfg.frames, persist: { ...cfg.frames.persist, draft: 'none' as const } } } });
    expect(piped.shots[0].output.value.frames.value).toBeNull();

    const h = spec(read(HYBRID)); // S02 and S03 ask for Cycles
    const on = productionPlan(h, { quality: 'draft', cyclesEnabled: true });
    const off = productionPlan(h, { quality: 'draft', cyclesEnabled: false });
    const size = renderSize(h.format.width, h.format.height, profileFor(cfg, 'draft').spec);
    for (const id of ['S02', 'S03']) {
      const c = on.shots.find((x) => x.id.value === id)!;
      expect(c.renderer.value.asked.value).toBe('cycles');
      expect(c.renderer.value.eligible.value).toBe('cycles');
      expect(c.resolution.value.render.value).toEqual([size.width, size.height]);
      expect(c.renderer.value.cyclesProfile.value?.name).toBe(profileFor(cfg, 'draft').name);
      expect(c.validation.value.backend.value).toEqual(['render-backends', 'cycles-identity', 'cycles-contact', 'cycles-adapter']);
      expect(c.output.value.frames.value).toBe(`cycles/draft/${id}/frames`);
      const t = off.shots.find((x) => x.id.value === id)!;
      expect(t.renderer.value.eligible.value).toBe('threejs');
      expect(t.renderer.value.eligible.note).toMatch(/switched off/);
      expect(t.validation.value.backend.value).toEqual(['render-backends']);
    }
  });

  it('the Cycles kept-frames folder is the one the render writes (tied to its source)', () => {
    // the Cycles backend hands renderShotCycles its work folder (ADR-046: moved there from renderOneShot), and
    // renderShotCycles keeps its frames in <work folder>/frames
    const shotRender = fs.readFileSync(path.join(REPO, 'src/pipeline/render-backends/cycles.ts'), 'utf8');
    const cyclesRender = fs.readFileSync(path.join(REPO, 'src/engines/cycles/render-shot.ts'), 'utf8');
    expect(shotRender).toContain("shotId: string) => path.join(ctx.dirs.base, 'cycles', ctx.opts.quality, shotId);");
    expect(shotRender).toContain('workDir: cyclesWorkDir(ctx, shotId),');
    expect(cyclesRender).toContain("const framesDir = path.join(opts.workDir, 'frames');");
    const p = plan(read(HYBRID), 'preview', true);
    expect(p.shots[1].output.value.frames.value).toBe(path.posix.join('cycles', 'preview', 'S02', 'frames'));
  });

  it('the run’s check lists are the lists preflight and video validation use', () => {
    const p = plan(read(HYBRID));
    expect(p.checks.value).toEqual({ preflight: [...PREFLIGHT_CHECKS], video: Object.keys(VIDEO_CHECKS), notAutomated: NOT_AUTOMATED.map((x) => x.check) });
  });

  it('SHOT_QC_DETECTORS is the set of check ids analyseShot reports (tied to the detector source)', () => {
    const src = fs.readFileSync(path.join(REPO, 'src/engines/qc/shot-qc.ts'), 'utf8');
    const body = src.slice(src.indexOf('export function analyseShot'));
    const ids = new Set([...body.matchAll(/check: '([a-z-]+)'/g)].map((m) => m[1]));
    if (/check: `exposure-\$\{/.test(body)) ids.add('exposure-*');
    expect([...ids].sort()).toEqual([...SHOT_QC_DETECTORS].sort());
  });

  it('declared intentional effects are listed per shot; silhouette is named as not run (no matte in production QC)', () => {
    const raw = read(TEMPORAL);
    raw.shots[1].qc = { intentional: [{ effect: 'blinking beacon', reason: 'the beacon blinks on purpose', checks: ['popping'] }] };
    const p = plan(raw);
    expect(p.shots[1].validation.value.declared.value).toEqual(raw.shots[1].qc.intentional);
    expect(p.shots[0].validation.value.declared.value).toBeNull();
    expect(p.shots[0].validation.value.shotQcNotRun.value).toEqual(['silhouette']);
    expect(p.shots[0].validation.value.shotQc.value).not.toContain('silhouette');
  });
});

describe('locomotion', () => {
  it('names the locomotion that moves the characters', () => {
    const raw = read(TEMPORAL);
    const animation = plan(raw).shots[0].animation.value;
    expect(animation.locomotion).toMatchObject({ value: 'locomotion 2.0.0 (plan)', source: 'derived' });
    expect(Object.keys(animation)).not.toContain('contact');
    const archive = read(ARCHIVE_001);
    for (const s of plan(archive).shots) expect(s.animation.value.locomotion.value).toBe('locomotion 2.0.0 (plan)');
  });
});

describe('camera facts', () => {
  it('lens grammar verdict and a camera end point below the local floor (report only)', () => {
    const raw = read(TEMPORAL);
    raw.shots[0].camera = { size: 'wide', lens: 100, rig: { type: 'static', position: [0, 0.05, -2.6], target: [0, 1, 0] } };
    const c = plan(raw).shots[0].camera.value;
    expect(c.lensGrammar.value).toEqual({ range: [18, 35], within: false });
    expect(c.belowFloor.value?.below).toBe(true); // the receiver platform is at 0.12 m there
    expect(c.belowFloor.value?.points[0]).toMatchObject({ at: 'position', floor: 0.12, surface: 'receiver platform' });
    raw.shots[0].camera.rig.position = [0, 1.6, -2.6];
    expect(plan(raw).shots[0].camera.value.belowFloor.value?.below).toBe(false);
    raw.shots[0].camera.rig = { type: 'track', subject: 'researcher', offset: [0, 1.6, 2] };
    const t = plan(raw).shots[0].camera.value.belowFloor;
    expect(t.value).toBeNull();
    expect(t.reason).toMatch(/follows a character/);
  });

  it('an end point on a runtime target or outside the set is not tested: no floor verdict is claimed for it', () => {
    const raw = read(TEMPORAL); // S01 lab-interior, the researcher in shot
    const floorOf = (rig: Raw) => {
      raw.shots[0].camera = { size: 'medium', lens: 35, rig };
      return plan(raw).shots[0].camera.value.belowFloor;
    };
    // an orbit around a character: its centre is known only in the runtime (here 5 m below it)
    const orbit = floorOf({ type: 'orbit', center: '@researcher', radius: 2, height: -5, fromAngle: 0, toAngle: 30 });
    expect(orbit.value).toBeNull();
    expect(orbit.reason).toMatch(/fromAngle, toAngle: on a runtime target/);
    // a fixed position outside the set's walkable area has no floor under it to compare with
    const outside = floorOf({ type: 'static', position: [20, -3, 0], target: [0, 1, 0] });
    expect(outside.value).toBeNull();
    expect(outside.reason).toMatch(/position: outside the set's walkable area/);
    // the reason speaks of the way only where one was looked at (regression: "nothing below it on the way" of every such camera)
    for (const f of [orbit, outside]) expect(f.reason).toMatch(/^no end point to test against a floor \(/);
    const across = floorOf({ type: 'dolly', from: { position: [-20, 1.6, 0], target: [0, 1, 0] }, to: { position: [20, 1.6, 0], target: [0, 1, 0] } });
    expect(across.value).toBeNull();
    expect(across.reason).toMatch(/^no end point to test against a floor, and nothing below it on the way \(/);
    // one end point tested, the other not: the verdict covers the tested one and names the other
    const dolly = floorOf({ type: 'dolly', from: { position: [0, 1.6, -4], target: [0, 1, 0] }, to: { position: '@researcher', target: [0, 1, 0] } });
    expect(dolly.value?.below).toBe(false);
    expect(dolly.value?.points.map((p) => p.at)).toEqual(['from.position']);
    expect(dolly.value?.untested).toEqual(['to.position: on a runtime target']);
    // the way outside is named beside an end point outside (regression: only when nothing else was untested)
    const leaves = floorOf({ type: 'dolly', from: { position: [0, 1.6, 0], target: [0, 1, 0] }, to: { position: [20, 1.6, 0], target: [0, 1, 0] } });
    expect(leaves.value?.points.map((p) => p.at)).toEqual(['from.position']);
    expect(leaves.value?.untested).toEqual(["to.position: outside the set's walkable area", expect.stringMatching(/^\d+ % of the way: outside the set's walkable area$/)]);
  });

  it('a camera that passes below a raised floor between two clear end points is named (regression: end points only)', () => {
    const raw = read(TEMPORAL); // S01 lab-interior: the receiver platform, 0.12 m high, is a disc of 1.45 m around (0, -2.6)
    const floorOf = (rig: Raw) => {
      raw.shots[0].camera = { size: 'medium', lens: 35, rig };
      return plan(raw).shots[0].camera.value.belowFloor.value!;
    };
    const dolly = (y: number, z = -2.6, type = 'dolly') =>
      floorOf({ type, from: { position: [-2, y, z], target: [0, 1, 0] }, to: { position: [2, y, z], target: [0, 1, 0] }, easing: 'easeInOutCubic' });
    for (const type of ['dolly', 'crane']) {
      const low = dolly(0.05, -2.6, type);
      expect(low.below, type).toBe(true);
      expect(low.points.map((p) => [p.at, p.floor, p.surface])).toEqual([
        ['from.position', 0, 'floor'],
        ['to.position', 0, 'floor'],
        [expect.stringMatching(/^\d+ % of the way$/), 0.12, expect.stringMatching(/receiver platform$/)],
      ]);
      expect(Math.hypot(low.points[2].point[0], low.points[2].point[2] + 2.6)).toBeLessThan(1.5); // the foot of its side
    }
    // above the platform, or past it: the end points alone
    for (const clear of [dolly(0.2), dolly(0.05, -0.5)]) {
      expect(clear.below).toBe(false);
      expect(clear.points.map((p) => p.at)).toEqual(['from.position', 'to.position']);
    }
    // 5 cm behind the start of a long way, or before its end: between the end points (regression: "0 % of the way", "100 %")
    const foot = -2.6 + 1.499; // the platform's side ends 1.5 m from its middle
    const far = (from: number[], to: number[]) => floorOf({ type: 'crane', from: { position: from, target: [0, 1, 0] }, to: { position: to, target: [0, 1, 0] } });
    expect(far([0, 0.05, foot], [0, 0.05, -20]).points.map((p) => p.at)).toEqual(['from.position', '1 % of the way']);
    expect(far([0, 0.2, -20], [0, 0.05, foot]).points.map((p) => p.at)).toEqual(['to.position', '99 % of the way']);
    // an orbit from one side of it to the other, low
    const orbit = floorOf({ type: 'orbit', center: [0, 0, 0], radius: 2.6, height: 0.05, fromAngle: 120, toAngle: 240 });
    expect(orbit.below).toBe(true);
    expect(orbit.points[2].surface).toMatch(/receiver platform$/);
  });

  it('an end point in the dunes is compared with the ground of its own scene (regression: it was outside the walkable area)', () => {
    const raw = read(TEMPORAL);
    const shot = { ...raw.shots[0], lighting: { preset: 'night' }, props: [], characters: [], tracks: {} };
    // two shots of one place, and one of another: S02 stands on the ground of S01, not on that of its own seed
    const places = [0, 0, 2];
    const [first, own, other] = [0, 1, 2].map((i) => floorAt('station-exterior', -4, 12, shotSeed(raw.seed, i)).y!);
    for (const y of [own, other]) expect(Math.abs(first - y)).toBeGreaterThan(0.02);
    const ground = [first, first, other];
    const facts = (above: number) => {
      raw.shots = places.map((place, i) => ({
        ...shot,
        id: `S0${i + 1}`,
        environment: { template: 'station-exterior', params: { place } },
        camera: { size: 'wide', lens: 28, rig: { type: 'static', position: [-4, ground[i] + above, 12], target: [0, 1, 0] } },
      }));
      return plan(raw).shots.map((s) => s.camera.value.belowFloor.value!);
    };
    for (const [above, below] of [
      [0.01, false],
      [-0.01, true],
    ] as const)
      facts(above).forEach((f, i) => {
        expect(f.below).toBe(below);
        expect(f.points).toEqual([expect.objectContaining({ at: 'position', surface: 'ground', floor: expect.closeTo(ground[i], 4) })]);
      });
  });

  it('a camera less than a tenth of a millimetre under a floor: the verdict is that of the heights the plan names (regression: "below the floor", and no place)', () => {
    const raw = read(TEMPORAL);
    const floorOf = (rig: Raw) => {
      raw.shots[0].camera = { size: 'medium', lens: 35, rig };
      return plan(raw).shots[0].camera.value.belowFloor.value!;
    };
    const still = (y: number) => floorOf({ type: 'static', position: [0, y, 1], target: [0, 1, 0] });
    // the way over the receiver platform (0.12 m high) from beside it
    const dolly = (y: number) => floorOf({ type: 'dolly', from: { position: [-2, y, -2.6], target: [0, 1, 0] }, to: { position: [2, y, -2.6], target: [0, 1, 0] } });
    for (const [facts, below] of [
      [still(-0.00001), 0],
      [still(-0.0002), 1],
      [dolly(0.11999), 0],
      [dolly(0.1198), 1],
    ] as const) {
      expect(facts.points.filter((p) => p.point[1] < p.floor)).toHaveLength(below);
      expect(facts.below).toBe(below > 0);
    }
  });

  it("an end point on a prop's fixed target is tested where the prop stands", () => {
    const raw = read(TEMPORAL);
    raw.shots[0].props = [{ id: 'unit', asset: 'unit7', at: [0, 0.12, -2.6] }];
    raw.shots[0].camera = { size: 'medium', lens: 35, rig: { type: 'static', position: '@unit.core', target: [0, 1, 0] } };
    const f = plan(raw).shots[0].camera.value.belowFloor;
    expect(f.value?.untested).toEqual([]);
    expect(f.value?.points).toEqual([expect.objectContaining({ at: 'position', surface: 'receiver platform', floor: 0.12 })]);
  });
});

describe('failure paths name the shot and the field and substitute nothing', () => {
  const raw = read(TEMPORAL);
  const throwsFor = (edit: (r: Raw) => void, quality = 'draft') => {
    const r = structuredClone(raw);
    edit(r);
    return () => plan(r, quality);
  };

  it('an unknown quality', () => {
    expect(throwsFor(() => undefined, 'ultra')).toThrow(/field quality: unknown quality "ultra" \(draft, preview, high, final\)/);
  });

  it('an unknown shot', () => {
    const p = plan(raw);
    expect(planShots(p, ['S02']).map((s) => s.id.value)).toEqual(['S02']);
    expect(() => planShots(p, ['S02', 'S99'])).toThrow(/shot S99 field shot: no shot "S99" in testbed-temporal-reference \(S01, S02, S03\)/);
  });

  it('a look reference that does not resolve', () => {
    expect(throwsFor((r) => (r.shots[1].look = { lighting: 'no-such-rig@1.0.0' }))).toThrow(/shot S02 field look: .*no-such-rig@1\.0\.0/);
    // the production's look, on a film whose shots name no look of their own (a shot preset would replace it)
    const hybrid = read(HYBRID);
    hybrid.look = { grade: 'no-such-grade@9.9.9' };
    expect(() => plan(hybrid)).toThrow(/shot S01 field look \(production\): .*no-such-grade@9\.9\.9/);
  });

  it('an unknown environment, anchor, lighting preset or cast member', () => {
    expect(throwsFor((r) => (r.shots[0].environment.template = 'nowhere'))).toThrow(/shot S01 field environment\.template: unknown environment "nowhere"/);
    expect(throwsFor((r) => (r.shots[0].camera.rig = { type: 'static', position: 'noSuchAnchor', target: [0, 1, 0] }))).toThrow(/shot S01 field camera\.rig\.position: Unknown anchor "noSuchAnchor"/);
    expect(throwsFor((r) => (r.shots[2].lighting.preset = 'disco'))).toThrow(/shot S03 field lighting\.preset: "disco" is not a lighting preset of lab-interior/);
    expect(throwsFor((r) => (r.shots[0].characters[0].cast = 'ghost'))).toThrow(/shot S01 field characters.*cast: no cast member "ghost"/);
  });

  it('a generated body that cannot be read, a name of an object’s built-in property, a duplicate shot id', () => {
    const body = (r: Raw) => (r.cast.find((m: Raw) => m.id === 'researcher').body = 'config/characters/no-such-body.json');
    expect(throwsFor(body)).toThrow(/shot S01 field cast\[researcher\]\.body: .*no-such-body\.json/);
    expect(throwsFor((r) => (r.shots[0].environment.template = 'toString'))).toThrow(/shot S01 field environment\.template: unknown environment "toString"/);
    expect(throwsFor((r) => (r.shots[2].lighting.preset = 'constructor'))).toThrow(/shot S03 field lighting\.preset: "constructor" is not a lighting preset of lab-interior/);
    expect(throwsFor((r) => (r.cast.find((m: Raw) => m.id === 'researcher').character = 'toString'))).toThrow(
      /shot S01 field characters.*cast: cast member "researcher" names character "toString", which is not in the character library/,
    );
    // S02 (control-center) renamed S01: the plan would file the lab shot under the other scene
    expect(throwsFor((r) => (r.shots[1].id = 'S01'))).toThrow(/shot S01 field id: two shots have the id "S01"/);
  });

  it('a shot selection that names no shot', () => {
    expect(() => planShots(plan(raw), [])).toThrow(/field shot: the selection names no shot/);
  });
});

describe('the CLI reads only', () => {
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-production-plan-'));
  const OUTPUT = path.join(ROOT, 'output');
  afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));
  const cli = (...argv: string[]) =>
    spawnSync(path.join(REPO, 'node_modules', '.bin', 'tsx'), [path.join(REPO, 'src', 'cli', 'production-plan.ts'), ...argv], {
      encoding: 'utf8',
      cwd: REPO,
      env: { ...process.env, NODE_NO_WARNINGS: '1', FAE_OUTPUT_DIR: OUTPUT, FAE_PROJECTS_DIR: '', FAE_CYCLES: '' },
    });
  const sha = (f: string) =>
    crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(REPO, f)))
      .digest('hex');

  it('prints the plan of ARCHIVE 001 byte for byte as this process makes it, and writes nothing', () => {
    const RECORD = 'projects/archive-001-the-last-signal/production.json';
    const record = () => (fs.existsSync(path.join(REPO, RECORD)) ? sha(RECORD) : null);
    const [specBefore, recordBefore] = [sha(ARCHIVE_001), record()];
    const r = cli('archive-001-the-last-signal', '--quality', 'draft', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(planJson(plan(read(ARCHIVE_001), 'draft', false)));
    expect(fs.existsSync(OUTPUT)).toBe(false);
    expect(fs.readdirSync(ROOT)).toEqual([]);
    expect([sha(ARCHIVE_001), record()]).toEqual([specBefore, recordBefore]);
  }, 30_000);

  it('an unknown shot is an error that names it', () => {
    const r = cli('testbed-temporal-reference', '--quality', 'draft', '--shot', 'S01,S99');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no shot "S99"');
    expect(r.stdout).toBe('');
  }, 30_000);
});
