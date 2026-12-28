// Hair system of the character detail engine (src/engines/character-detail/hair): scalp, colliders, groom and
// representations. The scalp fixtures are reduced from the real exports output/_detail/head/e2e-01*.json (see
// tests/fixtures/character-detail/README-hair.md); the shoulder joints come from the CC0 rig fixture of the motion
// tests. Synthetic data is used only where a test says so.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HAIR_STYLES, type GroomSpec, type HairStyle, type V3 } from '../src/engines/character-detail/contracts.js';
import { catalogItem } from '../src/engines/character/system/appearance.js';
import {
  SCALP_FIXTURE_SCHEMA,
  SCALP_LIMITS,
  REFERENCE_LANDMARK_RATIOS,
  analyticScalp,
  cardRootCoverage,
  defaultLandmarks,
  fixtureCardSamples,
  fixtureHeadSurface,
  fixtureHelmetContainer,
  fixtureNeckCapsule,
  fixtureTorsoSurface,
  headFrameFromBone,
  boneFrameFromHead,
  measureScalp,
  scalpChecks,
  scalpFromFixture,
  type ScalpFixture,
} from '../src/engines/character-detail/hair/scalp.js';
import { trunkSurface } from '../src/engines/character-detail/hair/torso.js';
import {
  COLLISION_MARGIN,
  bodyJointsFromRest,
  bodyJointsToLocal,
  containerHolds,
  fitEllipsoid,
  hoodContainer,
  measureClipping,
  penetration,
  projectAll,
  projectOut,
  radialRadius,
  radialSurfaceFromEllipsoid,
  shoulderCapsules,
  SHOULDER_RADIUS,
  type HairCollider,
} from '../src/engines/character-detail/hair/collision.js';
import {
  EAR_ROUTE,
  GroomSpecError,
  RENDER_THICKNESS,
  STYLE_PRESETS,
  bindChildren,
  childStrands,
  groomPreset,
  groomStats,
  growGroom,
  parseGroomSpec,
  routeOverEar,
  type Groom,
  type GroomContext,
} from '../src/engines/character-detail/hair/groom.js';
import {
  ENVELOPE_MAX_TRIANGLES,
  ENVELOPE_MAX_VERTICES,
  HAIR_LEVEL_REPRESENTATION,
  HAIR_SURFACE,
  MAKEHUMAN_CARD_ASSETS,
  boundaryDistance,
  buildCards,
  buildClumps,
  buildEnvelope,
  buildRepresentation,
  buildShell,
  buildStrands,
  buildUnderlayer,
  envelopeCell,
  hairBudget,
  keepMainMeshPieces,
  strandCoverage,
  meanColour,
  measuredBudget,
  representationChecks,
  resolveStrandCollisions,
  shellOffset,
  smoothCardWidths,
  strandArea,
} from '../src/engines/character-detail/hair/representations.js';
import { containedRest } from '../src/engines/character-detail/hair/dynamics.js';
import { digest } from '../src/engines/character-detail/timeline.js';

const readFixture = (id: string): ScalpFixture => JSON.parse(fs.readFileSync(`tests/fixtures/character-detail/scalp-${id}.json`, 'utf8')) as ScalpFixture;
const rig = JSON.parse(fs.readFileSync('tests/fixtures/motion/makehuman-rig.json', 'utf8')) as { bones: string[]; rest: number[] };

const norm = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** hair head frame of the rig fixture's head bone at rest */
const rigHead = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: norm([m[o], m[o + 4], m[o + 8]]), y: norm([m[o + 1], m[o + 5], m[o + 9]]), z: norm([m[o + 2], m[o + 6], m[o + 10]]) });
})();

const FX = readFixture('e2e-01');
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const NECK = fixtureNeckCapsule(FX)!;
const SHOULDERS = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), rigHead));
const CTX: GroomContext = { scalp: SCALP, head: HEAD, colliders: [NECK, ...SHOULDERS] };
const COLLIDERS: HairCollider[] = [HEAD, NECK, ...SHOULDERS];

const groomCache = new Map<string, Groom>();
function groomOf(style: HairStyle, over: Record<string, unknown> = {}): Groom {
  const key = style + JSON.stringify(over);
  if (!groomCache.has(key)) groomCache.set(key, growGroom(groomPreset(style, { guides: 120, ...over }), CTX));
  return groomCache.get(key)!;
}
const skipRoots = (g: Groom) => (i: number) => i % g.strands.points === 0;

