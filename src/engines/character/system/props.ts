/**
 * Hand-prop interaction model (docs/character-system/HAND_PROP_INTERACTION.md): how any hand-held object is held,
 * by any character, independent of renderer. The tablet grips (interaction.ts, TABLET_GRIPS) are one instance of it.
 *
 *   PropDefinition  an object: category, collision shape (for contact measurement), mass, grip sites and holds
 *   GripSite        a place on the object a hand can take: grasp type, hand frame, the span the hand must close
 *                   over (aperture), which hands may use it, and which digits touch or stay clear
 *   HoldDefinition  a named way of holding the object: one or two hands, which site each hand takes, and the
 *                   existing renderer contract that implements it (the tablet's read / carry)
 *
 * Grasp types follow the usual grasp taxonomies (power, precision, palm support, edge pinch, hook, lateral pinch),
 * simplified to what a film character needs. Feasibility scales with the character's own hand: the same tablet may
 * be pinched by one hand and need a palm by another. Limits marked "engineering estimate" are working values for
 * believable sustained holding on screen, not ergonomic standards; they are kept in one table (GRASP_LIMITS).
 *
 * Global stage 4 owns the motion (reach, IK, physics). This module owns the data and the checks a pose solver will
 * need.
 */
import { boxSdf, DIGITS, nearestFace, type BoardFace, type Digit, type Vec3 } from '../grip-measure.js';
import { TABLET_GRIPS, type TabletGrip } from '../interaction.js';
import type { HeldProp } from '../../../core/schema.js';

export type PropCategory = 'display-device' | 'document' | 'tool' | 'instrument' | 'container' | 'light' | 'communication' | 'medical' | 'sample' | 'control-unit' | 'other';

export type PropShape = { kind: 'box'; size: Vec3 } | { kind: 'cylinder'; radius: number; length: number; axis: 'x' | 'y' | 'z' } | { kind: 'sphere'; radius: number };

export type GraspType = 'power-cylindrical' | 'power-large-diameter' | 'palm-support' | 'edge-pinch' | 'precision-pinch' | 'lateral-pinch' | 'hook';

/** What a digit does at a grip site. */
export type DigitRole = 'contact' | 'clear' | 'free';

export interface GripSite {
  id: string;
  grasp: GraspType;
  /** the hand's grip frame on the object (object frame, metres): palm centre, palm normal, finger direction */
  frame: { position: Vec3; palmNormal: Vec3; fingerAxis: Vec3 };
  /** the span the hand closes over at this site (cylinder diameter, edge thickness, pinched width), metres */
  aperture: number;
  hands: 'L' | 'R' | 'either';
  digits: Partial<Record<Digit, DigitRole>>;
}

export interface HoldDefinition {
  id: string;
  description: string;
  /** hand → site id; two entries = a two-handed hold */
  sites: Partial<Record<'L' | 'R', string>>;
  /** the existing renderer contract that implements this hold, if any */
  contract?: { kind: 'tablet-grip'; grip: TabletGrip; version: string };
  /** which backend draws this hold today */
  build: { threejs: 'native' | 'none'; cycles: 'native' | 'none' };
}

export interface PropDefinition {
  id: string;
  version: string;
  category: PropCategory;
  description: string;
  shape: PropShape;
  /** kg */
  mass: number;
  sites: GripSite[];
  holds: HoldDefinition[];
  /** the spec's `holding` value that draws this prop in the existing runtime, if any */
  legacy?: Exclude<HeldProp, 'none'>;
  status: 'stable' | 'experimental' | 'designed';
}

