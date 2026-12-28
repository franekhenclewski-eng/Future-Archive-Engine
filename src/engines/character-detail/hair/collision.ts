/**
 * Hair colliders of the character detail engine (Stage III Part V, §8; global stage 4): solids the strands stay out of
 * (head ellipsoid, neck capsule, shoulder capsules) and equipment containers the strands stay inside (helmet, hood).
 *
 * Frames. Head-frame shapes use the hair head frame of hair/scalp.ts (origin at the head joint, x = the character's
 * left, y = backwards, z = up: the world axes at rest, carried by the head bone). Body shapes (neck, shoulders) are
 * given in the frame the caller states (world in the dynamics, head frame at rest for grooming).
 *
 * What is measured and what is estimated:
 * - head ellipsoid: least-squares axis-aligned ellipsoid through the cranium vertices of an exported skin
 *   (headColliderFromSkin);
 * - neck capsule: along the neck bones through the middle of the neck skin at the base, radius = half its front-to-back
 *   depth there (neckCapsule);
 * - shoulder capsules: clavicle head → shoulder01 head → upperarm01 head of the rig fixture (rest pose, relative to the
 *   head); the radius is an estimate (SHOULDER_RADIUS), the head export has no shoulder skin;
 * - helmet container: ellipsoid through the inner surface of the exported Eq_helmet_shell (vertices whose normal
 *   points towards the head), open below the shell's lowest point (helmetContainerFromShell);
 * - hood container (hoodContainerFromSurface, 1.1.0): the radial head surface grown by HOOD_CLEARANCE (estimate) and
 *   closed over its hollows, continued straight down below the head to the collar (1.5.0: from one drape row for every
 *   azimuth, so the wall below the head has no steps; 1.2.0: and over the torso it is given, the clearance outside it),
 *   open at the face and below the collar: never tighter than the head. hoodContainer (1.0.0, the analytic fallback) is the head ellipsoid grown by the
 *   clearance; it is tighter than the head where the skin stands out of the ellipsoid and closes under the chin, so
 *   it pulled hanging hair up into a bob. Measured on e2e-01 (head skin points against the container): ellipsoid hood
 *   min clearance −30.7 mm, 162 of 2028 points outside (e2e-02 −38.5 mm); surface hood +28.8 mm, none of 2014 outside.
 *   No command builds the ellipsoid hood any more; tests use it as a hood that presses into the head;
 * - the hem of a hood (EquipmentContainer.hem, 1.6.0) and the torso the hair and the hood lie on (torso.ts).
 *
 * Projection is radial for ellipsoids and radial containers (along the ray from the centre: not the closest surface
 * point, but continuous and deterministic) and to the closest point for spheres and capsules.
 */
import type { Collider, RigidFrame, V3 } from '../contracts.js';

/**
 * 1.1.0: radial containers (EquipmentContainer.surface), hoodContainerFromSurface, containerMesh, containerClearance,
 * touches. 1.2.0: surfaceNormal of a radial container is its surface's normal (1.1.0: the inscribed sphere's, about 31°
 * off on a sloped test surface); colliderKey; hoodContainerFromSurface honours the clearance at given skin and root
 * points (`points`), rests its collar on a given body (`body`), lies over the solids it is given (`over`: the neck and
 * the torso) instead of cutting into them, and has one radius at the pole; rayExit; EquipmentContainer.openExits.
 * 1.3.0: two different implementations were both called 1.2.0 on the round G branches (one with `over`, one with
 * colliderKey, `points`, `body` and openExits); their merge is 1.3.0. The open exits are continuous at the collar and at the
 * brim of the face opening (OPEN_CORNER, openCornerExit: 1.2.0 took the nearest of the wall, the collar and the face
 * opening, and children flipped between them). HOOD_CLEARANCE is a radial clearance (along the ray from the centre, not the nearest distance to the wall:
 * on e2e-01 the nearest wall point of a constrained skin or root point is 21.5 mm away where the radial clearance is
 * 30 mm, round G verifier).
 * 1.4.0: the collar path of openCornerExit stays inside the container. 1.3.0 went from K straight down to the collar
 * plane, and where the hood narrows towards the collar that segment ran outside the wall: on the e2e-01 fixture hood
 * 117 of a 40 000-point sample (seeded, round O verifier) ended outside it, up to 24.2 mm. Now each place of that
 * segment outside the wall is moved level onto it (levelWallPoint); results elsewhere on the path are those of 1.3.0.
 * The face opening's fallback (the walk along the wall not reaching the opening's plane) is continuous as well (1.3.0
 * returned C or the wall, a jump between them).
 * 1.4.1: two corrections to 1.4.0. (1) The collar path gives the way down the wall (K → K0w, by its chord) and the
 * way out along the collar plane (K0w → K0 → C) each its own share by length; 1.4.0 packed both into the share of the
 * straight segment K → K0, so on a widened wall (the eased child wall of e2e-01, up to 47 mm wider) the result moved up
 * to 3.7× faster than 1.3.0 at the same point (a 0.05 mm step: 1.750 mm against 0.474; 1.4.1 0.876, the rest is the
 * length of a way inside the wall). Where K0 is inside the wall the results are 1.4.0's bit for bit; where it is
 * outside they move along the path (up to 7.2 mm on the e2e-01 hood). (2) The face opening's fallback keeps every
 * result inside the container again and jumps once, across the gap between the wall and the opening's plane; 1.4.0's
 * straight way through that gap left results outside (a test sphere that does not reach its opening: 5 855 of 200 000
 * seeded points, up to 30.7 mm). Where a container does not reach its opening no result can be both continuous and
 * inside it. The fallback is not reached on the e2e-01 hoods (round Q2 samples).
 * 1.5.0: the wall of hoodContainerFromSurface below the head is continuous. 1.1.0–1.4.1 dropped each azimuth column
 * straight down from its own lowest head row; on e2e-01 that row is −45° at the back and −60° at the sides, so the
 * wall stepped up to 7.5 mm between columns 5° apart and its normal turned up to 71.5° inside one grid cell. Now every
 * column falls from one drape row (the lowest row the head reaches at every azimuth, −45° on the e2e heads) and keeps
 * the largest horizontal distance of the head rows above it and below it, so the wall is never inside 1.4.1's and
 * never below the head plus the clearance (e2e-01: the sides 20–22 mm wider 60–100 mm below the head joint; per 1° of
 * azimuth at most 0.75 mm against 2.63, largest turn inside a cell below −40° 16.7° against 71.5°). The raises for
 * `over` and `points` taper over the grid points around them (raiseSmoothly: the need spread by a 3 × 3 maximum, then
 * a 3 × 3 mean, never less than a point's own need) instead of lifting single grid points. Every other container (the ellipsoid
 * hoodContainer, the helmet, the head surface, the solids) and every projection onto a given container are
 * bit-identical to 1.4.1.
 * 1.5.1 (review of PR #1): (1) radialRadius is continuous at the edge of a radial solid's data inside the grid: where
 * 1.5.0 had a surface its radius is unchanged, and beyond it, where 1.5.0 jumped to 0 (no surface), it fades to 0 over
 * the rest of the edge cell (the lower grid edge, elevation < elMin, is unchanged). A container's own wall keeps the
 * 1.5.0 edge ('cut'); a hood built `over` or on radial body solids reads those solids with the fade (bit-identical on the
 * e2e-01 torso). (2) radialSurfaceFromMesh culls a triangle only where the ray cannot hit it (1.5.0 skipped hit
 * triangles whose centroid was more than 36.9° off the ray); the e2e head surfaces are bit-identical.
 * 1.6.0: radialRadius of a solid is continuous across the grid's lowest row (elMin) as well: below it the row's radius
 * fades to 0 straight down (1.5.1: a jump to 0). At and above elMin, and for every 'cut' reading, bit-identical. Two
 * additions for the torso in the dynamics: a radial surface can stand in a frame of its own (RadialSurface.axes; without
 * it the results are bit-identical), so colliderToWorld and colliderToLocal carry the torso with the chest; and a hood
 * built on a radial body knows it (EquipmentContainer.hem): when the head turns, the hem stays on the body, raised to the
 * highest place where the turned wall meets it (hemHeight, hemOn). Before, the open bottom turned with the head: with a
 * head pitched back 40° it swept through the back and pulled the hair along, up to 391 mm in a frame (e2e-02).
 */
export const COLLISION_VERSION = '1.6.0';

// ---------------------------------------------------------------------------------------------------------------
// Small vector helpers (local, so the module has no renderer or engine dependency)

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: ArrayLike<number>, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);

/** A point in a frame's local coordinates. */
export const frameToLocal = (f: RigidFrame, p: ArrayLike<number>): V3 => {
  const v = sub(p, f.origin);
  return [dot(v, f.x), dot(v, f.y), dot(v, f.z)];
};
/** A local point of a frame in the world. */
export const frameToWorld = (f: RigidFrame, p: ArrayLike<number>): V3 => [
  f.origin[0] + f.x[0] * p[0] + f.y[0] * p[1] + f.z[0] * p[2],
  f.origin[1] + f.x[1] * p[0] + f.y[1] * p[1] + f.z[1] * p[2],
  f.origin[2] + f.x[2] * p[0] + f.y[2] * p[1] + f.z[2] * p[2],
];

// ---------------------------------------------------------------------------------------------------------------
// Ellipsoid fit

export interface Ellipsoid {
  center: V3;
  radii: V3;
}

export interface EllipsoidFit extends Ellipsoid {
  /** radial residual (distance along the ray from the centre between point and surface): RMS and largest, m */
  rms: number;
  maxResidual: number;
  /** points fitted */
  points: number;
  /** share of the points inside the fitted surface */
  insideFraction: number;
}

/** Normalised radius of a point in an ellipsoid: 1 on the surface, < 1 inside. */
export function ellipsoidRho(e: Ellipsoid, p: ArrayLike<number>): number {
  return Math.hypot((p[0] - e.center[0]) / e.radii[0], (p[1] - e.center[1]) / e.radii[1], (p[2] - e.center[2]) / e.radii[2]);
}

/** Solve a small dense linear system (Gaussian elimination with partial pivoting). Throws when singular. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) throw new Error('collision: singular system (points do not span an ellipsoid)');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * Axis-aligned ellipsoid through points (least squares of A x² + B y² + C z² + D x + E y + F z = 1, points taken
 * relative to their mean for conditioning). `idx` selects vertices of a flat xyz array (all when omitted).
 */
