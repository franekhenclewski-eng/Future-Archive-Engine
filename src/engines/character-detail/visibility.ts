/**
 * Visibility of character components in one frame (Stage III Part V, §3; global stage 4): bounding-sphere proxies on
 * bone frames, projected by the shot camera and judged against the frustum, the facing direction, the mouth opening,
 * the coverage by worn items and spherical occluders. The state precedence is the one documented in contracts.ts
 * (off-screen, contained, occluded, back-facing, subpixel, through-transparent, partial, visible: the first that
 * applies wins).
 *
 * What it is and is not: a conservative proxy model for planning detail. It does not ray-cast the character's own
 * geometry; self-occlusion is represented only by the facing cones and the lips/cheeks over the mouth interior. It is
 * compared with a Blender ray-cast ground truth (compareGroundTruth, tests/fixtures/character-detail/
 * visibility-groundtruth.json) and the agreement is reported per component, disagreements listed.
 *
 * Frames: the head-bone frame of the MakeHuman rig (Blender pose-bone axes): x forward (−Y world at rest), y along the
 * bone (up), z towards the character's right (−X world). Proxies are bone-local; bone frames come from a pose-bone
 * matrix (frameFromMatrix) or a motion-engine transform (frameFromXform).
 */
import { qRotate, type Xform } from '../motion/index.js';
import {
  DETAIL_COMPONENTS,
  type ComponentProxy,
  type ComponentVisibility,
  type DetailCamera,
  type DetailComponent,
  type DetailRegion,
  type HairStyle,
  type Occluder,
  type RegionCoverage,
  type Relevance,
  type RigidFrame,
  type V3,
  type VisibilityState,
} from './contracts.js';
import { combineCoverage, EXPOSED, HAIR_EXTENT, hairContainment, type CoverageMap, type HairContainment } from './coverage.js';
import { COMPONENT_REGIONS } from './regions.js';
import type { WornItem } from './contracts.js';

// ---------------------------------------------------------------------------------------------------------------
// Vector helpers (local: the engine stays independent of renderer maths)

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: readonly number[], k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: readonly number[]): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: readonly number[]): V3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const DEG = Math.PI / 180;

/** A bone frame from a row-major 4×4 world matrix (columns = axes, translation in m[3], m[7], m[11]). */
export function frameFromMatrix(m: ArrayLike<number>, o = 0): RigidFrame {
  return {
    origin: [m[o + 3], m[o + 7], m[o + 11]],
    x: norm([m[o + 0], m[o + 4], m[o + 8]]),
    y: norm([m[o + 1], m[o + 5], m[o + 9]]),
    z: norm([m[o + 2], m[o + 6], m[o + 10]]),
  };
}

/** A bone frame from a motion-engine world transform (src/engines/motion/skeleton.ts worldTransforms). */
export function frameFromXform(x: Xform): RigidFrame {
  return { origin: [...x.t] as V3, x: qRotate(x.q, [1, 0, 0]), y: qRotate(x.q, [0, 1, 0]), z: qRotate(x.q, [0, 0, 1]) };
}

/** Named bone frames from motion-engine world transforms (names: skeleton bone names). */
export function framesFromWorld(bones: readonly string[], world: readonly Xform[], names?: readonly string[]): Record<string, RigidFrame> {
  const want = names ? new Set(names) : null;
  const out: Record<string, RigidFrame> = {};
  bones.forEach((b, i) => {
    if (!want || want.has(b)) out[b] = frameFromXform(world[i]);
  });
  return out;
}

export const toWorld = (f: RigidFrame, p: readonly number[]): V3 => add(f.origin, add(add(mul(f.x, p[0]), mul(f.y, p[1])), mul(f.z, p[2])));
export const dirToWorld = (f: RigidFrame, d: readonly number[]): V3 => norm(add(add(mul(f.x, d[0]), mul(f.y, d[1])), mul(f.z, d[2])));
export const toLocal = (f: RigidFrame, p: readonly number[]): V3 => {
  const v = sub(p, f.origin);
  return [dot(v, f.x), dot(v, f.y), dot(v, f.z)];
};

// ---------------------------------------------------------------------------------------------------------------
// Proxies

/** A ComponentProxy with the parameters of its visibility test (an engine-local extension of the contract). */
export interface DetailProxy extends ComponentProxy {
  /** name of the part for reports (eye.L, crown, arm.R …) */
  part: string;
  /** share of the component this proxy stands for (the component's fraction is the weighted mean); default equal */
  weight?: number;
  /** back-facing (or, for the mouth interior, occluded by the cheeks) beyond this angle between `facing` and the camera */
  facingLimitDeg?: number;
  /** below the limit, the visible fraction falls linearly to 0 over this many degrees */
  facingFadeDeg?: number;
  /** inside the mouth: hidden by the lips while the jaw is closed, by the cheeks beyond the facing limit */
  interior?: boolean;
  /** hair tail: the part of the hair that can emerge below a helmet or hood rim */
  hairCrown?: boolean;
  /** bone whose frame orients `facing` (default `bone`): the eyes face along their own bone (gaze) */
  facingBone?: string;
  /** `facing` in the frame of `bone` when `facingBone` has no frame */
  facingFallback?: V3;
  /** used when `bone` has no frame (a shot that gives only the head): the same proxy on another bone */
  fallback?: { bone: string; center: V3; facing?: V3; facingUp?: V3 };
  /**
   * anisotropic facing cone: `facingUp` (frame of the facing bone, roughly perpendicular to `facing`) names the upper
   * side; a camera on the opposite side is judged against `facingLimitDownDeg` instead of `facingLimitDeg` (elliptical)
   */
  facingUp?: V3;
  facingLimitDownDeg?: number;
}

const r3 = (x: number, y: number, z: number): V3 => [x, y, z];
const FWD: V3 = [1, 0, 0];
const flipZ = (v: V3): V3 => [v[0], v[1], -v[2]];
const mirror = (p: DetailProxy, part: string, regions: DetailProxy['regions']): DetailProxy => ({
  ...p,
  part,
  regions,
  center: flipZ(p.center),
  ...(p.facing && !p.facingBone ? { facing: flipZ(p.facing) } : {}),
  ...(p.facingBone ? { facingBone: p.facingBone.replace(/\.L$/, '.R') } : {}),
  ...(p.facingFallback ? { facingFallback: flipZ(p.facingFallback) } : {}),
});

/** Distance of the left eye bone's head from the head joint on e2e-01 (m): the reference of the head scale. */
export const REFERENCE_EYE_OFFSET = 0.0934;

const EYE_L: DetailProxy = {
  component: 'eyes',
  part: 'eye.L',
  regions: ['eye.L'],
  bone: 'head',
  center: r3(0.0845, 0.0383, -0.0299),
  radius: 0.019,
  // the eye bone's +y is the gaze (pose-bone axes of the MakeHuman eye bones)
  facingBone: 'eye.L',
  facing: [0, 1, 0],
  facingFallback: FWD,
  facingLimitDeg: 100,
  facingFadeDeg: 25,
};
const BROW_L: DetailProxy = {
  component: 'eyebrows',
  part: 'brow.L',
  regions: ['brows'],
  bone: 'head',
  center: r3(0.0901, 0.0462, -0.0345),
  radius: 0.03,
  facing: norm([1, 0.15, 0]),
  facingLimitDeg: 105,
  facingFadeDeg: 30,
};
const LASH_L: DetailProxy = {
  component: 'eyelashes',
  part: 'lashes.L',
  regions: ['eyelids.L'],
  bone: 'head',
  center: r3(0.0945, 0.0354, -0.0333),
  radius: 0.016,
  facing: FWD,
  facingLimitDeg: 100,
  facingFadeDeg: 25,
};
const EAR_L: DetailProxy = {
  component: 'ears',
  part: 'ear.L',
  regions: ['ears'],
  bone: 'head',
  center: r3(0.002, 0.0175, -0.0742),
  radius: 0.051,
  facing: norm([0.2, 0, -1]),
  facingLimitDeg: 100,
  facingFadeDeg: 30,
};

