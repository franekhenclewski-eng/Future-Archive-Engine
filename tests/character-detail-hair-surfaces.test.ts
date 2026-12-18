// Hair surfaces of the character detail engine, round B2 (src/engines/character-detail/hair): the L3 envelope's
// edges, the hood from the head surface and the afro's front hairline, measured with hair/measures.ts on the committed
// e2e-01 scalp fixture (tests/fixtures/character-detail/README-hair.md). Each test states the number the code before
// round B2 gave on the same fixture. Synthetic data only where a test says so.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HairStyle, V3 } from '../src/engines/character-detail/contracts.js';
import { fixtureHeadSurface, fixtureNeckCapsule, fixtureTorsoSurface, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import {
  bodyJointsFromRest,
  bodyJointsToLocal,
  constrainedByContainer,
  containerClearance,
  containerHolds,
  containerMesh,
  containerRadius,
  hoodContainer,
  hoodContainerFromSurface,
  HOOD_CLEARANCE,
  COLLISION_MARGIN,
  OPEN_CORNER,
  penetration,
  projectInPlace,
  projectOut,
  radialRadius,
  radialSurfaceFromEllipsoid,
  shoulderCapsules,
  surfaceNormal,
  touches,
  type EquipmentContainer,
  type HairCollider,
  type RadialSurface,
} from '../src/engines/character-detail/hair/collision.js';
import { HAIR_LAYER, RADIAL_HAIRLINE, bindChildren, groomPreset, growGroom, scalpHairline, type GroomContext } from '../src/engines/character-detail/hair/groom.js';
import {
  HAIR_SURFACE,
  blurEnvelopeField,
  boundaryDistance,
  buildEnvelope,
  buildStrands,
  capEnvelopeAtEdges,
  envelopeCapRegion,
  envelopeCell,
  envelopeEdgePoint,
  envelopeOccupancy,
  envelopeScalpCells,
  envelopeScalpDistance,
  envelopeSmoothPasses,
  nearScalpRadius,
  smoothInnerRadii,
} from '../src/engines/character-detail/hair/representations.js';
import { directionRaster, envelopeMeasures, scalpTriangleZones, strandZoneCoverage, viewDirection } from '../src/engines/character-detail/hair/measures.js';
import { containedRest } from '../src/engines/character-detail/hair/dynamics.js';
import { digest } from '../src/engines/character-detail/timeline.js';

const FX = JSON.parse(fs.readFileSync('tests/fixtures/character-detail/scalp-e2e-01.json', 'utf8')) as ScalpFixture;
const rig = JSON.parse(fs.readFileSync('tests/fixtures/motion/makehuman-rig.json', 'utf8')) as { bones: string[]; rest: number[] };
const unit = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const rigHead = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: unit([m[o], m[o + 4], m[o + 8]]), y: unit([m[o + 1], m[o + 5], m[o + 9]]), z: unit([m[o + 2], m[o + 6], m[o + 10]]) });
})();
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const NECK = fixtureNeckCapsule(FX)!;
const SHOULDERS = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), rigHead));
const CTX: GroomContext = { scalp: SCALP, head: HEAD, colliders: [NECK, ...SHOULDERS] };
const COLLIDERS: HairCollider[] = [HEAD, NECK, ...SHOULDERS];

/** L3 of a full style preset (the density the exports and renders use) and its measures. */
function envelopeOf(style: HairStyle) {
  const g = growGroom(groomPreset(style), CTX);
  const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
  const env = buildEnvelope(inp, buildStrands(inp));
  return { env, m: envelopeMeasures(env, SCALP) };
}

/**
 * The edge band of an envelope (mesh edges whose two ends are partly transparent, alpha < 0.8): the mean radius step
 * along them (m) and the share of all mesh edges whose alpha changes by more than 0.2.
 */
function edgeBand(env: ReturnType<typeof buildEnvelope>): { radiusStep: number; alphaJumps: number } {
  const P = env.positions,
    T = env.triangles,
    a = env.alpha!,
    c = SCALP.cranium.center;
  const rad = (v: number): number => Math.hypot(P[3 * v] - c[0], P[3 * v + 1] - c[1], P[3 * v + 2] - c[2]);
  let step = 0,
    band = 0,
    jumps = 0,
    edges = 0;
  for (let t = 0; t < T.length; t += 3)
    for (const [x, y] of [
      [T[t], T[t + 1]],
      [T[t + 1], T[t + 2]],
      [T[t + 2], T[t]],
    ]) {
      edges++;
      if (Math.abs(a[x] - a[y]) > 0.2) jumps++;
      if (a[x] < 0.8 && a[y] < 0.8) {
        step += Math.abs(rad(x) - rad(y));
        band++;
      }
    }
  return { radiusStep: step / band, alphaJumps: jumps / edges };
}

/** Points on a radial surface at its grid nodes (the head skin as the hood sees it). */
function surfacePoints(s: RadialSurface): number[] {
  const P: number[] = [];
  for (let j = 0; j < s.elevations; j++)
    for (let i = 0; i < s.azimuths; i++) {
      const r = s.radius[j * s.azimuths + i];
      if (!(r > 0)) continue;
      const el = s.elMin + (j / (s.elevations - 1)) * (s.elMax - s.elMin),
        az = -Math.PI + (i / s.azimuths) * 2 * Math.PI;
      P.push(s.center[0] + r * Math.sin(az) * Math.cos(el), s.center[1] - r * Math.cos(az) * Math.cos(el), s.center[2] + r * Math.sin(el));
    }
  return P;
}

