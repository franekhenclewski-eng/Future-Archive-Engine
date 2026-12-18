// Radial surfaces of the hair colliders (src/engines/character-detail/hair/collision.ts), review findings on PR #1:
// radialRadius is continuous at the edge of a solid's data (1.5.0 jumped from 0 to the full radius), containers keep
// that edge, and radialSurfaceFromMesh no longer culls triangles a ray hits. Synthetic data only.
import { describe, expect, it } from 'vitest';
import type { V3 } from '../src/engines/character-detail/contracts.js';
import {
  COLLISION_VERSION,
  containerHolds,
  containerRadius,
  penetration,
  projectInPlace,
  radialRadius,
  radialSurfaceFromMesh,
  surfaceNormal,
  touches,
  type EquipmentContainer,
  type HairCollider,
  type RadialSurface,
} from '../src/engines/character-detail/hair/collision.js';

const deg = Math.PI / 180;
const dirAt = (az: number, el: number): V3 => [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];

/** 36 azimuths (10°) × 10 elevations (−60°…90°), radius 0.1 m, no data at azimuths ≥ 0° below −15° elevation */
function surfaceWithGap(): RadialSurface {
  const A = 36,
    E = 10;
  const elMin = -60 * deg,
    elMax = 90 * deg;
  const radius = new Float64Array(A * E).fill(0.1);
  for (let j = 0; j < E; j++) {
    const el = elMin + (j / (E - 1)) * (elMax - elMin);
    for (let i = 0; i < A; i++) {
      const az = -Math.PI + (i / A) * 2 * Math.PI;
      if (az >= 0 && el < -15 * deg) radius[j * A + i] = 0;
    }
  }
  return { kind: 'radial', id: 'gap', center: [0, 0, 0], azimuths: A, elevations: E, elMin, elMax, radius, source: 'test' };
}

// Regression (review C-24 item 6): a point exactly at the centre of a radial solid (the head surface) has no ray to be
// pushed out along, so projectInPlace left it there, inside the head, and penetration and touches read it as outside;
// a sphere, capsule or ellipsoid pushes such a point straight up (+z). The radial solid now does the same.
describe('a point at the centre of a radial solid', () => {
  it('is pushed out straight up and counts as inside, as at the centre of a sphere, capsule or ellipsoid', () => {
    const margin = 0.001;
    const s: RadialSurface = { ...surfaceWithGap(), center: [0.01, -0.02, 0.03] };
    const cases: Array<[HairCollider, V3, number]> = [
      [{ kind: 'sphere', id: 'sphere', center: [0.1, 0.2, 0.3], radius: 0.05 }, [0.1, 0.2, 0.3], 0.05],
      [{ kind: 'capsule', id: 'capsule', a: [0, 0, 0], b: [0.2, 0, 0], radius: 0.03 }, [0.1, 0, 0], 0.03],
      [{ kind: 'ellipsoid', id: 'ellipsoid', center: [0, 0, 0], radii: [0.08, 0.1, 0.12] }, [0, 0, 0], 0.12],
      [s, s.center, radialRadius(s, [0, 0, 1])],
    ];
    expect(cases[3][2]).toBeCloseTo(0.1, 12);
    for (const [c, centre, up] of cases) {
      const P = Float64Array.from(centre);
      expect(projectInPlace(P, 0, c, margin)).toBe(true);
      expect(Array.from(P)).toEqual([centre[0], centre[1], centre[2] + up + margin]);
      expect(penetration(c, P)).toBeCloseTo(-margin, 12);
      expect(penetration(c, centre)).toBeGreaterThan(0);
      expect(touches(c, centre, 0)).toBe(true);
    }
    // the radial solid's depth at its centre is its radius straight up, where projectInPlace sends the point
    expect(penetration(s, s.center)).toBe(cases[3][2]);
    // a radial solid without surface straight up constrains a point at its centre no more than one in any other
    // direction without surface: it stays where it is
    const open: RadialSurface = { ...s, radius: s.radius.map((r, k) => (k >= (s.elevations - 1) * s.azimuths ? 0 : r)) };
    expect(radialRadius(open, [0, 0, 1])).toBe(0);
    const Q = Float64Array.from(open.center);
    expect(projectInPlace(Q, 0, open, margin)).toBe(false);
    expect(Array.from(Q)).toEqual(open.center);
    expect(penetration(open, open.center)).toBe(0);
    expect(touches(open, open.center, 0)).toBe(false);
  });
});