export function fitEllipsoid(P: ArrayLike<number>, idx?: ArrayLike<number>): EllipsoidFit {
  const n = idx ? idx.length : P.length / 3;
  if (n < 9) throw new Error(`collision: an ellipsoid fit needs at least 9 points (got ${n})`);
  const at = (k: number): number => (idx ? idx[k] : k);
  const m: V3 = [0, 0, 0];
  for (let k = 0; k < n; k++) for (let a = 0; a < 3; a++) m[a] += P[3 * at(k) + a] / n;
  const AtA = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  const Atb = new Array<number>(6).fill(0);
  for (let k = 0; k < n; k++) {
    const i = at(k);
    const x = P[3 * i] - m[0],
      y = P[3 * i + 1] - m[1],
      z = P[3 * i + 2] - m[2];
    const row = [x * x, y * y, z * z, x, y, z];
    for (let r = 0; r < 6; r++) {
      Atb[r] += row[r];
      for (let c = 0; c < 6; c++) AtA[r][c] += row[r] * row[c];
    }
  }
  const [A, B, C, D, E, F] = solveLinear(AtA, Atb);
  if (!(A > 0 && B > 0 && C > 0)) throw new Error('collision: the points do not describe an ellipsoid (a quadratic coefficient is not positive)');
  const cx = -D / (2 * A),
    cy = -E / (2 * B),
    cz = -F / (2 * C);
  const g = 1 + A * cx * cx + B * cy * cy + C * cz * cz;
  if (!(g > 0)) throw new Error('collision: degenerate ellipsoid fit');
  const e: Ellipsoid = { center: [cx + m[0], cy + m[1], cz + m[2]], radii: [Math.sqrt(g / A), Math.sqrt(g / B), Math.sqrt(g / C)] };
  let ss = 0,
    mx = 0,
    inside = 0;
  for (let k = 0; k < n; k++) {
    const i = at(k);
    const p = [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    const rho = ellipsoidRho(e, p);
    const r = len(sub(p, e.center));
    const res = rho > 0 ? r * (1 - 1 / rho) : 0;
    ss += res * res;
    mx = Math.max(mx, Math.abs(res));
    if (rho < 1) inside++;
  }
  return { ...e, rms: Math.sqrt(ss / n), maxResidual: mx, points: n, insideFraction: inside / n };
}

// ---------------------------------------------------------------------------------------------------------------
// Containers (equipment)

export type ContainerCollider = Extract<Collider, { kind: 'container' }>;

/**
 * An equipment container: the contract's container (ellipsoid shell open below `openBelowZ`) plus, for a hood, an
 * opening at the face: points with dot(normal, p) > offset are in the opening and not constrained.
 */
export interface EquipmentContainer extends ContainerCollider {
  item: 'helmet' | 'hood';
  opening?: { normal: V3; offset: number };
  /**
   * A radial container (1.1.0): its surface is this radial surface around `center` instead of the ellipsoid of `radii`;
   * `radii` is then the inscribed sphere [r, r, r] (every point nearer `center` than r is inside, whatever its
   * direction), which is all a caller that only knows ellipsoids may use it for. Directions where the surface has no
   * radius constrain nothing.
   */
  surface?: RadialSurface;
  /**
   * projectInPlace puts a point outside the wall at the nearest place it may be (1.2.0): on the wall, or just past the
   * open bottom (below openBelowZ) or the face opening where that is nearer. For points that no strand holds (the
   * children of a representation): the radial projection alone took a point just above the collar 20–30 mm up the wall
   * and one just below it nowhere, so children at the collar of the e2e-01 hood flipped between the two while their
   * guides moved less than a millimetre. The hair dynamics does this per strand itself (rimExit, `collarExit`).
   */
  openExits?: boolean;
  /**
   * What the open bottom of a hood rests on (1.6.0): the body collider `on` (a radial surface, the trunk), and how far
   * above its centre along its own up axis the hem lies. The wall turns with the head, the hem stays on the body: hemOn
   * gives the container with the hem where that body is. Without it the open bottom is openBelowZ and turns with the head
   */
  hem?: { on: string; height: number };
  /** the open bottom as a plane, where it is not level in the head frame (hemOn): dot(normal, p) > offset is open, the
   * normal a unit vector; openBelowZ is not read then */
  collar?: { normal: V3; offset: number };
  /** where the numbers come from */
  source: string;
}

/**
 * A star-shaped surface around a centre: its radius per direction on an azimuth × elevation grid (head frame;
 * azimuth 0 = front (−y), +90° = the character's left (+x); elevation from −90° to +90°), bilinear between grid
 * points. Built by casting rays from the centre at a mesh (radialSurfaceFromMesh): unlike an ellipsoid it follows the
 * real skin (flat occiput, forehead, cheeks). Directions with no surface (radius 0, e.g. below the jaw line) constrain
 * nothing. Solid: points nearer the centre than the surface are pushed out along the ray.
 */
export interface RadialSurface {
  kind: 'radial';
  id: string;
  center: V3;
  azimuths: number;
  elevations: number;
  /** elevation of the first and last grid row (radians) */
  elMin: number;
  elMax: number;
  /** radius per grid point (m), azimuth fastest; 0 = no surface */
  radius: Float64Array;
  /** the directions of the grid's x, y and z (orthonormal, 1.6.0): a surface carried by a frame (colliderToWorld), the
   * torso under a head that turns. Absent: the axes of the frame its centre is given in */
  axes?: { x: V3; y: V3; z: V3 };
  source: string;
}

/** Every shape a strand point is tested against. */
export type HairCollider = Collider | EquipmentContainer | RadialSurface;

/** Inside a container (or in its open part, which constrains nothing), with a tolerance (m). */
export function containerHolds(c: ContainerCollider | EquipmentContainer, p: ArrayLike<number>, tolerance = 0): boolean {
  if (!constrainedByContainer(c, p)) return true;
  const surface = (c as EquipmentContainer).surface;
  if (surface) {
    const d = sub(p, c.center);
    const R = radialRadius(surface, d, 'cut');
    return !(R > 0) || len(d) - R <= tolerance;
  }
  const rho = ellipsoidRho(c, p);
  if (rho <= 1) return true;
  return len(sub(p, c.center)) * (1 - 1 / rho) <= tolerance;
}

/** The open bottom of a container as a plane: everything with dot(normal, p) > offset is open. Null where it has none. */
export function openBottom(c: ContainerCollider | EquipmentContainer): { normal: V3; offset: number } | null {
  return (c as EquipmentContainer).collar ?? (Number.isFinite(c.openBelowZ) ? { normal: [0, 0, -1], offset: -c.openBelowZ } : null);
}

/** A point the container constrains: above the open bottom and not in the opening. */
export function constrainedByContainer(c: ContainerCollider | EquipmentContainer, p: ArrayLike<number>): boolean {
  const collar = (c as EquipmentContainer).collar;
  if (collar ? dot(collar.normal, p) > collar.offset : p[2] < c.openBelowZ) return false;
  const o = (c as EquipmentContainer).opening;
  if (o && dot(o.normal, p) > o.offset) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Inside tests and projection

/** Depth of a point inside a solid collider (m, > 0 inside), or for a container how far outside it is (constrained part only). */
export function penetration(c: HairCollider, p: ArrayLike<number>): number {
  switch (c.kind) {
    case 'radial': {
      const d = sub(p, c.center);
      const r = len(d);
      // at the centre the ray has no direction: up, where projectInPlace sends the point
      const R = radialRadius(c, r < 1e-12 ? [0, 0, 1] : d);
      return R > 0 ? R - r : 0;
    }
    case 'sphere':
      return c.radius - len(sub(p, c.center));
    case 'capsule':
      return c.radius - len(sub(p, closestOnSegment(c.a, c.b, p)));
    case 'ellipsoid': {
      const rho = ellipsoidRho(c, p);
      return rho > 0 ? len(sub(p, c.center)) * (1 / rho - 1) : Math.min(...c.radii);
    }
    case 'container': {
      if (!constrainedByContainer(c, p)) return 0;
      const surface = (c as EquipmentContainer).surface;
      if (surface) {
        const d = sub(p, c.center);
        const R = radialRadius(surface, d, 'cut');
        return R > 0 ? Math.max(0, len(d) - R) : 0;
      }
      const rho = ellipsoidRho(c, p);
      return rho > 1 ? len(sub(p, c.center)) * (1 - 1 / rho) : 0;
    }
  }
}

/**
 * A point inside a solid collider or within `within` of its surface. False where a radial surface has no data (its
 * penetration is 0 there, which a test `penetration > −within` read as touching: every point above a torso surface's
 * band counted as resting on the body).
 */
export function touches(c: HairCollider, p: ArrayLike<number>, within: number): boolean {
  if (c.kind === 'radial') {
    const d = sub(p, c.center);
    if (!(radialRadius(c, len(d) < 1e-12 ? [0, 0, 1] : d) > 0)) return false;
  }
  return penetration(c, p) > -within;
}

/** Inside a solid collider by more than `tolerance` (containers: outside their constrained part by more than it). */
export function violates(c: HairCollider, p: ArrayLike<number>, tolerance = 0): boolean {
  return penetration(c, p) > tolerance;
}

export function closestOnSegment(a: ArrayLike<number>, b: ArrayLike<number>, p: ArrayLike<number>): V3 {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
  return add(a, mul(ab, t));
}

/**
 * The point moved to satisfy the collider with a margin (m): pushed out of a solid to its surface + margin, pulled
 * into a container to its surface − margin. Points already satisfying it are returned unchanged.
 */
export function projectOut(p: ArrayLike<number>, c: HairCollider, margin = 0): V3 {
  const out: V3 = [p[0], p[1], p[2]];
  projectInPlace(out, 0, c, margin);
  return out;
}

/** projectOut on point i of a flat xyz array, in place. Returns true when the point moved. */
export function projectInPlace(P: { [k: number]: number; length: number }, i: number, c: HairCollider, margin = 0): boolean {
  const o = 3 * i;
  const x = P[o],
    y = P[o + 1],
    z = P[o + 2];
  switch (c.kind) {
    case 'radial': {
      const dx = x - c.center[0],
        dy = y - c.center[1],
        dz = z - c.center[2];
      const r = Math.hypot(dx, dy, dz);
      if (r < 1e-12) {
        // at the centre the ray has no direction: straight up, as for a sphere, capsule or ellipsoid
        const R = radialRadius(c, [0, 0, 1]);
        if (!(R > 0)) return false;
        P[o + 2] = c.center[2] + R + margin;
        return true;
      }
      const R = radialRadius(c, [dx, dy, dz]);
      if (!(R > 0) || r >= R + margin) return false;
      const k = (R + margin) / r;
      P[o] = c.center[0] + dx * k;
      P[o + 1] = c.center[1] + dy * k;
      P[o + 2] = c.center[2] + dz * k;
      return true;
    }
    case 'sphere':
    case 'capsule': {
      const q = c.kind === 'sphere' ? c.center : closestOnSegment(c.a, c.b, [x, y, z]);
      const dx = x - q[0],
        dy = y - q[1],
        dz = z - q[2];
      const d = Math.hypot(dx, dy, dz);
      const r = c.radius + margin;
      if (d >= r) return false;
      if (d < 1e-12) {
        P[o + 2] = q[2] + r;
        return true;
      }
      const k = r / d;
      P[o] = q[0] + dx * k;
      P[o + 1] = q[1] + dy * k;
      P[o + 2] = q[2] + dz * k;
      return true;
    }
    case 'ellipsoid': {
      const dx = x - c.center[0],
        dy = y - c.center[1],
        dz = z - c.center[2];
      const rho = Math.hypot(dx / (c.radii[0] + margin), dy / (c.radii[1] + margin), dz / (c.radii[2] + margin));
      if (rho >= 1) return false;
      if (rho < 1e-12) {
        P[o + 2] = c.center[2] + c.radii[2] + margin;
        return true;
      }
      P[o] = c.center[0] + dx / rho;
      P[o + 1] = c.center[1] + dy / rho;
      P[o + 2] = c.center[2] + dz / rho;
      return true;
    }
    case 'container': {
      if (!constrainedByContainer(c, [x, y, z])) return false;
      const dx = x - c.center[0],
        dy = y - c.center[1],
        dz = z - c.center[2];
      const e = c as EquipmentContainer;
      if (e.surface) {
        const r = Math.hypot(dx, dy, dz);
        const R = radialRadius(e.surface, [dx, dy, dz], 'cut');
        if (!(R > 0) || r <= R - margin) return false;
        const k = Math.max(0, R - margin) / r;
        P[o] = c.center[0] + dx * k;
        P[o + 1] = c.center[1] + dy * k;
        P[o + 2] = c.center[2] + dz * k;
      } else {
        const rho = Math.hypot(dx / (c.radii[0] - margin), dy / (c.radii[1] - margin), dz / (c.radii[2] - margin));
        if (rho <= 1) return false;
        P[o] = c.center[0] + dx / rho;
        P[o + 1] = c.center[1] + dy / rho;
        P[o + 2] = c.center[2] + dz / rho;
      }
      if (e.openExits) {
        // the wall, or out through the nearer open side (just below the collar, just in front of the face opening),
        // continuous where the two are about as near (openCornerExit)
        const a = Math.hypot(P[o] - x, P[o + 1] - y, P[o + 2] - z);
        let b = Infinity;
        const bottom = openBottom(c);
        const down: V3 = bottom?.normal ?? [0, 0, -1];
        let ex = down;
        // just past an open side: OPEN_CORNER.past, not the margin (open space needs no clearance, and with the margin
        // a point on the collar plane jumped 1 mm between left alone just below it and put 1 mm below it just above)
        const m0 = OPEN_CORNER.past;
        if (bottom) b = bottom.offset - dot(down, [x, y, z]) + m0;
        if (e.opening) {
          const nl = len(e.opening.normal);
          const t = (e.opening.offset - dot(e.opening.normal, [x, y, z])) / nl + m0;
          if (t < b) {
            b = t;
            ex = mul(e.opening.normal, 1 / nl);
          }
        }
        if (Number.isFinite(b) && b < a * (1 + OPEN_CORNER.ratio)) {
          const q: V3 =
            ex !== down
              ? b <= a
                ? [x + ex[0] * b, y + ex[1] * b, z + ex[2] * b]
                : openCornerExit(e, [x, y, z], [P[o], P[o + 1], P[o + 2]], a, ex, b, margin)
              : b > a
                ? openCornerExit(e, [x, y, z], [P[o], P[o + 1], P[o + 2]], a, ex, b, margin)
                : e.collar
                  ? [x + down[0] * b, y + down[1] * b, z + down[2] * b]
                  : [x, y, c.openBelowZ - m0];
          P[o] = q[0];
          P[o + 1] = q[1];
          P[o + 2] = q[2];
        }
      }
      return true;
    }
  }
}

/**
 * The open corners of a container with open exits (1.3.0). A point outside the wall has two ways out: to the wall
 * (radial projection W, distance `a`) or straight through the nearer open side, just below the collar or just in front
 * of the face opening (C, distance `b`). 1.2.0 took the nearer one, so where a ≈ b the result jumped between two places
 * up to 31 mm apart (the radial projection of a point just above the collar goes up the wall towards the centre): on
 * the e2e-01 hood, L0 children flipped 7–27 mm a frame at the collar (long) and at the brim of the face opening (afro)
 * while their raw positions moved 0.00–2.5 mm. Now, for a < b < a × (1 + ratio), the result slides along a path of
 * places that satisfy the container, from C (b = a) to W (b = a × (1 + ratio)), by a smoothstep of (b / a − 1) / ratio.
 * The path: up the wall from W to K, the wall point of the point's foot just inside the open side (radial projections
 * of the segment from the point to its foot); at the collar down from K through it and along it to C (1.4.0: each place
 * of the way down that is outside the wall moved level onto it, then out along the collar plane; 1.3.0 went straight
 * down, outside the wall where the hood narrows towards the collar; 1.4.1: each part's share of the band is its length);
 * at the face opening first along the wall forward to the opening's plane (going straight forward from K leaves the hood
 * above the forehead), then through it and along it to C. Every place on the path depends continuously on the point, so
 * the result does, except where the walk along the wall never reaches the opening's plane (the face fallback: one jump,
 * across the gap between the wall and the plane; see openCornerExit). Outside that band the result is the same as
 * 1.2.0. (A ray marched from the point to the first allowed place was
 * tried first: where the hood flares over the shoulders the ray passes the wall tangentially and the hit jumped 3 →
 * 14.5 mm.) The band scales with `a` (a point barely outside the wall is barely moved towards the opening). `past`: how
 * far past an open side a point is put (m; 1.2.0: the margin, 1 mm, so a point on the collar plane jumped 1 mm between
 * frames).
 */
export const OPEN_CORNER = { ratio: 3, past: 1e-6 } as const;

/** Radial projection of q onto a radial container's wall with the margin (q itself when inside). */
function wallPoint(c: EquipmentContainer, q: V3, margin: number): V3 {
  const d = sub(q, c.center);
  const r = len(d);
  const R = containerRadius(c, d);
  if (!(R > 0) || r <= R - margin || r < 1e-12) return q;
  return add(c.center, mul(d, Math.max(0, R - margin) / r));
}

/**
 * Where an open corner sends point p (container frame) of a container with open exits: `wall` is its radial projection
 * (with the margin), `a` = |wall − p|; `exit` the unit direction out through the open side and `b` the distance to just
 * past it (OPEN_CORNER.past), a < b < a × (1 + OPEN_CORNER.ratio). See OPEN_CORNER.
 */
export function openCornerExit(c: EquipmentContainer, p: V3, wall: V3, a: number, exit: V3, b: number, margin: number): V3 {
  const x = Math.min(1, Math.max(0, (b / a - 1) / OPEN_CORNER.ratio));
  const u = x * x * (3 - 2 * x);
  const past = OPEN_CORNER.past;
  const C = add(p, mul(exit, b));
  // the point's foot just inside the open side, its place on the wall (K), and K moved just past the open side
  const foot = add(p, mul(exit, Math.max(0, b - 2 * past)));
  const K = wallPoint(c, foot, margin);
  if (exit[2] > -1 + 1e-12) {
    // the face opening: from K along the wall forward to the opening's plane (R1, just behind it), through it (R0, just
    // past it) and along it to C; the straight way forward from K leaves the hood above the forehead
    const behind = (q: V3): number => dot(exit, sub(C, q)) - past;
    const along = (t: number): V3 => wallPoint(c, add(K, mul(exit, t)), margin);
    let lo = 0,
      hi = 0.002;
    while (behind(along(hi)) > 0 && hi < 0.4) {
      lo = hi;
      hi *= 2;
    }
    // The fallback: the walk along the wall has not reached the opening's plane by the last bracket (0.512 m forward of
    // K). The path then ends its walk at the last place (R1, on the wall) and goes on from R0, the place straight in
    // front of it just past the plane, along the plane to C; it skips the gap between them (R1 → R0, outside the wall
    // and behind the plane), so every result satisfies the container and the result jumps once, by the gap. Where the
    // container does not reach the opening at all its allowed places are two pieces (inside the wall, past the opening),
    // so no continuous result stays inside it: 1.3.0 returned C or the wall (contained, a jump between them, 53.5 mm on
    // a test sphere 30 mm short of the opening); 1.4.0 went straight through the gap (continuous, but 5 855 of 200 000
    // points on that sphere ended outside, up to 30.7 mm); 1.4.1 jumps across the gap only (31.3 mm there). The gap closes
    // where the walk reaches the plane at the bracket, so the result is continuous across that edge. Never reached on
    // the e2e-01 hoods (fixture, real, widened like the eased child wall; 0 of 2.8 million seeded points, round Q2).
    const fallback = behind(along(hi)) > 0;
    if (fallback) lo = hi;
    else
      for (let k = 0; k < 40; k++) {
        const m = (lo + hi) / 2;
        if (behind(along(m)) > 0) lo = m;
        else hi = m;
      }
    const R1 = along(lo);
    const R0 = add(R1, mul(exit, Math.max(0, behind(R1)) + past));
    const la = len(sub(K, wall)),
      lb = len(sub(R1, K)),
      lc = fallback ? 0 : len(sub(R0, R1)),
      ld = len(sub(C, R0));
    const all = la + lb + lc + ld;
    if (!(all > 0)) return wall;
    let r = (1 - u) * all;
    if (r <= la) return la > 0 ? wallPoint(c, add(p, mul(sub(foot, p), r / la)), margin) : K;
    r -= la;
    if (r <= lb) return lb > 0 ? along((lo * r) / lb) : R1;
    r -= lb;
    if (r <= lc) return lc > 0 ? add(R1, mul(sub(R0, R1), r / lc)) : R0;
    r -= lc;
    return ld > 0 ? add(R0, mul(sub(C, R0), Math.min(1, r / ld))) : C;
  }
  const K0 = add(K, mul(exit, Math.max(0, dot(sub(C, K), exit))));
  // Down from K, each place of the straight segment K → K0 that is outside the wall moved level onto it (levelWallPoint;
  // 1.3.0 went straight down, outside the wall where the hood narrows towards the collar), to K0's level place on the
  // wall (K0w; K0 itself where that is inside), then along the collar plane to C (1.4.0). K0w, K0 and C lie on one level
  // ray from the axis (the point's azimuth), so K0w → C is one segment through K0. 1.4.1: the shares of the path are the
  // lengths of its parts (l2 = |K0w − K|, l1 = |C − K0w|); 1.4.0 packed K0w → K0 into the share of the straight segment
  // (|K0 − K|), so where K0 is outside the wall the result moved up to 3.7× faster than 1.3.0 at the same point (the
  // eased child wall of e2e-01). Where K0 is inside the wall K0w is K0 and the result is 1.4.0's bit for bit, which there
  // is 1.3.0's unless a place of the segment was outside the wall.
  const K0w = K0[0] !== K[0] || K0[1] !== K[1] || K0[2] !== K[2] ? levelWallPoint(c, K0, margin) : K0;
  const l3 = len(sub(K, wall)),
    l2 = len(sub(K0w, K)),
    l1 = len(sub(C, K0w));
  const total = l1 + l2 + l3;
  if (!(total > 0)) return wall;
  let s = (1 - u) * total;
  if (s <= l3) return l3 > 0 ? wallPoint(c, add(p, mul(sub(foot, p), s / l3)), margin) : K;
  s -= l3;
  if (s <= l2) return l2 > 0 ? levelWallPoint(c, add(K, mul(sub(K0, K), s / l2)), margin) : K0w;
  s -= l2;
  return l1 > 0 ? add(K0w, mul(sub(C, K0w), Math.min(1, s / l1))) : C;
}

/**
 * Inside a container's wall with the margin (radially, as wallPoint), or in a direction without wall. For a radial
 * container this is the same arithmetic as the test by which projectInPlace leaves a point where it is.
 */
function insideWall(c: EquipmentContainer, q: V3, margin: number): boolean {
  const d = sub(q, c.center);
  const R = containerRadius(c, d);
  return !(R > 0) || len(d) <= R - margin;
}

/**
 * q moved level (horizontally, its height kept) towards the container's vertical axis through the centre until it is
 * inside the wall with the margin (1.4.0, openCornerExit at the collar); q itself when it already is. Bisection on the
 * level segment from the axis to q (48 halvings: within 4e-15 of its length), so the place depends continuously on q
 * wherever the level section of the container is star-shaped about the axis (a hood below the head falls straight
 * down). The place found satisfies insideWall, so projectInPlace leaves it where it is (radial containers). Where the
 * container has no inside point at that height the place is the axis point: no place at that height satisfies it.
 */
function levelWallPoint(c: EquipmentContainer, q: V3, margin: number): V3 {
  if (insideWall(c, q, margin)) return q;
  const ax = c.center[0],
    ay = c.center[1];
  const at = (t: number): V3 => [ax + (q[0] - ax) * t, ay + (q[1] - ay) * t, q[2]];
  let lo = 0,
    hi = 1;
  for (let k = 0; k < 48; k++) {
    const m = (lo + hi) / 2;
    if (insideWall(c, at(m), margin)) lo = m;
    else hi = m;
  }
  return at(lo);
}

/**
 * Outward unit normal of a collider's surface at a point on (or near) it: the direction away from the closest point for
 * spheres and capsules, the gradient of the implicit function for ellipsoids and containers (pointing out of the
 * ellipsoid, also for a container; a radial container takes the normal of its radial surface), and for a radial surface the cross product of two central differences of the
 * surface 1 mrad either side of the point's direction (the surface is bilinear on its grid). The projections are radial
 * for ellipsoids and radial surfaces, so this is not the direction projectInPlace moved the point. Null where it is not
 * defined (a point at the centre or on a capsule's axis, a radial direction without surface). `edge` is radialRadius's
 * (a radial container's surface is read with 'cut', as its projection reads it).
 */
export function surfaceNormal(c: HairCollider, p: ArrayLike<number>, edge: 'fade' | 'cut' = 'fade'): V3 | null {
  let v: V3;
  switch (c.kind) {
    case 'sphere':
      v = sub(p, c.center);
      break;
    case 'capsule':
      v = sub(p, closestOnSegment(c.a, c.b, p));
      break;
    case 'container':
      // a radial container (1.1.0): the normal of its surface; its radii are only the inscribed sphere, whose gradient is
      // the ray from the centre (off by up to tens of degrees where the hood's surface slopes)
      if ((c as EquipmentContainer).surface) return surfaceNormal((c as EquipmentContainer).surface!, p, 'cut');
      v = [(p[0] - c.center[0]) / c.radii[0] ** 2, (p[1] - c.center[1]) / c.radii[1] ** 2, (p[2] - c.center[2]) / c.radii[2] ** 2];
      break;
    case 'ellipsoid':
      v = [(p[0] - c.center[0]) / c.radii[0] ** 2, (p[1] - c.center[1]) / c.radii[1] ** 2, (p[2] - c.center[2]) / c.radii[2] ** 2];
      break;
    case 'radial': {
      const d = sub(p, c.center);
      const r = len(d);
      if (r < 1e-12) return null;
      const u = mul(d, 1 / r);
      const a: V3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const t1raw: V3 = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
      const t1 = mul(t1raw, 1 / len(t1raw));
      const t2: V3 = [u[1] * t1[2] - u[2] * t1[1], u[2] * t1[0] - u[0] * t1[2], u[0] * t1[1] - u[1] * t1[0]];
      const eps = 1e-3;
      // the surface point in direction u + k t (radialRadius takes any length)
      const at = (t: V3, k: number): V3 | null => {
        const dd = add(u, mul(t, k));
        const R = radialRadius(c, dd, edge);
        return R > 0 ? mul(dd, R / len(dd)) : null;
      };
      const a1 = at(t1, eps),
        b1 = at(t1, -eps),
        a2 = at(t2, eps),
        b2 = at(t2, -eps);
      if (!a1 || !b1 || !a2 || !b2) return null;
      const e1 = sub(a1, b1),
        e2 = sub(a2, b2);
      v = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      if (dot(v, u) < 0) v = mul(v, -1);
      break;
    }
  }
  const l = len(v);
  return l > 1e-12 ? mul(v, 1 / l) : null;
}

/** What a frame can carry: a sphere, a capsule, or a radial surface (the torso, 1.6.0). */
export type CarriedCollider = Extract<Collider, { kind: 'sphere' | 'capsule' }> | RadialSurface;

/** A collider carried by a frame (local → world). Ellipsoids and containers stay local: test points in the frame. */
export function colliderToWorld<C extends CarriedCollider>(c: C, f: RigidFrame): C {
  if (c.kind === 'capsule') return { ...c, a: frameToWorld(f, c.a), b: frameToWorld(f, c.b) };
  const center = frameToWorld(f, c.center);
  if (c.kind === 'sphere') return { ...c, center };
  const turn = (v: V3): V3 => sub(frameToWorld(f, v), f.origin);
  const { x, y, z } = radialAxes(c);
  return { ...c, center, axes: { x: turn(x), y: turn(y), z: turn(z) } };
}

/** The inverse of colliderToWorld: a collider in the world, in a frame's own coordinates. */
export function colliderToLocal<C extends CarriedCollider>(c: C, f: RigidFrame): C {
  if (c.kind === 'capsule') return { ...c, a: frameToLocal(f, c.a), b: frameToLocal(f, c.b) };
  const center = frameToLocal(f, c.center);
  if (c.kind === 'sphere') return { ...c, center };
  const turn = (v: V3): V3 => [dot(v, f.x), dot(v, f.y), dot(v, f.z)];
  const { x, y, z } = radialAxes(c);
  return { ...c, center, axes: { x: turn(x), y: turn(y), z: turn(z) } };
}

/** The axes of a radial surface's grid: the frame's own where the surface names none. */
export const radialAxes = (s: RadialSurface): { x: V3; y: V3; z: V3 } => s.axes ?? { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

// ---------------------------------------------------------------------------------------------------------------
// Radial surfaces

/** Every field of a radial surface that radialRadius reads, for content keys (id, centre, grid, elevation range, radii). */
export function radialSurfaceKey(s: RadialSurface): Record<string, unknown> {
  const key = { kind: 'radial', id: s.id, center: s.center, azimuths: s.azimuths, elevations: s.elevations, elMin: s.elMin, elMax: s.elMax, radius: s.radius };
  return s.axes ? { ...key, axes: s.axes } : key;
}

/**
 * Every field of a collider that projectInPlace, penetration and surfaceNormal read, for content keys. A container
 * includes its radial surface (1.2.0: the hair dynamics key of 1.3.0 listed a container's centre, radii, collar and
 * opening but not its surface, so two hoods that differ only in their surface shared a key and simulated differently).
 */
export function colliderKey(c: HairCollider): Record<string, unknown> {
  if (c.kind === 'radial') return radialSurfaceKey(c);
  if (c.kind === 'container') {
    const e = c as EquipmentContainer;
    return {
      kind: 'container',
      id: e.id,
      center: e.center,
      radii: e.radii,
      openBelowZ: e.openBelowZ,
      opening: e.opening ?? null,
      surface: e.surface ? radialSurfaceKey(e.surface) : null,
      openExits: e.openExits ?? false,
      ...(e.hem ? { hem: e.hem } : {}),
      ...(e.collar ? { collar: e.collar } : {}),
    };
  }
  return c as unknown as Record<string, unknown>;
}

/**
 * Radius of a radial surface in a direction (any length; 0 where the surface has no data). 1.5.1: continuous at the edge
 * of the data inside the grid. Where the grid points with data carry more than a quarter of the bilinear weight the
 * radius is 1.5.0's (their weighted mean); with less it fades linearly to 0 as that weight goes to 0 (the far side of the
 * edge cell). 1.5.0 returned 0 there, so the radius jumped from 0 to the full radius of the corners with data, and a
 * solid threw a point that crossed that line out along the ray at once (up to 102 mm across one cell at the lower edge of
 * the e2e head surface, dynamics.ts). 1.6.0: continuous below the grid's lowest row (elevation < elMin) too: the radius
 * of that row at the same azimuth fades linearly with the elevation to 0 straight down. Up to 1.5.1 it was 0 there, a
 * jump of up to 158 mm on the e2e-01 head (at −60°) and 225.5 mm on its torso (at −40°). The fade stays inside the body
 * (under the jaw is the neck, under the ribs the belly) and, on the e2e grids, ends within 1 mm of the height of the
 * lowest row's own points, where a wall going on straight down would hold hair off the chest. `edge: 'cut'` keeps the
 * 1.5.0 edge: a container's wall must not fade towards its centre (that would pull the hair in), so the containers use
 * it, and so do the callers that read the surface as a position on it (groom.ts).
 */
export function radialRadius(s: RadialSurface, dir: ArrayLike<number>, edge: 'fade' | 'cut' = 'fade'): number {
  const d = s.axes ? [dot(dir, s.axes.x), dot(dir, s.axes.y), dot(dir, s.axes.z)] : dir;
  const r = Math.hypot(d[0], d[1], d[2]);
  if (r < 1e-15) return 0;
  const el = Math.asin(Math.max(-1, Math.min(1, d[2] / r)));
  if (el < s.elMin && edge === 'cut') return 0;
  const below = el < s.elMin ? (el + Math.PI / 2) / (s.elMin + Math.PI / 2) : 1;
  const az = Math.atan2(d[0], -d[1]);
  const fu = ((az + Math.PI) / (2 * Math.PI)) * s.azimuths;
  const fv = Math.max(0, Math.min(s.elevations - 1, ((el - s.elMin) / (s.elMax - s.elMin)) * (s.elevations - 1)));
  const u0 = Math.floor(fu),
    v0 = Math.min(s.elevations - 2, Math.floor(fv));
  const tu = fu - u0,
    tv = fv - v0;
  let acc = 0,
    w = 0;
  // the four grid points around the direction, without a list of them (this is the innermost loop of the dynamics)
  for (let k = 0; k < 4; k++) {
    const du = k & 1,
      dv = k >> 1;
    const wt = (du ? tu : 1 - tu) * (dv ? tv : 1 - tv);
    const R = s.radius[(v0 + dv) * s.azimuths + ((u0 + du) % s.azimuths)];
    if (R > 0 && wt > 0) {
      acc += R * wt;
      w += wt;
    }
  }
  if (w > 0.25) return below === 1 ? acc / w : (acc / w) * below;
  return edge === 'cut' || !(w > 0) ? 0 : (acc / w) * (w / 0.25) * below;
}

/** Ray from o along unit d against triangle (a, b, c): distance, or −1 (Möller–Trumbore, both faces). */
function rayTriangle(o: V3, d: V3, P: ArrayLike<number>, a: number, b: number, c: number): number {
  const e1 = [P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]];
  const e2 = [P[3 * c] - P[3 * a], P[3 * c + 1] - P[3 * a + 1], P[3 * c + 2] - P[3 * a + 2]];
  const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
  const det = dot(e1, h);
  if (Math.abs(det) < 1e-18) return -1;
  const inv = 1 / det;
  const sv = [o[0] - P[3 * a], o[1] - P[3 * a + 1], o[2] - P[3 * a + 2]];
  const u = dot(sv, h) * inv;
  if (u < 0 || u > 1) return -1;
  const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]];
  const v = dot(d, q) * inv;
  if (v < 0 || u + v > 1) return -1;
  const t = dot(e2, q) * inv;
  return t > 0 ? t : -1;
}