describe('L3 envelope edges (round B2)', () => {
  it('the scalp does not show through the parting or crown, and the front hairline has no cell steps', () => {
    // before round B2 on this fixture: parting cells long 2376, bob 2358, short 1571; see-through 1.47 / 1.02 / 0.54 %
    // of the scalp; hairline steps 5.0° / 4.5° / 6.0° (one 3.75° cell row and more); sides 5.5° / 5.5° / 6.5°
    for (const style of ['long', 'bob', 'short'] as HairStyle[]) {
      const { env, m } = envelopeOf(style);
      expect(m.seeThrough.partingCells, style).toBe(0);
      expect(m.seeThrough.share, style).toBeLessThan(0.002);
      expect(m.hairline.azimuths, style).toBeGreaterThan(80);
      expect(m.hairline.stepMaxDeg, style).toBeLessThanOrEqual(2.5);
      expect(m.sides.stepMaxDeg, style).toBeLessThanOrEqual(4.5);
      expect(m.lumpinessMm, style).toBeLessThan(0.5);
      // the edge fades: some vertices are partly transparent
      expect(env.alpha!.some((a) => a < 1)).toBe(true);
    }
  });

  it('a free edge of the hair rises from the skin instead of standing off it (edge cap, representations 1.4.0)', () => {
    // synthetic 8 × 6 grid: rows 2–5 hair at radius 0.2 over a skin of radius 0.1, rows 0–1 empty
    const A = 8,
      E = 6;
    const S = Float64Array.from({ length: A * E }, (_, k) => (k < 2 * A ? NaN : 0.2));
    const skin = nearScalpRadius(
      Float64Array.from({ length: A * E }, (_, k) => (k < 2 * A ? 0 : 0.1)),
      A,
      E,
      1,
    );
    // the skin reaches one step below the scalp rows, not two
    expect(skin[A + 3]).toBe(0.1);
    expect(skin[3]).toBe(0);
    const capped = capEnvelopeAtEdges(S, skin, A, E, 1);
    // row 2: half a row (π/E / 2 of arc) from the empty row 1, row 3 one row further
    const cap2 = 0.1 * (1 + (0.5 * Math.PI) / E) + HAIR_LAYER.base;
    for (let i = 0; i < A; i++) {
      expect(S[2 * A + i]).toBeCloseTo(cap2, 12);
      expect(S[3 * A + i]).toBeCloseTo(0.1 * (1 + (1.5 * Math.PI) / E) + HAIR_LAYER.base, 12);
      // far from the edge: unchanged
      expect(S[5 * A + i]).toBe(0.2);
      expect(Number.isNaN(S[i])).toBe(true);
    }
    expect(capped).toBe(2 * A);
    // no skin near (hanging hair's tips): not capped
    const T = Float64Array.from({ length: A * E }, (_, k) => (k < 2 * A ? NaN : 0.2));
    expect(capEnvelopeAtEdges(T, new Float64Array(A * E), A, E, 1)).toBe(0);
  });

  it('afro: the envelope over the front hairline comes down to the head (median 59 mm above it before: a brim)', () => {
    const { env } = envelopeOf('afro');
    const c = SCALP.cranium.center,
      A = HAIR_SURFACE.envelopeAzimuths,
      E = HAIR_SURFACE.envelopeElevations;
    // the lowest scalp row of every front column (azimuth within ±45° of the face)
    const cells = envelopeScalpCells(SCALP);
    const low = Int32Array.from({ length: A }, (_, i) => {
      for (let j = 0; j < E; j++) if (cells.fraction[j * A + i] >= 0.5) return j;
      return -1;
    });
    // A height above the head is measured where the head surface has data ('cut'), as the braid nape test
    // (character-detail-hair.test.ts) and every reading of the head as a position on it in groom 1.4.1 do: beyond the
    // data, collision 1.5.1's default 'fade' radius falls to 0 over the edge cell and is no height above the head.
    // Both edges are measured (Part V carryover 9, X10): on this fixture no envelope point of the front hairline lies
    // in that fade strip, so the two give the same 35 points and the same median (31.19 mm); before this change the
    // test read the 'fade' default, which agreed here only because the strip is empty.
    const h: number[] = [],
      hFade: number[] = [];
    let strip = 0;
    for (let v = 0; v < env.positions.length / 3; v++) {
      const d: V3 = [env.positions[3 * v] - c[0], env.positions[3 * v + 1] - c[1], env.positions[3 * v + 2] - c[2]];
      if (Math.abs(Math.atan2(d[0], -d[1])) > Math.PI / 4) continue;
      const [i, j] = envelopeCell(d);
      if (low[i] < 0 || j < low[i] || j > low[i] + 1) continue;
      const rel: V3 = [env.positions[3 * v] - HEAD.center[0], env.positions[3 * v + 1] - HEAD.center[1], env.positions[3 * v + 2] - HEAD.center[2]];
      const r = radialRadius(HEAD, rel, 'cut');
      const rFade = radialRadius(HEAD, rel);
      if (r > 0) h.push(Math.hypot(...rel) - r);
      if (rFade > 0) hFade.push(Math.hypot(...rel) - rFade);
      if (rFade > 0 && !(r > 0)) strip++;
    }
    h.sort((a, b) => a - b);
    hFade.sort((a, b) => a - b);
    expect(strip).toBe(0);
    expect(hFade).toEqual(h);
    expect(h.length).toBeGreaterThan(20);
    expect(h[Math.floor(h.length / 2)]).toBeLessThan(0.045);
  });

  it('torso as a groom collider (pinned at 120 guides): long, braid and ponytail lie on it, and no point of any style stays inside it', () => {
    // Part V carryover 11, reproduced at the X10 head against the extracted collision 1.5.0 / groom 1.4.0 (scratch,
    // docs/production/CHARACTER_CARRYOVER.md): with the torso, long hair differs from 1.4.0 in 154 of 2880 points by up
    // to 20.19 mm (120 guides; 353 of 9600, 26.90 mm at the default count), and 1.5.0 left 5 (10) points up to 25.3 mm
    // inside the strip beyond the torso's data. Here: what the torso itself changes against the same groom without it,
    // the points left inside it (the strip included), and the digest of the 120-guide result.
    const torso = fixtureTorsoSurface(FX)!;
    const got: Record<string, unknown> = {};
    for (const style of ['long', 'short', 'bob', 'buzz', 'ponytail', 'afro', 'braid'] as HairStyle[]) {
      const without = growGroom(groomPreset(style, { guides: 120 }), CTX).strands.positions;
      const P = growGroom(groomPreset(style, { guides: 120 }), { ...CTX, colliders: [NECK, ...SHOULDERS, torso] }).strands.positions;
      let moved = 0,
        maxMove = 0,
        inside = 0,
        inStrip = 0;
      for (let i = 0; i < P.length; i += 3) {
        const m = Math.hypot(P[i] - without[i], P[i + 1] - without[i + 1], P[i + 2] - without[i + 2]);
        if (m > 0) moved++;
        maxMove = Math.max(maxMove, m);
        const p: V3 = [P[i], P[i + 1], P[i + 2]];
        if (penetration(torso, p) > 0) {
          inside++;
          if (!(radialRadius(torso, [p[0] - torso.center[0], p[1] - torso.center[1], p[2] - torso.center[2]], 'cut') > 0)) inStrip++;
        }
      }
      got[style] = { points: P.length / 3, moved, maxMoveMm: Math.round(maxMove * 1e5) / 100, inside, inStrip, ...(style === 'long' ? { digest: digest(P) } : {}) };
    }
    expect(got).toEqual(TORSO_GROOM_120);
  });

  it('the edge cap applies above a height only: the forehead and temples, not where hair hangs beside the ears (synthetic)', () => {
    const A = 4,
      E = 4;
    // skin radius 0.1 everywhere; row centres at elevation −67.5°, −22.5°, 22.5°, 67.5° → z −0.092, −0.038, 0.038, 0.092
    const r = envelopeCapRegion(new Float64Array(A * E).fill(0.1), 0, 0, A, E);
    for (let i = 0; i < A; i++) {
      expect(r[i]).toBe(0);
      expect(r[A + i]).toBe(0);
      expect(r[2 * A + i]).toBe(0.1);
      expect(r[3 * A + i]).toBe(0.1);
    }
    // no skin near: stays uncapped
    expect(envelopeCapRegion(new Float64Array(A * E), 0, -1, A, E).every((x) => x === 0)).toBe(true);
  });

  it('afro: the envelope comes down the sides where L0 hangs over the ears (round G capped it onto the skin: a mushroom)', () => {
    // representations 1.4.0 capped every free edge of curled hair near the skin, the lower edge beside the ears
    // included: 0.211 of the L0 points below the ear top beside the head (60–120° azimuth) within 2 mm of the
    // envelope, its opaque sides ending 76 mm below the cranium centre (L0: 126 mm). 1.5.0: 0.405, 105 mm
    const g = growGroom(groomPreset('afro'), CTX);
    const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
    const l0 = buildStrands(inp);
    const env = buildEnvelope(inp, l0);
    const c = SCALP.cranium.center,
      lm = SCALP.landmarks;
    const cellR = new Map<string, number>();
    for (let v = 0; v < env.positions.length; v += 3) {
      const d: V3 = [env.positions[v] - c[0], env.positions[v + 1] - c[1], env.positions[v + 2] - c[2]];
      const k = envelopeCell(d).join(',');
      cellR.set(k, Math.max(cellR.get(k) ?? 0, Math.hypot(...d)));
    }
    let n = 0,
      inside = 0;
    for (let i = 0; i < l0.positions.length; i += 3) {
      const d: V3 = [l0.positions[i] - c[0], l0.positions[i + 1] - c[1], l0.positions[i + 2] - c[2]];
      const az = (Math.atan2(Math.abs(d[0]), -d[1]) * 180) / Math.PI;
      if (l0.positions[i + 2] > lm.ear.topZ || az < 60 || az > 120) continue;
      n++;
      const R = cellR.get(envelopeCell(d).join(','));
      if (R !== undefined && Math.hypot(...d) <= R + 0.002) inside++;
    }
    let low = Infinity;
    for (let v = 0; v < env.positions.length; v += 3) if (Math.abs(env.positions[v] - c[0]) > 0.07 && env.alpha![v / 3] >= 0.5) low = Math.min(low, env.positions[v + 2] - c[2]);
    expect(n).toBeGreaterThan(10000);
    expect(inside / n).toBeGreaterThan(0.35);
    expect(low).toBeLessThan(-0.095);
  });

  it('afro: one smooth cap (lumpiness ≤ 1 mm; 1.61 mm before), no parting hole', () => {
    const { m } = envelopeOf('afro');
    expect(m.lumpinessMm).toBeLessThan(1);
    expect(m.seeThrough.partingCells).toBe(0);
    expect(m.hairline.stepMaxDeg).toBeLessThanOrEqual(1.5);
  });

  it('the edge band is smooth: its alpha follows the occupancy field and its radius the smoothed inside of the hair', () => {
    // with alpha and the closing radius at the edge cells only, from each cell's own inside quantile (seen in the
    // renders as light teeth inside the long hairline and a row of spikes along the afro's face edge): mean radius step
    // along the band long 15.3 / bob 4.4 / short 2.7 / afro 14.9 mm (now 6.2 / 2.0 / 1.8 / 2.8), alpha jumps 3.0 % of
    // the mesh edges for long, bob and short (now 1.4 / 2.3 / 1.7 %)
    const limits: Record<string, [number, number]> = { long: [0.0075, 0.025], bob: [0.003, 0.025], short: [0.0023, 0.025], afro: [0.005, 1] };
    for (const [style, [step, jumps]] of Object.entries(limits)) {
      const b = edgeBand(envelopeOf(style as HairStyle).env);
      expect(b.radiusStep, style).toBeLessThan(step);
      expect(b.alphaJumps, style).toBeLessThan(jumps);
    }
  });

  it('inside radii: smoothed over the occupied neighbours, filled where the envelope has none, never above the outside (synthetic)', () => {
    const A = 6,
      E = 3;
    // middle row: alternating inside radii under an outside of 0.2; one envelope cell without a value; the top row is not envelope
    const outer = Float64Array.from({ length: A * E }, (_, k) => (k < 2 * A ? 0.2 : NaN));
    const inner = Float64Array.from({ length: A * E }, (_, k) => (k >= 2 * A ? 0.15 : k === A + 3 ? NaN : k % 2 ? 0.16 : 0.1));
    inner[0] = 0.5; // above the outside: clamped
    const I = smoothInnerRadii(inner, outer, A, E, 2);
    for (let k = 2 * A; k < 3 * A; k++) expect(Number.isNaN(I[k])).toBe(true);
    expect(Number.isNaN(I[A + 3])).toBe(false);
    for (let k = 0; k < 2 * A; k++) expect(I[k]).toBeLessThanOrEqual(0.2);
    const row = Array.from(I.slice(A + 1, A + 6));
    // the alternation (0.06 from cell to cell) is mostly gone
    for (let i = 1; i < row.length; i++) expect(Math.abs(row[i] - row[i - 1])).toBeLessThan(0.02);
  });

  it('scalp distance: 8-connected steps to the nearest scalp cell, wrapping in azimuth; the edge closes near the scalp only', () => {
    const A = 8,
      E = 6;
    const f = new Float64Array(A * E);
    f[5 * A + 7] = 0.3; // one scalp cell in the top row, at the last azimuth
    const d = envelopeScalpDistance(f, A, E);
    expect(d[5 * A + 7]).toBe(0);
    expect(d[5 * A + 0]).toBe(1); // across the azimuth seam
    expect(d[4 * A + 6]).toBe(1); // diagonal
    expect(d[0 * A + 3]).toBe(5);
    expect(Array.from(envelopeScalpDistance(new Float64Array(A * E), A, E)).every((x) => x === A + E)).toBe(true);
    // the lower edge of hanging hair is far from the scalp: the closing stops well above it
    expect(HAIR_SURFACE.envelopeCloseNear + HAIR_SURFACE.envelopeCloseFade).toBeLessThanOrEqual(8);
  });

  it('a sparse groom still closes over the scalp: scalp cells are forced into the envelope (before: 25–49 % see-through)', () => {
    for (const style of ['long', 'short', 'afro'] as HairStyle[]) {
      const g = growGroom(groomPreset(style, { guides: 120, childrenPerGuide: 8 }), CTX);
      const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
      const m = envelopeMeasures(buildEnvelope(inp, buildStrands(inp)), SCALP);
      expect(m.seeThrough.share, style).toBeLessThan(0.01);
    }
  });

  it('scalp cells: the fraction of each cell over the scalp, 1 over the crown, 0 in front of the face', () => {
    const { fraction, radius } = envelopeScalpCells(SCALP);
    const A = HAIR_SURFACE.envelopeAzimuths,
      E = HAIR_SURFACE.envelopeElevations;
    expect(fraction.length).toBe(A * E);
    const cell = (azDeg: number, elDeg: number): number => Math.floor(((elDeg + 90) / 180) * E) * A + Math.floor(((azDeg + 180) / 360) * A);
    expect(fraction[cell(0, 75)]).toBe(1);
    expect(radius[cell(0, 75)]).toBeGreaterThan(0.05);
    expect(fraction[cell(0, -30)]).toBe(0);
    expect(fraction.every((f) => f >= 0 && f <= 1)).toBe(true);
    expect(fraction.some((f) => f > 0 && f < 1)).toBe(true);
  });

  it('edge field: occupied cells ≥ 0.6, empty ≤ 0.45; the edge point lies on the field’s 0.5 level within one cell (synthetic)', () => {
    const occ = [true, false, false, true];
    const F = envelopeOccupancy(occ, [0, 0.9, 0.2, 0.3], [0, 0, 0.1, 0]);
    expect(Array.from(F)).toEqual([0.6, 0.45, 0.2, 0.6]);
    // a straight edge along the azimuth: rows 0–3 occupied, 4–7 empty (A = 8, E = 8), blurred
    const A = 8,
      E = 8;
    const G = blurEnvelopeField(
      Float64Array.from({ length: A * E }, (_, k) => (Math.floor(k / A) < 4 ? 1 : 0)),
      A,
      E,
    );
    // the blur keeps the 0.5 level between rows 3 and 4 and is symmetric about it
    expect(G[3 * A + 2] + G[4 * A + 2]).toBeCloseTo(1, 9);
    const [u, v] = envelopeEdgePoint(G, A, E, 2, 3);
    expect(u).toBeCloseTo(2, 6);
    expect(v).toBeGreaterThan(3);
    expect(v).toBeLessThan(4);
    expect(v - 3).toBeLessThanOrEqual(HAIR_SURFACE.envelopeEdgeShift + 1e-9);
    // curled, voluminous hair gets more smoothing passes than straight hair
    expect(envelopeSmoothPasses(groomPreset('afro'))).toBeGreaterThan(envelopeSmoothPasses(groomPreset('long')));
  });
});