/** Working limits per grasp, relative to the hand's length (wrist crease to middle fingertip). Engineering estimate. */
export const GRASP_LIMITS: Record<GraspType, { aperture: [number, number]; maxOneHandMass: number; note: string }> = {
  'power-cylindrical': { aperture: [0.1, 0.4], maxOneHandMass: 4, note: 'fingers wrap a handle; above ~0.4 hand lengths they no longer close round it' },
  // Added with the grasp strategy `large-diameter` (1.0.0); only affordances that list that strategy use it. The range
  // starts where power-cylindrical ends. Its top is measured, not taken from a standard: with the solver's adaptive
  // closing on a cylinder, the fingers alone (the thumb not counted) reach more than the solver's opposition angle
  // (about 107°) round the axis from the palm contact on the reference hand and on the three end-to-end hands up to
  // 0.52 hand lengths, and fall below it on two of them at 0.54 (docs/motion/README.md, "Grasp on a small hand",
  // lists the sweep). The mass is half the power-cylindrical value: an engineering estimate for fingers that rest on
  // the object without closing round it.
  'power-large-diameter': {
    aperture: [0.4, 0.5],
    maxOneHandMass: 2,
    note: 'large-diameter wrap: palm on the object, fingers spread round it without closing, thumb opposed; above 0.5 hand lengths the fingers alone no longer wrap past opposition',
  },
  'palm-support': { aperture: [0, 0.3], maxOneHandMass: 2, note: 'the object rests on the palm; aperture is its thickness' },
  'edge-pinch': { aperture: [0, 0.2], maxOneHandMass: 1, note: 'an edge between the fingers and the thumb' },
  'precision-pinch': { aperture: [0, 0.6], maxOneHandMass: 0.5, note: 'fingertip pads; the span is limited by the thumb–index opening' },
  'lateral-pinch': { aperture: [0, 0.15], maxOneHandMass: 0.5, note: 'thumb pad against the side of the index (keys, cards)' },
  hook: { aperture: [0, 0.3], maxOneHandMass: 12, note: 'flexed fingers under a handle, thumb free (cases, bags)' },
};

/** Mean adult hand length used to author grip sites (m). Feasibility always uses the character's own hand. */
export const REFERENCE_HAND = 0.19;

const Z: Vec3 = [0, 0, 1];
const NZ: Vec3 = [0, 0, -1];
const DOWN: Vec3 = [0, -1, 0];

/** The tablet and clipboard holds, from the tablet grip contract (interaction.ts) — reused, not redefined. */
function boardHolds(): HoldDefinition[] {
  return (Object.keys(TABLET_GRIPS) as TabletGrip[]).map((g) => ({
    id: g,
    description: TABLET_GRIPS[g].placement === 'palm-support' ? 'resting on the left palm in front of the body, screen up' : 'carried beside the left thigh, top edge pinched',
    sites: { L: TABLET_GRIPS[g].placement === 'palm-support' ? 'back-face' : 'top-edge' },
    contract: { kind: 'tablet-grip' as const, grip: g, version: TABLET_GRIPS[g].version },
    build: { threejs: 'native' as const, cycles: 'native' as const },
  }));
}

function boardSites(w: number, h: number, t: number): GripSite[] {
  return [
    {
      id: 'back-face',
      grasp: 'palm-support',
      frame: { position: [0, 0, -t / 2], palmNormal: Z, fingerAxis: [0, 1, 0] },
      aperture: t,
      hands: 'either',
      digits: { palm: 'contact', index: 'contact', middle: 'contact', ring: 'contact', little: 'contact', thumb: 'clear' },
    },
    {
      id: 'top-edge',
      grasp: 'edge-pinch',
      frame: { position: [0, h / 2, 0], palmNormal: NZ, fingerAxis: DOWN },
      aperture: t,
      hands: 'either',
      digits: { index: 'contact', middle: 'contact', ring: 'contact', little: 'contact', thumb: 'contact' },
    },
    {
      id: 'left-edge',
      grasp: 'edge-pinch',
      frame: { position: [-w / 2, 0, 0], palmNormal: [1, 0, 0], fingerAxis: Z },
      aperture: t,
      hands: 'L',
      digits: { thumb: 'contact', index: 'contact', middle: 'contact' },
    },
    {
      id: 'right-edge',
      grasp: 'edge-pinch',
      frame: { position: [w / 2, 0, 0], palmNormal: [-1, 0, 0], fingerAxis: Z },
      aperture: t,
      hands: 'R',
      digits: { thumb: 'contact', index: 'contact', middle: 'contact' },
    },
  ];
}