describe('scalp from the real e2e-01 export (committed fixture)', () => {
  it('fixtures are reduced, plain JSON and at most 300 KB', () => {
    for (const id of ['e2e-01', 'e2e-01-helmet', 'e2e-01-field']) {
      const size = fs.statSync(`tests/fixtures/character-detail/scalp-${id}.json`).size;
      expect(size).toBeLessThanOrEqual(300 * 1024);
      expect(readFixture(id).schema).toBe(SCALP_FIXTURE_SCHEMA);
    }
  });

  it('area, hairline height above the brows and symmetry pass their limits (numbers of the full export kept)', () => {
    const m = measureScalp(SCALP);
    // the fixture keeps every scalp vertex (0.1 mm): the measures equal those of the full export
    expect(m.areaCm2).toBeCloseTo(FX.measured.areaCm2, 1);
    expect(m.hairlineAboveBrowsMm).toBeCloseTo(FX.measured.hairlineAboveBrowsMm, 1);
    expect(m.areaCm2).toBeGreaterThanOrEqual(SCALP_LIMITS.areaCm2[0]);
    expect(m.areaCm2).toBeLessThanOrEqual(SCALP_LIMITS.areaCm2[1]);
    const checks = scalpChecks(SCALP, m);
    expect(checks.map((c) => `${c.id}:${c.status}`)).toEqual(['scalp.area:PASS', 'scalp.hairline:PASS', 'scalp.symmetry:PASS']);
    // e2e-01 measured: 561.2 cm², hairline 63.0 mm above the brows, left/right areas equal
    expect(m.areaCm2).toBeCloseTo(561.2, 1);
    expect(m.hairlineAboveBrowsMm).toBeCloseTo(63.0, 1);
    expect(m.symmetryRatio).toBeGreaterThanOrEqual(SCALP_LIMITS.symmetryRatio);
  });

  it('landmarks are ordered (chin < ear bottom < brows < ear top < hairline front < crown)', () => {
    const l = SCALP.landmarks;
    expect(l.chinZ).toBeLessThan(l.ear.bottomZ);
    expect(l.ear.bottomZ).toBeLessThan(l.browZ);
    expect(l.browZ).toBeLessThan(l.hairlineFrontZ);
    expect(l.hairlineFrontZ).toBeLessThan(l.crownZ);
    expect(l.ear.frontAzimuth).toBeLessThan(l.ear.backAzimuth);
  });

  it('MakeHuman card roots lie mostly over the scalp (short02 on e2e-01, ponytail01 on e2e-01-field)', () => {
    const short = cardRootCoverage(SCALP, fixtureCardSamples(FX));
    expect(FX.cards!.object).toBe('App_short02');
    // measured on the full export: 0.746 of 689.3 cm²; the fixture rounds positions to 0.1 mm
    expect(short.fraction).toBeCloseTo(FX.measured.cardRootFraction, 2);
    expect(short.fraction).toBeGreaterThan(0.5);
    const field = readFixture('e2e-01-field');
    expect(field.cards!.object).toBe('App_ponytail01');
    const pony = cardRootCoverage(scalpFromFixture(field), fixtureCardSamples(field));
    expect(pony.fraction).toBeCloseTo(field.measured.cardRootFraction, 2);
    expect(pony.fraction).toBeGreaterThan(0.5);
  });

  it('REFERENCE_LANDMARK_RATIOS reproduce the measured e2e-01 landmarks on its cranium (within 1 mm and 1°)', () => {
    const d = defaultLandmarks(SCALP.cranium),
      m = SCALP.landmarks;
    for (const k of ['browZ', 'browTopZ', 'browFrontY', 'chinZ', 'crownZ'] as const) expect(Math.abs(d[k] - m[k])).toBeLessThan(0.001);
    for (const k of ['topZ', 'bottomZ', 'x'] as const) expect(Math.abs(d.ear[k] - m.ear[k])).toBeLessThan(0.001);
    for (const k of ['frontAzimuth', 'backAzimuth'] as const) expect(Math.abs(d.ear[k] - m.ear[k])).toBeLessThan(1);
    expect(REFERENCE_LANDMARK_RATIOS.earX).toBeGreaterThan(1);
  });

  it('analytic ellipsoid fallback: plausible scalp; the checks report a small head as FAIL with its number (synthetic)', () => {
    const a = analyticScalp(SCALP.cranium);
    const m = measureScalp(a);
    expect(a.source).toBe('analytic');
    expect(scalpChecks(a, m).every((c) => c.status === 'PASS')).toBe(true);
    const small = analyticScalp({ center: SCALP.cranium.center, radii: SCALP.cranium.radii.map((r) => r * 0.85) as V3 });
    const area = scalpChecks(small).find((c) => c.id === 'scalp.area')!;
    expect(area.status).toBe('FAIL');
    expect(area.value).toBeLessThan(SCALP_LIMITS.areaCm2[0]);
  });

  it('head frame conversions are inverse', () => {
    const back = headFrameFromBone(boneFrameFromHead(rigHead));
    for (const k of ['x', 'y', 'z'] as const) for (let i = 0; i < 3; i++) expect(back[k][i]).toBeCloseTo(rigHead[k][i], 12);
  });
});

describe('colliders (head frame)', () => {
  it('head surface follows the skin: scalp vertices within 2 mm of it', () => {
    let worst = 0;
    for (let i = 0; i < SCALP.positions.length; i += 3) worst = Math.max(worst, Math.abs(penetration(HEAD, [SCALP.positions[i], SCALP.positions[i + 1], SCALP.positions[i + 2]])));
    expect(worst).toBeLessThan(0.002);
  });

  it('cranium ellipsoid fit is coarse (why the radial surface exists)', () => {
    const fit = fitEllipsoid(FX.cranium);
    expect(fit.rms).toBeGreaterThan(0.004);
    expect(fit.rms).toBeLessThan(0.012);
  });

  it('neck capsule from the neck/head bones: radius from the neck skin, no scalp vertex inside', () => {
    expect(NECK.radius).toBeCloseTo(FX.measured.neckRadiusMm / 1000, 3);
    expect(measureClipping(SCALP.positions, [NECK], 0).inside).toBe(0);
    expect(NECK.b[2]).toBeGreaterThan(NECK.a[2]);
  });

  it('shoulder capsules from the rig fixture: below the head, mirrored, clear of the scalp', () => {
    expect(SHOULDERS).toHaveLength(4);
    const [innerL, outerL, innerR, outerR] = SHOULDERS;
    for (const c of SHOULDERS) {
      expect(c.radius).toBe(SHOULDER_RADIUS.value);
      expect(Math.max(c.a[2], c.b[2])).toBeLessThan(-0.1);
    }
    expect(innerL.b[0]).toBeCloseTo(-innerR.b[0], 3);
    expect(outerL.b[0]).toBeCloseTo(-outerR.b[0], 3);
    expect(measureClipping(SCALP.positions, SHOULDERS, 0).inside).toBe(0);
  });

  it('helmet container fitted to the inner wall of Eq_helmet_shell holds the scalp, open below the rim', () => {
    const hx = readFixture('e2e-01-helmet');
    const helmet = fixtureHelmetContainer(hx)!;
    expect(hx.helmet!.object).toBe('Eq_helmet_shell');
    expect(helmet.fit.rms).toBeLessThan(0.001);
    let gap = Infinity;
    for (let i = 0; i < SCALP.positions.length; i += 3) {
      const p: V3 = [SCALP.positions[i], SCALP.positions[i + 1], SCALP.positions[i + 2]];
      expect(containerHolds(helmet, p)).toBe(true);
      const outward = projectOut([p[0] * 10, p[1] * 10, p[2] * 10], helmet);
      gap = Math.min(gap, Math.hypot(outward[0] - p[0], outward[1] - p[1], outward[2] - p[2]));
    }
    expect(gap).toBeGreaterThan(0.015);
    // below the rim nothing is constrained
    expect(containerHolds(helmet, [0.3, 0, helmet.openBelowZ - 0.01])).toBe(true);
    expect(containerHolds(helmet, [0.3, 0, helmet.openBelowZ + 0.01])).toBe(false);
  });

  it('hood: ellipsoid shell open at the face and below the collar', () => {
    const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
    const face: V3 = [0, SCALP.landmarks.browFrontY - 0.05, SCALP.landmarks.browZ];
    expect(containerHolds(hood, face)).toBe(true); // in the opening
    const behind: V3 = [0, 0.3, 0.05];
    expect(containerHolds(hood, behind)).toBe(false);
    const pulled = projectOut(behind, hood, 0.001);
    expect(containerHolds(hood, pulled)).toBe(true);
    for (let i = 0; i < SCALP.positions.length; i += 3) expect(containerHolds(hood, [SCALP.positions[i], SCALP.positions[i + 1], SCALP.positions[i + 2]])).toBe(true);
  });

  it('projectOut satisfies every kind with its margin and leaves satisfied points alone', () => {
    const kinds: HairCollider[] = [
      HEAD,
      NECK,
      { kind: 'sphere', id: 's', center: [0, 0, 0], radius: 0.05 },
      { kind: 'ellipsoid', id: 'e', center: [0, 0, 0], radii: [0.08, 0.1, 0.09] },
      radialSurfaceFromEllipsoid({ center: [0, 0, 0.05], radii: [0.08, 0.1, 0.09] }),
    ];
    for (const c of kinds) {
      const inside =
        c.kind === 'capsule'
          ? [(c.a[0] + c.b[0]) / 2 + 0.01, (c.a[1] + c.b[1]) / 2, (c.a[2] + c.b[2]) / 2]
          : c.kind === 'radial'
            ? [c.center[0] + 0.01, c.center[1], c.center[2] + 0.02]
            : [0.01, 0.005, 0.02];
      expect(penetration(c, inside)).toBeGreaterThan(0);
      const q = projectOut(inside, c, 0.001);
      expect(penetration(c, q)).toBeLessThanOrEqual(-0.001 + 1e-9);
      const far: V3 = [1, 1, 1];
      expect(projectOut(far, c, 0.001)).toEqual(far);
    }
  });

  it('clipping measurement: a seeded cloud around the head clips before projection and not after', () => {
    let s = 7;
    const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
    const P = new Float64Array(3 * 2000);
    for (let i = 0; i < P.length; i++) P[i] = (rnd() - 0.5) * 0.3 + (i % 3 === 2 ? 0.03 : 0);
    const before = measureClipping(P, COLLIDERS);
    const after = measureClipping(projectAll(P, COLLIDERS, 0.001, 3), COLLIDERS);
    expect(before.fraction).toBeGreaterThan(0.1);
    expect(after.inside).toBe(0);
  });
});