/**
 * A radial surface from a triangle mesh (same frame as `center`): per grid direction the farthest hit of a ray from the
 * centre (the outer skin). Single missing grid points with hits on both sides in azimuth (eye openings of the body
 * mesh) are filled with their neighbours' mean; elsewhere misses stay 0 (no surface).
 */
export function radialSurfaceFromMesh(
  P: ArrayLike<number>,
  tris: ArrayLike<number>,
  center: V3,
  opts: { id?: string; azimuths?: number; elevations?: number; elMinDeg?: number; source?: string } = {},
): RadialSurface {
  const nu = opts.azimuths ?? 72,
    nv = opts.elevations ?? 31;
  const elMin = ((opts.elMinDeg ?? -60) * Math.PI) / 180,
    elMax = Math.PI / 2;
  const radius = new Float64Array(nu * nv);
  // culling (1.5.1: exact): a ray from the centre can hit a triangle only inside the narrowest cone round its centroid's
  // direction that holds its three corners' directions (a cone under 90° is convex, so it holds the whole triangle).
  // Triangles whose cone is 90° or wider, or that touch the centre, are never culled. 1.5.0 skipped every triangle whose
  // centroid was more than 36.9° (cos 0.8) off the ray, also large triangles the ray hits.
  const nt = tris.length / 3;
  const dirs: V3[] = [];
  const cone = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const c = [0, 1, 2].map((k) => [P[3 * tris[3 * t + k]], P[3 * tris[3 * t + k] + 1], P[3 * tris[3 * t + k] + 2]]);
    const m: V3 = [(c[0][0] + c[1][0] + c[2][0]) / 3 - center[0], (c[0][1] + c[1][1] + c[2][1]) / 3 - center[1], (c[0][2] + c[1][2] + c[2][2]) / 3 - center[2]];
    const l = len(m);
    if (!(l > 1e-12)) {
      dirs.push([0, 0, 0]);
      cone[t] = -1;
      continue;
    }
    const u: V3 = [m[0] / l, m[1] / l, m[2] / l];
    let cmin = 1;
    for (const v of c) {
      const r = sub(v, center);
      const lv = len(r);
      cmin = lv > 1e-12 ? Math.min(cmin, dot(u, r) / lv) : -1;
      if (cmin <= 0) break;
    }
    dirs.push(u);
    cone[t] = cmin;
  }
  for (let iv = 0; iv < nv; iv++) {
    const el = elMin + (iv / (nv - 1)) * (elMax - elMin);
    for (let iu = 0; iu < nu; iu++) {
      const az = -Math.PI + (iu / nu) * 2 * Math.PI;
      const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
      let best = 0;
      for (let t = 0; t < nt; t++) {
        if (cone[t] > 0 && dot(dirs[t], d) < cone[t] - 1e-9) continue;
        const h = rayTriangle(center, d, P, tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]);
        if (h > best) best = h;
      }
      radius[iv * nu + iu] = best;
    }
  }
  const filled = Float64Array.from(radius);
  for (let iv = 0; iv < nv; iv++)
    for (let iu = 0; iu < nu; iu++) {
      const k = iv * nu + iu;
      if (radius[k] > 0) continue;
      const a = radius[iv * nu + ((iu + nu - 1) % nu)],
        b = radius[iv * nu + ((iu + 1) % nu)];
      if (a > 0 && b > 0) filled[k] = (a + b) / 2;
    }
  return { kind: 'radial', id: opts.id ?? 'head', center, azimuths: nu, elevations: nv, elMin, elMax, radius: filled, source: opts.source ?? 'ray-cast from the centre at a mesh' };
}