const presentHold: HoldDefinition = {
  id: 'present',
  description: 'two hands on the side edges, the screen turned towards someone',
  sites: { L: 'left-edge', R: 'right-edge' },
  build: { threejs: 'none', cycles: 'none' },
};

const powerSite = (id: string, aperture: number, axis: Vec3, hands: GripSite['hands'] = 'either'): GripSite => ({
  id,
  grasp: 'power-cylindrical',
  frame: { position: [0, 0, 0], palmNormal: [1, 0, 0], fingerAxis: axis },
  aperture,
  hands,
  digits: { palm: 'contact', index: 'contact', middle: 'contact', ring: 'contact', little: 'contact', thumb: 'contact' },
});

const one = (id: string, description: string, hand: 'L' | 'R', site: string, threejs: 'native' | 'none' = 'native', cycles: 'native' | 'none' = 'none'): HoldDefinition => ({
  id,
  description,
  sites: { [hand]: site },
  build: { threejs, cycles },
});

/**
 * The prop library. The six legacy props carry the dimensions the Three.js runtime draws them with
 * (runtime/character.ts buildHeld). Two `designed` props show what the model covers beyond them (a hook-carried
 * case, a two-handed instrument); no renderer builds them yet.
 */
export const PROPS: PropDefinition[] = [
  {
    id: 'tablet',
    version: '1.0.0',
    category: 'display-device',
    description: 'Handheld tablet with a lit screen on the front face.',
    shape: { kind: 'box', size: [0.25, 0.18, 0.012] },
    mass: 0.6,
    sites: boardSites(0.25, 0.18, 0.012),
    holds: [...boardHolds(), presentHold],
    legacy: 'tablet',
    status: 'stable',
  },
  {
    id: 'clipboard',
    version: '1.0.0',
    category: 'document',
    description: 'Clipboard with paper and a metal clip.',
    shape: { kind: 'box', size: [0.23, 0.31, 0.012] },
    mass: 0.4,
    sites: boardSites(0.23, 0.31, 0.012),
    holds: [...boardHolds(), presentHold],
    legacy: 'clipboard',
    status: 'stable',
  },
  {
    id: 'flashlight',
    version: '1.0.0',
    category: 'light',
    description: 'Torch with a working spot light; the barrel held diagonally in the fist.',
    shape: { kind: 'cylinder', radius: 0.021, length: 0.29, axis: 'y' },
    mass: 0.35,
    sites: [powerSite('barrel', 0.042, [0, 0, 1])],
    holds: [one('aim', 'held in the right fist, beam forward', 'R', 'barrel')],
    legacy: 'flashlight',
    status: 'stable',
  },
  {
    id: 'sample-vial',
    version: '1.0.0',
    category: 'sample',
    description: 'Glass sample vial with a coloured liquid and cap.',
    shape: { kind: 'cylinder', radius: 0.0105, length: 0.1, axis: 'y' },
    mass: 0.03,
    sites: [
      {
        id: 'body',
        grasp: 'precision-pinch',
        frame: { position: [0, 0, 0], palmNormal: [1, 0, 0], fingerAxis: [0, 0, 1] },
        aperture: 0.021,
        hands: 'either',
        digits: { thumb: 'contact', index: 'contact', middle: 'contact', ring: 'free', little: 'free' },
      },
    ],
    holds: [one('inspect', 'pinched in the right hand', 'R', 'body')],
    legacy: 'sample-vial',
    status: 'stable',
  },
  {
    id: 'scanner',
    version: '1.0.0',
    category: 'instrument',
    description: 'Handheld scanner with a small screen and a probe.',
    shape: { kind: 'box', size: [0.16, 0.035, 0.06] },
    mass: 0.3,
    sites: [powerSite('grip', 0.035, [0, 0, 1])],
    holds: [one('scan', 'held in the right fist, probe forward', 'R', 'grip')],
    legacy: 'scanner',
    status: 'stable',
  },
  {
    id: 'wrench',
    version: '1.0.0',
    category: 'tool',
    description: 'Open-ended wrench.',
    shape: { kind: 'box', size: [0.22, 0.012, 0.022] },
    mass: 0.25,
    sites: [powerSite('shaft', 0.022, [0, 0, 1])],
    holds: [one('hold', 'held by the shaft in the right fist', 'R', 'shaft')],
    legacy: 'wrench',
    status: 'stable',
  },
  {
    id: 'equipment-case',
    version: '0.1.0',
    category: 'container',
    description: 'Hard equipment case carried by its top handle.',
    shape: { kind: 'box', size: [0.45, 0.32, 0.14] },
    mass: 4,
    sites: [
      {
        id: 'handle',
        grasp: 'hook',
        frame: { position: [0, 0.18, 0], palmNormal: [0, 0, 1], fingerAxis: DOWN },
        aperture: 0.025,
        hands: 'either',
        digits: { index: 'contact', middle: 'contact', ring: 'contact', little: 'contact', thumb: 'free' },
      },
    ],
    holds: [one('carry', 'carried at the side by the handle', 'R', 'handle', 'none')],
    status: 'designed',
  },
  {
    id: 'portable-analyser',
    version: '0.1.0',
    category: 'instrument',
    description: 'Field analyser with two side handles, held in front of the chest.',
    shape: { kind: 'box', size: [0.34, 0.12, 0.22] },
    mass: 2.8,
    sites: [powerSite('left-handle', 0.032, [0, 1, 0], 'L'), powerSite('right-handle', 0.032, [0, 1, 0], 'R')],
    holds: [{ id: 'operate', description: 'both hands on the side handles, display up', sites: { L: 'left-handle', R: 'right-handle' }, build: { threejs: 'none', cycles: 'none' } }],
    status: 'designed',
  },
];