describe('direction raster (hair/measures.ts)', () => {
  it('a closed sphere covers every direction, the poles included (synthetic)', () => {
    // UV sphere, 24 × 12, radius 0.1 around (0.01, 0.02, 0.03)
    const c: V3 = [0.01, 0.02, 0.03];
    const P: number[] = [c[0], c[1], c[2] - 0.1];
    const A = 24,
      E = 12;
    for (let j = 1; j < E; j++)
      for (let i = 0; i < A; i++) {
        const el = -Math.PI / 2 + (j / E) * Math.PI,
          az = (i / A) * 2 * Math.PI;
        P.push(c[0] + 0.1 * Math.cos(el) * Math.cos(az), c[1] + 0.1 * Math.cos(el) * Math.sin(az), c[2] + 0.1 * Math.sin(el));
      }
    P.push(c[0], c[1], c[2] + 0.1);
    const top = P.length / 3 - 1;
    const T: number[] = [];
    const v = (j: number, i: number): number => 1 + (j - 1) * A + (i % A);
    for (let i = 0; i < A; i++) T.push(0, v(1, i + 1), v(1, i));
    for (let j = 1; j < E - 1; j++) for (let i = 0; i < A; i++) T.push(v(j, i), v(j, i + 1), v(j + 1, i + 1), v(j, i), v(j + 1, i + 1), v(j + 1, i));
    for (let i = 0; i < A; i++) T.push(v(E - 1, i), v(E - 1, i + 1), top);
    const r = directionRaster(P, T, c);
    let covered = 0;
    for (const x of r.covered) covered += x;
    expect(covered).toBe(r.width * r.height);
    // the radius is at most the sphere's and at least its inscribed polyhedron's
    for (let k = 0; k < r.radius.length; k += 97) {
      expect(r.radius[k]).toBeLessThanOrEqual(0.1 + 1e-6);
      expect(r.radius[k]).toBeGreaterThan(0.09);
    }
  });
});