/** The radial surface of an ellipsoid (analytic fallback). */
export function radialSurfaceFromEllipsoid(e: Ellipsoid, opts: { id?: string; azimuths?: number; elevations?: number; elMinDeg?: number } = {}): RadialSurface {
  const nu = opts.azimuths ?? 72,
    nv = opts.elevations ?? 31;
  const elMin = ((opts.elMinDeg ?? -60) * Math.PI) / 180,
    elMax = Math.PI / 2;
  const radius = new Float64Array(nu * nv);
  for (let iv = 0; iv < nv; iv++) {
    const el = elMin + (iv / (nv - 1)) * (elMax - elMin);
    for (let iu = 0; iu < nu; iu++) {
      const az = -Math.PI + (iu / nu) * 2 * Math.PI;
      const d = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
      radius[iv * nu + iu] = 1 / Math.hypot(d[0] / e.radii[0], d[1] / e.radii[1], d[2] / e.radii[2]);
    }
  }
  return { kind: 'radial', id: opts.id ?? 'head', center: [...e.center] as V3, azimuths: nu, elevations: nv, elMin, elMax, radius, source: 'ellipsoid (analytic fallback)' };
}

// ---------------------------------------------------------------------------------------------------------------
// Colliders from measured geometry

/** Radius of the shoulder capsules (m). Estimate: half the front-to-back depth of an adult shoulder (~110 mm); the
 * head export holds no shoulder skin to measure it from. */