describe('radialRadius at the edge of the data (collision 1.5.1)', () => {
  it('is continuous across the edge of a solid: the radius fades to 0 instead of jumping', () => {
    expect(COLLISION_VERSION).toBe('1.5.1');
    const s = surfaceWithGap();
    // sweep the azimuth across the gap's edge at −40° elevation (rows with and without data meet at az 0°)
    let prev = radialRadius(s, dirAt(-30 * deg, -40 * deg));
    let largestStep = 0,
      sawZero = false,
      sawFull = false;
    for (let a = -30; a <= 30; a += 0.01) {
      const R = radialRadius(s, dirAt(a * deg, -40 * deg));
      largestStep = Math.max(largestStep, Math.abs(R - prev));
      if (R === 0) sawZero = true;
      if (Math.abs(R - 0.1) < 1e-12) sawFull = true;
      prev = R;
    }
    expect(sawZero && sawFull).toBe(true);
    // 0.01° steps: the fade spans the last quarter of the 10° edge cell, at most 0.1 m / 250 steps = 0.4 mm a step;
    // 1.5.0 jumped 0.1 m at once
    expect(largestStep).toBeLessThan(0.0005);
    // and a point 20 mm inside the solid is pushed out by a depth that changes continuously (1.5.0: from 0 to 20 mm)
    const depth = (a: number): number =>
      Math.max(
        0,
        penetration(
          s,
          dirAt(a * deg, -40 * deg).map((v) => v * 0.08),
        ),
      );
    let prevDepth = depth(-30);
    let largestDepthStep = 0;
    for (let a = -30; a <= 30; a += 0.01) {
      largestDepthStep = Math.max(largestDepthStep, Math.abs(depth(a) - prevDepth));
      prevDepth = depth(a);
    }
    expect(depth(-30)).toBeCloseTo(0.02, 12);
    expect(largestDepthStep).toBeLessThan(0.0005);
  });

  it('is 1.5.0’s wherever 1.5.0 had a surface (more than a quarter of the weight on grid points with data)', () => {
    const s = surfaceWithGap();
    // fully inside the data, and in the edge cell (azimuth columns −10° with data and 0° without) where 30 % of the
    // weight has data
    expect(radialRadius(s, dirAt(-100 * deg, 20 * deg))).toBeCloseTo(0.1, 15);
    expect(radialRadius(s, dirAt(-3 * deg, -40 * deg))).toBeCloseTo(0.1, 15);
    // inside the gap: no surface
    expect(radialRadius(s, dirAt(60 * deg, -40 * deg))).toBe(0);
  });

  it('a container keeps the edge: its wall does not fade towards its centre', () => {
    const s = surfaceWithGap();
    const c: EquipmentContainer = {
      kind: 'container',
      id: 'c',
      item: 'hood',
      center: [0, 0, 0],
      radii: [0.1, 0.1, 0.1],
      openBelowZ: -1,
      surface: s,
      source: 'test',
    } as EquipmentContainer;
    const seen = new Set<number>();
    for (let a = -30; a <= 30; a += 0.01) seen.add(Math.round(containerRadius(c, dirAt(a * deg, -40 * deg)) * 1e9) / 1e9);
    expect([...seen].sort()).toEqual([0, 0.1]);
    // az −1°: 10 % of the weight has data; the solid fades (to 0.4 of the radius), the container has no wall there
    expect(radialRadius(s, dirAt(-1 * deg, -40 * deg), 'cut')).toBe(0);
    expect(radialRadius(s, dirAt(-1 * deg, -40 * deg))).toBeCloseTo(0.04, 9);
    // every container path reads the 1.5.0 edge: a point 50 mm out in that direction is outside the solid's faded
    // radius (40 mm) but in a direction where the container has no wall, so nothing holds, pushes or orients it
    const p = dirAt(-1 * deg, -40 * deg).map((v) => v * 0.05) as V3;
    expect(containerHolds(c, p)).toBe(true);
    expect(penetration(c, p)).toBe(0);
    const P = Float64Array.from(p);
    expect(projectInPlace(P, 0, c)).toBe(false);
    expect(Array.from(P)).toEqual(p);
    expect(surfaceNormal(c, p)).toBeNull();
    // the solid itself does read the fade there: the same point is 10 mm outside it, a point 30 mm out is 10 mm inside
    expect(penetration(s, p)).toBeCloseTo(-0.01, 9);
    expect(
      penetration(
        s,
        dirAt(-1 * deg, -40 * deg).map((v) => v * 0.03),
      ),
    ).toBeCloseTo(0.01, 9);
    expect(surfaceNormal(s, p)).not.toBeNull();
  });
});