/**
 * Hair proxies of a style, in the head-bone frame: the crown (whole hair, seen from every side, the part that can
 * emerge below a rim) and the fringe (front hair on the hairline, facing forward: seen through a clear visor from the
 * front only). short and ponytail are measured (bounding box centre and largest distance of App_short02 on e2e-01 and
 * App_ponytail01 on e2e-01-field, neutral and jaw22 states); the other styles are derived from HAIR_EXTENT with the
 * measured short02 width (radius = √(half height² + 0.085²)).
 */
export function hairProxies(style: HairStyle): DetailProxy[] {
  const measured: Partial<Record<HairStyle, { center: V3; radius: number }>> = {
    short: { center: r3(0.0119, 0.0635, 0.0033), radius: 0.131 },
    ponytail: { center: r3(-0.045, -0.0283, 0.0009), radius: 0.216 },
  };
  const e = HAIR_EXTENT[style];
  const m = measured[style] ?? { center: r3(0.01, (e.crown - e.drop) / 2, 0), radius: Math.round(Math.hypot((e.crown + e.drop) / 2, 0.085) * 1000) / 1000 };
  return [
    { component: 'hair', part: 'crown', regions: ['scalp'], bone: 'head', center: m.center, radius: m.radius, weight: 0.75, hairCrown: true },
    {
      component: 'hair',
      part: 'fringe',
      regions: ['hairline'],
      bone: 'head',
      center: r3(0.0904, 0.0849, 0.0045),
      radius: 0.088,
      facing: norm([1, 0.3, 0]),
      facingLimitDeg: 110,
      facingFadeDeg: 30,
      weight: 0.25,
    },
  ];
}

/**
 * Head proxies, measured on output/_detail/head/e2e-01.json (fae.character-detail.head-export/1, exporter 1.0.0,
 * body e2e-01-standard, neutral + jaw22 states, head-bone frame): centre = centre of the bounding box of the component's
 * vertices, radius = their largest distance from it, rounded up to 1 mm. The skin of the head export is split by
 * position (ears: |z| > 62 mm, −35 < x < 35 mm, −35 < y < 60 mm; face: every face-muscle-weighted vertex plus head
 * vertices with x > 35 mm and y < 85 mm; scalp: the other head vertices above y = −50 mm). The oral cavity has no mesh:
 * its proxy is the teeth's sphere (it encloses the tongue). Facing directions and limits are anatomical choices, not
 * measurements: they are what compareGroundTruth judges. tests/fixtures/character-detail/visibility-proxies.json holds
 * sampled vertices of all five exports to test these numbers.
 */
export const HEAD_PROXIES: readonly DetailProxy[] = [
  {
    component: 'face-skin',
    part: 'face',
    regions: [...COMPONENT_REGIONS['face-skin']],
    bone: 'head',
    center: r3(0.0649, -0.0056, 0),
    radius: 0.114,
    facing: FWD,
    facingLimitDeg: 110,
    facingFadeDeg: 30,
  },
  { component: 'scalp', part: 'scalp', regions: ['scalp'], bone: 'head', center: r3(0.0039, 0.0509, 0), radius: 0.113, weight: 0.8 },
  {
    component: 'scalp',
    part: 'hairline',
    regions: ['hairline'],
    bone: 'head',
    center: r3(0.0665, 0.0566, 0),
    radius: 0.113,
    facing: norm([1, 0.5, 0]),
    facingLimitDeg: 110,
    facingFadeDeg: 30,
    weight: 0.2,
  },
  EAR_L,
  mirror(EAR_L, 'ear.R', ['ears']),
  EYE_L,
  mirror(EYE_L, 'eye.R', ['eye.R']),
  BROW_L,
  mirror(BROW_L, 'brow.R', ['brows']),
  LASH_L,
  mirror(LASH_L, 'lashes.R', ['eyelids.R']),
  { component: 'teeth', part: 'teeth', regions: ['mouth-interior'], bone: 'head', center: r3(0.0471, -0.0427, 0), radius: 0.059, facing: FWD, facingLimitDeg: 65, facingFadeDeg: 15, interior: true },
  {
    component: 'tongue',
    part: 'tongue',
    regions: ['mouth-interior'],
    // on the jaw bone: it opens with the jaw (jaw-bone x points back and down, so −x is up and forward; +y runs
    // from the jaw joint to the chin, so −y is the upper side). The lower incisors and lip hide it from below: the
    // cone is 33° towards the chin and 60° elsewhere. Calibrated on e2e-01 (from below it is hidden 37° off its
    // opening at jaw 22° and seen 29° off at jaw 30°; from three-quarter it is seen 40° off); e2e-02/03 are held out.
    bone: 'jaw',
    center: r3(-0.0036, 0.0603, 0),
    radius: 0.049,
    facing: [-1, 0, 0],
    facingUp: [0, -1, 0],
    facingLimitDownDeg: 33,
    fallback: { bone: 'head', center: r3(0.0467, -0.0423, 0), facing: norm([1, 0.6, 0]), facingUp: norm([-0.6, 1, 0]) },
    facingLimitDeg: 60,
    facingFadeDeg: 15,
    interior: true,
  },
  {
    component: 'oral-cavity',
    part: 'oral-cavity',
    regions: ['mouth-interior'],
    bone: 'head',
    center: r3(0.0471, -0.0427, 0),
    radius: 0.059,
    facing: FWD,
    facingLimitDeg: 60,
    facingFadeDeg: 15,
    interior: true,
  },
];

/**
 * Body proxies, from the rest pose of tests/fixtures/motion/makehuman-rig.json (body e2e-01-standard, bone-local):
 * trunk = spine05 head to neck01 head (+0.17 m for the body's half width), pelvis = between the hips (+0.15 m), arm =
 * shoulder to wrist (+0.06 m), leg = hip to ankle (+0.09 m), hand = wrist to the middle finger tip (radius 0.11 m, a
 * hand is ~0.19 m long), foot = ankle to the ball of the foot (radius 0.14 m, a foot is ~0.26 m long). Clothing uses
 * the same spheres (GARMENT_PROXIES), only for the body parts a worn garment covers (itemProxies); it has no regions:
 * it is a coverer, nothing the engine tracks covers it.
 */
const TRUNK = { bone: 'spine03', center: r3(0.033, 0.127, 0), radius: 0.447 };
const PELVIS = { bone: 'spine05', center: r3(-0.013, -0.006, 0), radius: 0.256 };
const ARM = (s: 'L' | 'R') => ({ bone: `upperarm01.${s}`, center: r3(0.096, 0.216, s === 'L' ? 0.007 : -0.007), radius: 0.296 });
const LEG = (s: 'L' | 'R') => ({ bone: `upperleg01.${s}`, center: r3(0.126, 0.405, s === 'L' ? -0.048 : 0.048), radius: 0.517 });
export const BODY_PROXIES: readonly DetailProxy[] = [
  { component: 'body-skin', part: 'trunk', regions: ['neck', 'shoulders', 'torso'], ...TRUNK, weight: 0.3 },
  { component: 'body-skin', part: 'pelvis', regions: ['pelvis'], ...PELVIS, weight: 0.1 },
  { component: 'body-skin', part: 'arm.L', regions: ['upper-arms', 'forearms'], ...ARM('L'), weight: 0.1 },
  { component: 'body-skin', part: 'arm.R', regions: ['upper-arms', 'forearms'], ...ARM('R'), weight: 0.1 },
  { component: 'body-skin', part: 'leg.L', regions: ['thighs', 'shins'], ...LEG('L'), weight: 0.2 },
  { component: 'body-skin', part: 'leg.R', regions: ['thighs', 'shins'], ...LEG('R'), weight: 0.2 },
  { component: 'hands', part: 'hand.L', regions: ['hands'], bone: 'wrist.L', center: r3(-0.012, 0.084, -0.007), radius: 0.11 },
  { component: 'hands', part: 'hand.R', regions: ['hands'], bone: 'wrist.R', center: r3(-0.012, 0.084, 0.007), radius: 0.11 },
  { component: 'feet', part: 'foot.L', regions: ['feet'], bone: 'foot.L', center: r3(-0.011, 0.076, -0.006), radius: 0.14 },
  { component: 'feet', part: 'foot.R', regions: ['feet'], bone: 'foot.R', center: r3(-0.011, 0.076, 0.006), radius: 0.14 },
];