export const SHOULDER_RADIUS = { value: 0.055, source: 'estimate (half an adult shoulder depth, ~110 mm)' } as const;
/**
 * Hood: radial clearance over the head (m: along the ray from the centre, which hoodContainerFromSurface and
 * containerClearance keep and measure; the nearest distance to the wall is smaller where the wall slopes) and the collar
 * height below the head joint (m). Estimates.
 */
export const HOOD_CLEARANCE = { value: 0.03, source: 'estimate (fabric over ~2 cm of hair)' } as const;
export const HOOD_COLLAR_DROP = { value: 0.16, source: 'estimate (a hood opening ends at the collar)' } as const;
/** Clearance kept between strands and solid colliders, and inside containers (m). */
export const COLLISION_MARGIN = 0.001;

/** Head ellipsoid in the head frame from skin vertices (head frame, flat xyz) and the indices of the cranium vertices. */
export function headColliderFromSkin(P: ArrayLike<number>, cranium: ArrayLike<number>, id = 'head'): Extract<Collider, { kind: 'ellipsoid' }> & { fit: EllipsoidFit } {
  const fit = fitEllipsoid(P, cranium);
  return { kind: 'ellipsoid', id, center: fit.center, radii: fit.radii, fit };
}

/**
 * Neck capsule (frame of P): the axis runs along the neck bones (neck01's head `neckBase` towards the head joint)
 * through the middle of the neck's front-to-back extent at the base height (neck-weighted skin within ±15 mm of it);
 * radius = half that extent (the depth, not the width: at the base the width includes the trapezius slope); from 20 mm
 * below the base to 60 % of the way up to the head joint's height (above that the head surface takes over).
 * Conservative where the neck leans forward: the back of the upper neck lies outside the capsule, never inside.
 */
export function neckCapsule(neckBase: V3, headJoint: V3, P: ArrayLike<number>, neckIdx: ArrayLike<number>, id = 'neck'): Extract<Collider, { kind: 'capsule' }> & { radiusSamples: number } {
  const slice = (h: number): number[] => Array.from(neckIdx).filter((i) => Math.abs(P[3 * i + 2] - neckBase[2]) <= h);
  let sl = slice(0.015);
  if (sl.length < 6) sl = slice(0.03);
  if (sl.length < 6) throw new Error(`collision: too few neck vertices near the neck base to fit the neck capsule (${sl.length})`);
  let ymin = Infinity,
    ymax = -Infinity,
    xs = 0;
  for (const i of sl) {
    ymin = Math.min(ymin, P[3 * i + 1]);
    ymax = Math.max(ymax, P[3 * i + 1]);
    xs += P[3 * i] / sl.length;
  }
  const c0: V3 = [xs, (ymin + ymax) / 2, neckBase[2]];
  const up = sub(headJoint, neckBase);
  const dir = mul(up, 1 / len(up));
  const a = add(c0, mul(dir, -0.02 / dir[2]));
  const b = add(c0, mul(dir, (0.6 * (headJoint[2] - neckBase[2])) / dir[2]));
  return { kind: 'capsule', id, a, b, radius: (ymax - ymin) / 2, radiusSamples: sl.length };
}

/** Rest positions (bone heads) the body colliders need, in any one frame. */
export interface BodyJoints {
  neckBase: V3;
  head: V3;
  clavicle: { L: V3; R: V3 };
  shoulder: { L: V3; R: V3 };
  upperarm: { L: V3; R: V3 };
}