/** Möller–Trumbore from o along unit d (both faces): distance or −1 */
function hit(o: V3, d: V3, a: V3, b: V3, c: V3): number {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
  const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
  if (Math.abs(det) < 1e-18) return -1;
  const sv = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const u = (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]) / det;
  if (u < 0 || u > 1) return -1;
  const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]];
  const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
  return t > 0 ? t : -1;
}

describe('radialSurfaceFromMesh culling (collision 1.5.1)', () => {
  it('a large triangle the ray hits is not culled by its centroid direction (review example)', () => {
    // centroid (1, 0, −3.33): 73° off +x, where the ray meets the triangle at distance 1
    const P = [1, -10, -10, 1, 10, -10, 1, 0, 10];
    const s = radialSurfaceFromMesh(P, [0, 1, 2], [0, 0, 0]);
    expect(radialRadius(s, [1, 0, 0])).toBeCloseTo(1, 9);
  });

  it('equals the farthest hit over every triangle (no culling) at every grid direction of a coarse closed mesh', () => {
    // an octahedron with unequal arms: a ray meets its face up to 54.7° from the face's centroid
    const V: V3[] = [
      [0.11, 0, 0],
      [-0.09, 0, 0],
      [0, 0.1, 0],
      [0, -0.12, 0],
      [0, 0, 0.13],
      [0, 0, -0.08],
    ];
    const F = [
      [0, 2, 4],
      [2, 1, 4],
      [1, 3, 4],
      [3, 0, 4],
      [2, 0, 5],
      [1, 2, 5],
      [3, 1, 5],
      [0, 3, 5],
    ];
    // the centre off the axes, so that no grid ray runs exactly through a corner or along an edge
    const o: V3 = [0.0031, -0.0017, 0.0023];
    const s = radialSurfaceFromMesh(V.flat(), F.flat(), o);
    let checked = 0;
    for (let iv = 0; iv < s.elevations; iv++) {
      const el = s.elMin + (iv / (s.elevations - 1)) * (s.elMax - s.elMin);
      for (let iu = 0; iu < s.azimuths; iu++) {
        const d = dirAt(-Math.PI + (iu / s.azimuths) * 2 * Math.PI, el);
        const best = Math.max(0, ...F.map(([a, b, c]) => hit(o, d, V[a], V[b], V[c])));
        expect(best).toBeGreaterThan(0);
        expect(s.radius[iv * s.azimuths + iu]).toBeCloseTo(best, 12);
        checked++;
      }
    }
    expect(checked).toBe(s.azimuths * s.elevations);
  });
});