describe('hood from the head surface (round B2)', () => {
  const surfaceHood = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY);
  const ellipsoidHood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
  const skin = surfacePoints(HEAD);

  it('keeps the radial clearance at the real head skin and hair roots given to it (collision 1.2.0: without them 29.3 mm, not 30)', () => {
    // real points of the e2e-01 export (fixture): every k-th cranium skin vertex and the scalp mesh (hair roots). The
    // bilinear head surface between its grid points is not the skin, so a hood built from it alone keeps less than the
    // clearance at the skin (here 29.49 mm at the cranium samples, 29.31 mm at the roots; the full export 28.8 mm)
    const real = Float64Array.from([...FX.cranium, ...SCALP.positions]);
    expect(real.length / 3).toBeGreaterThan(600);
    const plain = containerClearance(surfaceHood, real);
    expect(plain.min).toBeLessThan(HOOD_CLEARANCE.value - 0.0005);
    const hood = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: real });
    const s = containerClearance(hood, real);
    // the points the hood constrains (not those in front of the face opening or below the collar): 661 of 721
    expect(s.points).toBe(plain.points);
    expect(s.points).toBeGreaterThan(600);
    expect(s.outside).toBe(0);
    expect(s.min).toBeGreaterThanOrEqual(HOOD_CLEARANCE.value - 1e-6);
    // only raised around where a point needed it, by at most a few millimetres; never lowered (collision 1.5.0 spreads
    // each raise over the cells around it, see 'a raise at the given points tapers': 495 of 2 448 grid points here; 1.4.1
    // raised the four grid points of each cell alone, 64)
    let raised = 0,
      most = 0;
    hood.surface!.radius.forEach((r, k) => {
      const d = r - surfaceHood.surface!.radius[k];
      expect(d).toBeGreaterThanOrEqual(0);
      if (d > 0) raised++;
      most = Math.max(most, d);
    });
    expect(raised).toBeGreaterThan(0);
    expect(raised).toBeLessThan(hood.surface!.radius.length / 4);
    expect(most).toBeLessThan(0.005);
  });

  it('is never tighter than the head surface: every surface grid point at least the radial clearance inside (the ellipsoid hood: 40 points outside, up to 28 mm)', () => {
    const s = containerClearance(surfaceHood, skin);
    expect(s.points).toBeGreaterThan(1500);
    expect(s.outside).toBe(0);
    expect(s.min).toBeGreaterThanOrEqual(HOOD_CLEARANCE.value - 1e-9);
    // the analytic hood of 1.0.0 on the same points
    const e = containerClearance(ellipsoidHood, skin);
    expect(e.points).toBe(s.points);
    expect(e.outside).toBeGreaterThan(0);
    expect(e.min).toBeLessThan(-0.02);
    // the inscribed sphere of `radii` is inside the surface everywhere (the dynamics' fast path)
    for (let k = 0; k < 200; k++) {
      const d = unit([Math.sin(k * 1.7), Math.cos(k * 2.3), Math.sin(k * 0.37) - 0.3]);
      const R = containerRadius(surfaceHood, d);
      if (R > 0) expect(R).toBeGreaterThanOrEqual(surfaceHood.radii[0] - 1e-9);
    }
  });

  it('holds points inside it, pulls outside points back in and leaves the face opening and below the collar free', () => {
    const face: V3 = [0, SCALP.landmarks.browFrontY - 0.05, SCALP.landmarks.browZ];
    expect(containerHolds(surfaceHood, face)).toBe(true);
    const behind: V3 = [0, 0.3, 0.05];
    expect(containerHolds(surfaceHood, behind)).toBe(false);
    expect(containerHolds(surfaceHood, projectOut(behind, surfaceHood, 0.001))).toBe(true);
    expect(containerHolds(surfaceHood, [0.3, 0.3, surfaceHood.openBelowZ - 0.01])).toBe(true);
    for (let i = 0; i < SCALP.positions.length; i += 3) expect(containerHolds(surfaceHood, [SCALP.positions[i], SCALP.positions[i + 1], SCALP.positions[i + 2]])).toBe(true);
  });

  it('over the torso it lies on the shoulders instead of cutting into them (collision 1.2.0)', () => {
    const torso = fixtureTorsoSurface(FX)!;
    /** points of the hood surface above its open bottom that are inside the neck or the torso */
    const inside = (h: EquipmentContainer): number => {
      const s = h.surface!;
      let n = 0;
      for (let j = 0; j < s.elevations; j++)
        for (let i = 0; i < s.azimuths; i++) {
          const r = s.radius[j * s.azimuths + i];
          if (!(r > 0)) continue;
          const el = s.elMin + (j / (s.elevations - 1)) * (s.elMax - s.elMin),
            az = -Math.PI + (i / s.azimuths) * 2 * Math.PI;
          const p: V3 = [s.center[0] + r * Math.sin(az) * Math.cos(el), s.center[1] - r * Math.cos(az) * Math.cos(el), s.center[2] + r * Math.sin(el)];
          if (p[2] < h.openBelowZ) continue;
          if (penetration(torso, p) > 0 || penetration(NECK, p) > 0) n++;
        }
      return n;
    };
    // straight down from the head (1.1.0) the hood cut into the shoulders and the upper back
    expect(inside(surfaceHood)).toBeGreaterThan(0);
    const over = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { over: [NECK, torso] });
    expect(inside(over)).toBe(0);
    expect(over.source).toContain('over');
    // still never tighter than the head, and the inscribed sphere of `radii` still inside it
    const s = containerClearance(over, skin);
    expect(s.outside).toBe(0);
    expect(s.min).toBeGreaterThanOrEqual(HOOD_CLEARANCE.value - 1e-9);
    for (const r of over.surface!.radius) if (r > 0) expect(r).toBeGreaterThanOrEqual(over.radii[0] - 1e-12);
  });

  it('long hair keeps hanging below it (the ellipsoid hood lifted the lowest hair by 0.43 m: a bob)', () => {
    const g = growGroom(groomPreset('long', { guides: 120 }), CTX);
    const low = (Q: ArrayLike<number>): number => {
      let z = Infinity;
      for (let i = 2; i < Q.length; i += 3) z = Math.min(z, Q[i]);
      return z;
    };
    const free = low(g.strands.positions);
    const inSurface = containedRest(g, surfaceHood, HEAD, [NECK, ...SHOULDERS]);
    const inEllipsoid = containedRest(g, ellipsoidHood, HEAD, [NECK, ...SHOULDERS]);
    expect(low(inSurface) - free).toBeLessThan(0.01);
    expect(low(inEllipsoid) - free).toBeGreaterThan(0.2);
    // and nothing of it is in the head
    for (let i = 0; i < inSurface.length; i += 3) {
      if ((i / 3) % g.strands.points === 0) continue;
      expect(penetration(HEAD, [inSurface[i], inSurface[i + 1], inSurface[i + 2]])).toBeLessThanOrEqual(0.0005);
    }
  });

  it('drawn mesh: cut exactly at the face opening and the collar (no triangle crosses either plane; the cut edge lies on it)', () => {
    const m = containerMesh(surfaceHood);
    expect(m.triangles.length).toBeGreaterThan(3000);
    const o = surfaceHood.opening!;
    const side = (k: number): number => o.offset - (o.normal[0] * m.positions[3 * k] + o.normal[1] * m.positions[3 * k + 1] + o.normal[2] * m.positions[3 * k + 2]);
    let onOpening = 0,
      onCollar = 0;
    for (let k = 0; k < m.positions.length / 3; k++) {
      expect(side(k)).toBeGreaterThanOrEqual(-1e-9);
      expect(m.positions[3 * k + 2]).toBeGreaterThanOrEqual(surfaceHood.openBelowZ - 1e-9);
      if (Math.abs(side(k)) < 1e-9) onOpening++;
      if (Math.abs(m.positions[3 * k + 2] - surfaceHood.openBelowZ) < 1e-9) onCollar++;
    }
    expect(onOpening).toBeGreaterThan(40);
    expect(onCollar).toBeGreaterThan(40);
    // every vertex is used
    expect(new Set(Array.from(m.triangles)).size).toBe(m.positions.length / 3);
  });

  it('rests on the body when given it: no wall point above the collar within the body gap of a shoulder or the neck (collision 1.2.0)', () => {
    const body: HairCollider[] = [...SHOULDERS, NECK];
    // the wall falls straight down, and with the fixed collar drop it went into the shoulders
    const wallInBody = (h: EquipmentContainer): number => {
      const m = containerMesh(h);
      let worst = -Infinity;
      for (let k = 0; k < m.positions.length; k += 3) {
        const p: V3 = [m.positions[k], m.positions[k + 1], m.positions[k + 2]];
        if (p[2] <= h.openBelowZ + 1e-9) continue;
        for (const b of body) worst = Math.max(worst, penetration(b, p));
      }
      return worst;
    };
    expect(wallInBody(surfaceHood)).toBeGreaterThan(0.01);
    const rests = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { body });
    expect(rests.openBelowZ).toBeGreaterThan(surfaceHood.openBelowZ);
    expect(wallInBody(rests)).toBeLessThanOrEqual(0);
    // the same surface; only the collar moved
    expect(digest(rests.surface!.radius)).toBe(digest(surfaceHood.surface!.radius));
  });

  it('openExits: a point outside the wall just above the collar goes just below it, not up the wall (collision 1.2.0)', () => {
    const hood = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { body: [...SHOULDERS, NECK] });
    const z0 = hood.openBelowZ + 0.0005;
    // the wall at that height on the character's left (+x), and a point 5 mm outside it
    let rho = 0;
    while (penetration(hood, [rho, hood.center[1], z0]) <= 0 && rho < 0.4) rho += 0.0001;
    expect(rho).toBeLessThan(0.4);
    const p: V3 = [rho + 0.005, hood.center[1], z0];
    const moved = (c: EquipmentContainer, q: V3): number[] => {
      const P = [...q];
      projectInPlace(P, 0, c, COLLISION_MARGIN);
      return P;
    };
    const plain = moved(hood, p);
    const exits = moved({ ...hood, openExits: true }, p);
    // the radial projection: onto the wall, more than 5 mm away; with the exit: just below the collar
    expect(Math.hypot(plain[0] - p[0], plain[1] - p[1], plain[2] - p[2])).toBeGreaterThan(0.005);
    // (1.3.0: just past the plane, OPEN_CORNER.past; 1.2.0 put it COLLISION_MARGIN below and a point on the plane
    // jumped 1 mm between frames)
    expect(exits[2]).toBeCloseTo(hood.openBelowZ - OPEN_CORNER.past, 12);
    expect(Math.hypot(exits[0] - p[0], exits[1] - p[1])).toBe(0);
    // a point just below the collar is free either way: with the exit the two sides of the collar plane are continuous
    const below: V3 = [p[0], p[1], hood.openBelowZ - 0.0005];
    expect(moved({ ...hood, openExits: true }, below)).toEqual([...below]);
    expect(Math.hypot(exits[0] - below[0], exits[1] - below[1], exits[2] - below[2])).toBeLessThan(0.001 + COLLISION_MARGIN);
  });

  it('openExits is continuous at the collar corner: a point sliding out through a = b moves the result by no more than a few times its own step (collision 1.3.0)', () => {
    // 1.2.0 took the nearer of the wall and the collar: on this fixture hood the result jumped 31.0 mm between two
    // points 0.1 mm apart (L0 children flipped 7–27 mm a frame at the e2e-01 hood collar)
    const hood: EquipmentContainer = { ...hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { body: [...SHOULDERS, NECK] }), openExits: true };
    const step = 0.0001;
    let worst = 0;
    for (const az of [90, 135, 180, -135, -90]) {
      const a = (az * Math.PI) / 180;
      const h: V3 = [Math.sin(a), -Math.cos(a), 0];
      for (const above of [0.004, 0.008, 0.015]) {
        const z = hood.openBelowZ + above;
        let rho = 0;
        while (penetration(hood, [hood.center[0] + h[0] * rho, hood.center[1] + h[1] * rho, z]) <= 0 && rho < 0.4) rho += 0.0001;
        let prev: number[] | null = null;
        for (let k = 0; k <= 400; k++) {
          const r = rho + k * step;
          const P = [hood.center[0] + h[0] * r, hood.center[1] + h[1] * r, z];
          projectInPlace(P, 0, hood, COLLISION_MARGIN);
          expect(containerHolds(hood, P, 1e-9)).toBe(true);
          if (prev) worst = Math.max(worst, Math.hypot(P[0] - prev[0], P[1] - prev[1], P[2] - prev[2]));
          prev = P;
        }
      }
    }
    // a 0.1 mm step of the point: the result moves continuously (1.2.0: 31.0 mm)
    expect(worst).toBeLessThan(0.002);
    // the same at the brim of the face opening (the afro's front: 2.5–9.5 mm flips a frame on e2e-01 with the collar
    // fixed): points behind the opening's plane rising out through the wall above the forehead
    const o = hood.opening!;
    let brim = 0;
    for (const x of [-0.03, 0, 0.03])
      for (const behind of [0.004, 0.008, 0.015]) {
        const y = -o.offset + behind;
        let z = hood.center[2];
        while (penetration(hood, [x, y, z]) <= 0 && z < hood.center[2] + 0.4) z += 0.0001;
        let prev: number[] | null = null;
        for (let k = 0; k <= 400; k++) {
          const P = [x, y, z + k * step];
          projectInPlace(P, 0, hood, COLLISION_MARGIN);
          expect(containerHolds(hood, P, 1e-9)).toBe(true);
          if (prev) brim = Math.max(brim, Math.hypot(P[0] - prev[0], P[1] - prev[1], P[2] - prev[2]));
          prev = P;
        }
      }
    console.info(`HAIR-MEASURE ${JSON.stringify({ test: 'open-corner', collarWorstMm: worst * 1000, brimWorstMm: brim * 1000 })}`);
    expect(brim).toBeLessThan(0.002);
  });

  describe('openExits far outside the wall (collision 1.4.0, 1.4.1)', () => {
    const hood: EquipmentContainer = { ...hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { body: [...SHOULDERS, NECK] }), openExits: true };
    const c = hood.center;
    const o = hood.opening!;
    const project = (p: readonly number[], h: EquipmentContainer = hood): number[] => {
      const q = [...p];
      projectInPlace(q, 0, h, COLLISION_MARGIN);
      return q;
    };
    /** The nearer open side of a point, as projectInPlace picks it (true: the collar). */
    const collarNearer = (h: EquipmentContainer, p: readonly number[]): boolean =>
      p[2] - h.openBelowZ <= (h.opening!.offset - (h.opening!.normal[0] * p[0] + h.opening!.normal[1] * p[1] + h.opening!.normal[2] * p[2])) / Math.hypot(...h.opening!.normal);
    /**
     * Horizontal distance from the centre's vertical axis to the wall at azimuth az and height z: where the container's
     * radial radius ends (bisection, the face opening ignored). Round Q's finder stepped out until penetration() was
     * positive, which is 0 inside the face opening: from about −45° to 45° of azimuth it ran to its 0.4 m cap, and those
     * sweeps ran 400–480 mm from the axis instead of starting at the wall.
     */
    const wallRho = (h: EquipmentContainer, az: number, z: number): number => {
      let lo = 0,
        hi = 0.4;
      for (let k = 0; k < 40; k++) {
        const m = (lo + hi) / 2;
        const d: V3 = [Math.sin(az) * m, -Math.cos(az) * m, z - h.center[2]];
        const R = containerRadius(h, d);
        if (!(R > 0) || Math.hypot(d[0], d[1], d[2]) <= R) lo = m;
        else hi = m;
      }
      return lo;
    };
    /** The container widened by a slack on every radius, as HairDynamics.childCollidersAt eases a container on. */
    const widen = (h: EquipmentContainer, slack: number): EquipmentContainer => ({
      ...h,
      radii: [h.radii[0] + slack, h.radii[1] + slack, h.radii[2] + slack],
      surface: { ...h.surface!, radius: h.surface!.radius.map((r) => (r > 0 ? r + slack : 0)) },
    });
    /**
     * 0.1 mm steps of the point: horizontally out from the wall to 80 mm beyond it, at every 15° of azimuth and 2–60 mm
     * above the collar, and vertically through the collar plane 5–80 mm outside the wall (196 750–196 770 steps). The
     * largest result step where the nearer open side is kept, the results outside the container, and the steps across
     * b_collar = b_face (where the result changes exit, counted apart) with their largest step.
     */
    const sweeps = (h: EquipmentContainer) => {
      const step = 0.0001;
      const ch = h.center;
      let worst = 0,
        steps = 0,
        failures = 0,
        switches = 0,
        switchMax = 0,
        startMax = 0;
      const sweep = (line: (k: number) => number[], n: number): void => {
        let prevP = line(0),
          prevQ = project(prevP, h);
        for (let k = 1; k <= n; k++) {
          const p = line(k),
            q = project(p, h);
          if (!containerHolds(h, q, 1e-9)) failures++;
          const dq = Math.hypot(q[0] - prevQ[0], q[1] - prevQ[1], q[2] - prevQ[2]);
          if (collarNearer(h, p) !== collarNearer(h, prevP)) {
            switches++;
            switchMax = Math.max(switchMax, dq);
          } else {
            worst = Math.max(worst, dq);
            steps++;
          }
          prevP = p;
          prevQ = q;
        }
      };
      for (let azd = -180; azd < 180; azd += 15) {
        const az = (azd * Math.PI) / 180;
        const u = [Math.sin(az), -Math.cos(az)];
        for (const above of [0.002, 0.005, 0.01, 0.02, 0.04, 0.06]) {
          const z = h.openBelowZ + above;
          const rho0 = wallRho(h, az, z);
          startMax = Math.max(startMax, rho0);
          sweep((k) => [ch[0] + u[0] * (rho0 + k * step), ch[1] + u[1] * (rho0 + k * step), z], 800);
        }
        const rhoW = wallRho(h, az, h.openBelowZ + 0.001);
        for (const out of [0.005, 0.02, 0.04, 0.08]) sweep((k) => [ch[0] + u[0] * (rhoW + out), ch[1] + u[1] * (rhoW + out), h.openBelowZ - 0.005 + k * step], 850);
      }
      return { worst, ratio: worst / step, steps, failures, switches, switchMax, startMax };
    };

    it('every result satisfies the container: 24 000 seeded points up to 80 mm outside, every azimuth and height, the collar and the face opening', () => {
      // 1.3.0 went from K straight down to the collar plane, outside the wall where the hood narrows towards the collar:
      // this point (round O verifier) ended at [-0.08296, 0.03147, -0.09436], 24.18 mm outside; 117 of the verifier's
      // 40 000-point sample and 145 of the 24 000 points below ended outside (up to 30.4 mm)
      const repro = project([-0.1488177951660296, 0.05987412213556366, 0.02104576890675139]);
      expect(containerHolds(hood, repro, 1e-9)).toBe(true);
      expect(penetration(hood, repro)).toBe(0);
      // mulberry32, seeded: a third radially 0–80 mm outside the wall (elevation −85° to 89°), a third around the collar
      // (5 mm below to 80 mm above it, up to 0.3 m from the axis), a third around the face opening's plane (5 mm in front
      // of it to 80 mm behind it)
      let seed = 20261213;
      const rnd = (): number => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const yPlane = -o.offset;
      const plain: EquipmentContainer = { ...hood, openExits: false };
      let failures = 0,
        moved = 0,
        collarBand = 0,
        faceBand = 0,
        secondPass = 0;
      for (let i = 0; i < 24000; i++) {
        let p: number[];
        if (i % 3 === 0) {
          const az = (rnd() * 2 - 1) * Math.PI,
            el = ((-85 + rnd() * 174) * Math.PI) / 180;
          const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
          const R = containerRadius(hood, d);
          const r = (R > 0 ? R : 0.15) + rnd() * 0.08;
          p = [c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r];
        } else if (i % 3 === 1) {
          const az = (rnd() * 2 - 1) * Math.PI,
            rho = rnd() * 0.3,
            z = hood.openBelowZ - 0.005 + rnd() * 0.085;
          p = [c[0] + rho * Math.sin(az), c[1] - rho * Math.cos(az), z];
        } else {
          const x = (rnd() * 2 - 1) * 0.2,
            y = yPlane - 0.005 + rnd() * 0.085,
            z = hood.openBelowZ - 0.005 + rnd() * (c[2] + 0.25 - hood.openBelowZ);
          p = [x, y, z];
        }
        const q = project(p);
        if (!containerHolds(hood, q, 1e-9)) failures++;
        if (q.some((v, k) => v !== p[k])) moved++;
        // the open-corner path is taken where the nearer open side is between a and 4a away (a: to the wall)
        const w = [...p];
        if (projectInPlace(w, 0, plain, COLLISION_MARGIN)) {
          const a = Math.hypot(w[0] - p[0], w[1] - p[1], w[2] - p[2]);
          const bc = p[2] - hood.openBelowZ + OPEN_CORNER.past;
          const bf = o.offset - (o.normal[0] * p[0] + o.normal[1] * p[1] + o.normal[2] * p[2]) + OPEN_CORNER.past;
          const b = Math.min(bc, bf);
          if (b > a && b < a * (1 + OPEN_CORNER.ratio)) {
            if (bc <= bf) collarBand++;
            else faceBand++;
          }
        }
        // a result is where a second projection leaves it (1.3.0 moved its outside results again, up to 32.8 mm)
        const q2 = project(q);
        secondPass = Math.max(secondPass, Math.hypot(q2[0] - q[0], q2[1] - q[1], q2[2] - q[2]));
      }
      console.info(`HAIR-MEASURE ${JSON.stringify({ test: 'open-exits-far-containment', points: 24000, moved, collarBand, faceBand, failures, secondPassMaxM: secondPass })}`);
      expect(failures).toBe(0);
      // the sample exercises both open corners (here: 1 217 on the collar path, 2 771 on the face path)
      expect(collarBand).toBeGreaterThan(1000);
      expect(faceBand).toBeGreaterThan(2000);
      expect(secondPass).toBeLessThan(1e-12);
    });

    it('stays continuous where the collar path is moved onto the wall: fine sweeps out to 80 mm beyond it', () => {
      // The sweeps of `sweeps`, each starting at the wall. In them 1.3.0 put 1 046 results outside the container (the
      // vertical way down from K); the largest step per step of the point is the band's own slope, 14.05 in 1.3.0, 1.4.0
      // and 1.4.1 (a 0.1 mm step moves the result at most 1.405 mm). Steps across b_collar = b_face, where the nearer open
      // side changes, are counted apart: there the result changes exit (1.2.0–1.4.1, not this path; up to 113.7 mm at the
      // front of the neck on this hood). No child projection of the e2e-01 hood-up sequences is near it with an open side
      // nearer than 4 a (long 0 of 1 126 302, afro 0 of 3 283 757; round Q, CARRYOVER.md). (Round Q's sweeps, with the
      // finder that ran to 0.4 m at the front: 1 052 outside with 1.3.0, the round Q text said 1 994.)
      const r = sweeps(hood);
      console.info(
        `HAIR-MEASURE ${JSON.stringify({ test: 'open-exits-far-continuity', steps: r.steps, worstStepMm: r.worst * 1000, worstRatio: r.ratio, failures: r.failures, exitSwitchSteps: r.switches, exitSwitchMaxMm: r.switchMax * 1000, startMaxMm: r.startMax * 1000 })}`,
      );
      expect(r.failures).toBe(0);
      expect(r.steps).toBeGreaterThan(100000);
      expect(r.worst).toBeLessThan(0.002);
      // every sweep starts at the wall (the largest start 137.9 mm from the axis; round Q's finder: 400 mm)
      expect(r.startMax).toBeLessThan(0.2);
    });

    it('on the eased child wall (the hood widened by 20 and 40 mm) the collar path is as steep as its length (collision 1.4.1)', () => {
      // HairDynamics.childCollidersAt widens the container by the guides' slack while a hood eases on (up to 47 mm on
      // e2e-01). There K0 is outside the wall in most of the collar band, and 1.4.0 packed the way along the collar plane
      // from K0w to K0 into the share of the straight segment K → K0: largest step per 0.1 mm 2.436 / 2.722 mm at
      // +20 / +40 mm (1.3.0: 1.473 / 0.936 mm, but 3 061 / 3 540 results outside). 1.4.1 gives each part its length:
      // 1.834 / 1.798 mm, 0 outside. The rest above 1.3.0's slope is the length of a way that stays inside the wall.
      for (const slack of [0.02, 0.04]) {
        const r = sweeps(widen(hood, slack));
        console.info(
          `HAIR-MEASURE ${JSON.stringify({ test: 'open-exits-widened-continuity', slackMm: slack * 1000, steps: r.steps, worstStepMm: r.worst * 1000, worstRatio: r.ratio, failures: r.failures, exitSwitchSteps: r.switches, startMaxMm: r.startMax * 1000 })}`,
        );
        expect(r.failures).toBe(0);
        expect(r.steps).toBeGreaterThan(100000);
        expect(r.worst).toBeLessThan(0.0021);
      }
    });

    it('the face opening fallback keeps every result inside and jumps once, by the gap: a wall that never reaches the opening (collision 1.4.1)', () => {
      // a 100 mm sphere open in front of the plane 130 mm before its centre: the walk along the wall never reaches the
      // plane, the fallback. Its allowed places are two pieces (inside the wall, past the plane), so no result can be
      // continuous and inside: 1.3.0 returned C or the wall (b < 2.5 a), a 53.5 mm jump; 1.4.0 went straight through
      // the gap, continuous but outside (here 581 of the 20 000 points, up to 30.6 mm, and 772 / 7 723 sweep results);
      // 1.4.1 ends the walk on the wall and goes on from just past the plane: a jump of the gap, 31.3 mm, nothing outside
      const cap: EquipmentContainer = {
        kind: 'container',
        id: 'cap',
        item: 'hood',
        center: [0, 0, 0],
        radii: [0.1, 0.1, 0.1],
        openBelowZ: -Infinity,
        opening: { normal: [0, -1, 0], offset: 0.13 },
        openExits: true,
        source: 'test',
      };
      const at = (p: number[]): number[] => project(p, cap);
      // mulberry32, seeded: points 0–150 mm outside the sphere in every direction
      let seed = 7;
      const rnd = (): number => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      let outside = 0;
      for (let i = 0; i < 20000; i++) {
        const az = (rnd() * 2 - 1) * Math.PI,
          el = (rnd() - 0.5) * Math.PI,
          r = 0.1 + rnd() * 0.15;
        if (!containerHolds(cap, at([r * Math.cos(el) * Math.sin(az), -r * Math.cos(el) * Math.cos(az), r * Math.sin(el)]), 1e-9)) outside++;
      }
      // sweeps up through the fallback for 0.1 mm and 0.01 mm steps of the point: the largest step (a jump does not shrink
      // with the step), the largest after it on each line (a slope does), steps over 10 mm per line, results outside
      const sweepCap = (h: number) => {
        let max = 0,
          next = 0,
          lines = 0,
          out = 0;
        for (const x of [0, 0.02, -0.03])
          for (const y of [-0.105, -0.1, -0.09]) {
            let prev = at([x, y, 0]);
            const d: number[] = [];
            for (let z = h; z <= 0.1; z += h) {
              const q = at([x, y, z]);
              if (!containerHolds(cap, q, 1e-9)) out++;
              d.push(Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]));
              prev = q;
            }
            d.sort((a, b) => b - a);
            max = Math.max(max, d[0]);
            next = Math.max(next, d[1]);
            if (d[0] > 0.01) lines++;
            expect(d[1]).toBeLessThan(0.01);
          }
        return { max, next, lines, out };
      };
      const coarse = sweepCap(0.0001),
        fine = sweepCap(0.00001);
      console.info(
        `HAIR-MEASURE ${JSON.stringify({ test: 'open-exits-face-fallback', outside, coarseJumpMm: coarse.max * 1000, fineJumpMm: fine.max * 1000, coarseNextMm: coarse.next * 1000, fineNextMm: fine.next * 1000, linesWithJump: coarse.lines, sweepOutside: coarse.out + fine.out })}`,
      );
      expect(outside).toBe(0);
      expect(coarse.out + fine.out).toBe(0);
      // one jump on each line that crosses the switch (8 of 9), by the gap: 30 mm between the wall and the plane plus the
      // 1 mm margin, a little more off the axis
      expect(coarse.lines).toBe(8);
      expect(fine.lines).toBe(8);
      for (const j of [coarse.max, fine.max]) {
        expect(j).toBeGreaterThan(0.031);
        expect(j).toBeLessThan(0.0315);
      }
      // elsewhere continuous: the next largest step shrinks with the step (Lipschitz about 35)
      expect(fine.next).toBeLessThan(coarse.next / 5);
    });
  });

  it('is one surface at the pole: the top row has one radius and the normal next to the pole is the ray (collision 1.2.0)', () => {
    const s = surfaceHood.surface!;
    expect(s.elMax).toBeCloseTo(Math.PI / 2, 9);
    const top = Array.from(s.radius.slice((s.elevations - 1) * s.azimuths));
    expect(Math.max(...top) - Math.min(...top)).toBe(0);
    // 1° from the pole the surface normal is within the head's own slope of the ray from the centre (7.3° here; collision
    // 1.1.0: up to 28.4°, and an afro tip at the top of the hood was put back across the pole every frame)
    const c = surfaceHood.center;
    const el = (89 * Math.PI) / 180;
    for (let az = -180; az < 180; az += 5) {
      const a = (az * Math.PI) / 180;
      const d: V3 = [Math.sin(a) * Math.cos(el), -Math.cos(a) * Math.cos(el), Math.sin(el)];
      const R = containerRadius(surfaceHood, d);
      const n = surfaceNormal(surfaceHood, [c[0] + d[0] * R, c[1] + d[1] * R, c[2] + d[2] * R])!;
      expect((Math.acos(Math.min(1, n[0] * d[0] + n[1] * d[1] + n[2] * d[2])) * 180) / Math.PI).toBeLessThan(10);
    }
  });

  describe('a continuous wall below the head (collision 1.5.0)', () => {
    const hood = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { body: [...SHOULDERS, NECK] });
    const s = hood.surface!;
    const A = s.azimuths,
      step = (s.elMax - s.elMin) / (s.elevations - 1);
    const dirOf = (az: number, el: number): V3 => [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
    /** Horizontal distance from the centre's vertical axis to the wall at azimuth az and height z (bisection). */
    const wallRho = (az: number, z: number): number => {
      let lo = 0,
        hi = 0.4;
      for (let k = 0; k < 40; k++) {
        const m = (lo + hi) / 2;
        const d: V3 = [Math.sin(az) * m, -Math.cos(az) * m, z - hood.center[2]];
        const R = containerRadius(hood, d);
        if (!(R > 0) || Math.hypot(d[0], d[1], d[2]) <= R) lo = m;
        else hi = m;
      }
      return lo;
    };

    it('no steps across azimuth and no folds inside a cell where the hood falls below the head (1.4.1: 2.61 mm per degree, 71.5°)', () => {
      // 1.4.1 fell straight down from each azimuth's own lowest head row: −45° at the back, down to −60° at the sides,
      // where the head tucks in under the jaw. Neighbouring grid columns fell from rows up to 15° apart, so on this
      // fixture the wall below the head stepped by 7.4 mm between columns 5° apart (2.61 mm per degree of azimuth) and its
      // normal turned by up to 71.5° inside one cell; hair resting there went into a stick/slip cycle (round R). 1.5.0
      // drapes every azimuth straight down from the lowest row they all share (−45° here).
      let perDeg = 0;
      for (let z = hood.openBelowZ + 0.001; z <= -0.04; z += 0.002) {
        const rho: number[] = [],
          held: boolean[] = [];
        for (let a = -180; a < 180; a++) {
          const az = (a * Math.PI) / 180;
          const r = wallRho(az, z);
          rho.push(r);
          held.push(constrainedByContainer(hood, [hood.center[0] + Math.sin(az) * r, hood.center[1] - Math.cos(az) * r, z]));
        }
        for (let i = 0; i < 360; i++) if (held[i] && held[(i + 1) % 360]) perDeg = Math.max(perDeg, Math.abs(rho[(i + 1) % 360] - rho[i]));
      }
      // the largest change of the wall's horizontal distance between azimuths 1° apart below the head, constrained part
      // (1.5.0: 0.75 mm, the oval of the drape row towards the face opening)
      // the normal's largest turn inside one grid cell below −40° of elevation (5 × 5 samples per cell, constrained part)
      let fold = 0;
      for (let j = 0; (s.elMin + j * step) * (180 / Math.PI) < -40 - 1e-9; j++)
        for (let i = 0; i < A; i++) {
          const ns: V3[] = [];
          for (let a = 0; a < 5; a++)
            for (let b = 0; b < 5; b++) {
              const d = dirOf(-Math.PI + ((i + (a + 0.5) / 5) / A) * 2 * Math.PI, s.elMin + (j + (b + 0.5) / 5) * step);
              const R = containerRadius(hood, d);
              const p: V3 = [hood.center[0] + d[0] * R, hood.center[1] + d[1] * R, hood.center[2] + d[2] * R];
              if (!(R > 0) || !constrainedByContainer(hood, p)) continue;
              const n = surfaceNormal(hood, p);
              if (n) ns.push(n);
            }
          for (let x = 0; x < ns.length; x++)
            for (let y = x + 1; y < ns.length; y++) fold = Math.max(fold, (Math.acos(Math.min(1, ns[x][0] * ns[y][0] + ns[x][1] * ns[y][1] + ns[x][2] * ns[y][2])) * 180) / Math.PI);
        }
      console.info(`HAIR-MEASURE ${JSON.stringify({ test: 'hood-lower-wall-continuity', perDegMm: perDeg * 1000, cellFoldDeg: fold, collarMm: hood.openBelowZ * 1000 })}`);
      expect(perDeg).toBeLessThan(0.001);
      expect(fold).toBeLessThan(20);
      // the drape: below the lowest row every azimuth has head data, no azimuth comes in again going down (a hood falls)
      let drapeRow = -1;
      for (let i = 0; i < A; i++) {
        let j0 = 0;
        while (j0 < HEAD.elevations && !(HEAD.radius[j0 * A + i] > 0)) j0++;
        drapeRow = Math.max(drapeRow, j0 + (s.elevations - HEAD.elevations));
      }
      expect((s.elMin + drapeRow * step) * (180 / Math.PI)).toBeCloseTo(-45, 6);
      for (let j = 0; j < drapeRow; j++)
        for (let i = 0; i < A; i++) {
          const h = (jj: number): number => s.radius[jj * A + i] * Math.cos(s.elMin + jj * step);
          if (s.radius[j * A + i] < 0.4) expect(h(j)).toBeGreaterThanOrEqual(h(j + 1) - 1e-12);
        }
    });

    it('a raise at the given points tapers over the cells around it (1.4.1: a bump of one cell)', () => {
      // 1.4.1 raised the four grid points of the cell a point's direction falls in by its shortfall alone, so a raised
      // grid point stood next to an unraised one by the whole raise. 1.5.0 spreads the raises with the closing kernel (3 × 3
      // maximum, then 3 × 3 mean): neighbouring grid points differ by at most a third of the largest raise, and every grid
      // point still rises by at least its own shortfall (the clearance test above)
      const real = Float64Array.from([...FX.cranium, ...SCALP.positions]);
      const plain = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY);
      const raised = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: real });
      const E = s.elevations;
      const r = raised.surface!.radius.map((v, k) => v - plain.surface!.radius[k]);
      let most = 0,
        neighbour = 0;
      for (let j = 0; j < E - 1; j++)
        for (let i = 0; i < A; i++) {
          const k = j * A + i;
          most = Math.max(most, r[k]);
          neighbour = Math.max(neighbour, Math.abs(r[k] - r[j * A + ((i + 1) % A)]));
          if (j + 1 < E - 1) neighbour = Math.max(neighbour, Math.abs(r[k] - r[k + A]));
        }
      console.info(`HAIR-MEASURE ${JSON.stringify({ test: 'hood-raise-taper', mostMm: most * 1000, neighbourMm: neighbour * 1000 })}`);
      expect(most).toBeGreaterThan(0.0005);
      expect(neighbour).toBeLessThanOrEqual(most / 3 + 1e-9);
    });
  });
});