/** Shoulder capsules (two per side: clavicle → shoulder01 → upperarm01) with the estimated radius. */
export function shoulderCapsules(j: BodyJoints, radius: number = SHOULDER_RADIUS.value): Extract<Collider, { kind: 'capsule' }>[] {
  const out: Extract<Collider, { kind: 'capsule' }>[] = [];
  for (const s of ['L', 'R'] as const) {
    out.push({ kind: 'capsule', id: `shoulder-inner.${s}`, a: j.clavicle[s], b: j.shoulder[s], radius });
    out.push({ kind: 'capsule', id: `shoulder-outer.${s}`, a: j.shoulder[s], b: j.upperarm[s], radius });
  }
  return out;
}

/** The shoulder joints and the elbows (bone heads), in any one frame. */
export interface ArmJoints {
  upperarm: { L: V3; R: V3 };
  elbow: { L: V3; R: V3 };
}

/** The head of a bone of a rig fixture / motion rig (bones, row-major world rest matrices), in the world. */
const boneHead = (bones: readonly string[], rest: ArrayLike<number>, bone: string): V3 => {
  const i = bones.indexOf(bone);
  if (i < 0) throw new Error(`collision: the rig has no bone ${bone}`);
  return [rest[16 * i + 3], rest[16 * i + 7], rest[16 * i + 11]];
};

/** Arm joints of a rig in the world (as bodyJointsFromRest). */
export function armJointsFromRest(bones: readonly string[], rest: ArrayLike<number>): ArmJoints {
  const at = (b: string): V3 => boneHead(bones, rest, b);
  return { upperarm: { L: at('upperarm01.L'), R: at('upperarm01.R') }, elbow: { L: at('lowerarm01.L'), R: at('lowerarm01.R') } };
}

/** Bone heads of a rig fixture / motion rig (bones, row-major world rest matrices), in the world. */
export function bodyJointsFromRest(bones: readonly string[], rest: ArrayLike<number>): BodyJoints {
  const at = (b: string): V3 => boneHead(bones, rest, b);
  return {
    neckBase: at('neck01'),
    head: at('head'),
    clavicle: { L: at('clavicle.L'), R: at('clavicle.R') },
    shoulder: { L: at('shoulder01.L'), R: at('shoulder01.R') },
    upperarm: { L: at('upperarm01.L'), R: at('upperarm01.R') },
  };
}

/** Body joints moved into a frame's local coordinates (e.g. the hair head frame at rest). */
export function bodyJointsToLocal(j: BodyJoints, f: RigidFrame): BodyJoints {
  const l = (p: V3): V3 => frameToLocal(f, p);
  return {
    neckBase: l(j.neckBase),
    head: l(j.head),
    clavicle: { L: l(j.clavicle.L), R: l(j.clavicle.R) },
    shoulder: { L: l(j.shoulder.L), R: l(j.shoulder.R) },
    upperarm: { L: l(j.upperarm.L), R: l(j.upperarm.R) },
  };
}

/**
 * Helmet container from the shell mesh (head frame, flat xyz, triangles): the inner surface is the set of vertices
 * whose area-weighted normal points towards the shell's centroid (a solidified shell is closed; its inner wall faces
 * the head); the container is the ellipsoid through them, open below the shell's lowest point.
 */
export function helmetContainerFromShell(P: ArrayLike<number>, tris: ArrayLike<number>, id = 'helmet'): EquipmentContainer & { fit: EllipsoidFit; innerVertices: number[] } {
  const nv = P.length / 3;
  const N = new Float64Array(nv * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t],
      b = tris[t + 1],
      c = tris[t + 2];
    const e1 = [P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]];
    const e2 = [P[3 * c] - P[3 * a], P[3 * c + 1] - P[3 * a + 1], P[3 * c + 2] - P[3 * a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[3 * v + k] += n[k];
  }
  const cen: V3 = [0, 0, 0];
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) cen[k] += P[3 * i + k] / nv;
  let minZ = Infinity;
  for (let i = 0; i < nv; i++) minZ = Math.min(minZ, P[3 * i + 2]);
  const inner: number[] = [];
  for (let i = 0; i < nv; i++) {
    const r = [P[3 * i] - cen[0], P[3 * i + 1] - cen[1], P[3 * i + 2] - cen[2]];
    const n = [N[3 * i], N[3 * i + 1], N[3 * i + 2]];
    const ln = len(n),
      lr = len(r);
    // inner wall, away from the rim (the rim faces are the shell's edge, not its wall)
    if (ln > 0 && lr > 0 && dot(n, r) / (ln * lr) < -0.5 && P[3 * i + 2] > minZ + 0.01) inner.push(i);
  }
  const fit = fitEllipsoid(P, inner);
  return {
    kind: 'container',
    id,
    item: 'helmet',
    center: fit.center,
    radii: fit.radii,
    openBelowZ: minZ,
    fit,
    innerVertices: inner,
    source: 'inner wall of the exported helmet shell (ellipsoid fit), open below its lowest point',
  };
}

/**
 * Hood (analytic fallback, 1.0.0): the head ellipsoid grown by the clearance, open below the collar and at the face (in
 * front of the brows). Tighter than the head where the skin stands out of the ellipsoid, and closed under the chin;
 * prefer hoodContainerFromSurface when the head surface is known.
 */
export function hoodContainer(head: Ellipsoid, faceFrontY: number, id = 'hood'): EquipmentContainer {
  const g = HOOD_CLEARANCE.value;
  return {
    kind: 'container',
    id,
    item: 'hood',
    center: head.center,
    radii: [head.radii[0] + g, head.radii[1] + g, head.radii[2] + g],
    openBelowZ: -HOOD_COLLAR_DROP.value,
    opening: hoodOpening(faceFrontY),
    source: `head ellipsoid + ${g * 1000} mm (${HOOD_CLEARANCE.source}), open below ${HOOD_COLLAR_DROP.value * 1000} mm (${HOOD_COLLAR_DROP.source}) and at the face`,
  };
}

/** The face opening of a hood: everything in front of the plane 25 mm behind the brows' front (the character faces −y). */
export const hoodOpening = (faceFrontY: number): { normal: V3; offset: number } => ({ normal: [0, -1, 0], offset: -(faceFrontY + 0.025) });

/**
 * Shape rules of the hood from the head surface (estimates): the grid continues below the head surface down to
 * `elMinDeg`; below the drape row (1.5.0: the lowest grid row at which every azimuth has head data; 1.4.1: each
 * azimuth's own lowest head row) the hood falls straight down (constant horizontal distance from the centre, at most
 * `maxRadius`); `closePasses` passes of a 3 × 3 maximum then mean close the hollows of the skin (behind
 * the ears, the nape) the way cloth bridges them. With the body given (1.2.0), the hood rests on it: its collar is
 * lifted to the highest point where its wall comes within `bodyGap` of a body solid (the wall falls straight down, and
 * with the fixed HOOD_COLLAR_DROP it went 55 mm into the e2e-01 shoulders: hair between the wall and the shoulders had
 * no place that satisfied both and never came to rest).
 */
export const HOOD_SURFACE = { elMinDeg: -85, maxRadius: 0.4, closePasses: 1, bodyGap: 0.01 } as const;

/**
 * How high above the centre of the body collider it rests on the hem of a hood lies (m, along that collider's up axis;
 * EquipmentContainer.hem) with the head where it is: where the hood has it, or higher, where the wall that turned with the
 * head comes within HOOD_SURFACE.bodyGap of one of the body colliders (`body`, in the head frame): cloth folds on the
 * body, it does not go into it. The wall is followed down each azimuth of its grid to where it meets the body, so the
 * height changes with the pose without a step.
 */
export function hemHeight(c: EquipmentContainer, body: readonly HairCollider[]): number {
  const on = body.find((b): b is RadialSurface => b.kind === 'radial' && b.id === c.hem?.on);
  if (!c.hem || !c.surface || !on) throw new Error(`collision: the hem of ${c.id} rests on no body collider of the given ones`);
  const s = c.surface;
  const up = radialAxes(on).z;
  const gap = HOOD_SURFACE.bodyGap;
  const depth = (p: V3): number => Math.max(...body.map((b) => (touches(b, p, gap) ? penetration(b, p) + gap : Math.min(0, penetration(b, p) + gap))));
  let height = c.hem.height;
  const step = (s.elMax - s.elMin) / (s.elevations - 1);
  for (let i = 0; i < s.azimuths; i++) {
    const az = -Math.PI + (i / s.azimuths) * 2 * Math.PI;
    let before: { h: number; depth: number } | null = null;
    for (let j = Math.ceil(-s.elMin / step); j >= 0; j--) {
      const el = s.elMin + j * step;
      const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
      const r = s.radius[j * s.azimuths + i];
      const p = add(c.center, mul(d, r));
      if (!(r > 0) || (c.opening && dot(c.opening.normal, p) > c.opening.offset)) {
        before = null;
        continue;
      }
      const at: { h: number; depth: number } = { h: dot(up, sub(p, on.center)), depth: depth(p) };
      if (at.depth > 0) {
        const t = before && before.depth < 0 ? -before.depth / (at.depth - before.depth) : 1;
        height = Math.max(height, before ? before.h + t * (at.h - before.h) : at.h);
        break;
      }
      before = at;
    }
  }
  return height;
}

/** A hood with its hem `height` above the centre of the body collider it rests on (hemHeight), in the head frame. */
export function hemOn(c: EquipmentContainer, on: RadialSurface, height: number): EquipmentContainer {
  const normal = mul(radialAxes(on).z, -1);
  return { ...c, collar: { normal, offset: dot(normal, on.center) - height } };
}

/**
 * How far along the ray from `origin` in direction `d` (unit) the last point inside any of the solids is (m; 0: none),
 * sampled every millimetre up to `maxT`, above `minZ` only.
 */
export function rayExit(origin: V3, d: V3, solids: readonly HairCollider[], minZ: number, maxT: number, step = 0.001): number {
  let last = 0;
  for (let t = step; t <= maxT; t += step) {
    const p: V3 = [origin[0] + t * d[0], origin[1] + t * d[1], origin[2] + t * d[2]];
    if (p[2] < minZ) break;
    for (const c of solids)
      if (penetration(c, p) > 0) {
        last = t;
        break;
      }
  }
  return last;
}