/**
 * Clothing proxies of a garment, per body part, with the canonical regions that put a part under a garment: a garment
 * whose `covers` include any of them is drawn on that part (a vest: trunk only; trousers: both legs).
 */
export const GARMENT_PROXIES: ReadonlyArray<{ proxy: DetailProxy; on: readonly DetailRegion[] }> = [
  { proxy: { component: 'clothing', part: 'trunk', regions: [], ...TRUNK, weight: 0.4 }, on: ['neck', 'shoulders', 'torso', 'pelvis'] },
  { proxy: { component: 'clothing', part: 'arm.L', regions: [], ...ARM('L'), weight: 0.1 }, on: ['upper-arms', 'forearms'] },
  { proxy: { component: 'clothing', part: 'arm.R', regions: [], ...ARM('R'), weight: 0.1 }, on: ['upper-arms', 'forearms'] },
  { proxy: { component: 'clothing', part: 'leg.L', regions: [], ...LEG('L'), weight: 0.2 }, on: ['thighs', 'shins'] },
  { proxy: { component: 'clothing', part: 'leg.R', regions: [], ...LEG('R'), weight: 0.2 }, on: ['thighs', 'shins'] },
];

/** Head and body proxies with short hair (the MakeHuman head and body of e2e-01). */
export const DEFAULT_PROXIES: readonly DetailProxy[] = [...HEAD_PROXIES, ...hairProxies('short'), ...BODY_PROXIES];

/**
 * Proxies of worn items (component equipment, accessories or clothing; no regions: they are the coverers). The helmet
 * sphere is measured (Eq_helmet_shell + Eq_helmet_visor of e2e-01-helmet: centre (15, 51, 0) mm, radius 169 mm); the
 * others are estimates around the same head. Garments add the GARMENT_PROXIES of the body parts they cover, each part
 * once however many garments cover it; with no garment there is no clothing on the body.
 */
export function itemProxies(items: readonly WornItem[]): DetailProxy[] {
  const out: DetailProxy[] = [];
  const garmentCovers = new Set<string>();
  for (const it of items) {
    const head = (component: DetailComponent, center: V3, radius: number): DetailProxy => ({ component, part: it.id, regions: [], bone: 'head', center, radius });
    switch (it.kind) {
      case 'helmet':
        out.push(head('equipment', r3(0.0149, 0.0508, 0), 0.169));
        break;
      case 'mask':
        out.push(head('equipment', r3(0.1, -0.03, 0), 0.07));
        break;
      case 'glasses':
        out.push(head('accessories', r3(0.1, 0.038, 0), 0.08));
        break;
      case 'hood':
        out.push(head('clothing', it.up === false ? r3(-0.08, -0.12, 0) : r3(0.0, 0.05, 0), 0.17));
        break;
      case 'hat':
        out.push(head('clothing', r3(0.0, 0.12, 0), 0.16));
        break;
      case 'gloves':
        for (const p of BODY_PROXIES.filter((x) => x.component === 'hands')) out.push({ ...p, component: 'clothing', part: `${it.id}.${p.part}`, regions: [] });
        break;
      case 'boots':
        for (const p of BODY_PROXIES.filter((x) => x.component === 'feet')) out.push({ ...p, component: 'clothing', part: `${it.id}.${p.part}`, regions: [] });
        break;
      case 'garment':
        for (const r of it.covers ?? []) garmentCovers.add(r);
        break;
    }
  }
  for (const g of GARMENT_PROXIES) if (g.on.some((r) => garmentCovers.has(r))) out.push({ ...g.proxy });
  return out;
}

/** Head scale of a character relative to e2e-01: the distance of the left eye bone from the head joint, or 1. */
export function headScaleFromBones(bones: Readonly<Record<string, RigidFrame>>): number {
  const h = bones.head;
  const e = bones['eye.L'];
  if (!h || !e) return 1;
  return len(sub(e.origin, h.origin)) / REFERENCE_EYE_OFFSET;
}

/** Bones of the head whose proxies scale with the head. */
export const HEAD_BONES: readonly string[] = ['head', 'jaw', 'eye.L', 'eye.R'];