describe('groom', () => {
  it('refuses invalid specs with every problem listed', () => {
    let err: unknown;
    try {
      parseGroomSpec({ style: 'mohawk', length: 2, guides: 3, extra: 1 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(GroomSpecError);
    const msg = (err as GroomSpecError).problems.join('\n');
    expect(msg).toMatch(/style/);
    expect(msg).toMatch(/length.*\(got 2\)/);
    expect(msg).toMatch(/guides.*\(got 3\)/);
    expect(msg).toMatch(/extra/);
    expect(() => groomPreset('short', { curlRadius: 0.5 })).toThrow(GroomSpecError);
    expect(() => groomPreset('bowl' as HairStyle)).toThrow(GroomSpecError);
  });

  it('every style grows with the spec counts, near its length and without clipping the head/neck/shoulders', () => {
    for (const style of HAIR_STYLES) {
      const g = groomOf(style);
      const st = groomStats(g, SCALP);
      expect(g.strands.count).toBe(120);
      expect(g.strands.positions.length).toBe(120 * g.spec.points * 3);
      expect(g.strands.segment.length).toBe(120 * (g.spec.points - 1));
      // mean length within the jitter of the spec (the bob is cut at the chin, gathered styles run to the tie)
      if (style !== 'bob') expect(Math.abs(st.lengthMean - g.spec.length) / g.spec.length).toBeLessThan(0.2);
      const clip = measureClipping(g.strands.positions, COLLIDERS, 0.0005, skipRoots(g));
      expect(clip.inside).toBe(0);
    }
  });

  it('roots: Poisson-disk spacing and uniform density per area', () => {
    const g = groomOf('short', { guides: 300 });
    const st = groomStats(g, SCALP);
    expect(st.rootNearestMin).toBeGreaterThan(0.5 * st.hexSpacing);
    expect(st.densityCv).toBeLessThan(0.25);
  });

  it('style behaviour: bob cut at the chin, ponytail gathered to its tie, braid in three bundles, afro curled and voluminous, buzz short', () => {
    const bob = groomOf('bob');
    expect(groomStats(bob, SCALP).lowestZ).toBeGreaterThanOrEqual(SCALP.landmarks.chinZ);
    const pony = groomOf('ponytail');
    expect(pony.tie).not.toBeNull();
    for (let s = 0; s < pony.strands.count; s++) {
      const k = pony.tieIndex[s];
      expect(k).toBeGreaterThan(0);
      const o = 3 * (s * pony.strands.points + k);
      expect(Math.hypot(pony.strands.positions[o] - pony.tie![0], pony.strands.positions[o + 1] - pony.tie![1], pony.strands.positions[o + 2] - pony.tie![2])).toBeLessThan(0.03);
    }
    const braid = groomOf('braid');
    const counts = [0, 0, 0];
    for (const b of braid.bundle) counts[b]++;
    expect(counts.every((c) => c >= 30)).toBe(true);
    const afro = groomOf('afro');
    expect(afro.spec.curlRadius).toBeGreaterThan(0);
    expect(afro.spec.volume).toBeGreaterThanOrEqual(0.8);
    const buzz = groomOf('buzz');
    expect(groomStats(buzz, SCALP).lengthMax).toBeLessThan(0.01);
  });

  it('deterministic: the same spec gives bit-identical strands, another seed other strands', () => {
    const spec = groomPreset('long', { guides: 60, seed: 11 });
    const a = growGroom(spec, CTX),
      b = growGroom(spec, CTX),
      c = growGroom({ ...spec, seed: 12 }, CTX);
    expect(digest(a.strands.positions)).toBe(digest(b.strands.positions));
    expect(a.key).toBe(b.key);
    expect(digest(c.strands.positions)).not.toBe(digest(a.strands.positions));
    expect(c.key).not.toBe(a.key);
    // the key covers every field of the radial head surface that radialRadius reads (elMax was left out before review)
    const d = growGroom(spec, { ...CTX, head: { ...HEAD, elMax: HEAD.elMax - 0.3 } });
    expect(d.key).not.toBe(a.key);
  });

  it('curl resolution counts the turns of the helix as grown (length / stretch), Infinity without curl', () => {
    // afro: r 3 mm, 60 turns/m of the centreline, 90 mm long: stretch 1.51, 3.58 turns (not 5.4)
    const afro = growGroom(groomPreset('afro', { guides: 40, points: 20 }), CTX);
    const stretch = Math.sqrt(1 + (2 * Math.PI * 0.003 * 60) ** 2);
    expect(afro.curl.pointsPerTurn).toBeCloseTo(19 / ((60 * 0.09) / stretch), 9);
    expect(afro.curl.resolved).toBe(true);
    expect(afro.notes.some((n) => n.includes('under-sampled'))).toBe(false);
    const straight = growGroom(groomPreset('long', { guides: 40, curlRadius: 0, curlFrequency: 200 }), CTX);
    expect(straight.curl.pointsPerTurn).toBe(Infinity);
    expect(straight.curl.resolved).toBe(true);
  });

  it('parted flow ends at the crown: the back of the head is not parted down to the nape (1.0.0 showed the neck there)', () => {
    // points behind the cranium centre between the chin and the bottom of the ears: share within 2 cm of the midline
    // (measured: 0.002 with the 1.0.0 flow, 0.06 now)
    const g = groomOf('long');
    const P = g.strands.positions,
      np = g.strands.points,
      lm = SCALP.landmarks;
    let mid = 0,
      all = 0;
    for (let k = 0; k < g.strands.count * np; k++) {
      if (k % np === 0) continue;
      const [x, y, z] = [P[3 * k], P[3 * k + 1], P[3 * k + 2]];
      if (y <= HEAD.center[1] || z >= lm.ear.bottomZ || z <= lm.chinZ - 0.05) continue;
      all++;
      if (Math.abs(x) < 0.02) mid++;
    }
    expect(all).toBeGreaterThan(200);
    expect(mid / all).toBeGreaterThan(0.03);
  });

  it('hair resting on the body goes down its front or back, not sideways along the shoulder slope (synthetic trapezius)', () => {
    // SYNTHETIC: two capsules sloping down from the neck to the shoulders, like the trapezius of the real torso (the
    // fixture shoulder capsules slope the other way and never showed the bug). Without RESTING the strands slid
    // frictionless down the slope and spread over the shoulders like a sheet: 54 % of the points below the shoulder
    // line lay outside |x| = 0.11 and the median tip was at |x| = 0.13 m; now < 1 % and 0.07 m.
    const trapezius = (sx: number): HairCollider => ({ kind: 'capsule', id: `trapezius${sx}`, a: [sx * 0.03, 0.03, -0.11], b: [sx * 0.19, 0.03, -0.2], radius: 0.05 });
    const g = growGroom(groomPreset('long', { guides: 120 }), { scalp: SCALP, head: HEAD, colliders: [NECK, trapezius(1), trapezius(-1)] });
    const P = g.strands.positions,
      np = g.strands.points;
    let below = 0,
      outside = 0;
    const tips: number[] = [];
    for (let s = 0; s < g.strands.count; s++) {
      tips.push(Math.abs(P[3 * (s * np + np - 1)]));
      for (let k = 1; k < np; k++) {
        const q = 3 * (s * np + k);
        if (P[q + 2] >= -0.12) continue;
        below++;
        if (Math.abs(P[q]) > 0.11) outside++;
      }
    }
    tips.sort((a, b) => a - b);
    expect(below).toBeGreaterThan(200);
    expect(outside / below).toBeLessThan(0.05);
    expect(tips[Math.floor(tips.length / 2)]).toBeLessThan(0.1);
  });

  it('children: roots near their guide, interpolated, clumped towards the guide at the tips', () => {
    const g = groomOf('short');
    const b = bindChildren(g);
    expect(b.count).toBe(g.strands.count * g.spec.childrenPerGuide);
    const kids = childStrands(b, g.strands.positions, g.strands.points);
    const np = g.strands.points;
    for (let k = 0; k < b.count; k += 7) {
      const gi = b.clump[k];
      const rootOff = Math.hypot(
        kids[3 * k * np] - g.strands.positions[3 * gi * np],
        kids[3 * k * np + 1] - g.strands.positions[3 * gi * np + 1],
        kids[3 * k * np + 2] - g.strands.positions[3 * gi * np + 2],
      );
      expect(rootOff).toBeLessThanOrEqual(0.5 * g.sampling.hexSpacing + 1e-9);
      const t = 3 * (k * np + np - 1),
        tg = 3 * (gi * np + np - 1);
      const tipOff = Math.hypot(kids[t] - g.strands.positions[tg], kids[t + 1] - g.strands.positions[tg + 1], kids[t + 2] - g.strands.positions[tg + 2]);
      expect(tipOff).toBeLessThanOrEqual(Math.max(g.spec.clumpRadius, rootOff) + 1e-9);
    }
  });

  it('collision 1.5.1 leaves the groom over the head as 1.4.0 grew it; only the torso edge moves hair (review of PR #1)', () => {
    // The groom reads the head surface as a position on the head with 'cut' (whorl and tie radius, the flow weight's
    // height above the head, the pull to the hair layer): beyond the head's data a faded radius is no height above
    // the head. Digests of groom 1.4.0 on collision 1.5.0, all seven styles at 120 guides, neck and shoulder colliders.
    const GROOM_140: Record<string, string> = {
      'e2e-01': '4f637027c4d9760b9ece3beef0bd430a7c16327aabf67b40c1139c860efe3f9c',
      'e2e-01-field': '4f637027c4d9760b9ece3beef0bd430a7c16327aabf67b40c1139c860efe3f9c',
      'e2e-01-helmet': '42d391632ce139185a13a974313f06249eb2ee4479866368a619e9372d6b3ee6',
    };
    for (const [id, want] of Object.entries(GROOM_140)) {
      const fx = readFixture(id);
      const ctx: GroomContext = { scalp: scalpFromFixture(fx), head: fixtureHeadSurface(fx), colliders: [fixtureNeckCapsule(fx)!, ...SHOULDERS] };
      const got = digest(
        (['long', 'short', 'bob', 'buzz', 'ponytail', 'afro', 'braid'] as const).map((style) => digest(growGroom(groomPreset(style, { guides: 120 }), ctx).strands.positions)).join(','),
      );
      expect(got, id).toBe(want);
    }
    // with the torso as a collider no long-hair point stays in the strip beyond the torso's data that 1.5.1 counts as
    // torso (1.5.0 left 5 there, up to 25.3 mm deep)
    const torso = fixtureTorsoSurface(FX)!;
    const P = growGroom(groomPreset('long', { guides: 120 }), { ...CTX, colliders: [NECK, ...SHOULDERS, torso] }).strands.positions;
    let inStrip = 0;
    for (let i = 0; i < P.length; i += 3) {
      const p: V3 = [P[i], P[i + 1], P[i + 2]];
      const d: V3 = [p[0] - torso.center[0], p[1] - torso.center[1], p[2] - torso.center[2]];
      if (!(radialRadius(torso, d, 'cut') > 0) && penetration(torso, p) > 0) inStrip++;
    }
    expect(inStrip).toBe(0);
  });
});

describe('representations', () => {
  const STYLES: HairStyle[] = ['short', 'long', 'afro'];
  it('L0 strands, L1 clumps, L2 cards, L3 shell and hybrid: budgeted counts and the same mean colour', () => {
    for (const style of STYLES) {
      const g = groomOf(style, { guides: 60, childrenPerGuide: 8, colour: [0.3, 0.2, 0.1] as GroomSpec['colour'] });
      const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP };
      const geos = (['strands', 'clumps', 'cards', 'shell', 'hybrid'] as const).map((r) => buildRepresentation(r, inp));
      const checks = representationChecks(geos, g.spec, SCALP.triangles.length / 3);
      expect(checks.map((c) => `${c.id}:${c.status}`)).toEqual(['hair.representations.mean-colour:PASS', 'hair.representations.budget:PASS']);
      for (const geo of geos) {
        const m = meanColour(geo);
        for (let k = 0; k < 3; k++) expect(Math.abs(m[k] - g.spec.colour[k])).toBeLessThan(1e-9);
      }
      const budget = hairBudget(g.spec, SCALP.triangles.length / 3);
      expect(budget.map((r) => r.representation)).toEqual(['strands', 'clumps', 'cards', 'shell', 'hybrid']);
      // the envelope is budgeted at its largest: every cell and the pole, positions and uv (0 before review)
      const shellRow = budget.find((r) => r.representation === 'shell')!;
      expect(shellRow.points).toBe(ENVELOPE_MAX_VERTICES);
      expect(shellRow.bytes).toBe(ENVELOPE_MAX_VERTICES * 20);
      expect(measuredBudget(geos[3]).points).toBe(geos[3].mesh!.positions.length / 3);
      expect(measuredBudget(geos[3]).points).toBeLessThanOrEqual(ENVELOPE_MAX_VERTICES);
      expect(measuredBudget(geos[0]).strands).toBe(60 * 9);
    }
  });

  it('L1 keeps the projected strand area of L0; cards have opacity in (0, 1]; buildShell sits at the hair layer height', () => {
    const g = groomOf('long', { guides: 60, childrenPerGuide: 8 });
    const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP };
    const l0 = buildStrands(inp),
      l1 = buildClumps(inp, l0);
    expect(Math.abs(strandArea(l1) - strandArea(l0)) / strandArea(l0)).toBeLessThan(1e-9);
    expect(l1.count).toBeLessThan(l0.count);
    const cards = buildRepresentation('cards', inp).mesh!;
    for (const o of cards.opacity!) {
      expect(o).toBeGreaterThan(0);
      expect(o).toBeLessThanOrEqual(1);
    }
    const shell = buildShell(inp);
    const h = shellOffset(g.spec);
    for (let v = 0; v < SCALP.positions.length; v += 3) {
      const d = Math.hypot(shell.positions[v] - SCALP.positions[v], shell.positions[v + 1] - SCALP.positions[v + 1], shell.positions[v + 2] - SCALP.positions[v + 2]);
      expect(d).toBeCloseTo(h, 12);
    }
    expect(HAIR_LEVEL_REPRESENTATION).toEqual({ L0: 'strands', L1: 'clumps', L2: 'cards', L3: 'shell', off: null });
  });

  it('L1 clumps do not cut into the head or body where L0 does not (resampled chords dipped inside before the fix)', () => {
    // the out6 export measured 86 of 74 800 L1 points of `long` up to 3.9 mm inside the solids, L0 0 of 598 000:
    // fewer points per strand turn a bend around the skull into a chord through it
    let l1Inside = 0;
    for (const style of ['long', 'bob', 'braid', 'short'] as HairStyle[]) {
      const g = groomOf(style, { childrenPerGuide: 16 });
      const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
      const l0 = buildStrands(inp),
        l1 = buildClumps(inp, l0);
      const roots = (s: { points: number }) => (i: number) => i % s.points === 0;
      expect(measureClipping(l0.positions, COLLIDERS, 0.0005, roots(l0)).inside).toBe(0);
      l1Inside += measureClipping(l1.positions, COLLIDERS, 0.0005, roots(l1)).inside;
      expect(Math.abs(strandArea(l1) - strandArea(l0)) / strandArea(l0)).toBeLessThan(1e-9);
    }
    expect(l1Inside).toBe(0);
  });

  // Regression (Graphify review of pull request 1, PR1-1): L1 reported the resolvedPoints of the L0 it was built from,
  // not the points its own collision pass moved, so the L1 clipping record of detail-hair showed L0's count.
  it("L1 resolvedPoints counts the points L1's own collision pass moved, not those of L0", () => {
    let movedLong = 0;
    for (const style of ['long', 'bob', 'braid', 'short'] as HairStyle[]) {
      const g = groomOf(style, { childrenPerGuide: 16 });
      const base = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP };
      const l0 = buildStrands({ ...base, colliders: COLLIDERS });
      const resampled = buildClumps(base, l0); // the same L1 strands, no collision pass
      const l1 = buildClumps({ ...base, colliders: COLLIDERS }, l0);
      expect(resampled.resolvedPoints).toBe(0);
      let moved = 0;
      for (let i = 0; i < l1.count * l1.points; i++)
        if (l1.positions[3 * i] !== resampled.positions[3 * i] || l1.positions[3 * i + 1] !== resampled.positions[3 * i + 1] || l1.positions[3 * i + 2] !== resampled.positions[3 * i + 2]) moved++;
      expect(l1.resolvedPoints).toBe(moved);
      if (style === 'long') movedLong = moved;
    }
    expect(movedLong).toBeGreaterThan(0);
  });

  it('L3 is the envelope of the L0 strands: it keeps the hanging length and holds most strand points (1.0.0 lost them)', () => {
    for (const style of ['long', 'afro', 'short'] as HairStyle[]) {
      const g = groomOf(style, { childrenPerGuide: 8 });
      const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
      const l0 = buildStrands(inp);
      const env = buildEnvelope(inp, l0);
      expect(env.triangles.length / 3).toBeGreaterThan(0);
      expect(env.triangles.length / 3).toBeLessThanOrEqual(ENVELOPE_MAX_TRIANGLES);
      // radius and alpha of the envelope per cell, from its vertices
      const c = SCALP.cranium.center;
      const alpha = env.alpha!;
      expect(alpha.length).toBe(env.positions.length / 3);
      expect(alpha.every((a) => a >= 0 && a <= 1)).toBe(true);
      expect(alpha.some((a) => a < 1)).toBe(true);
      const cellR = new Map<string, { r: number; a: number }>();
      for (let v = 0; v < env.positions.length; v += 3) {
        const d: V3 = [env.positions[v] - c[0], env.positions[v + 1] - c[1], env.positions[v + 2] - c[2]];
        cellR.set(envelopeCell(d).join(','), { r: Math.hypot(...d), a: alpha[v / 3] });
      }
      let inside = 0,
        n = 0,
        lowL0 = Infinity,
        lowEnv = Infinity;
      for (let i = 0; i < l0.positions.length; i += 3) {
        const d: V3 = [l0.positions[i] - c[0], l0.positions[i + 1] - c[1], l0.positions[i + 2] - c[2]];
        const R = cellR.get(envelopeCell(d).join(','));
        lowL0 = Math.min(lowL0, l0.positions[i + 2]);
        // edge cells (alpha < 1) close towards the inside of the hair by design; count the interior cells
        if (R === undefined || R.a < 1) continue;
        n++;
        if (Math.hypot(...d) <= R.r + 0.002) inside++;
      }
      for (let v = 2; v < env.positions.length; v += 3) lowEnv = Math.min(lowEnv, env.positions[v]);
      // the envelope radius is the 95th percentile per cell, smoothed twice: measured 0.81 (afro) to 0.94 (short) of
      // the points of interior cells within 2 mm; with groom 1.3.0 and the afro's edge cap (representations 1.4.0)
      // afro 0.864, long 0.960, short 0.962
      expect(inside / n, style).toBeGreaterThan(0.78);
      // no loose pieces: every piece of mesh has at least envelopeKeepFraction of the largest one's triangles (1.1.0
      // drew loose quads at the tips of long hair); every vertex is used
      const parent = Array.from({ length: env.positions.length / 3 }, (_, i) => i);
      const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
      for (let t = 0; t < env.triangles.length; t += 3) {
        parent[find(env.triangles[t + 1])] = find(env.triangles[t]);
        parent[find(env.triangles[t + 2])] = find(env.triangles[t]);
      }
      const pieces = new Map<number, number>();
      for (let t = 0; t < env.triangles.length; t += 3) pieces.set(find(env.triangles[t]), (pieces.get(find(env.triangles[t])) ?? 0) + 1);
      const largest = Math.max(...pieces.values());
      expect([...pieces.values()].every((k) => k >= HAIR_SURFACE.envelopeKeepFraction * largest)).toBe(true);
      expect(new Set(Array.from(env.triangles)).size).toBe(env.positions.length / 3);
      // the silhouette reaches within 6 cm of the lowest strand point (long hair: ~0.3 m below the scalp)
      expect(lowEnv - lowL0).toBeLessThan(0.06);
      let lowScalp = Infinity;
      for (let v = 2; v < SCALP.positions.length; v += 3) lowScalp = Math.min(lowScalp, SCALP.positions[v]);
      if (style === 'long') expect(lowEnv).toBeLessThan(lowScalp - 0.1);
    }
    expect(buildRepresentation('shell', { groom: groomOf('short'), binding: bindChildren(groomOf('short')), guides: groomOf('short').strands.positions, scalp: SCALP }).underlayer).toBeNull();
  });

  it('mesh pieces are edge-connected: a small piece touching the main one at one vertex is dropped', () => {
    // a 40-triangle fan around vertex 0 (rim 1…41) and a 2-triangle piece that shares only vertex 41 with it
    const tri: number[] = [];
    for (let k = 1; k <= 40; k++) tri.push(0, k, k + 1);
    tri.push(41, 42, 43, 41, 43, 44);
    const kept = keepMainMeshPieces(tri, 45);
    expect(kept.length / 3).toBe(40);
    expect(kept).toEqual(tri.slice(0, 120));
    // two triangles sharing an edge stay one piece
    expect(keepMainMeshPieces([0, 1, 2, 2, 1, 3], 4).length / 3).toBe(2);
  });

  it('underlayer: the scalp just above the skin, transparent at the hairline, opaque inside it', () => {
    const u = buildUnderlayer({ scalp: SCALP });
    expect(u.triangles.length).toBe(SCALP.triangles.length);
    const d = boundaryDistance(SCALP.positions, SCALP.triangles);
    let boundary = 0,
      opaque = 0;
    for (let v = 0; v < SCALP.positions.length / 3; v++) {
      const off = Math.hypot(u.positions[3 * v] - SCALP.positions[3 * v], u.positions[3 * v + 1] - SCALP.positions[3 * v + 1], u.positions[3 * v + 2] - SCALP.positions[3 * v + 2]);
      expect(off).toBeCloseTo(HAIR_SURFACE.underlayerOffset, 12);
      if (d[v] === 0) {
        boundary++;
        expect(u.alpha![v]).toBe(0);
      }
      if (d[v] >= HAIR_SURFACE.hairlineFade) {
        opaque++;
        expect(u.alpha![v]).toBe(1);
      }
    }
    expect(boundary).toBeGreaterThan(20);
    expect(opaque).toBeGreaterThan(boundary);
    for (const r of ['strands', 'clumps', 'cards', 'hybrid'] as const) {
      const g = groomOf('short', { childrenPerGuide: 4 });
      expect(buildRepresentation(r, { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP }).underlayer!.triangles.length).toBe(SCALP.triangles.length);
    }
  });

  it('children are projected out of the head, neck and shoulders and into a hood (interpolation alone left them inside)', () => {
    let resolvedLong = 0;
    for (const style of ['long', 'bob', 'braid'] as HairStyle[]) {
      const g = groomOf(style, { childrenPerGuide: 16 });
      const b = bindChildren(g);
      const free = buildStrands({ groom: g, binding: b, guides: g.strands.positions, scalp: SCALP });
      const kept = buildStrands({ groom: g, binding: b, guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS });
      expect(free.resolvedPoints).toBe(0);
      expect(measureClipping(kept.positions, COLLIDERS, 0.0005, skipRoots(g)).inside).toBe(0);
      // the guides are unchanged and come first
      expect(digest(kept.positions.subarray(0, g.strands.positions.length))).toBe(digest(Float64Array.from(g.strands.positions)));
      if (style === 'long') {
        expect(measureClipping(free.positions, COLLIDERS, 0.0005, skipRoots(g)).inside).toBeGreaterThan(0);
        resolvedLong = kept.resolvedPoints;
      }
    }
    expect(resolvedLong).toBeGreaterThan(0);
    // hood: children of contained guides stay in the hood when the hood is one of the colliders
    const g = groomOf('long', { childrenPerGuide: 16 });
    const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
    const guides = containedRest(g, hood, HEAD, [NECK, ...SHOULDERS]);
    const s = buildStrands({ groom: g, binding: bindChildren(g), guides, scalp: SCALP, colliders: [...COLLIDERS, hood] });
    // the body always wins
    expect(measureClipping(s.positions, COLLIDERS, 0.0005, skipRoots(g)).inside).toBe(0);
    // outside the hood only where the hood cannot hold the point without putting it into the head (cheeks and jaw stand
    // out of the hood ellipsoid): pulled into the hood, every such point would be inside the head
    let outside = 0,
      feasible = 0;
    for (let i = 0; i < s.positions.length / 3; i++) {
      if (i % g.strands.points === 0) continue;
      const p: V3 = [s.positions[3 * i], s.positions[3 * i + 1], s.positions[3 * i + 2]];
      if (penetration(hood, p) <= 0.0005) continue;
      outside++;
      if (penetration(HEAD, projectOut(p, hood, 0.001)) <= 0) feasible++;
    }
    expect(feasible).toBe(0);
    expect(outside / (s.positions.length / 3)).toBeLessThan(0.01);
  });

  it('a child is led out of a trunk beside its guide (the ray from the centre threw it along the upright wall: 32 mm off, back in one frame)', () => {
    // an upright wall of 150 mm radius around the centre: far below it the ray runs steeply down in the wall
    const RADIUS = 0.15,
      A = 72,
      E = 81,
      el = (j: number): number => ((-80 + 2 * j) * Math.PI) / 180;
    const radius = Float64Array.from({ length: A * E }, (_, i) => RADIUS / Math.cos(el(Math.floor(i / A))));
    const wall: HairCollider = { kind: 'radial', id: 'trunk', center: [0, 0, 0], azimuths: A, elevations: E, elMin: el(0), elMax: el(E - 1), radius, source: 'an upright wall' };
    const DOWN = -0.35;
    // a guide lying on the wall and a child 8 mm beside it that goes 12 mm into the wall in steps of 0.25 mm and out again
    const child = (depth: number, clump?: number[]): V3 => {
      const P = Float64Array.from([RADIUS + 0.05, 0, 0, RADIUS + 0.0015, 0, DOWN, RADIUS + 0.05, 0, 0, RADIUS - depth, 0.008, DOWN]);
      resolveStrandCollisions(P, 1, 1, 2, [wall], undefined, clump);
      return [P[9], P[10], P[11]];
    };
    const guide: V3 = [RADIUS + 0.0015, 0, DOWN];
    const off = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    let largest = 0;
    let before = child(-0.004, [0]);
    for (let k = 1; k <= 64; k++) {
      const depth = -0.004 + k * 0.00025;
      const p = child(depth, [0]);
      expect(penetration(wall, p), `${depth}`).toBeLessThanOrEqual(-COLLISION_MARGIN + 1e-6);
      // never farther from the guide than it stood (and the margin it is led out by)
      expect(off(p, guide), `${depth}`).toBeLessThanOrEqual(off([RADIUS - depth, 0.008, DOWN], guide) + COLLISION_MARGIN);
      largest = Math.max(largest, off(p, before));
      before = p;
    }
    // without its guide the projection alone, along the ray
    expect(off(child(0.012), guide)).toBeGreaterThan(0.03);
    expect(largest).toBeLessThan(0.003);
    // it keeps its distance along the wall: the clump is not drawn together on the guide
    expect(before[1]).toBeCloseTo(0.008, 4);
  });

  it('children move with their guides: 0.1 mm of a guide does not switch a child from one way out of the body to the other', () => {
    // the first version of the way out beside the guide took the shorter of the two at once: children with two ways of
    // nearly the same length jumped (6.2 mm here), and hair whose guides stood still shimmered after a hood had come down.
    // What is left (1.1 mm) is the projection along the ray, which runs steeply in the wall low on the back
    const g = groomOf('long'),
      np = g.strands.points;
    const binding = bindChildren(g);
    const solids = [HEAD, NECK, trunkSurface(fixtureTorsoSurface(FX)!, SHOULDERS), ...SHOULDERS];
    const children = (dx: number): Float64Array => {
      const guides = g.strands.positions.map((x, i) => (i % 3 === 1 && Math.floor(i / 3) % np > 0 ? x + dx : x));
      return buildStrands({ groom: g, binding, guides, scalp: SCALP, colliders: solids }).positions;
    };
    const A = children(0),
      B = children(0.0001);
    let largest = 0;
    for (let i = 0; i < A.length; i += 3) largest = Math.max(largest, Math.hypot(A[i] - B[i], A[i + 1] - B[i + 1], A[i + 2] - B[i + 2]));
    expect(largest).toBeGreaterThan(0.00009);
    expect(largest).toBeLessThan(0.0015);
  });

  it('style presets render enough strands to cover the scalp (groom 1.3.0 RENDER_THICKNESS: buzz 1.02, was 0.34; short 6.6, was 2.2)', () => {
    for (const style of ['short', 'long', 'afro', 'buzz'] as HairStyle[]) {
      const g = growGroom(groomPreset(style), CTX);
      expect(g.spec.thickness).toBe(RENDER_THICKNESS);
      const s = buildStrands({ groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP });
      const cov = strandCoverage(s, SCALP);
      if (style === 'buzz') expect(cov).toBeGreaterThan(1);
      else expect(cov).toBeGreaterThanOrEqual(6);
    }
  });

  it('braid: the strands on their way to the nape tie lie on the head below the ear top (median 6.9 mm above it; 10.4 mm before groom 1.3.0)', () => {
    // groom 1.2.0 pulled hair back to its layer above the ear top only: below it the gathered strands crossed the nape as
    // a sheet standing off the head, lit through from behind (an orange band at the left nape in the round C renders)
    const g = growGroom(groomPreset('braid'), CTX);
    const P = g.strands.positions,
      lm = SCALP.landmarks;
    const h: number[] = [];
    for (let s = 0; s < g.strands.count; s++)
      for (let k = 1; k < g.strands.points; k++) {
        const i = s * g.strands.points + k;
        const rel: V3 = [P[3 * i] - HEAD.center[0], P[3 * i + 1] - HEAD.center[1], P[3 * i + 2] - HEAD.center[2]];
        // below the ear top, behind the head centre, where the head surface has data ('cut': collision 1.5.1 fades the
        // radius to 0 beyond the data, where a height above it is not a height above the head)
        if (P[3 * i + 2] > lm.ear.topZ || P[3 * i + 1] < 0) continue;
        const r = radialRadius(HEAD, rel, 'cut');
        if (r > 0) h.push(Math.hypot(...rel) - r);
      }
    h.sort((a, b) => a - b);
    expect(h.length).toBeGreaterThan(1000);
    expect(h[Math.floor(h.length / 2)]).toBeLessThan(0.008);
  });

  it('braid and ponytail: strands on their way to the tie round the ear from above (groom 1.4.0; 20 / 11 guide points beside it before)', () => {
    // groom 1.3.0 sent gathered strands straight across the ear to the tie: guide points beside the ear (azimuth within
    // 5° of it) below its top braid 20, ponytail 11 of 9600 (L0 1345 / 705; the braid's orange nape glow, cards over
    // the ear, round G). 1.4.0: 5 / 5 (L0 583 / 435), the roots of the sideburns among them
    const e = SCALP.landmarks.ear,
      c = SCALP.cranium.center;
    for (const style of ['braid', 'ponytail'] as HairStyle[]) {
      const g = growGroom(groomPreset(style), CTX);
      const P = g.strands.positions;
      let n = 0;
      for (let k = 0; k < P.length / 3; k++) {
        const az = (Math.atan2(Math.abs(P[3 * k] - c[0]), -(P[3 * k + 1] - c[1])) * 180) / Math.PI;
        if (P[3 * k + 2] < e.topZ + 0.005 && P[3 * k + 2] > e.bottomZ && az > e.frontAzimuth - 5 && az < e.backAzimuth + 5) n++;
      }
      expect(n, style).toBeLessThanOrEqual(6);
    }
    // the rule itself: beside the ear and below the line over it a descending direction climbs; behind it, unchanged
    const down: V3 = [0, 1, -1];
    const beside = routeOverEar(down, [0.08 + c[0], c[1], e.topZ - 0.02], c, e);
    expect(beside[2]).toBeGreaterThan(0);
    expect(routeOverEar(down, [c[0] + 0.01, c[1] + 0.09, e.topZ - 0.02], c, e)).toEqual(down);
    expect(routeOverEar(down, [0.08 + c[0], c[1], e.topZ + EAR_ROUTE.above + 0.001], c, e)).toEqual(down);
  });

  it('card outlines follow the clump smoothly (representations 1.5.0; stepped edges before)', () => {
    // 1.4.0 took the clump's largest spread at each point as the card's half width: it jumped where a strand left the
    // clump (dark shingles with stepped edges in the round G renders). p95 of |second difference| of the half width
    // along the cards before: short 0.76, bob 0.61, ponytail 1.79, braid 5.11, long 0.87 mm; 1.5.0: 0.24 to 0.54 mm
    for (const style of ['short', 'bob', 'ponytail', 'braid', 'long'] as HairStyle[]) {
      const g = growGroom(groomPreset(style), CTX);
      const inp = { groom: g, binding: bindChildren(g), guides: g.strands.positions, scalp: SCALP, colliders: COLLIDERS };
      const cards = buildCards(inp);
      const P = cards.positions,
        np = g.strands.points;
      const jumps: number[] = [];
      for (let k = 0; k < g.strands.count; k++) {
        const h: number[] = [];
        for (let t = 0; t < np; t++) {
          const o = 2 * (k * np + t);
          h.push(Math.hypot(P[3 * o] - P[3 * o + 3], P[3 * o + 1] - P[3 * o + 4], P[3 * o + 2] - P[3 * o + 5]) / 2);
        }
        for (let t = 1; t < np - 1; t++) jumps.push(Math.abs(h[t + 1] - 2 * h[t] + h[t - 1]));
      }
      jumps.sort((a, b) => a - b);
      expect(jumps[Math.floor(0.95 * jumps.length)], style).toBeLessThan(0.0006);
    }
    // the smoothing keeps the floor and a constant width
    expect(smoothCardWidths([0.001, 0.001, 0.001], 0.0005)).toEqual([0.001, 0.001, 0.001]);
    expect(Math.min(...smoothCardWidths([0.0005, 0.004, 0.0005, 0.0005], 0.0005))).toBeGreaterThanOrEqual(0.0005);
  });

  it('building a representation does not change the guides it reads', () => {
    const g = groomOf('ponytail', { guides: 60 });
    const guides = Float64Array.from(g.strands.positions);
    const before = digest(guides);
    const inp = { groom: g, binding: bindChildren(g), guides, scalp: SCALP };
    for (const r of ['strands', 'clumps', 'cards', 'shell', 'hybrid'] as const) buildRepresentation(r, inp);
    expect(digest(guides)).toBe(before);
  });

  it('MakeHuman card meshes are the catalog items of appearance.ts (reused, not duplicated)', () => {
    expect(MAKEHUMAN_CARD_ASSETS.buzz.item).toBeNull();
    for (const style of HAIR_STYLES.filter((s) => s !== 'buzz')) {
      const a = MAKEHUMAN_CARD_ASSETS[style];
      expect(a.item).toBe(catalogItem(STYLE_PRESETS[style].card!));
      expect(a.item!.kind).toBe('hair');
      expect(a.item!.licence).toBe('CC0-1.0');
    }
    expect(['short02', 'bob01', 'ponytail01', 'long01', 'afro01', 'braid01'].every((id) => HAIR_STYLES.some((s) => STYLE_PRESETS[s].card === id))).toBe(true);
  });
});