/**
 * Hood from the radial head surface: per direction the head radius + HOOD_CLEARANCE, its hollows closed
 * (HOOD_SURFACE), draped straight down below the head to the collar (1.5.0: from the lowest row at which every azimuth
 * has head data, never inside a head row below it; continuous across azimuth) and, with `over` (the neck, the torso),
 * never closer than the clearance outside those solids above the collar (it lies on the shoulders and the upper back);
 * open below the collar and at the face. Never tighter than the head surface: at every grid point the hood radius is at
 * least the head radius + the clearance, and both are interpolated with the same weights. The real skin is not the head
 * surface between its grid points: ears and other ridges stand out of the bilinear surface (e2e-01: skin up to 9.7 mm
 * out at the ears), so a hood built from the surface alone kept 28.8 mm, not 30 mm, from the head skin. `points` (head
 * frame, flat xyz: the head skin and the hair roots) closes that: wherever one of them is nearer the hood than the
 * clearance, the four grid points around its direction are raised by the shortfall (bilinear weights sum to 1, so the
 * hood radius there rises by at least as much; 1.5.0: the raise tapers over the cells around them, raiseSmoothly), and
 * every given point in the hood's constrained part keeps at least the clearance. Order: the drape, `over`, then
 * `points`, then `body` (the collar). `radii` is the inscribed sphere (see
 * EquipmentContainer.surface).
 */
export function hoodContainerFromSurface(
  head: RadialSurface,
  faceFrontY: number,
  opts: { clearance?: number; id?: string; points?: ArrayLike<number>; body?: readonly HairCollider[]; over?: readonly HairCollider[] } = {},
): EquipmentContainer {
  const g = opts.clearance ?? HOOD_CLEARANCE.value;
  const A = head.azimuths;
  const step = (head.elMax - head.elMin) / (head.elevations - 1);
  const extra = Math.max(0, Math.floor((head.elMin - (HOOD_SURFACE.elMinDeg * Math.PI) / 180) / step + 1e-9));
  const E = head.elevations + extra;
  const elMin = head.elMin - extra * step;
  const elOf = (j: number): number => elMin + j * step;
  const R = new Float64Array(A * E);
  for (let j = 0; j < head.elevations; j++)
    for (let i = 0; i < A; i++) {
      const r = head.radius[j * A + i];
      if (r > 0) R[(j + extra) * A + i] = r + g;
    }
  // hollows closed: 3 × 3 maximum, then 3 × 3 mean, never below the head + clearance
  for (let pass = 0; pass < HOOD_SURFACE.closePasses; pass++) {
    const near = (src: Float64Array, f: (vals: number[]) => number): Float64Array => {
      const out = new Float64Array(A * E);
      for (let j = 0; j < E; j++)
        for (let i = 0; i < A; i++) {
          if (!(src[j * A + i] > 0)) continue;
          const vals: number[] = [];
          for (let dj = -1; dj <= 1; dj++)
            for (let di = -1; di <= 1; di++) {
              const jj = j + dj;
              if (jj < 0 || jj >= E) continue;
              const v = src[jj * A + ((i + di + A) % A)];
              if (v > 0) vals.push(v);
            }
          out[j * A + i] = f(vals);
        }
      return out;
    };
    const closed = near(
      near(R, (v) => Math.max(...v)),
      (v) => v.reduce((a, b) => a + b, 0) / v.length,
    );
    for (let k = 0; k < A * E; k++) if (R[k] > 0) R[k] = Math.max(R[k], closed[k]);
  }
  poleRowsUniform(R, A, E, elOf);
  // below the head (1.5.0): the drape. Every azimuth with head data falls straight down from the drape row, the highest
  // of the azimuths' lowest head rows (e2e-01: −45°), with the largest horizontal distance it has met on the
  // way down (the drape row's, or a head row below it that stands out further), at most maxRadius. 1.4.1 fell from each
  // azimuth's own lowest head row: those rows are 5–20° apart between neighbouring azimuths (the head ends at −45° at
  // the back and tucks in under the jaw down to −60° at the sides), so the wall below the head stepped by up to 7.5 mm
  // between grid columns 5° apart and its normal turned by up to 71.5° inside one cell (e2e-01; hair resting there went
  // into a stick/slip cycle and a still hooded head never came to rest). Never inside 1.4.1's wall: each place is at
  // least that column's own lowest head row's horizontal distance (which 1.4.1 kept) and at least the head + clearance
  // at every head grid point.
  const lowest: number[] = [];
  for (let i = 0; i < A; i++) {
    let j0 = -1;
    for (let j = 0; j < E; j++)
      if (R[j * A + i] > 0) {
        j0 = j;
        break;
      }
    lowest.push(j0);
  }
  const drapeRow = Math.max(-1, ...lowest);
  for (let i = 0; i < A; i++) {
    if (lowest[i] < 0) continue;
    let rho = R[drapeRow * A + i] * Math.cos(elOf(drapeRow));
    for (let j = drapeRow - 1; j >= 0; j--) {
      const k = j * A + i;
      if (R[k] > 0) rho = Math.max(rho, R[k] * Math.cos(elOf(j)));
      R[k] = Math.min(HOOD_SURFACE.maxRadius, rho / Math.max(1e-6, Math.cos(elOf(j))));
    }
  }
  // over the body (1.2.0): where a ray from the centre leaves a solid of `over` above the collar, the hood is the
  // clearance beyond that point (straight down from the head it cut into the shoulders and the upper back, and the hair
  // between them was pushed out through the hood by the body: dark patches on the drawn hood at the nape). 1.5.0: the
  // lifts are spread with the closing kernel (raiseSmoothly); 1.4.1 lifted single grid points.
  let lifted = 0;
  if (opts.over?.length) {
    const need = new Float64Array(A * E);
    for (let j = 0; j < E; j++)
      for (let i = 0; i < A; i++) {
        const k = j * A + i;
        if (!(R[k] > 0)) continue;
        const el = elOf(j),
          az = -Math.PI + (i / A) * 2 * Math.PI;
        const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
        const exit = rayExit(head.center, d, opts.over, -HOOD_COLLAR_DROP.value, HOOD_SURFACE.maxRadius);
        if (exit > 0 && exit + g > R[k]) {
          need[k] = Math.min(HOOD_SURFACE.maxRadius, exit + g) - R[k];
          lifted++;
        }
      }
    if (lifted) raiseSmoothly(R, need, A, E);
  }
  const surface: RadialSurface = {
    kind: 'radial',
    id: `${opts.id ?? 'hood'}-surface`,
    center: [...head.center] as V3,
    azimuths: A,
    elevations: E,
    elMin,
    elMax: head.elMax,
    radius: R,
    source:
      `${head.id} radial surface + ${g * 1000} mm, hollows closed, draped straight down below ${drapeRow >= 0 ? Math.round((elOf(drapeRow) * 180) / Math.PI) : 0}°` +
      (opts.over?.length ? `, over ${opts.over.map((c) => c.id).join(', ')} (${lifted} directions)` : ''),
  };
  const hood: EquipmentContainer = {
    kind: 'container',
    id: opts.id ?? 'hood',
    item: 'hood',
    center: [...head.center] as V3,
    radii: [0, 0, 0],
    openBelowZ: -HOOD_COLLAR_DROP.value,
    opening: hoodOpening(faceFrontY),
    surface,
    source: `head surface + ${g * 1000} mm (${HOOD_CLEARANCE.source}), open below ${HOOD_COLLAR_DROP.value * 1000} mm (${HOOD_COLLAR_DROP.source}) and at the face`,
  };
  let raised = 0;
  if (opts.points && opts.points.length) {
    // the clearance at the given skin and root points: per grid point the largest shortfall of a point whose
    // interpolation uses it, added once (one pass suffices: raising every grid point a direction uses by at least s
    // raises its bilinear radius by at least s, and no radius falls). 1.5.0: spread with the closing kernel
    // (raiseSmoothly; every grid point still rises by at least its own shortfall); 1.4.1 raised the four grid points
    // of a cell alone, a bump of one cell
    const P = opts.points;
    const need = new Float64Array(A * E);
    for (let i = 0; i + 2 < P.length; i += 3) {
      const p: V3 = [P[i], P[i + 1], P[i + 2]];
      if (!constrainedByContainer(hood, p)) continue;
      const d = sub(p, hood.center);
      const Rh = radialRadius(surface, d, 'cut');
      if (!(Rh > 0)) continue;
      const short = g - (Rh - len(d));
      if (!(short > 0)) continue;
      for (const [k, w] of radialCorners(surface, d)) if (w > 0 && R[k] > 0) need[k] = Math.max(need[k], short + 1e-7);
    }
    raised = raiseSmoothly(R, need, A, E);
    poleRowsUniform(R, A, E, elOf);
    if (raised) surface.source += `, raised at ${raised} grid points to keep the clearance at ${P.length / 3} skin and root points`;
  }
  if (opts.body && opts.body.length) {
    // the hood rests on the body: no wall point above the collar comes within bodyGap of a body solid (the wall sampled
    // at 4 × the grid's azimuths and every 0.25° of elevation)
    let top = -Infinity;
    const steps = Math.ceil((head.elMax - elMin) / ((0.25 * Math.PI) / 180));
    for (let i = 0; i < 4 * A; i++) {
      const az = -Math.PI + (i / (4 * A)) * 2 * Math.PI;
      for (let j = 0; j <= steps; j++) {
        const el = elMin + (j / steps) * (head.elMax - elMin);
        const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
        const r = radialRadius(surface, d, 'cut');
        if (!(r > 0)) continue;
        const p = add(hood.center, mul(d, r));
        if (p[2] <= top || p[2] < hood.openBelowZ || !constrainedByContainer(hood, p)) continue;
        for (const b of opts.body)
          if (penetration(b, p) > -HOOD_SURFACE.bodyGap) {
            top = p[2];
            break;
          }
      }
    }
    const on = opts.body.find((b): b is RadialSurface => b.kind === 'radial');
    if (on) hood.hem = { on: on.id, height: Math.max(top, hood.openBelowZ) - on.center[2] };
    if (top > hood.openBelowZ) {
      hood.openBelowZ = top;
      hood.source += `; collar lifted to ${Math.round(top * 1000)} mm (its wall reaches the body, ${opts.body.map((b) => b.id).join(', ')}, within ${HOOD_SURFACE.bodyGap * 1000} mm below that)`;
    }
  }
  let inner = Infinity;
  for (const r of R) if (r > 0) inner = Math.min(inner, r);
  hood.radii = [inner, inner, inner];
  return hood;
}

/**
 * A grid row at an elevation of ±90° is one direction, the pole: every radius of it is set to the row's largest (1.2.0).
 * The 3 × 3 closing pass took each pole radius from the row below at its own azimuth, so the hood's top differed by
 * azimuth (e2e-01: 120.0–120.7 mm), the surface was not continuous at the pole and its normal 1–2° from the pole was
 * up to 15° off the ray: an afro tip at the top of the hood was put back across the pole every frame (3.8 mm a frame,
 * without end).
 */
function poleRowsUniform(R: Float64Array, A: number, E: number, elOf: (j: number) => number): void {
  for (let j = 0; j < E; j++) {
    if (Math.abs(Math.abs(elOf(j)) - Math.PI / 2) > 1e-9) continue;
    let top = 0;
    for (let i = 0; i < A; i++) top = Math.max(top, R[j * A + i]);
    if (top > 0) for (let i = 0; i < A; i++) if (R[j * A + i] > 0) R[j * A + i] = top;
  }
}