describe('afro front hairline (groom 1.2.0)', () => {
  it('the front band is less bare seen from the front and three-quarter (0.660 / 0.720 before)', () => {
    const g = growGroom(groomPreset('afro'), CTX);
    const s = buildStrands({ groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP });
    const zones = scalpTriangleZones(SCALP, boundaryDistance(SCALP.positions, SCALP.triangles));
    const front = strandZoneCoverage(s, SCALP, zones, viewDirection(0, 5)).front;
    const tq = strandZoneCoverage(s, SCALP, zones, viewDirection(35, 8)).front;
    expect(front.pixels).toBeGreaterThan(5000);
    expect(front.coverage).toBeGreaterThan(0.69);
    expect(tq.coverage).toBeGreaterThan(0.745);
    expect(front.bare).toBeLessThan(0.23);
  });

  it('hairline distance and direction: 0 on the hairline, the direction points away from it in the tangent plane', () => {
    const at = scalpHairline(SCALP);
    const d = boundaryDistance(SCALP.positions, SCALP.triangles);
    let edge = -1,
      inner = -1;
    for (let v = 0; v < d.length; v++) {
      if (d[v] === 0 && edge < 0) edge = v;
      if (d[v] > 0.05 && inner < 0) inner = v;
    }
    const p = (v: number): V3 => [SCALP.positions[3 * v], SCALP.positions[3 * v + 1], SCALP.positions[3 * v + 2]];
    const n = (v: number): V3 => unit([p(v)[0] - SCALP.cranium.center[0], p(v)[1] - SCALP.cranium.center[1], p(v)[2] - SCALP.cranium.center[2]]);
    expect(at(p(edge), n(edge))[0]).toBe(0);
    expect(at(p(edge), n(edge))[1]).toBeNull();
    const [dist, away] = at(p(inner), n(inner));
    expect(dist).toBeGreaterThan(0.04);
    expect(away).not.toBeNull();
    expect(Math.abs(away![0] * n(inner)[0] + away![1] * n(inner)[1] + away![2] * n(inner)[2])).toBeLessThan(1e-9);
    expect(RADIAL_HAIRLINE.band).toBeGreaterThan(0);
    expect(RADIAL_HAIRLINE.lift).toBeLessThan(1);
  });
});

