/**
 * The scenario testbeds of Part VI (testbeds/README.md): `testbed-production-film`, a five-shot production with two
 * cast members, four camera rigs, four looks, a dissolve and a change of place; and `testbed-lighting-matrix`, one
 * staging under four lighting rigs. Pure: the specs are read, never rendered. The designed facts below are what the
 * later scenario runs and the continuity checks rely on, so a change to them is a deliberate edit of this test. The
 * continuity facts across cuts (where a walk ends, what changes between shots) are asserted by the continuity tests,
 * not here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec, type ShotSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { validateSpec } from '../src/engines/story/index.js';
import { backendIssues } from '../src/pipeline/backends.js';
import { reachIssues } from '../src/pipeline/staging.js';
import { resolveLook } from '../src/core/look/index.js';

const FILM = 'testbed-production-film';
const MATRIX = 'testbed-lighting-matrix';
const load = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'testbeds', id, 'project.json'), 'utf8')));
/** What `fae validate` reports (src/cli/main.ts): the story validator, the backend plan and the reach check. */
const issuesOf = (spec: ProductionSpec) => [...validateSpec(spec), ...backendIssues(spec), ...reachIssues(spec)];

/** Warning kinds a testbed is expected to carry (testbeds/README.md: no series id, no end card, experimental looks). */
const KINDS: Array<[kind: string, pattern: RegExp]> = [
  ['id-pattern', /^project id "testbed-[a-z-]+" does not follow the series pattern/],
  ['no-end-card', /^no end card: the film should close on/],
  ['story-no-end-card', /^story: no end card on the last shot$/],
  ['experimental-look', /^shot S\d{2}: uses experimental look components /],
  ['story-no-payoff', /^story: the ending does not call back to anything set up earlier/],
  ['few-sizes', /^only 1 distinct shot sizes/],
  ['jump-cut', /^consecutive shots S\d{2}\/S\d{2} share size, place and move/],
  // locomotion 2.0.0 keeps an authored arrival only within the walking band (src/engines/story/locomotion.ts)
  ['arrival-shift', /^[a-z]+: walk arrives at \d+\.\d{2}s, \+\d+\.\d{2}s from its authored /],
];
const kindOf = (message: string) => KINDS.find(([, p]) => p.test(message))?.[0] ?? `unexpected: ${message}`;
/** Warning kinds with their counts, sorted. */
function warningKinds(spec: ProductionSpec): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of issuesOf(spec).filter((x) => x.severity === 'warning')) out[kindOf(i.message)] = (out[kindOf(i.message)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

describe('scenario testbed: testbed-production-film', () => {
  const spec = load(FILM);

  it('parses and validates with zero errors', () => {
    expect(issuesOf(spec).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('carries exactly the expected warning kinds (no staging, reach, framing-grammar or narration warning)', () => {
    // S02's walk (1.75 m at 0.92 m/s, authored arrival 2.15 s) arrives at 2.37 s: its cruise is capped at 1.15 × its speed
    expect(warningKinds(spec)).toEqual({ 'arrival-shift': 1, 'experimental-look': 5, 'id-pattern': 1, 'no-end-card': 1, 'story-no-end-card': 1 });
  });

  it('keeps its designed production facts: format, cast, voice, music, length', () => {
    expect(spec.format).toEqual({ width: 1080, height: 1920, fps: 30, minDuration: 5, maxDuration: 45 });
    expect(spec.cast.map((c) => [c.id, c.character])).toEqual([
      ['researcher', 'researcher-hb04'],
      ['operator', 'operator-ops11'],
    ]);
    // a synthetic neural voice (Kokoro), two short original lines; never a recorded narrator
    expect([spec.voice.provider, spec.voice.voice]).toEqual(['kokoro', 'af_heart']);
    expect(spec.shots.flatMap((s) => s.narration.map(() => s.id))).toEqual(['S01', 'S05']);
    expect(spec.music.cue).toBe('quiet-hours');
    const tl = buildTimeline(spec);
    expect(tl.duration).toBe(10);
    expect(tl.totalFrames).toBe(300);
  });

  it('keeps its designed shots: places, rigs, sizes, looks, the one dissolve, no backend choice', () => {
    const row = (s: ShotSpec) => ({
      id: s.id,
      place: s.environment.template,
      preset: s.lighting.preset,
      size: s.camera.size,
      rig: s.camera.rig.type,
      handheld: s.camera.handheld,
      look: s.look?.preset,
      cast: s.characters.map((c) => `${c.cast}${c.framing ? `:${c.framing}` : ''}`).sort(),
      out: `${s.transitionOut.type} ${s.transitionOut.duration}`,
    });
    expect(spec.shots.map(row)).toEqual([
      { id: 'S01', place: 'control-center', preset: 'operations', size: 'wide', rig: 'static', handheld: 0, look: 'lab-clean@1.1.0', cast: ['operator', 'researcher'], out: 'cut 0' },
      { id: 'S02', place: 'control-center', preset: 'operations', size: 'medium-wide', rig: 'track', handheld: 0, look: 'lab-clean@1.1.0', cast: ['operator', 'researcher'], out: 'cut 0' },
      { id: 'S03', place: 'control-center', preset: 'operations', size: 'medium', rig: 'dolly', handheld: 0, look: 'low-key-mystery@1.1.0', cast: ['operator', 'researcher'], out: 'cut 0' },
      {
        id: 'S04',
        place: 'control-center',
        preset: 'operations',
        size: 'close',
        rig: 'static',
        handheld: 0,
        look: 'cold-scifi@1.1.0',
        cast: ['operator:offscreen', 'researcher'],
        out: 'dissolve 0.5',
      },
      { id: 'S05', place: 'lab-interior', preset: 'work', size: 'medium-wide', rig: 'crane', handheld: 0.2, look: 'warm-interior@1.1.0', cast: ['researcher'], out: 'cut 0' },
    ]);
    // S04 is the shallow-focus close-up: depth of field on, f/2, focused on the researcher (an f-number with depth of
    // field off draws nothing); no shot names a render backend (the configured default draws every shot)
    expect(spec.shots[3].camera).toMatchObject({ dof: 'on', fStop: 2, focus: '@researcher.head' });
    expect(spec.shots.filter((s) => s.camera.dof !== 'off').map((s) => s.id)).toEqual(['S04']);
    expect(spec.shots.filter((s) => s.render !== undefined)).toEqual([]);
    // every look resolves in the look library
    for (const s of spec.shots) expect(resolveLook(spec.look, s.look, s.environment.template)?.refs.preset).toBe(s.look?.preset);
  });

  it('stages the actions the scenarios exercise: a tracked walk with a carried tablet, a key press, a read', () => {
    const researcher = (id: string) => spec.shots.find((s) => s.id === id)!.characters.find((c) => c.cast === 'researcher')!;
    const operator = (id: string) => spec.shots.find((s) => s.id === id)!.characters.find((c) => c.cast === 'operator')!;
    expect(spec.shots[1].camera.rig).toMatchObject({ type: 'track', subject: 'researcher' });
    expect(researcher('S02')).toMatchObject({ holding: 'tablet', grip: 'carry' });
    expect(researcher('S02').actions.map((a) => a.clip)).toEqual(['walk']);
    expect(operator('S03').actions.map((a) => a.clip)).toEqual(['sit', 'press']);
    expect(researcher('S04')).toMatchObject({ holding: 'tablet', grip: 'read' });
    expect(researcher('S04').actions.map((a) => a.clip)).toEqual(['examine']);
  });
});

describe('scenario testbed: testbed-lighting-matrix', () => {
  const spec = load(MATRIX);

  it('parses and validates with zero errors and only the warnings a matrix carries', () => {
    expect(issuesOf(spec).filter((i) => i.severity === 'error')).toEqual([]);
    // four identical shots: one size and three "jump cuts" are the point of the matrix; no narration, so no payoff
    expect(warningKinds(spec)).toEqual({
      'experimental-look': 4,
      'few-sizes': 1,
      'id-pattern': 1,
      'jump-cut': 3,
      'no-end-card': 1,
      'story-no-end-card': 1,
      'story-no-payoff': 1,
    });
  });

  it('has four shots of 1.3 s whose staging is identical: they differ only in id, beat, description and look', () => {
    expect(spec.shots.map((s) => s.duration)).toEqual([1.3, 1.3, 1.3, 1.3]);
    const staging = (s: ShotSpec) => {
      const { id: _id, beat: _beat, description: _description, look: _look, ...rest } = s;
      return rest;
    };
    for (const s of spec.shots.slice(1)) expect(staging(s)).toEqual(staging(spec.shots[0]));
    const s0 = spec.shots[0];
    expect([s0.environment.template, s0.lighting.preset, s0.camera.rig.type, s0.characters.length, s0.props.length]).toEqual(['lab-interior', 'work', 'static', 1, 1]);
  });

  it('changes only the lighting rig, through look.lighting, with one atmosphere and one grade', () => {
    expect(spec.shots.map((s) => s.look?.lighting)).toEqual(['laboratory@1.0.0', 'low-key@1.0.0', 'backlight-rim@1.0.0', 'emergency@1.1.0']);
    for (const s of spec.shots) {
      const { lighting: _lighting, ...rest } = s.look!;
      expect(rest).toEqual({ atmosphere: 'clear@1.0.0', grade: 'cinematic-neutral@1.1.0' });
      const r = resolveLook(spec.look, s.look, s.environment.template)!;
      expect([r.lighting?.id, r.atmosphere?.id, r.grade?.id, r.camera]).toEqual([s.look!.lighting!.split('@')[0], 'clear', 'cinematic-neutral', undefined]);
    }
  });
});
