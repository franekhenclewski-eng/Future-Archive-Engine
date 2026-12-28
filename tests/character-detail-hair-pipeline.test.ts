// Hair validation pipeline of the character detail engine, round B2 (src/engines/character-detail/hair): the pure
// parts of the `npm run detail -- hair-*` commands (pipeline.ts: coordinates, files, render plans, LOD colour), the
// torso collider from a body export (torso.ts), the render gains table (render-calibration.ts) and the torso of the
// committed e2e-01 scalp fixture. Synthetic data where a test says so.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HAIR_STYLES, type RigidFrame, type V3 } from '../src/engines/character-detail/contracts.js';
import { deltaE, srgbToLinear } from '../src/core/look/color.js';
import { fixtureHeadSurface, fixtureNeckCapsule, fixtureTorsoSurface, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import {
  type ArmJoints,
  armJointsFromRest,
  bodyJointsFromRest,
  bodyJointsToLocal,
  colliderToLocal,
  measureClipping,
  penetration,
  radialRadius,
  shoulderCapsules,
} from '../src/engines/character-detail/hair/collision.js';
import { type Capsule, HairDynamics, strandDeviation } from '../src/engines/character-detail/hair/dynamics.js';
import { groomPreset, growGroom } from '../src/engines/character-detail/hair/groom.js';
import { hairExport, hairSequence, sequenceMotion, type HairCliContext, type SequenceFigure } from '../src/cli/detail-hair.js';
import { cardOpacity, type MeshLevel } from '../src/engines/character-detail/hair/representations.js';
import {
  HAIR_VIEWS,
  boneLocalTransform,
  exportBase,
  hairMask,
  lodLightness,
  quantileOf,
  silhouetteIoU,
  hairRenderPlan,
  invertAffine,
  lodColour,
  lodColourRecord,
  meshFileJson,
  parseShotSpec,
  readStrandData,
  sequenceGroomColliders,
  strandFileData,
  type Pixels,
} from '../src/engines/character-detail/hair/pipeline.js';
import {
  armCapsules,
  BODY_EXPORT_SCHEMA,
  TORSO_RULES,
  parseBodyExport,
  repoRelative,
  torsoSurfaceFile,
  torsoSurfaceFromBody,
  torsoSurfaceFromFile,
  trunkSurface,
} from '../src/engines/character-detail/hair/torso.js';
import {
  HAIR_RENDER_CALIBRATION,
  MIN_MESH_GAIN,
  STRAND_COLOUR_EXPONENT,
  affineMeshGain,
  calibrationStep,
  renderGains,
  type LodColourRow,
  type RenderCalibration,
} from '../src/engines/character-detail/hair/render-calibration.js';

const FX = JSON.parse(fs.readFileSync('tests/fixtures/character-detail/scalp-e2e-01.json', 'utf8')) as ScalpFixture;
const rig = JSON.parse(fs.readFileSync('tests/fixtures/motion/makehuman-rig.json', 'utf8')) as { bones: string[]; parents: number[]; rest: number[]; ground: number };
const HEAD_MATRIX = rig.rest.slice(16 * rig.bones.indexOf('head'), 16 * rig.bones.indexOf('head') + 16);
const boneFrameOf = (m: ArrayLike<number>): RigidFrame => ({ origin: [m[3], m[7], m[11]], x: [m[0], m[4], m[8]], y: [m[1], m[5], m[9]], z: [m[2], m[6], m[10]] });

/** The committed table's renderer and base gains without its entries: the synthetic tests do not depend on the calibration. */
const EMPTY_TABLE: RenderCalibration = { ...HAIR_RENDER_CALIBRATION, meshSpecularTint: false, styles: {}, measured: {}, exceptions: [] };
describe('pipeline: coordinates and files', () => {
  it('invertAffine inverts a bone matrix; a singular one throws', () => {
    const inv = invertAffine(HEAD_MATRIX);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += inv[4 * r + k] * HEAD_MATRIX[4 * k + c];
        expect(s).toBeCloseTo(r === c ? 1 : 0, 9);
      }
    expect(() => invertAffine([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toThrow(/singular/);
  });

  it('hair head frame → head bone local → back is the identity; the head joint is the bone origin', () => {
    const hair = headFrameFromBone(boneFrameOf(HEAD_MATRIX));
    const t = boneLocalTransform(hair, HEAD_MATRIX);
    const o = t.toBone([0, 0, 0]);
    for (const v of o) expect(Math.abs(v)).toBeLessThan(1e-9);
    for (const p of [
      [0.1, -0.05, 0.12],
      [-0.08, 0.11, -0.2],
    ] as V3[]) {
      const back = t.toHair(t.toBone(p));
      for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(p[k], 9);
    }
    // hair z (up at rest) is the bone's y axis (Blender bones point along +y)
    const up = t.toBone([0, 0, 1]);
    expect(up[1]).toBeCloseTo(1, 6);
  });

  it('strand files: positions, widths and tints round-trip; wrong sizes throw (synthetic)', () => {
    const s = { count: 2, points: 3, width: Float64Array.from([0.0001, 0.0002]), tint: Float64Array.from([0.9, 1.1]) };
    const pos = Float32Array.from({ length: 18 }, (_, i) => i * 0.01);
    const data = strandFileData(s, pos);
    expect(data.length).toBe(18 + 4);
    const back = readStrandData({ frame: 'head', format: 'f32', count: 2, points: 3, data: 'x.f32' }, data);
    expect(Array.from(back.positions)).toEqual(Array.from(pos));
    expect(Array.from(back.width)).toEqual(Array.from(Float32Array.from(s.width)));
    expect(Array.from(back.tint)).toEqual(Array.from(Float32Array.from(s.tint)));
    expect(() => strandFileData(s, pos.subarray(0, 15))).toThrow();
    expect(() => readStrandData({ frame: 'head', format: 'f32', count: 3, points: 3, data: 'x.f32' }, data)).toThrow();
  });

  it('mesh files carry alpha for the envelope and need opacity for cards (synthetic)', () => {
    const env = {
      representation: 'shell',
      positions: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangles: Uint32Array.from([0, 1, 2]),
      tint: Float32Array.from([1, 1, 1]),
      alpha: Float32Array.from([1, 0.6, 0.25]),
    } as unknown as MeshLevel;
    const j = meshFileJson(env, env.positions);
    expect(j.alpha).toEqual([1, 0.6, 0.25]);
    expect(j.frame).toBe('head');
    const cards = { ...env, representation: 'cards', alpha: undefined } as unknown as MeshLevel;
    expect(() => meshFileJson(cards, env.positions)).toThrow(/opacity/);
  });
});

describe('pipeline: render plans', () => {
  it('shot specs: id:style:level:view[:variant][:mesh]; unknown levels, views and ids are refused', () => {
    expect(parseShotSpec('a:long:L0:tq:hood:mesh')).toEqual({ id: 'a', style: 'long', level: 'L0', view: 'tq', variant: 'hood', containerMesh: true });
    expect(parseShotSpec('b:none:none:far')).toEqual({ id: 'b', style: 'none', level: 'none', view: 'far' });
    expect(() => parseShotSpec('a:long:L4:tq')).toThrow(/level/);
    expect(() => parseShotSpec('a:long:L0:top')).toThrow(/view/);
    expect(() => parseShotSpec('a b:long:L0:tq')).toThrow(/id/);
    expect(() => parseShotSpec('a:long:L0')).toThrow();
    expect(exportBase('long', 'L0', 'hood')).toBe('long-hood-L0');
  });

  it('each level draws its files with the gains of the table (a candidate table overrides per style and level)', () => {
    const table: RenderCalibration = { ...EMPTY_TABLE, styles: { long: { L2: { mesh: 0.5 }, hybrid: { strands: 0.9, mesh: [0.5, 0.45, 0.4] } } } };
    const plan = hairRenderPlan(['l0:long:L0:tq', 'l2:long:L2:far', 'l3:long:L3:tq', 'hy:long:L2:tq', 'hb:long:hybrid:tq', 'hd:long:L0:back:hood:mesh', 'bald:none:none:tq'].map(parseShotSpec), {
      dir: '/x/',
      colours: { long: [0.08, 0.05, 0.03] },
      hide: ['App_short02'],
      calibration: table,
    }) as { samples: number; width: number; shots: Array<Record<string, any>> };
    expect(plan.samples).toBe(24);
    expect(plan.width).toBe(480);
    const [l0, l2, l3, , hb, hd, bald] = plan.shots;
    expect(l0.strands).toEqual([{ file: '/x/long-L0-strands.json', colour: [0.08, 0.05, 0.03], gain: renderGains('long', 'L0', table).strands }]);
    expect(l0.shells.map((s: { kind: string }) => s.kind)).toEqual(['underlayer']);
    expect(l2.distance).toBe(HAIR_VIEWS.far.distance);
    expect(l2.shells[0]).toMatchObject({ file: '/x/long-L2-mesh.json', kind: 'cards', gain: 0.5 });
    expect(l3.shells).toEqual([{ file: '/x/long-L3-mesh.json', colour: [0.08, 0.05, 0.03], kind: 'envelope', gain: renderGains('long', 'L3', table).mesh }]);
    expect(hb.strands[0].gain).toBe(0.9);
    expect(hb.shells.map((s: { kind: string }) => s.kind)).toEqual(['cards', 'underlayer']);
    expect(hb.shells[0].gain).toEqual([0.5, 0.45, 0.4]);
    expect(hd.strands[0].file).toBe('/x/long-hood-L0-strands.json');
    expect(hd.shells.at(-1)).toMatchObject({ file: '/x/long-hood-container-mesh.json', kind: 'plain' });
    expect(bald.strands).toBeUndefined();
    expect(bald.hide).toEqual(['App_short02']);
    expect(() => hairRenderPlan([parseShotSpec('a:afro:L0:tq')], { dir: '/x', colours: {}, hide: [] })).toThrow(/colour/);
  });

  it('meshSpecularTint: cards and the envelope get the hair-hued specular, strands and the underlayer do not', () => {
    const shots = ['l2:long:L2:tq', 'l3:long:L3:tq', 'hb:long:hybrid:tq', 'l0:long:L0:tq'].map(parseShotSpec);
    const o = { dir: '/x', colours: { long: [0.08, 0.05, 0.03] as V3 }, hide: [] };
    type Shot = { strands?: Array<Record<string, unknown>>; shells: Array<Record<string, unknown>> };
    const on = (hairRenderPlan(shots, { ...o, calibration: { ...EMPTY_TABLE, meshSpecularTint: true } }) as { shots: Shot[] }).shots;
    const off = (hairRenderPlan(shots, { ...o, calibration: { ...EMPTY_TABLE, meshSpecularTint: false } }) as { shots: Shot[] }).shots;
    const tinted = (ss: Shot[]): string[] => ss.flatMap((s) => [...(s.strands ?? []), ...s.shells].filter((x) => x.specularTint === true).map((x) => String(x.kind ?? 'strands')));
    expect(tinted(on)).toEqual(['cards', 'envelope', 'cards']);
    expect(tinted(off)).toEqual([]);
    expect(off.flatMap((s) => s.shells).some((x) => 'specularTint' in x)).toBe(false);
    // a style and level of the table can differ from the table's default (ponytail: untinted, see HAIR_RENDER_CALIBRATION)
    const perLevel = (hairRenderPlan(shots, { ...o, calibration: { ...EMPTY_TABLE, meshSpecularTint: true, styles: { long: { L3: { meshSpecularTint: false } } } } }) as { shots: Shot[] }).shots;
    expect(tinted(perLevel)).toEqual(['cards', 'cards']);
  });

  it('renderGains: base where the table has no entry, the entry where it has one', () => {
    const t: RenderCalibration = { ...EMPTY_TABLE, base: { strands: 1, mesh: 0.65, underlayer: 0.6 }, styles: { afro: { L3: { mesh: 0.4 } } } };
    expect(renderGains('afro', 'L3', t)).toEqual({ strands: 1, mesh: 0.4, underlayer: 0.6, meshSpecularTint: false });
    expect(renderGains('long', 'L3', t)).toEqual({ strands: 1, mesh: 0.65, underlayer: 0.6, meshSpecularTint: false });
    const tinted: RenderCalibration = { ...t, meshSpecularTint: true, styles: { afro: { L3: { mesh: 0.4, meshSpecularTint: false } } } };
    expect(renderGains('afro', 'L3', tinted).meshSpecularTint).toBe(false);
    expect(renderGains('long', 'L3', tinted).meshSpecularTint).toBe(true);
  });
});

describe('render gains calibration', () => {
  it('a step moves mesh gains by one number (the mean L0 ÷ level ratio) and strand gains per channel by its 1/2.5 power; levels within tolerance keep theirs', () => {
    const base: RenderCalibration = { ...EMPTY_TABLE, styles: {}, measured: {} };
    const row = (b: string, level: string, view: string, r: number, deltaE: number) => ({ base: b, level, view, ratio: [r, r, r] as [number, number, number], deltaE });
    const next = calibrationStep(
      base,
      [
        row('long', 'L3', 'tq', 0.8, 5),
        row('long', 'L3', 'far', 0.9, 3),
        row('long', 'L1', 'tq', 1.2, 4),
        row('long', 'L1', 'far', 1.2, 4),
        row('long', 'hybrid', 'tq', 0.5, 9),
        row('long', 'hybrid', 'far', 0.5, 9),
        row('long', 'L2', 'tq', 1.01, 0.4),
        row('long', 'L2', 'far', 0.99, 0.6),
        row('long-hood', 'L3', 'tq', 0.1, 50),
      ],
      { version: '9.9.9', source: 'test' },
    );
    expect(next.version).toBe('9.9.9');
    const g = Math.sqrt(0.8 * 0.9);
    expect(renderGains('long', 'L3', next).mesh).toBe(Math.round(0.65 * g * 1e4) / 1e4);
    expect((renderGains('long', 'L1', next).strands as readonly number[])[0]).toBeCloseTo(1.2 ** (1 / STRAND_COLOUR_EXPONENT), 4);
    expect(renderGains('long', 'hybrid', next).mesh).toBeCloseTo(0.325, 4);
    expect((renderGains('long', 'hybrid', next).strands as readonly number[])[2]).toBeCloseTo(0.5 ** 0.4, 4);
    expect(renderGains('long', 'L2', next)).toEqual(renderGains('long', 'L2', base));
    expect(next.measured.long).toEqual({ L3: [5, 3], L1: [4, 4], hybrid: [9, 9], L2: [0.4, 0.6] });
    // the variant (long-hood) is not a style of the table; the input table is not changed
    expect(Object.keys(next.styles)).toEqual(['long']);
    expect(base.styles).toEqual({});
  });

  it('affine mesh step: one gain for the three channels from the colour lines of two renders; levels no gain brings within ΔE 3 are listed, and those lighter than L0 even when black keep their gains (synthetic)', () => {
    // rendered colour = floor + slope × gain per channel (what the calibration renders showed: specular light and, for
    // cards, the skin seen through them do not scale with the base colour)
    const L0: [number, number, number] = [0.06, 0.04, 0.03];
    const render = (base: string, level: string, view: string, gain: number, floor: number[], slope: number[] = L0): LodColourRow => {
      const c = [0, 1, 2].map((k) => floor[k] + slope[k] * gain) as [number, number, number];
      return { base, level, view, ratio: [L0[0] / c[0], L0[1] / c[1], L0[2] / c[2]], deltaE: 5, l0Colour: L0, levelColour: c };
    };
    // a floor of a third of L0 in every channel and a slope of L0: L0 at gain 2/3 exactly
    const reachable = L0.map((x) => x / 3),
      above = [0.07, 0.05, 0.04],
      // red above L0 even when black, green and blue far below: no single gain gets close
      split = [0.07, 0.004, 0.003];
    const prevTable: RenderCalibration = { ...EMPTY_TABLE, version: '0.1.0' };
    const table: RenderCalibration = { ...EMPTY_TABLE, version: '0.2.0', styles: { long: { L3: { mesh: 0.5 }, L2: { mesh: [0.5, 0.45, 0.4] }, hybrid: { mesh: 0.5 } } } };
    const both = (g: number, gl2: number[]): LodColourRow[] =>
      ['tq', 'far'].flatMap((v) => [
        render('long', 'L3', v, g, reachable),
        { ...render('long', 'L2', v, gl2[0], above), levelColour: above.map((f, k) => f + L0[k] * gl2[k]) as [number, number, number] },
        render('long', 'hybrid', v, g, split),
      ]);
    const prevRows = both(0.65, [0.65, 0.65, 0.65]);
    const rows = both(0.5, [0.5, 0.45, 0.4]);
    const a = affineMeshGain(
      'long',
      'L3',
      rows.filter((r) => r.level === 'L3'),
      0.5,
      { table: prevTable, rows: prevRows },
    )!;
    expect(a.gain).toBeCloseTo(2 / 3, 3);
    expect(a.deltaE).toBeLessThan(0.05);
    expect(a.floor[0]).toBeCloseTo(1 / 3, 3);
    const next = calibrationStep(table, rows, { version: '0.3.0', source: 'test', previous: { table: prevTable, rows: prevRows } });
    expect(renderGains('long', 'L3', next).mesh).toBe(a.gain);
    // one number for the three channels, however the channels' gains differed before
    expect(typeof renderGains('long', 'hybrid', next).mesh).toBe('number');
    expect(renderGains('long', 'L2', next).mesh).toEqual([0.5, 0.45, 0.4]);
    expect(next.exceptions!.map((e) => `${e.style}:${e.level}`).sort()).toEqual(['long:L2', 'long:hybrid']);
    expect(next.exceptions!.find((e) => e.level === 'L2')!.why).toMatch(/1\.17 \/ 1\.25 \/ 1\.33 × L0.*gains stay/);
    expect(next.exceptions!.find((e) => e.level === 'hybrid')!.why).toMatch(/closest a mesh gain comes is ΔE/);
    // only the views both renders have count; none: the ratio step
    expect(
      affineMeshGain(
        'long',
        'L3',
        rows.filter((r) => r.level === 'L3'),
        0.5,
        { table: prevTable, rows: prevRows.filter((r) => r.view === 'tq') },
      )!.gain,
    ).toBeCloseTo(2 / 3, 3);
    expect(affineMeshGain('long', 'L3', rows, 0.5, { table: prevTable, rows: [] })).toBeNull();
    // never below MIN_MESH_GAIN
    const dark = affineMeshGain('long', 'L3', [render('long', 'L3', 'tq', 0.5, [0.059, 0.039, 0.0299])], 0.5, { table: prevTable, rows: [render('long', 'L3', 'tq', 0.65, [0.059, 0.039, 0.0299])] })!;
    expect(dark.gain).toBeGreaterThanOrEqual(MIN_MESH_GAIN);
  });

  it('affine mesh step: the gain brings the worse view within ΔE 3 (the mean over the views left one view above it; synthetic)', () => {
    const L0: [number, number, number] = [0.06, 0.04, 0.03];
    // three-quarter: L0 at gain 1 on a steep line; far: a floor of 0.2 × L0 and half the slope (L0 at gain 1.6)
    const line = { tq: { a: [0, 0, 0], b: L0 }, far: { a: L0.map((x) => x * 0.2), b: L0.map((x) => x * 0.5) } };
    const row = (view: 'tq' | 'far', gain: number): LodColourRow => {
      const c = [0, 1, 2].map((k) => line[view].a[k] + line[view].b[k] * gain) as [number, number, number];
      return { base: 'bob', level: 'L3', view, ratio: [L0[0] / c[0], L0[1] / c[1], L0[2] / c[2]], deltaE: deltaE(L0, c), l0Colour: L0, levelColour: c };
    };
    const prev: RenderCalibration = { ...EMPTY_TABLE, version: '0.1.0', styles: { bob: { L3: { mesh: 0.5 } } } };
    const a = affineMeshGain('bob', 'L3', [row('tq', 0.8), row('far', 0.8)], 0.8, { table: prev, rows: [row('tq', 0.5), row('far', 0.5)] })!;
    // the mean is least at gain 1 (three-quarter 0, far 4.67); the worse view is least at 1.218 (both 2.84)
    expect(a.gain).toBeCloseTo(1.218, 2);
    expect(a.deltaE).toBeLessThanOrEqual(3);
    for (const v of ['tq', 'far'] as const) expect(row(v, a.gain).deltaE, v).toBeLessThanOrEqual(3);
  });

  it('the committed table: every level of every style was measured within ΔE 3 of L0 at both views, or is listed as not', () => {
    const t = HAIR_RENDER_CALIBRATION;
    expect(t.version).not.toBe('0.0.0');
    // every style, every level but L0 (the reference)
    for (const style of HAIR_STYLES) expect(Object.keys(t.measured[style] ?? {}).sort(), style).toEqual(['L1', 'L2', 'L3', 'hybrid']);
    for (const [style, levels] of Object.entries(t.measured))
      for (const [level, [tq, far]] of Object.entries(levels!)) {
        const listed = (t.exceptions ?? []).some((e) => e.style === style && e.level === level);
        if (!listed) {
          expect(tq, `${style} ${level} tq`).toBeLessThanOrEqual(3);
          expect(far, `${style} ${level} far`).toBeLessThanOrEqual(3);
        }
      }
  });
});

describe('pipeline: LOD colour', () => {
  /** w × h image of one grey with a square of another (synthetic). */
  const image = (grey: number, square: number, x0: number, size: number, w = 20): Pixels => {
    const data = new Uint8Array(w * w * 3).fill(grey);
    for (let y = x0; y < x0 + size; y++) for (let x = x0; x < x0 + size; x++) data.fill(square, 3 * (y * w + x), 3 * (y * w + x) + 3);
    return { width: w, height: w, data };
  };

  it('mean linear colour of the pixels that are hair in both renders and their CIE76 ΔE', () => {
    const bald = image(128, 128, 0, 0);
    const l0 = image(128, 40, 2, 10);
    const level = image(128, 50, 4, 10); // shares an 8 × 8 square with L0
    expect(hairMask(bald, l0).reduce((a, b) => a + b, 0)).toBe(100);
    const c = lodColour(bald, l0, level);
    expect(c.pixels).toBe(64);
    const a = srgbToLinear(40 / 255),
      b = srgbToLinear(50 / 255);
    for (let k = 0; k < 3; k++) {
      expect(c.l0[k]).toBeCloseTo(a, 12);
      expect(c.level[k]).toBeCloseTo(b, 12);
      expect(c.ratio[k]).toBeCloseTo(a / b, 12);
    }
    expect(c.deltaE).toBeCloseTo(deltaE([a, a, a], [b, b, b]), 9);
    expect(c.lightness[1]).toBeGreaterThan(c.lightness[0]);
    expect(lodColour(bald, l0, l0).deltaE).toBe(0);
    expect(() => lodColour(bald, l0, image(128, 50, 15, 3))).toThrow(/no pixel/);
    expect(() => hairMask(bald, image(128, 40, 0, 2, 10))).toThrow();
  });

  it('a hair-colour row keeps the level name, so a calibration step files the gains under the level', () => {
    // the first hair-colour spread the measurement over the row: `level` became the level's colour and calibrationStep
    // filed every gain under a colour ("0.1749,0.1301,0.1033") instead of L3
    const bald = image(128, 128, 0, 0);
    const c = lodColour(bald, image(128, 40, 2, 10), image(128, 60, 2, 10));
    const row = lodColourRecord('long', 'L3', 'tq', c);
    expect(row.level).toBe('L3');
    expect(row.levelColour).toEqual(c.level);
    expect(row.l0Colour).toEqual(c.l0);
    const next = calibrationStep(EMPTY_TABLE, [row, lodColourRecord('long', 'L3', 'far', c)], { version: '9.9.9', source: 'test' });
    expect(Object.keys(next.styles.long ?? {})).toEqual(['L3']);
    expect(Object.keys(next.measured.long ?? {})).toEqual(['L3']);
  });
});

describe('pipeline: lightness distribution and silhouette (1.1.0)', () => {
  /** 16 × 16 image: grey background, a square of side `size` at (x0, x0) whose pixels alternate between two greys */
  const img = (x0: number, size: number, a: number, b: number): Pixels => {
    const w = 16,
      data = new Uint8Array(w * w * 3).fill(128);
    for (let y = x0; y < x0 + size; y++) for (let x = x0; x < x0 + size; x++) data.fill((x + y) % 2 ? a : b, 3 * (y * w + x), 3 * (y * w + x) + 3);
    return { width: w, height: w, data };
  };
  const bald = img(0, 0, 0, 0);

  it('quantileOf interpolates between ranks', () => {
    expect(quantileOf([1, 2, 3, 5], 0.5)).toBeCloseTo(2.5, 12);
    expect(quantileOf([1, 2, 3, 5], 1)).toBe(5);
    expect(Number.isNaN(quantileOf([], 0.5))).toBe(true);
  });

  it('a flat level with the mean lightness of a textured L0 has ΔE ≈ 0 but a quantile distance, a smaller spread and no local contrast', () => {
    // L0: strands of two greys (20 and 60) in a checker; the level: one flat grey of the same mean linear colour
    const l0 = img(2, 12, 20, 60);
    const lin = (v: number) => srgbToLinear(v / 255);
    const mean = (lin(20) + lin(60)) / 2;
    const flatGrey = Math.round(255 * (mean <= 0.0031308 ? 12.92 * mean : 1.055 * mean ** (1 / 2.4) - 0.055));
    const flat = img(2, 12, flatGrey, flatGrey);
    expect(lodColour(bald, l0, flat).deltaE).toBeLessThan(0.5);
    const d = lodLightness(bald, l0, flat, undefined, 4);
    expect(d.pixels).toBe(144);
    expect(d.quantileDistance).toBeGreaterThan(5);
    expect(d.spread[0]).toBeGreaterThan(10);
    expect(d.spread[1]).toBeCloseTo(0, 9);
    expect(d.localContrast[0]).toBeGreaterThan(5);
    expect(d.localContrast[1]).toBeCloseTo(0, 9);
    // the same image: no distance
    const same = lodLightness(bald, l0, l0, undefined, 4);
    expect(same.quantileDistance).toBeCloseTo(0, 12);
    expect(same.localContrast[0]).toBeCloseTo(same.localContrast[1], 12);
  });

  it('silhouetteIoU: intersection over union of the hair masks', () => {
    const a = img(2, 8, 20, 20),
      b = img(6, 8, 20, 20);
    // 8 × 8 squares overlapping in 4 × 4: 16 / (64 + 64 − 16)
    expect(silhouetteIoU(bald, a, b)).toEqual({ iou: 16 / 112, l0: 64, level: 64 });
    expect(silhouetteIoU(bald, a, a).iou).toBe(1);
  });
});

describe('cards: opacity', () => {
  it('cardOpacity is the covered share of strands lying at random over the card (Poisson), not their summed area', () => {
    // strands of exactly the card's area cover 1 − 1/e of it (1.3.0: min(1, ratio) = 1, an opaque card)
    expect(cardOpacity(1, 1)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(cardOpacity(0.5, 1)).toBeCloseTo(1 - Math.exp(-0.5), 12);
    expect(cardOpacity(3, 1)).toBeLessThan(1);
    expect(cardOpacity(0, 1)).toBe(0);
    expect(cardOpacity(1, 0)).toBe(1);
  });
});

describe('torso collider from a body export', () => {
  /** A synthetic body export: an open cylinder of radius 0.15 m around the vertical axis (z 1.1…1.5 m) as the skin. */
  const cylinderBody = (): unknown => {
    const positions: number[] = [],
      triangles: number[] = [];
    const S = 64,
      R = 10;
    for (let r = 0; r <= R; r++) for (let s = 0; s < S; s++) positions.push(0.15 * Math.cos((2 * Math.PI * s) / S), 0.15 * Math.sin((2 * Math.PI * s) / S), 1.1 + (0.4 * r) / R);
    for (let r = 0; r < R; r++)
      for (let s = 0; s < S; s++) {
        const a = r * S + s,
          b = r * S + ((s + 1) % S);
        triangles.push(a, b, b + S, a, b + S, a + S);
      }
    const bone = (head: V3, matrix: number[]) => ({ head, tail: [head[0], head[1], head[2] + 0.1], matrix });
    const at = (p: V3): number[] => [1, 0, 0, p[0], 0, 1, 0, p[1], 0, 0, 1, p[2], 0, 0, 0, 1];
    return {
      schema: BODY_EXPORT_SCHEMA,
      exporter: '1.0.0',
      blender: '5.0.1',
      source: '/somewhere/output/_characters/x/dressed.blend',
      band: { below: 0.4, above: 0.06, neckZ: 1.5 },
      ground: 0,
      // head bone: x = −world y, y = world z, z = −world x, so that its hair head frame has the world axes
      bones: {
        head: bone([0, 0, 1.6], [0, 0, -1, 0, -1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 0, 1]),
        'clavicle.L': bone([0.02, 0, 1.45], at([0.02, 0, 1.45])),
        'clavicle.R': bone([-0.02, 0, 1.45], at([-0.02, 0, 1.45])),
        spine01: bone([0, 0, 1.4], at([0, 0, 1.4])),
        // the lowest spine bone (pelvis): not used for the cast centre (1.0.0 of torso.ts in this round used it)
        spine05: bone([0, 0, 0.95], at([0, 0, 0.95])),
      },
      objects: { GenBody: { kind: 'skin', positions, triangles } },
    };
  };

  it('ray-cast from inside the upper chest: the radius is the cylinder’s along the horizontal and along a 30° downward ray', () => {
    const body = parseBodyExport(cylinderBody());
    const s = torsoSurfaceFromBody(body);
    // cast centre: ¼ + ¼ of the clavicle heads + ½ of spine01 (inside the upper chest), lowered by TORSO_RULES.drop, in the head frame (head at z 1.6)
    expect(s.center[2]).toBeCloseTo(1.425 - TORSO_RULES.drop - 1.6, 9);
    expect(s.azimuths).toBe(TORSO_RULES.azimuths);
    const cos30 = Math.cos(Math.PI / 6);
    for (const az of [0, 0.7, 1.9, -2.6]) {
      expect(radialRadius(s, [Math.sin(az), -Math.cos(az), 0])).toBeCloseTo(0.15, 2);
      expect(radialRadius(s, [Math.sin(az) * cos30, -Math.cos(az) * cos30, -0.5])).toBeCloseTo(0.15 / cos30, 2);
    }
    expect(s.source).toContain('output/_characters/x/dressed.blend');
    expect(s.source).not.toContain('/somewhere');
    // the stored file round-trips within its 0.1 mm rounding
    const back = torsoSurfaceFromFile(JSON.parse(JSON.stringify(torsoSurfaceFile(s))));
    for (let k = 0; k < s.radius.length; k++) expect(Math.abs(back.radius[k] - s.radius[k])).toBeLessThanOrEqual(0.00005 + 1e-12);
    expect(() => torsoSurfaceFromFile({ ...torsoSurfaceFile(s), radius: [1] })).toThrow(/grid/);
    expect(() => torsoSurfaceFromFile({ ...torsoSurfaceFile(s), schema: 'x' as never })).toThrow(/torso/);
  });

  it('a garment collar above the neck base is a collider; the neck skin above it is not (torso 1.0.0 cut both)', () => {
    /** a ring of radius r from z0 to z1 (world, around the vertical axis) */
    const ring = (r: number, z0: number, z1: number) => {
      const positions: number[] = [],
        triangles: number[] = [];
      const S = 64;
      for (const z of [z0, z1]) for (let s = 0; s < S; s++) positions.push(r * Math.cos((2 * Math.PI * s) / S), r * Math.sin((2 * Math.PI * s) / S), z);
      for (let s = 0; s < S; s++) triangles.push(s, (s + 1) % S, S + ((s + 1) % S), s, S + ((s + 1) % S), S + s);
      return { positions, triangles };
    };
    const b = cylinderBody() as { objects: Record<string, unknown> };
    // the shirt's collar: 0.16 m round, from 10 mm below to 35 mm above the neck base (1.5 m); the neck: skin above it
    b.objects.Shirt = { kind: 'garment', ...ring(0.16, 1.49, 1.535) };
    b.objects.Neck = { kind: 'skin', ...ring(0.06, 1.5, 1.6) };
    const s = torsoSurfaceFromBody(parseBodyExport(b));
    // cast centre at z 1.365 (world): the collar's top edge is 0.17 m above it, 0.16 m out (46.7°); the skin cylinder
    // ends at 42.0°, so a ray along the grid row at 44.5° meets the collar only
    const el = (44.5 * Math.PI) / 180;
    for (const az of [0, 1.2, Math.PI, -2]) {
      const r = radialRadius(s, [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)]);
      expect(r).toBeGreaterThan(0.16 / Math.cos(el) - 0.01);
    }
    // the neck skin is still left out: a steep ray (75°) towards it meets nothing
    const steep = (75 * Math.PI) / 180;
    expect(radialRadius(s, [0, -Math.cos(steep), Math.sin(steep)])).toBe(0);
    expect(s.source).toContain('Shirt');
  });

  it('a backpack is a closed solid behind the back; its top alone, as the exporter up to 1.0.0 cut it, is left out (with it a torso that jumped to the pack’s back edge and back within one row)', () => {
    // 0.3 m wide, from the back (y 0.15) to y 0.3, z 1.0 to 1.42: the band (from 1.1 m on) holds its upper four vertices only
    const corners = [1.0, 1.42].flatMap((z) => [-0.15, 0.15].flatMap((x) => [0.15, 0.3].flatMap((y) => [x, y, z])));
    const faces = [
      [0, 2, 3, 1],
      [4, 5, 7, 6],
      [0, 1, 5, 4],
      [2, 6, 7, 3],
      [0, 4, 6, 2],
      [1, 3, 7, 5],
    ].flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
    const withPack = (positions: number[], triangles: number[]) => {
      const b = cylinderBody() as { objects: Record<string, unknown> };
      b.objects.Eq_backpack = { kind: 'equipment', positions, triangles };
      return torsoSurfaceFromBody(parseBodyExport(b));
    };
    const without = torsoSurfaceFromBody(parseBodyExport(cylinderBody()));
    const lid = withPack(corners.slice(12), [0, 1, 3, 0, 3, 2]);
    expect(lid.radius).toEqual(without.radius);
    expect(lid.source).toMatch(/without Eq_backpack, cut open by the band/);
    const whole = withPack(corners, faces);
    expect(whole.source).toMatch(/GenBody \+ Eq_backpack.*upper chest$/);
    // straight behind the back, from the cast centre (z 1.365): the pack's back from 24° down to its top edge (10° up), its top
    // above that, and no step where they meet
    const behind = (deg: number): number => radialRadius(whole, [0, Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]);
    for (const deg of [-23.75, -4.25, 8.75]) expect(behind(deg)).toBeCloseTo(0.3 / Math.cos((deg * Math.PI) / 180), 3);
    expect(behind(15.25)).toBeCloseTo(0.055 / Math.sin((15.25 * Math.PI) / 180), 3);
  });

  it('the trunk follows the body as far down as the band goes, and falls straight down from its end (from 40° under the chest it left 30 mm of the small of the back outside, from the last row of the grid 29 mm of the hips)', () => {
    const b = cylinderBody() as { objects: { GenBody: { positions: number[]; triangles: number[] } } };
    // from z 1.22 m down to the end of the band (1.1 m) the body widens from 0.15 to 0.18 m
    const P = b.objects.GenBody.positions;
    for (let i = 0; i < P.length; i += 3) {
      const wider = 1 + (Math.max(0, 1.22 - P[i + 2]) / 0.12) * 0.2;
      P[i] *= wider;
      P[i + 1] *= wider;
    }
    const body = parseBodyExport(b);
    const shoulders = [{ kind: 'capsule', id: 'shoulder', a: [0, 0, -0.2], b: [0.25, 0, -0.2], radius: 0.05 }] as Parameters<typeof trunkSurface>[1];
    const trunk = trunkSurface(torsoSurfaceFromBody(body, undefined, undefined, TORSO_RULES.trunkElMinDeg), shoulders);
    const at = (r: number, z: number): V3 => [0, r, z - 1.6];
    for (const [r, z] of [
      [0.15, 1.3],
      [0.165, 1.16],
      [0.17, 1.14],
      // the end of the band and below it: straight down from its widest, last edge, not from the last row of the grid that meets
      // it (53° down, 0.17 m)
      [0.18, 1.105],
      [0.18, 1.0],
      [0.18, 0.9],
    ]) {
      expect(penetration(trunk, at(r - 0.005, z))).toBeGreaterThan(0);
      expect(penetration(trunk, at(r + 0.005, z))).toBeLessThanOrEqual(0);
    }
    // the band is cut through whole triangles, its lower edge is a saw: a direction that ends in a gap has the wall of those beside it
    b.objects.GenBody.triangles = b.objects.GenBody.triangles.filter((_, i) => i >= 6 * 64 || Math.floor(i / 6) % 4 < 2);
    const sawn = trunkSurface(torsoSurfaceFromBody(parseBodyExport(b), undefined, undefined, TORSO_RULES.trunkElMinDeg), shoulders);
    for (let az = 0; az < 360; az += 5) {
      const [x, y] = [Math.sin((az * Math.PI) / 180), Math.cos((az * Math.PI) / 180)];
      expect(penetration(sawn, [0.175 * x, 0.175 * y, -0.6]), `${az}°`).toBeGreaterThan(0);
      expect(penetration(sawn, [0.185 * x, 0.185 * y, -0.6]), `${az}°`).toBeLessThanOrEqual(0);
    }
    // the rows from 40° under the chest up are the ones of a trunk made from the torso as the groom has it
    const short = trunkSurface(torsoSurfaceFromBody(body), shoulders);
    expect([trunk.elevations, trunk.elMin]).toEqual([short.elevations, expect.closeTo(short.elMin, 12)]);
    const rows = 10 * trunk.azimuths;
    expect(Math.max(...short.radius.map((r, i) => (i < rows ? 0 : Math.abs(r - trunk.radius[i]))))).toBeLessThan(1e-12);
    expect(penetration(short, at(0.165, 1.12))).toBeLessThanOrEqual(0);
  });

  it('upper arms: two capsules on the sleeve, where it is and not around the bone, each with the mean radius of its half; what is under the sleeve and the side of the body do not count', () => {
    const joints: ArmJoints = { upperarm: { L: [0.18, 0, 1.42], R: [-0.18, 0, 1.42] }, elbow: { L: [0.3, 0, 1.2], R: [-0.3, 0, 1.2] } };
    /** points around an axis `forward` (m) in front of the bone, at a radius that goes from r0 to r1 */
    const sleeve = (s: 'L' | 'R', r0: number, r1: number, forward: number): number[] => {
      const [a, b] = [joints.upperarm[s], joints.elbow[s]];
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const [x, z] = [(b[0] - a[0]) / l, (b[2] - a[2]) / l];
      const out: number[] = [];
      for (let i = 0; i < 40; i++)
        for (let k = 0; k < 64; k++) {
          const t = i / 40,
            r = r0 + (r1 - r0) * t,
            [c, d] = [r * Math.cos((2 * Math.PI * k) / 64), r * Math.sin((2 * Math.PI * k) / 64)];
          out.push(a[0] + t * l * x - c * z, d - forward, a[2] + t * l * z + c * x);
        }
      return out;
    };
    const b = cylinderBody() as { objects: Record<string, unknown> };
    b.objects = {
      Shirt: { kind: 'garment', positions: [...sleeve('L', 0.07, 0.05, 0.01), ...sleeve('R', 0.06, 0.04, 0)], triangles: [] },
      Arms: { kind: 'skin', positions: [...sleeve('L', 0.04, 0.03, 0), ...sleeve('R', 0.04, 0.03, 0)], triangles: [] },
      // a coat's front, 10 cm inside the shoulder joints: farther from the arm than its sleeve
      Chest: { kind: 'garment', positions: [0.08, 0, 1.4, -0.08, 0, 1.4, 0.08, 0.02, 1.35, -0.08, 0.02, 1.35], triangles: [] },
    };
    const arms = armCapsules(parseBodyExport(b), joints);
    for (const [s, r0, r1, forward] of [
      ['L', 0.07, 0.05, 0.01],
      ['R', 0.06, 0.04, 0],
    ] as ['L' | 'R', number, number, number][]) {
      const [upper, lower] = arms[s];
      expect([upper.id, lower.id]).toEqual([`arm-upper.${s}`, `arm-lower.${s}`]);
      expect(upper.b[1]).toBeCloseTo(-forward, 2);
      expect(Math.abs(upper.radius - (r0 + (r1 - r0) * 0.25))).toBeLessThan(0.002);
      expect(Math.abs(lower.radius - (r0 + (r1 - r0) * 0.75))).toBeLessThan(0.002);
      // from the joint over the middle to the elbow
      for (const [p, q] of [
        [upper.a, joints.upperarm[s]],
        [lower.b, joints.elbow[s]],
      ] as [V3, V3][])
        expect(Math.hypot(p[0] - q[0], p[1] + forward - q[1], p[2] - q[2])).toBeLessThan(0.003);
    }
    // a band that ends above the elbow: the lower half has the circle of the upper one; no arm at all is refused
    const short = structuredClone(b) as { objects: Record<string, { positions: number[] }> };
    short.objects.Shirt.positions = short.objects.Shirt.positions.filter((_, i, P) => P[3 * Math.floor(i / 3) + 2] > 1.36);
    delete short.objects.Arms;
    const cut = armCapsules(parseBodyExport(short), joints).L;
    expect(cut[1].radius).toBe(cut[0].radius);
    delete short.objects.Shirt;
    expect(() => armCapsules(parseBodyExport(short), joints)).toThrow(/upper arm/);
  });

  it('refuses a body export with a bad triangle index, a missing bone or another schema', () => {
    const b = cylinderBody() as { objects: Record<string, { triangles: number[] }>; bones: Record<string, unknown>; schema: string };
    expect(() => parseBodyExport({ ...b, schema: 'x' })).toThrow(/schema/);
    const bad = structuredClone(b);
    bad.objects.GenBody.triangles[0] = 1e6;
    expect(() => parseBodyExport(bad)).toThrow(/triangle index/);
    const noBone = structuredClone(b);
    delete noBone.bones['spine01'];
    expect(() => parseBodyExport(noBone)).toThrow(/spine01/);
    expect(repoRelative('/home/u/repo/output/_roundB2/a.blend')).toBe('output/_roundB2/a.blend');
    expect(repoRelative('/tmp/a.blend')).toBe('/tmp/a.blend');
  });

  it('e2e-01 fixture: the torso lies below the scalp and holds the long hair out of the chest and shoulders', () => {
    const torso = fixtureTorsoSurface(FX)!;
    expect(torso).not.toBeNull();
    expect(torso.radius.length).toBe(torso.azimuths * torso.elevations);
    const scalp = scalpFromFixture(FX);
    for (let i = 0; i < scalp.positions.length; i += 3) expect(penetration(torso, [scalp.positions[i], scalp.positions[i + 1], scalp.positions[i + 2]])).toBeLessThanOrEqual(0);
    // shoulders: wider than the head (radius along ±x at shoulder height, below the head joint)
    expect(radialRadius(torso, [1, 0, 0])).toBeGreaterThan(0.12);
    expect(radialRadius(torso, [-1, 0, 0])).toBeGreaterThan(0.12);
    const head = fixtureHeadSurface(FX),
      neck = fixtureNeckCapsule(FX)!;
    const g = growGroom(groomPreset('long', { guides: 120 }), { scalp, head, colliders: [neck, torso] });
    expect(measureClipping(g.strands.positions, [torso], 0.0005, (i) => i % g.strands.points === 0).inside).toBe(0);
  });
});

describe('pipeline: dynamics sequences (hair-sequence)', () => {
  const unit = (a: number[]): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const b = boneFrameOf(HEAD_MATRIX);
  const head0 = headFrameFromBone({ origin: b.origin, x: unit([...b.x]), y: unit([...b.y]), z: unit([...b.z]) });

  it('the upper arms hang on their own bones in the walk, go with the body where it is rigid and stay with it where the head turns alone', () => {
    const joints = armJointsFromRest(rig.bones, rig.rest);
    const mid = (p: V3, q: V3): V3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    const arm = (s: 'L' | 'R'): Capsule[] => {
      const [a, e] = [joints.upperarm[s], joints.elbow[s]];
      const caps: Capsule[] = [
        { kind: 'capsule', id: `arm-upper.${s}`, a, b: mid(a, e), radius: 0.05 },
        { kind: 'capsule', id: `arm-lower.${s}`, a: mid(a, e), b: e, radius: 0.04 },
      ];
      return caps.map((c) => colliderToLocal(c, head0));
    };
    const fig: SequenceFigure = {
      rig: { present: rig.bones, parents: rig.parents.map((p) => (p < 0 ? null : rig.bones[p])), rest: rig.rest },
      hairFrame: head0,
      shoulders: shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), head0)),
      arms: { L: arm('L'), R: arm('R') },
      trunk: fixtureTorsoSurface(FX)!,
      neck: fixtureNeckCapsule(FX),
      ground: () => rig.ground,
    };
    const dist = (p: V3, q: V3): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const cap = (body: ReturnType<typeof sequenceMotion>['body'][number], id: string): Capsule => body.find((c) => c.kind === 'capsule' && c.id === id) as Capsule;

    const walk = sequenceMotion(fig, 'walk');
    expect(walk.body.length).toBe(walk.head.length);
    for (const s of ['L', 'R'] as const) {
      // the elbow against the chest, which carries the trunk
      const reach = walk.body.map((body) => {
        const [shoulder, up, low] = [cap(body, `shoulder-outer.${s}`), cap(body, `arm-upper.${s}`), cap(body, `arm-lower.${s}`)];
        // from the posed shoulder joint to the elbow, in one piece of its length at rest
        expect(dist(up.a, shoulder.b)).toBeLessThan(1e-4);
        expect(dist(up.b, low.a)).toBeLessThan(1e-9);
        expect(Math.abs(dist(up.a, low.b) - dist(joints.upperarm[s], joints.elbow[s]))).toBeLessThan(1e-6);
        const trunk = body.find((c) => c.kind === 'radial')!;
        return colliderToLocal(low, { origin: trunk.center, x: trunk.axes!.x, y: trunk.axes!.y, z: trunk.axes!.z }).b[1];
      });
      // and it swings: carried by the chest the elbow would stay where it is
      expect(Math.max(...reach) - Math.min(...reach)).toBeGreaterThan(0.05);
    }

    for (const scenario of ['head-turn', 'jolt'] as const) {
      const { head, body } = sequenceMotion(fig, scenario);
      expect(dist(head.at(-1)!.x, head0.x) + dist(head.at(-1)!.y, head0.y)).toBeGreaterThan(0.5);
      for (const f of [0, head.length - 1])
        for (const c of [...fig.arms.L, ...fig.arms.R]) {
          const held = colliderToLocal(cap(body[f], c.id), scenario === 'jolt' ? head[f] : head0);
          expect(dist(held.a, c.a) + dist(held.b, c.b)).toBeLessThan(1e-6);
        }
    }
  });

  it('the groom rests on the colliders of frame 0: a still head keeps it (long hair grown without the shoulders settled 139 mm onto them)', () => {
    const scalp = scalpFromFixture(FX),
      surface = fixtureHeadSurface(FX),
      neck = fixtureNeckCapsule(FX)!;
    // the body capsules of the dynamics are in the world; the groom is grown in the hair head frame
    const bodyWorld = shoulderCapsules(bodyJointsFromRest(rig.bones, rig.rest));
    const cols = sequenceGroomColliders([neck], bodyWorld, head0);
    expect(cols[0]).toBe(neck);
    expect(cols).toHaveLength(1 + bodyWorld.length);
    const settled = (colliders: Parameters<typeof growGroom>[1]['colliders']): number => {
      const groom = growGroom(groomPreset('long', { guides: 120 }), { scalp, head: surface, colliders });
      const head = [head0, head0, head0];
      const d = new HairDynamics({ sequenceId: 'still', fps: 30, groom, head, headSurface: surface, headSolids: [neck], body: head.map(() => bodyWorld) });
      return strandDeviation(d.frame(2).local, d.definition.restLocal, groom.strands.points).max;
    };
    expect(settled(cols)).toBeLessThan(0.002);
    // the sequence's groom before: the neck only
    expect(settled([neck])).toBeGreaterThan(0.05);
  });
});

describe('hair commands: what they refuse', () => {
  const refuse = (): never => {
    throw new Error('not reached');
  };
  const cli = (options: Record<string, string>): HairCliContext => ({
    positional: ['no-such-head'],
    options: new Map(Object.entries(options)),
    requireWritingMode: () => undefined,
    blendOf: refuse,
    blenderBin: refuse,
    runOnBlend: refuse,
    headFile: refuse,
  });

  it('hair-export: the ellipsoid hood is retired (skin stood up to 38.5 mm out of it), and says so instead of building another hood', () => {
    expect(() => hairExport(cli({ contain: 'hood', hood: 'ellipsoid' }))).toThrow(/--hood is retired/);
  });

  it('hair-sequence: no motion without the torso the hair lies on (--body)', () => {
    expect(() => hairSequence(cli({ style: 'long', scenario: 'head-turn' }))).toThrow(/needs --body/);
    expect(() => hairSequence(cli({ style: 'long', scenario: 'head-turn', body: 'body.json' }))).toThrow('not reached');
  });
});