describe('body contact of the groom (groom 1.2.0)', () => {
  it('a radial collider counts as touched only where it has a surface (synthetic)', () => {
    // a body surface below the head with radii only for steep downward directions: no data around the head
    const far: RadialSurface = {
      kind: 'radial',
      id: 'far',
      center: [0, 0, -1],
      azimuths: 8,
      elevations: 3,
      elMin: -Math.PI / 2,
      elMax: Math.PI / 2,
      radius: Float64Array.from([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      source: 'synthetic',
    };
    expect(penetration(far, [0, 0, 0.1])).toBe(0); // no data: penetration 0, which reads as "on the surface"
    expect(touches(far, [0, 0, 0.1], 0.002)).toBe(false);
    expect(touches(far, [0, 0, -1.05], 0.002)).toBe(true);
    expect(touches(NECK, NECK.a, 0.002)).toBe(true);
    // growing with it changes nothing (before: every point counted as resting on the body, and front strands of long
    // hair fell straight down in front of the face where a torso surface had no data)
    const plain = growGroom(groomPreset('long', { guides: 120 }), CTX);
    const withFar = growGroom(groomPreset('long', { guides: 120 }), { ...CTX, colliders: [...CTX.colliders!, far] });
    expect(digest(withFar.strands.positions)).toBe(digest(plain.strands.positions));
  });
});

describe('radial container normal (collision 1.1.0 with hair dynamics 1.3.0)', () => {
  it('a radial container takes the normal of its surface, not the ray of its inscribed sphere (synthetic)', () => {
    // an ellipsoid as the container's radial surface: its true normal is the gradient (x / a², y / b², z / c²)
    const e = { center: [0, 0, 0] as V3, radii: [0.1, 0.2, 0.15] as V3 };
    const surface = radialSurfaceFromEllipsoid(e, { id: 'synthetic', azimuths: 144, elevations: 73, elMinDeg: -89 });
    const c: EquipmentContainer = { kind: 'container', id: 'hood', item: 'hood', center: e.center, radii: [0.1, 0.1, 0.1], openBelowZ: -1, surface, source: 'test' };
    const angle = (a: V3, b: V3): number => (Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;
    for (const d of [
      [1, 1, 0],
      [1, -1, 0.5],
      [-0.3, 1, -0.4],
    ] as V3[]) {
      const k = 1 / Math.hypot(d[0] / e.radii[0], d[1] / e.radii[1], d[2] / e.radii[2]);
      const p: V3 = [d[0] * k, d[1] * k, d[2] * k];
      const g: V3 = [p[0] / e.radii[0] ** 2, p[1] / e.radii[1] ** 2, p[2] / e.radii[2] ** 2];
      const gl = Math.hypot(...g);
      const n = surfaceNormal(c, p)!;
      expect(angle(n, [g[0] / gl, g[1] / gl, g[2] / gl]), `${d}`).toBeLessThan(2);
      expect(n[0] * p[0] + n[1] * p[1] + n[2] * p[2], 'outward').toBeGreaterThan(0);
      // the inscribed sphere's gradient (the ray) is far from it here
      const r = Math.hypot(...p);
      expect(angle(n, [p[0] / r, p[1] / r, p[2] / r])).toBeGreaterThan(8);
    }
    // without a surface the container stays an ellipsoid
    const plain: EquipmentContainer = { ...c, radii: e.radii, surface: undefined };
    const q: V3 = [0.1 / Math.SQRT2, 0.2 / Math.SQRT2, 0];
    expect(angle(surfaceNormal(plain, q)!, surfaceNormal(c, q)!)).toBeLessThan(2);
  });
});

// measured at the X10 head (collision 1.5.1, groom 1.4.1) on the e2e-01 scalp fixture, 120 guides
const TORSO_GROOM_120: Record<string, unknown> = {
  long: { points: 2880, moved: 2550, maxMoveMm: 118.35, inside: 0, inStrip: 0, digest: '2701cbb779f1fdc264321bb7cdb17062275b02ec372d7bbf9b5529ebe2b8c104' },
  short: { points: 960, moved: 0, maxMoveMm: 0, inside: 0, inStrip: 0 },
  bob: { points: 1920, moved: 0, maxMoveMm: 0, inside: 0, inStrip: 0 },
  buzz: { points: 480, moved: 0, maxMoveMm: 0, inside: 0, inStrip: 0 },
  ponytail: { points: 2880, moved: 1045, maxMoveMm: 30.46, inside: 0, inStrip: 0 },
  afro: { points: 3840, moved: 0, maxMoveMm: 0, inside: 0, inStrip: 0 },
  braid: { points: 2880, moved: 904, maxMoveMm: 80.26, inside: 0, inStrip: 0 },
};