const BY_REF = new Map(PROPS.map((p) => [`${p.id}@${p.version}`, p]));
if (BY_REF.size !== PROPS.length) throw new Error('duplicate prop reference');

export function prop(ref: string): PropDefinition | undefined {
  return BY_REF.get(ref);
}

/** The library prop the existing runtime draws for a spec's `holding` value. */
export function propForHeld(held: Exclude<HeldProp, 'none'>): PropDefinition {
  const p = PROPS.find((x) => x.legacy === held);
  if (!p) throw new Error(`no prop definition for holding "${held}"`);
  return p;
}

export interface HoldIssue {
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Can a hand of this length take this hold? Checks the structure (sites exist, hands allowed), each site's aperture
 * against its grasp's working span for this hand, and the mass against the grasp's one-hand limit (a two-handed
 * hold shares it).
 */
export function holdIssues(p: PropDefinition, holdId: string, handLength: number): HoldIssue[] {
  const out: HoldIssue[] = [];
  const hold = p.holds.find((h) => h.id === holdId);
  if (!hold) return [{ severity: 'error', message: `${p.id} has no hold "${holdId}" (has ${p.holds.map((h) => h.id).join(', ')})` }];
  const hands = Object.entries(hold.sites) as Array<['L' | 'R', string]>;
  if (!hands.length) out.push({ severity: 'error', message: `${p.id}/${hold.id} names no hand` });
  for (const [hand, siteId] of hands) {
    const site = p.sites.find((s) => s.id === siteId);
    if (!site) {
      out.push({ severity: 'error', message: `${p.id}/${hold.id}: unknown site ${siteId}` });
      continue;
    }
    if (site.hands !== 'either' && site.hands !== hand) out.push({ severity: 'error', message: `${p.id}/${site.id} is for the ${site.hands} hand, not ${hand}` });
    const lim = GRASP_LIMITS[site.grasp];
    const rel = site.aperture / handLength;
    if (rel < lim.aperture[0] || rel > lim.aperture[1])
      out.push({
        severity: 'error',
        message: `${p.id}/${site.id}: a ${site.grasp} over ${(site.aperture * 1000).toFixed(0)} mm is ${rel.toFixed(2)} hand lengths, outside ${lim.aperture[0]}–${lim.aperture[1]} (${lim.note})`,
      });
    const share = p.mass / hands.length;
    if (share > lim.maxOneHandMass)
      out.push({
        severity: hands.length > 1 ? 'error' : 'warning',
        message: `${p.id}/${hold.id}: ${share.toFixed(2)} kg on one ${site.grasp} exceeds ${lim.maxOneHandMass} kg (engineering estimate): ${hands.length > 1 ? 'too heavy to hold like this' : 'use a two-handed hold or a different grasp'}`,
      });
  }
  return out;
}

/** Signed distance from p (object frame) to the prop's collision shape (negative inside). */
export function shapeSdf(p: Vec3, s: PropShape): number {
  if (s.kind === 'box') return boxSdf(p, [s.size[0] / 2, s.size[1] / 2, s.size[2] / 2]);
  if (s.kind === 'sphere') return Math.hypot(p[0], p[1], p[2]) - s.radius;
  const a = s.axis === 'x' ? 0 : s.axis === 'y' ? 1 : 2;
  const radial = Math.hypot(...p.filter((_, i) => i !== a));
  const dr = radial - s.radius;
  const da = Math.abs(p[a]) - s.length / 2;
  return Math.min(Math.max(dr, da), 0) + Math.hypot(Math.max(dr, 0), Math.max(da, 0));
}

export interface ShapeContact {
  gap: number;
  pen: number;
  /** box faces only (the tablet measurement's vocabulary); other shapes: undefined */
  face?: BoardFace;
}

/**
 * Per-digit contact against any prop shape, from surface points of the drawn hand in the object's frame: the same
 * measure as the tablet grip (grip-measure.ts: gap to the surface, penetration depth), generalised to every shape.
 */
export function shapeContacts(points: Partial<Record<Digit, Vec3[]>>, s: PropShape): Partial<Record<Digit, ShapeContact>> {
  const out: Partial<Record<Digit, ShapeContact>> = {};
  for (const d of DIGITS) {
    const pts = points[d];
    if (!pts?.length) continue;
    let best = Infinity;
    let deepest = 0;
    let nearest = pts[0];
    for (const q of pts) {
      const sd = shapeSdf(q, s);
      if (sd < best) {
        best = sd;
        nearest = q;
      }
      if (-sd > deepest) deepest = -sd;
    }
    out[d] = { gap: Math.max(best, 0), pen: deepest, ...(s.kind === 'box' ? { face: nearestFace(nearest, [s.size[0] / 2, s.size[1] / 2, s.size[2] / 2]) } : {}) };
  }
  return out;
}

/** Contact verdict for a site: every `contact` digit within `touch` of the surface, nothing deeper than `maxPen`. */
export function siteVerdict(site: GripSite, c: Partial<Record<Digit, ShapeContact>>, touch = 0.004, maxPen = 0.002): string[] {
  const out: string[] = [];
  for (const [d, role] of Object.entries(site.digits) as Array<[Digit, DigitRole]>) {
    const x = c[d];
    if (!x) {
      if (role === 'contact') out.push(`${d}: not measured`);
      continue;
    }
    if (x.pen > maxPen) out.push(`${d}: penetrates ${(x.pen * 1000).toFixed(1)} mm`);
    if (role === 'contact' && x.gap > touch) out.push(`${d}: floats ${(x.gap * 1000).toFixed(1)} mm off the surface`);
    if (role === 'clear' && x.gap < touch) out.push(`${d}: should stay clear but touches`);
  }
  return out;
}