/** Proxies on the head's bones scaled about their joint (centre and radius); others unchanged. */
export function scaleHeadProxies(proxies: readonly DetailProxy[], s: number): DetailProxy[] {
  if (s === 1) return [...proxies];
  return proxies.map((p) =>
    HEAD_BONES.includes(p.bone) ? { ...p, center: mul(p.center, s), radius: p.radius * s, ...(p.fallback ? { fallback: { ...p.fallback, center: mul(p.fallback.center, s) } } : {}) } : p,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Camera

export interface SphereProjection {
  /** projected diameter of the bounding sphere (px, vertical) */
  screenPx: number;
  /** share of the projected disc inside the viewport (bounding-square overlap), 0..1 */
  inView: number;
  /** distance from the camera along its view axis (m) */
  depth: number;
  distance: number;
}

export interface CameraBasis {
  position: V3;
  forward: V3;
  right: V3;
  up: V3;
  tanV: number;
  tanH: number;
}

export function cameraBasis(c: DetailCamera): CameraBasis {
  const forward = norm(sub(c.target, c.position));
  if (len(forward) === 0) throw new Error('visibility: camera position equals its target');
  let right = cross(forward, [0, 0, 1]);
  if (len(right) < 1e-6) right = cross(forward, [0, 1, 0]);
  right = norm(right);
  const up = cross(right, forward);
  const tanV = Math.tan((c.fovYDeg * DEG) / 2);
  return { position: [...c.position] as V3, forward, right, up, tanV, tanH: tanV * (c.width / c.height) };
}

/** Projection of a sphere: screen size, share inside the viewport. */
export function projectSphere(cam: DetailCamera, center: V3, radius: number, basis = cameraBasis(cam), near = 0.01): SphereProjection {
  const v = sub(center, basis.position);
  const distance = len(v);
  const depth = dot(v, basis.forward);
  if (distance <= radius) return { screenPx: cam.height * 10, inView: 1, depth, distance };
  if (depth + radius <= near) return { screenPx: 0, inView: 0, depth, distance };
  const angular = Math.tan(Math.asin(Math.min(1, radius / distance)));
  const screenPx = Math.min(cam.height * 10, (cam.height * angular) / basis.tanV);
  const d = Math.max(depth, near);
  const cx = dot(v, basis.right) / (d * basis.tanH);
  const cy = dot(v, basis.up) / (d * basis.tanV);
  const rx = angular / basis.tanH;
  const ry = angular / basis.tanV;
  const ox = Math.max(0, Math.min(1, cx + rx) - Math.max(-1, cx - rx)) / (2 * rx);
  const oy = Math.max(0, Math.min(1, cy + ry) - Math.max(-1, cy - ry)) / (2 * ry);
  const behind = depth < radius ? clamp01((depth + radius) / (2 * radius)) : 1;
  return { screenPx, inView: clamp01(ox * oy * behind), depth, distance };
}

// ---------------------------------------------------------------------------------------------------------------
// Occluders

/** Light passing an occluder: its transmission (0 = opaque … 1 = no occlusion). The occluder must be valid. */
export const occluderPass = (o: Occluder): number => o.transmission;

const finite3 = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** Refuse an occluder that cannot be evaluated (nothing is clamped or defaulted). */
export function validateOccluder(o: Occluder): void {
  const bad: string[] = [];
  if (typeof o.id !== 'string' || !o.id) bad.push('id');
  if (!finite3(o.center)) bad.push(`center ${JSON.stringify(o.center)}`);
  if (typeof o.radius !== 'number' || !Number.isFinite(o.radius) || o.radius <= 0) bad.push(`radius ${o.radius}`);
  if (typeof o.transmission !== 'number' || !(o.transmission >= 0 && o.transmission <= 1)) bad.push(`transmission ${o.transmission} (0 = opaque … 1 = clear)`);
  if (bad.length) throw new Error(`visibility: invalid occluder ${o.id}: ${bad.join(', ')}`);
}

/** Does the segment a→b pass through the sphere (strictly between its ends)? */
export function segmentHitsSphere(a: V3, b: V3, c: V3, r: number): boolean {
  const d = sub(b, a);
  const f = sub(a, c);
  const A = dot(d, d);
  const B = 2 * dot(f, d);
  const C = dot(f, f) - r * r;
  const disc = B * B - 4 * A * C;
  if (disc < 0 || A === 0) return false;
  const s = Math.sqrt(disc);
  const t1 = (-B - s) / (2 * A);
  const t2 = (-B + s) / (2 * A);
  return t2 > 1e-6 && t1 < 1 - 1e-6;
}

/**
 * Rays from the camera to points of a proxy's visible disc (a deterministic Fibonacci pattern on the disc through its
 * centre, perpendicular to the view): the share that arrives clear, through transparent occluders only, or blocked.
 */
export function occlusionSamples(camPos: V3, center: V3, radius: number, occluders: readonly Occluder[], n = 24): { clear: number; through: number; blocked: number; transmission: number } {
  if (!occluders.length) return { clear: 1, through: 0, blocked: 0, transmission: 1 };
  const view = norm(sub(center, camPos));
  let u = cross(view, [0, 0, 1]);
  if (len(u) < 1e-6) u = cross(view, [0, 1, 0]);
  u = norm(u);
  const w = cross(u, view);
  const golden = Math.PI * (3 - Math.sqrt(5));
  let clear = 0;
  let through = 0;
  let tsum = 0;
  for (let i = 0; i < n; i++) {
    const rr = radius * 0.9 * Math.sqrt((i + 0.5) / n);
    const th = i * golden;
    const p = add(center, add(mul(u, rr * Math.cos(th)), mul(w, rr * Math.sin(th))));
    let pass = 1;
    let hit = false;
    for (const o of occluders) {
      if (segmentHitsSphere(camPos, p, o.center, o.radius)) {
        hit = true;
        pass *= occluderPass(o);
        if (pass === 0) break;
      }
    }
    if (!hit || pass >= 1) clear++;
    else if (pass > 0) {
      through++;
      tsum += pass;
    }
  }
  return { clear: clear / n, through: through / n, blocked: (n - clear - through) / n, transmission: through ? tsum / through : 1 };
}

// ---------------------------------------------------------------------------------------------------------------
// Visibility

export const VISIBILITY_DEFAULTS = {
  /** projected diameter below which a component is subpixel */
  subpixelPx: 1,
  /** visible fraction below which a visible component is partial */
  partialBelow: 0.95,
  /** visible fraction below which a component counts as hidden (and is reported occluded) */
  hiddenBelow: 0.02,
  /** jaw opening at or below which the lips close the mouth (degrees) */
  mouthClosedDeg: 2,
  /** jaw opening at which the mouth interior is fully exposed (degrees; ground truth: the teeth are seen from 8°) */
  mouthOpenDeg: 8,
  /** rays per proxy for sphere occluders */
  raySamples: 24,
  /** near clip (m) */
  near: 0.01,
  /** share of the scalp a hair item hides, per style (estimates; the appearance gate requires ≥ 0.6 scalp coverage) */
  scalpCover: { buzz: 0.5, short: 0.9, bob: 0.95, ponytail: 0.9, long: 0.95, afro: 1, braid: 0.9 } as Record<HairStyle, number>,
};
export type VisibilityOptions = typeof VISIBILITY_DEFAULTS;

export interface VisibilityInput {
  camera: DetailCamera;
  bones: Readonly<Record<string, RigidFrame>>;
  /** default: DEFAULT_PROXIES with the hair proxies of `hair.style` and the proxies of `items` */
  proxies?: readonly DetailProxy[];
  /** worn items (combined here) — or a combined `coverage` */
  items?: readonly WornItem[];
  coverage?: CoverageMap;
  /** the hair item; null or absent: the character has no hair (the hair component is not reported) */
  hair?: { style: HairStyle } | null;
  occluders?: readonly Occluder[];
  /** jaw opening (degrees, 0 = closed) */
  jawDeg?: number;
  /** components to report (default: every component that has a proxy) */
  components?: readonly DetailComponent[];
  /** relevance given by the caller (shot.ts sets `future`); merged over the defaults */
  relevance?: Partial<Record<DetailComponent, Partial<Relevance>>>;
  /** direction towards the key light (world); with it, hidden components that shadow a visible one get relevance.shadow */
  lightDirection?: V3;
  /** scale of the head proxies: a number, or 'auto' (from the eye bone, headScaleFromBones) */
  headScale?: number | 'auto';
  options?: Partial<VisibilityOptions>;
}

const NO_RELEVANCE: Relevance = { shadow: false, reflection: false, simulation: false, future: false };

/** The visible states (drawn), the rest are hidden. */
export const VISIBLE_STATES: readonly VisibilityState[] = ['visible', 'partial', 'through-transparent'];
export const isVisibleState = (s: VisibilityState): boolean => VISIBLE_STATES.includes(s);
/** Precedence of the hidden states (contracts.ts): the first that applies wins. */
export const STATE_PRECEDENCE: readonly VisibilityState[] = ['off-screen', 'contained', 'occluded', 'back-facing', 'subpixel', 'through-transparent', 'partial', 'visible'];

interface ProxyResult {
  part: string;
  state: VisibilityState;
  clear: number;
  through: number;
  transmission: number;
  screenPx: number;
  weight: number;
  center: V3;
  radius: number;
  /** hidden inside something that casts the shadow in its place (an opaque cover, the closed mouth) */
  enclosed: boolean;
  reasons: string[];
}

interface CoverShares {
  clear: number;
  through: number;
  transmission: number;
  contained: boolean;
  allOpaque: boolean;
  reasons: string[];
}

function coverShares(p: DetailProxy, cov: CoverageMap, hc: HairContainment | null, scalpCover: number): CoverShares {
  const reasons: string[] = [];
  if (!p.regions.length) return { clear: 1, through: 0, transmission: 1, contained: false, allOpaque: false, reasons };
  let clear = 0;
  let through = 0;
  let tsum = 0;
  let containedAll = true;
  let opaqueAll = true;
  for (const r of p.regions) {
    const c: RegionCoverage = cov[r] ?? EXPOSED;
    if (c.state === 'covered-opaque') {
      if (!c.contains) containedAll = false;
      continue;
    }
    containedAll = false;
    opaqueAll = false;
    if (c.state === 'covered-transparent') {
      through += 1;
      tsum += c.transmission;
    } else if (c.state === 'partial') {
      // the uncovered share, seen directly or through a transparent cover over it (RegionCoverage.transmission)
      const open = 1 - c.fraction;
      if (c.transmission >= 1) clear += open;
      else {
        through += open;
        tsum += open * c.transmission;
      }
    } else clear += 1;
  }
  const n = p.regions.length;
  let s: CoverShares = { clear: clear / n, through: through / n, transmission: through ? tsum / through : 1, contained: containedAll, allOpaque: opaqueAll, reasons };
  const covered = p.regions.filter((r) => (cov[r] ?? EXPOSED).state !== 'exposed');
  if (covered.length) reasons.push(`${p.part}: ${covered.map((r) => `${r} ${cov[r].state}${cov[r].contains ? ' (contained)' : ''}`).join(', ')}`);
  // hair below a helmet or hood rim
  if (p.hairCrown && hc && hc.contained && hc.emergentFraction > 0) {
    const e = hc.emergentFraction;
    s = { ...s, clear: s.clear * (1 - e) + e, through: s.through * (1 - e), contained: false, allOpaque: false };
    reasons.push(...hc.reasons);
  }
  // the scalp under a hair item that is not itself contained
  if (p.component === 'scalp' && scalpCover > 0 && !s.contained) {
    s = { ...s, clear: s.clear * (1 - scalpCover), through: s.through * (1 - scalpCover) };
    reasons.push(`scalp: ${(scalpCover * 100).toFixed(0)} % hidden under the hair`);
  }
  return s;
}

function proxyVisibility(p0: DetailProxy, ctx: Ctx): ProxyResult {
  let p = p0;
  if (!ctx.bones[p.bone] && p.fallback) {
    const { fallback, ...rest } = p;
    p = { ...rest, bone: fallback.bone, center: fallback.center, ...(fallback.facing ? { facing: fallback.facing } : {}), ...(fallback.facingUp ? { facingUp: fallback.facingUp } : {}) };
  }
  const frame = ctx.bones[p.bone];
  if (!frame) throw new Error(`visibility: no frame for bone "${p.bone}" (proxy ${p.component}/${p.part})`);
  const o = ctx.opts;
  const center = toWorld(frame, p.center);
  const proj = projectSphere(ctx.camera, center, p.radius, ctx.basis, o.near);
  const reasons: string[] = [];
  const base = { part: p.part, screenPx: proj.screenPx, weight: p.weight ?? 1, center, radius: p.radius, enclosed: false };
  const hidden = (state: VisibilityState, why: string, enclosed = false): ProxyResult => ({ ...base, state, clear: 0, through: 0, transmission: 1, enclosed, reasons: [...reasons, why] });
  const cs = coverShares(p, ctx.coverage, p.component === 'hair' ? ctx.hairContainment : null, p.component === 'scalp' ? ctx.scalpCover : 0);
  // the mouth interior behind lips that are closed or barely parted is sealed (it casts no shadow of its own), wherever
  // the camera is: decided before the frustum test
  const mouthOpen = p.interior ? mouthOpening(ctx.jawDeg, o) : 1;
  const lipsSealed = !!p.interior && mouthOpen < o.hiddenBelow;
  if (proj.inView <= 0) return hidden('off-screen', `${p.part}: outside the frustum`, cs.contained || cs.allOpaque || lipsSealed);
  reasons.push(...cs.reasons);
  if (cs.contained) return hidden('contained', `${p.part}: enclosed by a worn item`, true);
  if (cs.allOpaque) return hidden('occluded', `${p.part}: covered by an opaque item`, true);
  // facing (the mouth interior: lips and cheeks)
  let facing = 1;
  let angle = 0;
  if (p.facing) {
    const fb = p.facingBone ? ctx.bones[p.facingBone] : undefined;
    const f = fb ? dirToWorld(fb, p.facing) : p.facingBone ? dirToWorld(frame, p.facingFallback ?? p.facing) : dirToWorld(frame, p.facing);
    const toCam = norm(sub(ctx.camera.position, center));
    const lim = p.facingLimitDeg ?? 100;
    const fade = p.facingFadeDeg ?? 25;
    angle = Math.acos(Math.max(-1, Math.min(1, dot(f, toCam)))) / DEG;
    if (p.facingUp && p.facingLimitDownDeg !== undefined) {
      // elliptical cone: the angle towards `facingUp`'s opposite side is judged against the down limit
      const upW = fb ? dirToWorld(fb, p.facingUp) : dirToWorld(frame, p.facingUp);
      const u = norm(sub(upW, mul(f, dot(upW, f))));
      const l = cross(f, u);
      const a = dot(toCam, f);
      const sag = Math.atan2(dot(toCam, u), a) / DEG;
      const lat = Math.atan2(dot(toCam, l), a) / DEG;
      const limS = sag < 0 ? p.facingLimitDownDeg : lim;
      angle = Math.hypot(sag / limS, lat / lim) * lim;
    }
    facing = clamp01((lim - angle) / fade);
  }
  let mouth = 1;
  if (p.interior) {
    const jaw = ctx.jawDeg;
    if (jaw <= o.mouthClosedDeg) return hidden('occluded', `${p.part}: lips closed (jaw ${jaw.toFixed(1)}° ≤ ${o.mouthClosedDeg}°)`, true);
    mouth = mouthOpen;
    if (facing <= 0) return hidden('occluded', `${p.part}: cheeks and lips hide the mouth interior ${angle.toFixed(0)}° off its opening (limit ${p.facingLimitDeg ?? 100}°)`, true);
    // sealed wherever the camera is: before the occluder, back-facing and subpixel tests (engine 0.1.0 let a far camera report
    // the sealed interior as subpixel and not enclosed)
    if (lipsSealed) return hidden('occluded', `${p.part}: lips barely parted (opening ${(mouth * 100).toFixed(1)} % < ${(o.hiddenBelow * 100).toFixed(0)} %, jaw ${jaw.toFixed(1)}°)`, true);
    if (mouth < 1) reasons.push(`${p.part}: mouth opening ${(mouth * 100).toFixed(0)} % (jaw ${jaw.toFixed(1)}°)`);
  }
  const occ = occlusionSamples(ctx.camera.position, center, p.radius, ctx.occluders, o.raySamples);
  if (occ.clear + occ.through <= 1 - 0.98) return hidden('occluded', `${p.part}: ${(occ.blocked * 100).toFixed(0)} % of rays blocked by occluders`);
  if (occ.blocked > 0 || occ.through > 0) reasons.push(`${p.part}: occluders block ${(occ.blocked * 100).toFixed(0)} %, ${(occ.through * 100).toFixed(0)} % seen through`);
  // occluded precedes back-facing and subpixel (STATE_PRECEDENCE): the share left by the covers and the occluders alone
  const unhidden = (cs.clear * (occ.clear + occ.through) + cs.through * (occ.clear + occ.through)) * mouth;
  if (unhidden < o.hiddenBelow) return hidden('occluded', `${p.part}: ${(unhidden * 100).toFixed(1)} % left by covers and occluders`);
  if (p.facing && facing <= 0) return hidden('back-facing', `${p.part}: faces ${angle.toFixed(0)}° away from the camera (limit ${p.facingLimitDeg ?? 100}°)`);
  if (proj.screenPx < o.subpixelPx) return hidden('subpixel', `${p.part}: ${proj.screenPx.toFixed(2)} px`);
  const k = proj.inView * facing * mouth;
  if (proj.inView < 1) reasons.push(`${p.part}: ${(proj.inView * 100).toFixed(0)} % inside the frame`);
  if (facing < 1) reasons.push(`${p.part}: ${angle.toFixed(0)}° off-axis`);
  const clear = k * cs.clear * occ.clear;
  const through = k * (cs.through * (occ.clear + occ.through) + cs.clear * occ.through);
  // mean transmission over the rays that reach the part through something: through the cover (then past the
  // occluders, clear or see-through) or through an occluder alone. Rays an opaque occluder blocks lower only the visible
  // fraction (engine 0.1.0 also multiplied the cover term by the unblocked share, so blocking lowered the transmission)
  const transmission =
    through > 0
      ? (cs.through * cs.transmission * (occ.clear + occ.through * occ.transmission) + cs.clear * occ.through * occ.transmission) / (cs.through * (occ.clear + occ.through) + cs.clear * occ.through)
      : 1;
  const total = clear + through;
  if (total < o.hiddenBelow) return hidden('occluded', `${p.part}: ${(total * 100).toFixed(1)} % visible${lipsSealed ? ' (lips barely parted)' : ''}`, lipsSealed);
  const state: VisibilityState = through >= clear ? 'through-transparent' : total < o.partialBelow ? 'partial' : 'visible';
  return { ...base, state, clear, through, transmission, reasons };
}

/** Opening of the lips for the mouth interior, 0..1: 0 at or below mouthClosedDeg, smoothstep up to mouthOpenDeg. */
export function mouthOpening(jawDeg: number, o: Pick<VisibilityOptions, 'mouthClosedDeg' | 'mouthOpenDeg'> = VISIBILITY_DEFAULTS): number {
  if (jawDeg <= o.mouthClosedDeg) return 0;
  const x = clamp01((jawDeg - o.mouthClosedDeg) / (o.mouthOpenDeg - o.mouthClosedDeg));
  return x * x * (3 - 2 * x);
}

interface Ctx {
  camera: DetailCamera;
  basis: CameraBasis;
  bones: Readonly<Record<string, RigidFrame>>;
  coverage: CoverageMap;
  hairContainment: HairContainment | null;
  scalpCover: number;
  occluders: readonly Occluder[];
  jawDeg: number;
  opts: VisibilityOptions;
}

/** Visibility of every component (that has a proxy) in one frame. */
export function componentVisibility(input: VisibilityInput): ComponentVisibility[] {
  const opts: VisibilityOptions = { ...VISIBILITY_DEFAULTS, ...(input.options ?? {}) };
  if (input.jawDeg !== undefined && (typeof input.jawDeg !== 'number' || !Number.isFinite(input.jawDeg))) throw new Error(`visibility: jaw opening ${input.jawDeg} (finite degrees)`);
  for (const o of input.occluders ?? []) validateOccluder(o);
  const items = input.items ?? [];
  const coverage = input.coverage ?? combineCoverage(items);
  const hair = input.hair ?? null;
  let proxies = input.proxies ? [...input.proxies] : [...HEAD_PROXIES, ...(hair ? hairProxies(hair.style) : []), ...BODY_PROXIES, ...itemProxies(items)];
  if (!hair) proxies = proxies.filter((p) => p.component !== 'hair');
  const scale = input.headScale === undefined || input.headScale === 'auto' ? headScaleFromBones(input.bones) : input.headScale;
  proxies = scaleHeadProxies(proxies, scale);
  const ctx: Ctx = {
    camera: input.camera,
    basis: cameraBasis(input.camera),
    bones: input.bones,
    coverage,
    hairContainment: hair ? hairContainment(items, hair.style) : null,
    scalpCover: hair ? opts.scalpCover[hair.style] : 0,
    occluders: input.occluders ?? [],
    jawDeg: input.jawDeg ?? 0,
    opts,
  };
  const wanted = input.components ? DETAIL_COMPONENTS.filter((c) => input.components!.includes(c)) : DETAIL_COMPONENTS;
  const results = new Map<DetailComponent, ProxyResult[]>();
  for (const p of proxies) {
    if (!wanted.includes(p.component)) continue;
    const list = results.get(p.component) ?? [];
    list.push(proxyVisibility(p, ctx));
    results.set(p.component, list);
  }
  const out: ComponentVisibility[] = [];
  for (const c of wanted) {
    const rs = results.get(c);
    if (!rs) continue;
    out.push(combineProxies(c, rs, { ...NO_RELEVANCE, ...(input.relevance?.[c] ?? {}) }, opts));
  }
  if (input.lightDirection) shadowRelevance(out, results, norm(input.lightDirection));
  return out;
}

function combineProxies(component: DetailComponent, rs: ProxyResult[], relevance: Relevance, opts: VisibilityOptions): ComponentVisibility {
  const wsum = rs.reduce((s, r) => s + r.weight, 0) || 1;
  const clear = rs.reduce((s, r) => s + r.weight * r.clear, 0) / wsum;
  const through = rs.reduce((s, r) => s + r.weight * r.through, 0) / wsum;
  const reasons = rs.flatMap((r) => r.reasons);
  const shown = rs.filter((r) => isVisibleState(r.state));
  // the screen size that decides the level is that of the parts actually seen (a hidden hand does not set the level of
  // the visible one); a hidden component keeps the largest size of all its parts (proxy and prewarm decisions)
  const screenPx = Math.max(...(shown.length ? shown : rs).map((r) => r.screenPx));
  const enclosed = !shown.length && rs.every((r) => r.enclosed);
  let state: VisibilityState;
  if (!shown.length) state = STATE_PRECEDENCE.find((s) => rs.some((r) => r.state === s))!;
  else if (through >= clear) state = 'through-transparent';
  else state = clear + through < opts.partialBelow ? 'partial' : 'visible';
  const tw = rs.reduce((s, r) => s + r.weight * r.through, 0);
  const transmission = tw > 0 ? rs.reduce((s, r) => s + r.weight * r.through * r.transmission, 0) / tw : 1;
  return {
    component,
    state,
    visibleFraction: shown.length ? Math.min(1, clear + through) : 0,
    screenPx,
    transmission,
    relevance: { ...relevance },
    ...(enclosed ? { enclosed: true } : {}),
    reasons,
  };
}

/**
 * Approximate shadow relevance: a hidden component whose sphere lies between the key light and a visible component's
 * sphere casts a shadow on it. Parts hidden inside something (an opaque cover, the closed mouth or the cheeks) cast
 * none of their own: the cover or the head casts it in their place. Back-facing and occluded parts do cast (a shadow
 * map sees them from the light).
 */
function shadowRelevance(out: ComponentVisibility[], results: Map<DetailComponent, ProxyResult[]>, light: V3): void {
  const visible = out.filter((v) => isVisibleState(v.state));
  for (const v of out) {
    if (isVisibleState(v.state) || v.state === 'contained' || v.enclosed || v.relevance.shadow) continue;
    const casters = (results.get(v.component) ?? []).filter((c) => !c.enclosed);
    for (const rv of visible) {
      if (rv.component === v.component) continue;
      const receivers = results.get(rv.component) ?? [];
      const hit = casters.some((c) =>
        receivers.some((r) => {
          const d = sub(r.center, c.center);
          const along = dot(d, light);
          if (along >= 0 || len(d) > 2) return false;
          return len(sub(d, mul(light, along))) < c.radius + r.radius;
        }),
      );
      if (hit) {
        v.relevance.shadow = true;
        v.reasons.push(`casts a shadow on ${rv.component} (approximate: sphere test against the key light)`);
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Ground truth: the Blender ray cast of the head export (head_export.py)

/** The subset of fae.character-detail.head-export/1 this module reads. */
export interface HeadExportForVisibility {
  schema: string;
  exporter?: string;
  objects: Record<string, string>;
  static: { skin: { labels: string[] }; eyes?: { side: string[] } };
  states: Array<{
    name: string;
    jaw: number;
    eyeYaw: number;
    eyePitch: number;
    geometry: Record<string, number[]>;
    bones: Record<string, { head: number[]; tail: number[]; matrix: number[] }>;
    visibility: Record<string, { camera: number[]; target: number[]; components: Record<string, { samples: number; visible: number; throughTransparent: number }> }>;
  }>;
  views: Array<{ name: string; azimuth: number; elevation: number; distance: number }>;
}

/** Components of the ground truth and the engine components each stands for. */
export const GT_COMPONENTS = ['teeth', 'tongue', 'eyes', 'brows', 'lashes', 'hair', 'skin'] as const;
export type GtComponent = (typeof GT_COMPONENTS)[number];
export const GT_COMPONENT_MAP: Readonly<Record<GtComponent, readonly DetailComponent[]>> = {
  teeth: ['teeth'],
  tongue: ['tongue'],
  eyes: ['eyes'],
  brows: ['eyebrows'],
  lashes: ['eyelashes'],
  hair: ['hair'],
  skin: ['face-skin', 'scalp', 'ears'],
};

export interface GroundTruthView {
  name: string;
  camera: V3;
  target: V3;
  /** measured share of sampled vertices: [visible, throughTransparent, samples] */
  measured: Partial<Record<GtComponent, [number, number, number]>>;
}
export interface GroundTruthState {
  name: string;
  jaw: number;
  eyeYaw: number;
  eyePitch: number;
  /** pose-bone matrices (row-major 4×4, world) of head, jaw, eye.L and eye.R */
  bones: Record<string, number[]>;
  views: GroundTruthView[];
}
export interface GroundTruthExport {
  id: string;
  hair: string | null;
  /** worn items the export was dressed with (a helmet with a clear visor for e2e-01-helmet) */
  items: WornItem[];
  states: GroundTruthState[];
}
export interface GroundTruthFixture {
  schema: 'fae.character-detail.visibility-groundtruth/1';
  source: string;
  /** camera assumed for screen sizes (the ray cast itself has no field of view) */
  camera: { fovYDeg: number; width: number; height: number };
  exports: GroundTruthExport[];
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

/** The measured fractions, cameras and head frames of one head export (rounded; no geometry). */
export function extractGroundTruth(id: string, ex: HeadExportForVisibility): GroundTruthExport {
  if (ex.schema !== 'fae.character-detail.head-export/1') throw new Error(`visibility: ${id} is not a head export (${ex.schema})`);
  const hairObj = ex.objects.hair ?? null;
  const items: WornItem[] = [];
  if (ex.objects.helmet) items.push({ id: 'helmet', kind: 'helmet', visor: ex.objects.visor ? 'clear' : 'none' });
  return {
    id,
    hair: hairObj ? hairObj.replace(/^App_/, '') : null,
    items,
    states: ex.states.map((s) => ({
      name: s.name,
      jaw: s.jaw,
      eyeYaw: s.eyeYaw,
      eyePitch: s.eyePitch,
      bones: Object.fromEntries(['head', 'jaw', 'eye.L', 'eye.R'].filter((b) => s.bones[b]).map((b) => [b, s.bones[b].matrix.map((x) => round(x, 6))])),
      views: Object.entries(s.visibility).map(([name, v]) => {
        const measured: GroundTruthView['measured'] = {};
        const src: Record<GtComponent, string> = { teeth: 'teeth', tongue: 'tongue', eyes: 'eyes', brows: 'brows', lashes: 'lashes', hair: 'hair', skin: 'skin' };
        for (const g of GT_COMPONENTS) {
          const m = v.components[src[g]];
          if (m) measured[g] = [round(m.visible, 4), round(m.throughTransparent, 4), m.samples];
        }
        return { name, camera: v.camera.map((x) => round(x, 5)) as V3, target: v.target.map((x) => round(x, 5)) as V3, measured };
      }),
    })),
  };
}

export type VisibilityClass = 'hidden' | 'through-transparent' | 'visible';

/**
 * Agreement rule. Measured: hidden ⇔ visible + through < 0.02 (fewer than 2 % of the sampled vertices reached, about
 * 6 of 300: the sampling noise of the ray cast at grazing angles); through-transparent ⇔ not hidden and through >
 * visible; visible otherwise. Predicted: hidden ⇔ off-screen, contained, occluded, back-facing or subpixel;
 * through-transparent ⇔ through-transparent; visible ⇔ visible or partial.
 */
export const AGREEMENT_RULE = { hiddenBelow: 0.02 } as const;

export function measuredClass(visible: number, through: number): VisibilityClass {
  if (visible + through < AGREEMENT_RULE.hiddenBelow) return 'hidden';
  return through > visible ? 'through-transparent' : 'visible';
}

export function predictedClass(states: readonly VisibilityState[]): VisibilityClass {
  const shown = states.filter(isVisibleState);
  if (!shown.length) return 'hidden';
  return shown.every((s) => s === 'through-transparent') ? 'through-transparent' : 'visible';
}

export interface GroundTruthComparison {
  perComponent: Record<GtComponent, { agree: number; total: number; rate: number }>;
  overall: { agree: number; total: number; rate: number };
  disagreements: Array<{
    export: string;
    state: string;
    view: string;
    component: GtComponent;
    measured: VisibilityClass;
    predicted: VisibilityClass;
    visible: number;
    through: number;
    states: string;
  }>;
  /**
   * agreements where the model predicts hidden while the ray cast reached at least one sampled vertex (always below
   * AGREEMENT_RULE.hiddenBelow, or they would be disagreements): the edge of visibility the agreement rule absorbs
   */
  reachedButHidden: Array<{ export: string; state: string; view: string; component: GtComponent; visible: number; through: number }>;
}

/** Predict every export/state/view of a ground-truth fixture and compare with the measured classes. */
export function compareGroundTruth(fx: GroundTruthFixture | { exports: GroundTruthExport[]; camera: GroundTruthFixture['camera'] }): GroundTruthComparison {
  const perComponent = Object.fromEntries(GT_COMPONENTS.map((g) => [g, { agree: 0, total: 0, rate: 0 }])) as GroundTruthComparison['perComponent'];
  const disagreements: GroundTruthComparison['disagreements'] = [];
  const reachedButHidden: GroundTruthComparison['reachedButHidden'] = [];
  for (const ex of fx.exports) {
    const style = ex.hair ? (/^(buzz|short|bob|ponytail|long|afro|braid)/.exec(ex.hair)?.[1] as HairStyle | undefined) : undefined;
    for (const st of ex.states) {
      const bones: Record<string, RigidFrame> = Object.fromEntries(Object.entries(st.bones).map(([b, m]) => [b, frameFromMatrix(m)]));
      for (const v of st.views) {
        const vis = componentVisibility({
          camera: { position: v.camera, target: v.target, ...fx.camera },
          bones,
          proxies: [...HEAD_PROXIES, ...(style ? hairProxies(style) : [])],
          items: ex.items,
          hair: style ? { style } : null,
          jawDeg: st.jaw,
        });
        const byC = new Map(vis.map((x) => [x.component, x]));
        for (const g of GT_COMPONENTS) {
          const m = v.measured[g];
          if (!m) continue;
          const comps = GT_COMPONENT_MAP[g].map((c) => byC.get(c)).filter((x): x is ComponentVisibility => !!x);
          if (!comps.length) continue;
          const mc = measuredClass(m[0], m[1]);
          const pc = predictedClass(comps.map((c) => c.state));
          perComponent[g].total++;
          if (pc === 'hidden' && m[0] + m[1] > 0 && mc === 'hidden') reachedButHidden.push({ export: ex.id, state: st.name, view: v.name, component: g, visible: m[0], through: m[1] });
          if (mc === pc) perComponent[g].agree++;
          else
            disagreements.push({
              export: ex.id,
              state: st.name,
              view: v.name,
              component: g,
              measured: mc,
              predicted: pc,
              visible: m[0],
              through: m[1],
              states: comps.map((c) => `${c.component}:${c.state}`).join(' '),
            });
        }
      }
    }
  }
  let agree = 0;
  let total = 0;
  for (const g of GT_COMPONENTS) {
    const p = perComponent[g];
    p.rate = p.total ? p.agree / p.total : 0;
    agree += p.agree;
    total += p.total;
  }
  return { perComponent, overall: { agree, total, rate: total ? agree / total : 0 }, disagreements, reachedButHidden };
}

// ---------------------------------------------------------------------------------------------------------------
// Proxy fixture: sampled vertices of each component in the head frame

/** Parts of the head export as the proxies split them (see HEAD_PROXIES). */
export function headExportParts(ex: HeadExportForVisibility, stateName: string): Record<string, V3[]> {
  const st = ex.states.find((s) => s.name === stateName);
  if (!st) throw new Error(`visibility: no state ${stateName}`);
  const f = frameFromMatrix(st.bones.head.matrix);
  const pts = (a: number[] | undefined): V3[] => {
    const o: V3[] = [];
    if (!a) return o;
    for (let i = 0; i < a.length; i += 3) o.push(toLocal(f, [a[i], a[i + 1], a[i + 2]]));
    return o;
  };
  const out: Record<string, V3[]> = {};
  const push = (k: string, p: V3) => (out[k] ??= []).push(p);
  const labels = ex.static.skin.labels;
  pts(st.geometry.skin).forEach((p, i) => {
    const l = labels[i];
    if (/^neck/.test(l)) return;
    if (l === 'head' && Math.abs(p[2]) > 0.062 && p[0] > -0.035 && p[0] < 0.035 && p[1] > -0.035 && p[1] < 0.06) return push(p[2] < 0 ? 'ear.L' : 'ear.R', p);
    if (l !== 'head' || (p[0] > 0.035 && p[1] < 0.085)) return push('face', p);
    if (p[1] > -0.05) push('scalp', p);
  });
  const side = ex.static.eyes?.side ?? [];
  pts(st.geometry.eyes).forEach((p, i) => push(side[i] === 'L' ? 'eye.L' : 'eye.R', p));
  for (const [k, name] of [
    ['brows', 'brow'],
    ['lashes', 'lashes'],
  ] as const)
    for (const p of pts(st.geometry[k])) push(`${name}.${p[2] < 0 ? 'L' : 'R'}`, p);
  for (const p of pts(st.geometry.teeth)) push('teeth', p);
  for (const p of pts(st.geometry.tongue)) push('tongue', p);
  if (st.bones.jaw && st.geometry.tongue) {
    const j = frameFromMatrix(st.bones.jaw.matrix);
    const t = st.geometry.tongue;
    for (let i = 0; i < t.length; i += 3) push('tongue@jaw', toLocal(j, [t[i], t[i + 1], t[i + 2]]));
  }
  for (const p of pts(st.geometry.hair)) push('crown', p);
  return out;
}

/** Proxy (component, part) each sampled part of the proxy fixture is judged against. */
export const PROXY_FIXTURE_PARTS: Readonly<Record<string, { component: DetailComponent; part: string }>> = {
  face: { component: 'face-skin', part: 'face' },
  scalp: { component: 'scalp', part: 'scalp' },
  'ear.L': { component: 'ears', part: 'ear.L' },
  'ear.R': { component: 'ears', part: 'ear.R' },
  'eye.L': { component: 'eyes', part: 'eye.L' },
  'eye.R': { component: 'eyes', part: 'eye.R' },
  'brow.L': { component: 'eyebrows', part: 'brow.L' },
  'brow.R': { component: 'eyebrows', part: 'brow.R' },
  'lashes.L': { component: 'eyelashes', part: 'lashes.L' },
  'lashes.R': { component: 'eyelashes', part: 'lashes.R' },
  teeth: { component: 'teeth', part: 'teeth' },
  'tongue@jaw': { component: 'tongue', part: 'tongue' },
  crown: { component: 'hair', part: 'crown' },
};

export interface ProxyFixture {
  schema: 'fae.character-detail.visibility-proxies/1';
  source: string;
  exports: Array<{ id: string; hair: string | null; headScale: number; states: Array<{ name: string; jaw: number; parts: Record<string, number[]> }> }>;
}

/** Sampled vertices (every k-th, at most `perPart`, 0.1 mm) of each proxy part, per export, neutral and widest jaw. */
export function buildProxyFixture(exports: Readonly<Record<string, HeadExportForVisibility>>, perPart = 32): ProxyFixture {
  return {
    schema: 'fae.character-detail.visibility-proxies/1',
    source: 'output/_detail/head/*.json (fae.character-detail.head-export/1), head-bone frame (tongue@jaw: jaw-bone frame), metres',
    exports: Object.entries(exports).map(([id, ex]) => {
      const n = ex.states.find((s) => s.name === 'neutral') ?? ex.states[0];
      const widest = ex.states.reduce((a, b) => (b.jaw > a.jaw ? b : a));
      const bones = Object.fromEntries(Object.entries(n.bones).map(([b, v]) => [b, frameFromMatrix(v.matrix)]));
      return {
        id,
        hair: ex.objects.hair ? ex.objects.hair.replace(/^App_/, '') : null,
        headScale: round(headScaleFromBones(bones), 4),
        states: [n, ...(widest !== n ? [widest] : [])].map((st) => {
          const parts = headExportParts(ex, st.name);
          const sampled: Record<string, number[]> = {};
          for (const k of Object.keys(PROXY_FIXTURE_PARTS)) {
            const P = parts[k];
            if (!P?.length) continue;
            const step = Math.max(1, Math.ceil(P.length / perPart));
            sampled[k] = P.filter((_, i) => i % step === 0).flatMap((p) => p.map((x) => round(x, 4)));
          }
          return { name: st.name, jaw: st.jaw, parts: sampled };
        }),
      };
    }),
  };
}

/** The ground-truth fixture of several exports. */
export function buildGroundTruthFixture(exports: Readonly<Record<string, HeadExportForVisibility>>, camera = { fovYDeg: 40, width: 1080, height: 1920 }): GroundTruthFixture {
  return {
    schema: 'fae.character-detail.visibility-groundtruth/1',
    source: 'output/_detail/head/*.json (fae.character-detail.head-export/1): Blender ray cast per state and view',
    camera,
    exports: Object.entries(exports).map(([id, ex]) => extractGroundTruth(id, ex)),
  };
}

/** Share of a part's sampled points inside its proxy sphere (scaled by the export's head scale), with a tolerance. */
export function proxyContainment(fx: ProxyFixture, tolerance = 0.001): Array<{ export: string; state: string; part: string; inside: number; total: number; worstOutsideMm: number }> {
  const out: Array<{ export: string; state: string; part: string; inside: number; total: number; worstOutsideMm: number }> = [];
  for (const ex of fx.exports) {
    const style = ex.hair ? (/^(buzz|short|bob|ponytail|long|afro|braid)/.exec(ex.hair)?.[1] as HairStyle | undefined) : undefined;
    const proxies = scaleHeadProxies([...HEAD_PROXIES, ...(style ? hairProxies(style) : [])], ex.headScale);
    for (const st of ex.states)
      for (const [k, flat] of Object.entries(st.parts)) {
        const want = PROXY_FIXTURE_PARTS[k];
        const p = proxies.find((x) => x.component === want.component && x.part === want.part);
        if (!p) continue;
        let inside = 0;
        let worst = 0;
        for (let i = 0; i < flat.length; i += 3) {
          const d = Math.hypot(flat[i] - p.center[0], flat[i + 1] - p.center[1], flat[i + 2] - p.center[2]) - p.radius;
          if (d <= tolerance) inside++;
          worst = Math.max(worst, d);
        }
        out.push({ export: ex.id, state: st.name, part: k, inside, total: flat.length / 3, worstOutsideMm: Math.round(Math.max(0, worst) * 1e4) / 10 });
      }
  }
  return out;
}