/**
 * Raises a hood's grid radii R by `need` (m per grid point, 0: none) spread with the closing kernel of the hollows: a
 * 3 × 3 maximum, then a 3 × 3 mean, over the grid points with a radius (azimuth wraps) (1.5.0). Every grid point rises
 * by at least its own need (each value the mean takes at a grid point is the maximum over a 3 × 3 block that contains
 * it), and a raise of one cell tapers over the two cells around it instead of stepping at its edges. The spread part
 * keeps a radius at most HOOD_SURFACE.maxRadius; its own need is always added. Returns the number of grid points raised.
 */
function raiseSmoothly(R: Float64Array, need: Float64Array, A: number, E: number): number {
  const near = (src: Float64Array, f: (vals: number[]) => number): Float64Array => {
    const out = new Float64Array(A * E);
    for (let j = 0; j < E; j++)
      for (let i = 0; i < A; i++) {
        if (!(R[j * A + i] > 0)) continue;
        const vals: number[] = [];
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const jj = j + dj;
            if (jj < 0 || jj >= E) continue;
            const k = jj * A + ((i + di + A) % A);
            if (R[k] > 0) vals.push(src[k]);
          }
        out[j * A + i] = f(vals);
      }
    return out;
  };
  const spread = near(
    near(need, (v) => Math.max(...v)),
    (v) => v.reduce((a, b) => a + b, 0) / v.length,
  );
  let raised = 0;
  for (let k = 0; k < A * E; k++) {
    const a = Math.max(spread[k], need[k]);
    if (!(a > 0 && R[k] > 0)) continue;
    R[k] = Math.max(R[k] + need[k], Math.min(HOOD_SURFACE.maxRadius, R[k] + a));
    raised++;
  }
  return raised;
}

/** The four grid points (index into `radius`) radialRadius interpolates in direction d, with their bilinear weights. */
function radialCorners(s: RadialSurface, d: ArrayLike<number>): Array<[number, number]> {
  const r = Math.hypot(d[0], d[1], d[2]);
  if (r < 1e-15) return [];
  const el = Math.asin(Math.max(-1, Math.min(1, d[2] / r)));
  if (el < s.elMin) return [];
  const az = Math.atan2(d[0], -d[1]);
  const fu = ((az + Math.PI) / (2 * Math.PI)) * s.azimuths;
  const fv = Math.min(s.elevations - 1, ((el - s.elMin) / (s.elMax - s.elMin)) * (s.elevations - 1));
  const u0 = Math.floor(fu),
    v0 = Math.min(s.elevations - 2, Math.floor(fv));
  const tu = fu - u0,
    tv = fv - v0;
  const at = (du: number, dv: number): number => (v0 + dv) * s.azimuths + ((u0 + du) % s.azimuths);
  return [
    [at(0, 0), (1 - tu) * (1 - tv)],
    [at(1, 0), tu * (1 - tv)],
    [at(0, 1), (1 - tu) * tv],
    [at(1, 1), tu * tv],
  ];
}

/** Radius of a container's surface in a direction from its centre (radial surface or ellipsoid; 0 = no surface). */
export function containerRadius(c: ContainerCollider | EquipmentContainer, d: ArrayLike<number>): number {
  const s = (c as EquipmentContainer).surface;
  if (s) return radialRadius(s, d, 'cut');
  const l = len(d);
  if (l < 1e-15) return 0;
  return 1 / Math.hypot(d[0] / l / c.radii[0], d[1] / l / c.radii[1], d[2] / l / c.radii[2]);
}

export interface ContainerClearance {
  /** points in the constrained part of the container */
  points: number;
  /** smallest distance from a point to the container surface along the ray from the centre (m, < 0: the point is outside) */
  min: number;
  /** points outside the container (beyond the tolerance) and the farthest of them (m) */
  outside: number;
  worstOutside: number;
}

/** How far inside a container points are (e.g. the head skin under a hood: the clearance between them). */
export function containerClearance(c: ContainerCollider | EquipmentContainer, P: ArrayLike<number>, tolerance = 0): ContainerClearance {
  let points = 0,
    min = Infinity,
    outside = 0,
    worst = 0;
  for (let i = 0; i < P.length; i += 3) {
    const p = [P[i], P[i + 1], P[i + 2]];
    if (!constrainedByContainer(c, p)) continue;
    const d = sub(p, c.center);
    const R = containerRadius(c, d);
    if (!(R > 0)) continue;
    points++;
    const gap = R - len(d);
    min = Math.min(min, gap);
    if (gap < -tolerance) {
      outside++;
      worst = Math.max(worst, -gap);
    }
  }
  return { points, min: points ? min : NaN, outside, worstOutside: worst };
}

/**
 * The container as a triangle mesh for drawing (same frame): its surface sampled `subdivide` times finer than its grid
 * (radial) or on a 72 × 48 grid (ellipsoid), with the triangles cut exactly at the face opening and at the collar
 * plane, so the edges of the opening follow the surface (1.0.0's drawn hood dropped whole grid triangles: a jagged
 * opening).
 */
export function containerMesh(c: EquipmentContainer, opts: { subdivide?: number } = {}): { positions: Float64Array; triangles: Uint32Array } {
  const s = c.surface;
  const sub_ = Math.max(1, Math.round(opts.subdivide ?? 2));
  const A = (s ? s.azimuths : 72) * sub_,
    E = (s ? s.elevations - 1 : 48) * sub_ + 1;
  const elMin = s ? s.elMin : -Math.PI / 2,
    elMax = s ? s.elMax : Math.PI / 2;
  const P: number[] = [];
  for (let j = 0; j < E; j++) {
    const el = elMin + (j / (E - 1)) * (elMax - elMin);
    for (let i = 0; i < A; i++) {
      const az = -Math.PI + (i / A) * 2 * Math.PI;
      const d: V3 = [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
      const r = containerRadius(c, d);
      P.push(c.center[0] + r * d[0], c.center[1] + r * d[1], c.center[2] + r * d[2]);
    }
  }
  // signed distances to the two cutting planes (> 0: kept)
  const planes: Array<(p: ArrayLike<number>) => number> = [(p) => (c.collar ? c.collar.offset - dot(c.collar.normal, p) : p[2] - c.openBelowZ)];
  if (c.opening) {
    const o = c.opening;
    planes.push((p) => o.offset - dot(o.normal, p));
  }
  const out: number[] = [...P];
  const cut = new Map<string, number>();
  const T: number[] = [];
  const vertexAt = (a: number, b: number, plane: number, t: number): number => {
    const key = a < b ? `${a},${b},${plane}` : `${b},${a},${plane}`;
    const k = cut.get(key);
    if (k !== undefined) return k;
    const idx = out.length / 3;
    out.push(out[3 * a] + t * (out[3 * b] - out[3 * a]), out[3 * a + 1] + t * (out[3 * b + 1] - out[3 * a + 1]), out[3 * a + 2] + t * (out[3 * b + 2] - out[3 * a + 2]));
    cut.set(key, idx);
    return idx;
  };
  const vtx = (i: number): V3 => [out[3 * i], out[3 * i + 1], out[3 * i + 2]];
  const clip = (poly: number[], plane: number): number[] => {
    const f = planes[plane];
    const res: number[] = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k],
        b = poly[(k + 1) % poly.length];
      const fa = f(vtx(a)),
        fb = f(vtx(b));
      if (fa >= 0) res.push(a);
      if (fa >= 0 !== fb >= 0) res.push(vertexAt(a, b, plane, fa / (fa - fb)));
    }
    return res;
  };
  for (let j = 0; j < E - 1; j++)
    for (let i = 0; i < A; i++) {
      const a = j * A + i,
        b = j * A + ((i + 1) % A),
        cc = (j + 1) * A + i,
        dd = (j + 1) * A + ((i + 1) % A);
      for (const tri of [
        [a, b, dd],
        [a, dd, cc],
      ]) {
        if (!(containerRadius(c, sub(vtx(tri[0]), c.center)) > 0 && containerRadius(c, sub(vtx(tri[1]), c.center)) > 0 && containerRadius(c, sub(vtx(tri[2]), c.center)) > 0)) continue;
        let poly = tri;
        for (let q = 0; q < planes.length && poly.length >= 3; q++) poly = clip(poly, q);
        for (let k = 1; k + 1 < poly.length; k++) T.push(poly[0], poly[k], poly[k + 1]);
      }
    }
  // drop vertices no triangle uses (the cut-away part of the grid)
  const used = new Int32Array(out.length / 3).fill(-1);
  const pos: number[] = [];
  for (const v of T)
    if (used[v] < 0) {
      used[v] = pos.length / 3;
      pos.push(out[3 * v], out[3 * v + 1], out[3 * v + 2]);
    }
  return { positions: Float64Array.from(pos), triangles: Uint32Array.from(T, (v) => used[v]) };
}

// ---------------------------------------------------------------------------------------------------------------
// Clipping measurement

export interface ClippingReport {
  points: number;
  /** points inside a solid collider by more than the tolerance (or outside a container's constrained part) */
  inside: number;
  fraction: number;
  /** deepest violation (m) */
  worst: number;
  /** per collider id: points violating it */
  byCollider: Record<string, number>;
}

/** Points of a flat xyz array (skipping indices in `skip`, e.g. pinned roots) that violate the colliders. */
export function measureClipping(P: ArrayLike<number>, colliders: readonly HairCollider[], tolerance = 0.0005, skip?: (i: number) => boolean): ClippingReport {
  const n = P.length / 3;
  let inside = 0,
    worst = 0,
    count = 0;
  const by: Record<string, number> = {};
  for (const c of colliders) by[c.id] = 0;
  for (let i = 0; i < n; i++) {
    if (skip?.(i)) continue;
    count++;
    const p = [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    let bad = false;
    for (const c of colliders) {
      const d = penetration(c, p);
      if (d > tolerance) {
        bad = true;
        by[c.id]++;
        worst = Math.max(worst, d);
      }
    }
    if (bad) inside++;
  }
  return { points: count, inside, fraction: count ? inside / count : 0, worst, byCollider: by };
}

/** Every point projected out of (into) every collider, `iterations` passes (later colliders can undo earlier ones). */
export function projectAll(P: Float64Array, colliders: readonly HairCollider[], margin = COLLISION_MARGIN, iterations = 2, skip?: (i: number) => boolean): Float64Array {
  const out = Float64Array.from(P);
  const n = out.length / 3;
  for (let it = 0; it < iterations; it++)
    for (let i = 0; i < n; i++) {
      if (skip?.(i)) continue;
      for (const c of colliders) projectInPlace(out, i, c, margin);
    }
  return out;
}
