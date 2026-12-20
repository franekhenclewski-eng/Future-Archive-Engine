/**
 * Human visual-quality system (internal Stage 2 Part V, global stage 3;
 * docs/character-system/STAGE2_VISUAL_QUALITY_REPORT.md).
 *
 * A dressed character is rendered at seven camera distances under six lighting setups (quality_views.py), with an ID
 * mask per camera. This module holds the plan (distances, lights, mask classes), the image measurements per picture,
 * the objective checks of the seven quality dimensions A–G from the appearance report, and the per-character report.
 *
 * Objective and subjective are kept apart. Objective = measured here, with a limit and a pass/flag; subjective = what a
 * person judges from the sheets (likeness, appeal, realism), recorded as review notes with who judged and when. No
 * objective check here says a character looks good; the limits flag what is measurably wrong. Pure.
 */

export const VISUAL_QUALITY_VERSION = '0.1.0';

export type Dimension = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
export const DIMENSIONS: Record<Dimension, string> = {
  A: 'anatomy and proportions',
  B: 'head and static face',
  C: 'skin and eyes (materials)',
  D: 'hair',
  E: 'hands',
  F: 'clothing',
  G: 'equipment',
};

export type Target = 'body' | 'chest' | 'upper' | 'head' | 'hand' | 'garment' | 'equipment';

export interface QualityDistance {
  id: string;
  label: string;
  target: Target;
  /** framed height as a fraction of stature (body, head, hand and equipment are sized from geometry in Blender; head: the skin weighted to head and jaw, this value is the fallback) */
  size: number;
  /** focal length (mm), inside the lens grammar of the matching shot size (src/core/style.ts) */
  lens: number;
  azimuth: number;
  elevation: number;
  /** the class that must fill part of the frame for the shot to show what it is for */
  subject: MaskClass;
  /** minimum share of the frame that class must cover */
  minSubject: number;
}

/** The seven camera distances of the brief (§4). Lenses: lensGrammar wide/medium/medium-close/close/insert. */
export const QUALITY_DISTANCES: QualityDistance[] = [
  { id: 'full', label: 'full body', target: 'body', size: 1.1, lens: 35, azimuth: 25, elevation: 4, subject: 'garment', minSubject: 0.05 },
  { id: 'medium', label: 'medium (waist up)', target: 'chest', size: 0.5, lens: 50, azimuth: 20, elevation: 3, subject: 'garment', minSubject: 0.2 },
  { id: 'upper', label: 'upper body (chest up)', target: 'upper', size: 0.32, lens: 65, azimuth: 15, elevation: 2, subject: 'skin', minSubject: 0.08 },
  { id: 'head', label: 'head close-up', target: 'head', size: 0.16, lens: 85, azimuth: 20, elevation: 2, subject: 'skin', minSubject: 0.25 },
  { id: 'hand', label: 'hand close-up', target: 'hand', size: 0, lens: 85, azimuth: 60, elevation: 10, subject: 'skin', minSubject: 0.1 },
  { id: 'clothing', label: 'clothing detail (sleeve, shoulder seam)', target: 'garment', size: 0.18, lens: 85, azimuth: 55, elevation: 5, subject: 'garment', minSubject: 0.3 },
  { id: 'equipment', label: 'equipment detail', target: 'equipment', size: 0, lens: 85, azimuth: 70, elevation: 10, subject: 'equipment', minSubject: 0.03 },
];

export interface QualityLamp {
  /** degrees from the front, positive towards the character's left */
  azimuth: number;
  elevation: number;
  /** W per m² of stature² (scaled by stature in Blender, as visual_benchmark.py) */
  power: number;
  /** emitter size as a fraction of stature */
  size: number;
}

export interface QualityLight {
  id: string;
  label: string;
  world: [number, number, number];
  worldStrength: number;
  /** procedural sky (Blender's Sky Texture: no image asset) instead of a uniform world */
  sky?: { sunElevation: number; sunRotation: number; strength: number };
  lamps: QualityLamp[];
  /** what this light is expected to do to the picture: low-key and back light are meant to be dark */
  expect: 'even' | 'contrast' | 'dark' | 'rim';
}

/** The six lighting setups of the brief (§4). Area lights in Cycles; the environment uses the procedural sky. */
export const QUALITY_LIGHTS: QualityLight[] = [
  { id: 'neutral', label: 'neutral studio', world: [0.5, 0.5, 0.5], worldStrength: 0.6, lamps: [{ azimuth: 0, elevation: 20, power: 120, size: 2.5 }], expect: 'even' },
  {
    id: 'cinematic',
    label: 'soft cinematic (key, fill, rim)',
    world: [0.18, 0.18, 0.19],
    worldStrength: 0.2,
    lamps: [
      { azimuth: -40, elevation: 35, power: 300, size: 1.2 },
      { azimuth: 50, elevation: 15, power: 90, size: 2.0 },
      { azimuth: 165, elevation: 30, power: 250, size: 0.8 },
    ],
    expect: 'contrast',
  },
  { id: 'side', label: 'directional side', world: [0.18, 0.18, 0.19], worldStrength: 0.02, lamps: [{ azimuth: -90, elevation: 10, power: 500, size: 0.25 }], expect: 'contrast' },
  {
    id: 'lowkey',
    label: 'low-key',
    world: [0.05, 0.05, 0.06],
    worldStrength: 0.05,
    lamps: [
      { azimuth: -55, elevation: 30, power: 220, size: 0.5 },
      { azimuth: 60, elevation: 10, power: 8, size: 2.0 },
    ],
    expect: 'dark',
  },
  {
    id: 'backlight',
    label: 'backlight',
    world: [0.18, 0.18, 0.19],
    worldStrength: 0.04,
    lamps: [
      { azimuth: 180, elevation: 25, power: 600, size: 0.6 },
      { azimuth: 20, elevation: 5, power: 30, size: 2.0 },
    ],
    expect: 'rim',
  },
  { id: 'environment', label: 'environment (procedural sky, sun)', world: [0, 0, 0], worldStrength: 0, sky: { sunElevation: 35, sunRotation: 140, strength: 0.08 }, lamps: [], expect: 'contrast' },
];

export type MaskClass = 'skin' | 'eyes' | 'hair' | 'garment' | 'equipment' | 'other';
/** Flat colours of the ID mask (sRGB 0..1); far apart so that nearest-colour classification is exact. */
export const MASK_CLASSES: Record<MaskClass, [number, number, number]> = {
  skin: [1, 0, 0],
  eyes: [0, 1, 0],
  hair: [0, 0, 1],
  garment: [1, 1, 0],
  equipment: [1, 0, 1],
  other: [0, 1, 1],
};

export interface QualityPlan {
  pose: 'stand' | 'present' | 'bind';
  samples: number;
  width: number;
  height: number;
  distances: QualityDistance[];
  lights: QualityLight[];
  classes: Record<MaskClass, [number, number, number]>;
}

export function qualityPlan(opts: { pose?: QualityPlan['pose']; samples?: number; width?: number; height?: number; distances?: string[]; lights?: string[] } = {}): QualityPlan {
  const pick = <T extends { id: string }>(all: T[], ids?: string[]) => (ids ? ids.map((id) => all.find((x) => x.id === id) ?? fail(`unknown id ${id}`)) : all);
  return {
    pose: opts.pose ?? 'stand',
    samples: opts.samples ?? 16,
    width: opts.width ?? 320,
    height: opts.height ?? 480,
    distances: pick(QUALITY_DISTANCES, opts.distances),
    lights: pick(QUALITY_LIGHTS, opts.lights),
    classes: MASK_CLASSES,
  };
}

function fail(msg: string): never {
  throw new Error(msg);
}

// ---------------------------------------------------------------------------------------------------------------------
// image measurements

export interface Image {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel */
  data: Uint8Array;
}

export interface ClassStats {
  coverage: number;
  meanLuminance: number;
  sdLuminance: number;
  /** share of the class's pixels with a channel at 250 or above */
  clipped: number;
  /** share of the class's pixels with luminance under 0.02 */
  crushed: number;
  /** mean saturation (HSV), 0..1 */
  saturation: number;
}

export interface ShotMeasure {
  name: string;
  light: string;
  distance: string;
  classes: Partial<Record<MaskClass, ClassStats>>;
  /** every non-background pixel */
  subject: ClassStats;
}

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** The class of each mask pixel (nearest class colour), or null for the background (black). */
export function classifyMask(mask: Image): Array<MaskClass | null> {
  const names = Object.keys(MASK_CLASSES) as MaskClass[];
  const out: Array<MaskClass | null> = new Array(mask.width * mask.height);
  for (let i = 0; i < out.length; i++) {
    const r = mask.data[3 * i]! / 255;
    const g = mask.data[3 * i + 1]! / 255;
    const b = mask.data[3 * i + 2]! / 255;
    if (r + g + b < 0.3) {
      out[i] = null;
      continue;
    }
    let best: MaskClass = names[0]!;
    let bd = Infinity;
    for (const n of names) {
      const c = MASK_CLASSES[n];
      const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    out[i] = best;
  }
  return out;
}

function stats(img: Image, idx: number[], total: number): ClassStats {
  if (!idx.length) return { coverage: 0, meanLuminance: 0, sdLuminance: 0, clipped: 0, crushed: 0, saturation: 0 };
  let s = 0;
  let s2 = 0;
  let clip = 0;
  let crush = 0;
  let sat = 0;
  for (const i of idx) {
    const R = img.data[3 * i]!;
    const G = img.data[3 * i + 1]!;
    const B = img.data[3 * i + 2]!;
    const l = lum(R / 255, G / 255, B / 255);
    s += l;
    s2 += l * l;
    if (R >= 250 || G >= 250 || B >= 250) clip++;
    if (l < 0.02) crush++;
    const mx = Math.max(R, G, B);
    sat += mx ? (mx - Math.min(R, G, B)) / mx : 0;
  }
  const n = idx.length;
  const m = s / n;
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return { coverage: r4(n / total), meanLuminance: r4(m), sdLuminance: r4(Math.sqrt(Math.max(0, s2 / n - m * m))), clipped: r4(clip / n), crushed: r4(crush / n), saturation: r4(sat / n) };
}

/** Per-class statistics of a render inside its ID mask (same size). */
export function measureShot(name: string, light: string, distance: string, img: Image, mask: Image): ShotMeasure {
  if (img.width !== mask.width || img.height !== mask.height) throw new Error(`${name}: render ${img.width}×${img.height} and mask ${mask.width}×${mask.height} differ`);
  const cls = classifyMask(mask);
  const by: Partial<Record<MaskClass, number[]>> = {};
  const all: number[] = [];
  cls.forEach((c, i) => {
    if (!c) return;
    (by[c] ??= []).push(i);
    all.push(i);
  });
  const total = cls.length;
  const classes: ShotMeasure['classes'] = {};
  for (const [c, idx] of Object.entries(by) as Array<[MaskClass, number[]]>) classes[c] = stats(img, idx, total);
  return { name, light, distance, classes, subject: stats(img, all, total) };
}

// ---------------------------------------------------------------------------------------------------------------------
// objective checks

export type CheckStatus = 'pass' | 'flag' | 'not-measured';
export interface QualityCheck {
  id: string;
  dimension: Dimension;
  title: string;
  measured: string;
  limit: string;
  status: CheckStatus;
  /** the shots or report fields the measurement comes from */
  source: string;
  /** set when the flag has a known cause outside the character's own quality, e.g. a visor that hides the face by design */
  coveredBy?: string;
}

/**
 * Image limits. Estimates from the Part V benchmark, for flags, not verdicts: a flag sends a person to the shot.
 * Skin clipping is judged only under the lights meant to be even or contrasty (a rim or a low-key shot may clip or
 * crush on purpose).
 */
export const IMAGE_LIMITS = {
  /** skin pixels clipped (a channel at 250+) under neutral, cinematic, side and environment light */
  skinClipped: 0.03,
  /** skin pixels crushed (luminance < 0.02) under neutral and cinematic light */
  skinCrushed: 0.05,
  /** skin saturation band: below reads grey or waxy, above reads painted (neutral light) */
  skinSaturation: [0.15, 0.75] as [number, number],
} as const;

/** `wearsEquipment`: whether the character wears any equipment. Without it the equipment camera falls back to the hip
 * and its framing is not measured (a character with nothing to frame is not a framing defect). */
export function imageChecks(shots: ShotMeasure[], opts: { wearsEquipment?: boolean; faceCoveredBy?: string } = {}): QualityCheck[] {
  const out: QualityCheck[] = [];
  for (const d of QUALITY_DISTANCES) {
    const of = shots.filter((s) => s.distance === d.id);
    if (!of.length) continue;
    const worst = Math.min(...of.map((s) => s.classes[d.subject]?.coverage ?? 0));
    out.push({
      id: `framing.${d.id}`,
      dimension: d.target === 'hand' ? 'E' : d.target === 'equipment' ? 'G' : d.target === 'garment' ? 'F' : d.target === 'head' ? 'B' : 'A',
      title: `${d.label}: the ${d.subject} fills the frame`,
      measured: `${d.subject} ${(worst * 100).toFixed(1)} % of the frame (lowest over ${of.length} lights)`,
      limit: `≥ ${(d.minSubject * 100).toFixed(0)} %`,
      status: d.subject === 'equipment' && opts.wearsEquipment === false ? 'not-measured' : worst >= d.minSubject ? 'pass' : 'flag',
      source: of.map((s) => s.name).join(', '),
    });
  }
  const skinShots = (ids: string[]) => shots.filter((s) => ids.includes(s.light) && (s.classes.skin?.coverage ?? 0) > 0.01);
  const clipShots = skinShots(['neutral', 'cinematic', 'side', 'environment']);
  if (clipShots.length) {
    const w = clipShots.reduce((a, s) => (s.classes.skin!.clipped > a.classes.skin!.clipped ? s : a));
    out.push({
      id: 'skin.clipped',
      dimension: 'C',
      title: 'skin does not clip to white',
      measured: `${(w.classes.skin!.clipped * 100).toFixed(2)} % of skin pixels (worst: ${w.name})`,
      limit: `≤ ${IMAGE_LIMITS.skinClipped * 100} %`,
      status: w.classes.skin!.clipped <= IMAGE_LIMITS.skinClipped ? 'pass' : 'flag',
      source: 'skin pixels, neutral/cinematic/side/environment',
    });
  }
  const crushShots = skinShots(['neutral', 'cinematic']);
  if (crushShots.length) {
    const w = crushShots.reduce((a, s) => (s.classes.skin!.crushed > a.classes.skin!.crushed ? s : a));
    out.push({
      id: 'skin.crushed',
      dimension: 'C',
      title: 'skin keeps detail in the shadows',
      measured: `${(w.classes.skin!.crushed * 100).toFixed(2)} % of skin pixels (worst: ${w.name})`,
      limit: `≤ ${IMAGE_LIMITS.skinCrushed * 100} %`,
      status: w.classes.skin!.crushed <= IMAGE_LIMITS.skinCrushed ? 'pass' : 'flag',
      source: 'skin pixels, neutral/cinematic',
    });
  }
  const neutral = shots.filter((s) => s.light === 'neutral' && (s.classes.skin?.coverage ?? 0) > 0.05);
  if (neutral.length) {
    const sats = neutral.map((s) => s.classes.skin!.saturation);
    const lo = Math.min(...sats);
    const hi = Math.max(...sats);
    const [a, b] = IMAGE_LIMITS.skinSaturation;
    out.push({
      id: 'skin.saturation',
      dimension: 'C',
      title: 'skin colour is neither grey nor painted',
      measured: `saturation ${lo.toFixed(2)}–${hi.toFixed(2)}`,
      limit: `${a}–${b}`,
      status: lo >= a && hi <= b ? 'pass' : 'flag',
      source: 'skin pixels, neutral light',
    });
  }
  const eyes = shots.filter((s) => s.distance === 'head');
  if (eyes.length) {
    const e = Math.min(...eyes.map((s) => s.classes.eyes?.coverage ?? 0));
    out.push({
      id: 'eyes.visible',
      dimension: 'C',
      title: 'eyes are visible in the head close-up',
      measured: `${(e * 100).toFixed(2)} % of the frame`,
      limit: '≥ 0.3 %',
      status: e >= 0.003 ? 'pass' : 'flag',
      source: 'head close-up masks',
    });
  }
  // A visor that hides the face by design keeps its flags (the face is not visible), but names the visor as the cause.
  if (opts.faceCoveredBy) {
    for (const c of out) if (c.status === 'flag' && FACE_CHECKS.includes(c.id)) c.coveredBy = opts.faceCoveredBy;
  }
  return out;
}

/** The image checks a visor or mask over the face can fail without any defect in the face itself. */
const FACE_CHECKS = ['framing.upper', 'framing.head', 'eyes.visible'];

/** The parts of appearance.json the dimension checks read (appearance_gen.py report). */
export interface AppearanceReportLike {
  items: Record<string, { kind: string; clippingVertices?: number; scalpCoverage?: number }>;
  poses: Record<
    string,
    Record<
      string,
      {
        pokeThrough?: number;
        pokeMaxMm?: number;
        pokeRegions?: Record<string, number>;
        layerPoke?: Record<string, { pokeThrough: number; pokeMaxMm: number }>;
        clippingVertices?: number;
        contactInside?: { vertices: number; regions: Record<string, number>; maxDepthMm: number };
      }
    >
  >;
  equipment?: Record<string, { error?: string; minClearanceMm?: number; visorPreset?: string; poses?: Record<string, { penetrating: Record<string, { vertices: number; maxDepthMm: number }> }> }>;
  expressions?: Record<string, { teeth?: number; tongue?: number }>;
  skin?: { diffuse?: string; subsurface?: { weight: number } } | null;
}

/** Gate results of an e2e run (C1, C4, ...): optional input. */
export interface GateLike {
  results: Array<{ criterion: { id: string; title: string }; status: string; evidence: string[] }>;
}

const HAND_RE = /^(wrist|metacarpal|finger)/;

export function dimensionChecks(app: AppearanceReportLike, gate?: GateLike): QualityCheck[] {
  const out: QualityCheck[] = [];
  const g = (id: string) => gate?.results.find((r) => r.criterion.id === id);
  for (const [id, title] of [
    ['C1', 'overall proportions (C1)'],
    ['C4', 'geometry integrity (C4)'],
  ] as const) {
    const r = g(id);
    out.push({
      id: `anatomy.${id}`,
      dimension: 'A',
      title,
      measured: r ? r.status : 'no gate given',
      limit: 'pass',
      status: !r ? 'not-measured' : r.status === 'pass' ? 'pass' : 'flag',
      source: r ? r.evidence.slice(0, 2).join('; ') : 'e2e gate',
    });
  }
  const ex = app.expressions;
  if (ex?.neutral) {
    const n = (ex.neutral.teeth ?? 0) + (ex.neutral.tongue ?? 0);
    out.push({
      id: 'face.mouth-closed',
      dimension: 'B',
      title: 'teeth and tongue stay behind the lips (neutral face)',
      measured: `${n} teeth or tongue triangles touching the skin`,
      limit: '0',
      status: n === 0 ? 'pass' : 'flag',
      source: 'appearance.json expressions.neutral',
    });
  }
  if (app.skin !== undefined) {
    const ok = !!app.skin?.diffuse && (app.skin?.subsurface?.weight ?? 0) > 0;
    out.push({
      id: 'skin.material',
      dimension: 'C',
      title: 'skin has a texture and subsurface scattering',
      measured: app.skin ? `diffuse ${app.skin.diffuse ? 'yes' : 'no'}, subsurface weight ${app.skin.subsurface?.weight ?? 0}` : 'no skin material',
      limit: 'diffuse and SSS weight > 0',
      status: ok ? 'pass' : 'flag',
      source: 'appearance.json skin',
    });
  }
  const hair = Object.entries(app.items).filter(([, v]) => v.kind === 'hair');
  for (const [id, v] of hair) {
    const clip = Math.max(0, ...Object.values(app.poses).map((p) => p[id]?.clippingVertices ?? 0));
    out.push({
      id: `hair.${id}.clipping`,
      dimension: 'D',
      title: `${id} stays out of the head in every pose`,
      measured: `${clip} vertices inside the head (worst pose)`,
      limit: '0',
      status: clip === 0 ? 'pass' : 'flag',
      source: 'appearance.json poses.*.clippingVertices',
    });
    if (v.scalpCoverage !== undefined)
      out.push({
        id: `hair.${id}.scalp`,
        dimension: 'D',
        title: `${id} covers the scalp`,
        measured: `${(v.scalpCoverage * 100).toFixed(1)} %`,
        limit: 'reported',
        status: 'pass',
        source: 'appearance.json items.scalpCoverage',
      });
  }
  if (!hair.length) out.push({ id: 'hair.none', dimension: 'D', title: 'hair', measured: 'no hair item', limit: '-', status: 'not-measured', source: 'appearance.json items' });
  // hands: hand skin inside a garment it does not belong to (resting on the hip, the thigh)
  // The report keeps one depth per garment and pose, over all its regions: it is the hands' depth only where every
  // contact vertex of that row is a hand vertex. Otherwise the depth may belong to another region (a forearm, a shin)
  // and is not quoted as the hands'.
  let handIn = 0;
  let handDepth = 0;
  let mixed = false;
  const handPoses: string[] = [];
  for (const [p, row] of Object.entries(app.poses))
    for (const v of Object.values(row)) {
      const regions = Object.entries(v.contactInside?.regions ?? {});
      const n = regions.filter(([b]) => HAND_RE.test(b)).reduce((a, [, k]) => a + k, 0);
      if (n) {
        handIn += n;
        if (regions.every(([b]) => HAND_RE.test(b))) handDepth = Math.max(handDepth, v.contactInside!.maxDepthMm);
        else mixed = true;
        handPoses.push(p);
      }
    }
  const depthText = handDepth ? `, up to ${handDepth} mm` : '';
  const mixedText = mixed ? '; where hand and other regions share a garment and pose, the depth is not separable and is not quoted' : '';
  out.push({
    id: 'hands.contact',
    dimension: 'E',
    title: 'hands do not sink into the clothes they rest on',
    measured: handIn ? `${handIn} hand vertices inside a garment${depthText} (${[...new Set(handPoses)].join(', ')})${mixedText}` : 'none',
    limit: '0 (reported: contact without collision is Stage III, S3-2)',
    status: handIn ? 'flag' : 'pass',
    source: 'appearance.json poses.*.contactInside',
  });
  // clothing: C5 as defined (nearest surface), and layers
  for (const [id, v] of Object.entries(app.items)) {
    if (v.kind === 'hair') continue;
    let worst = { n: 0, mm: 0, pose: '' };
    let layer = { n: 0, mm: 0, pose: '', inner: '' };
    for (const [p, row] of Object.entries(app.poses)) {
      const r = row[id];
      if (!r) continue;
      if ((r.pokeThrough ?? 0) > worst.n) worst = { n: r.pokeThrough!, mm: r.pokeMaxMm ?? 0, pose: p };
      for (const [inner, lp] of Object.entries(r.layerPoke ?? {})) if (lp.pokeThrough > layer.n) layer = { n: lp.pokeThrough, mm: lp.pokeMaxMm, pose: p, inner };
    }
    if (v.kind === 'garment' || v.kind === 'shoes' || worst.n)
      out.push({
        id: `clothing.${id}.poke`,
        dimension: 'F',
        title: `${id}: no skin through it in any pose (C5 definition)`,
        measured: worst.n ? `${worst.n} vertices, up to ${worst.mm} mm (${worst.pose})` : '0',
        limit: '0 visible covered vertices beyond 2 mm',
        status: worst.n ? 'flag' : 'pass',
        source: 'appearance.json poses.*.pokeThrough',
      });
    if (layer.n)
      out.push({
        id: `clothing.${id}.layers`,
        dimension: 'F',
        title: `${id}: the layer under it (${layer.inner}) stays under it`,
        measured: `${layer.n} vertices, up to ${layer.mm} mm (${layer.pose})`,
        limit: '0',
        status: 'flag',
        source: 'appearance.json poses.*.layerPoke',
      });
  }
  const eq = Object.entries(app.equipment ?? {});
  for (const [id, e] of eq) {
    if (e.error) {
      out.push({ id: `equipment.${id}`, dimension: 'G', title: `${id} is placed`, measured: e.error, limit: 'placed', status: 'flag', source: 'appearance.json equipment' });
      continue;
    }
    const pen = Object.entries(e.poses ?? {}).flatMap(([p, r]) => Object.entries(r.penetrating).map(([s, x]) => ({ p, s, ...x })));
    const w = pen.reduce((a, x) => (x.maxDepthMm > a.maxDepthMm ? x : a), { p: '', s: '', vertices: 0, maxDepthMm: 0 });
    out.push({
      id: `equipment.${id}.penetration`,
      dimension: 'G',
      title: `${id} stays out of the body and the clothes in every pose`,
      measured: pen.length ? `${pen.length} pose/surface pairs, worst ${w.maxDepthMm} mm into ${w.s} (${w.p})` : 'none',
      limit: '0 beyond 2 mm',
      status: pen.length ? 'flag' : 'pass',
      source: 'appearance.json equipment.*.poses',
    });
  }
  if (!eq.length) out.push({ id: 'equipment.none', dimension: 'G', title: 'equipment', measured: 'none worn', limit: '-', status: 'not-measured', source: 'appearance.json equipment' });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// report

export type Severity = 'critical' | 'major' | 'minor' | 'cosmetic';
/** `stage3`: the fix belongs to Stage III (global stage 4). */
export type DefectStatus = 'open' | 'fixed' | 'stage3' | 'needs-decision' | 'by-design';

export interface Defect {
  id: string;
  dimension: Dimension;
  severity: Severity;
  /** the module or asset the defect belongs to */
  component: string;
  description: string;
  measurement: string;
  /** shots that show it */
  renders: string[];
  fix: string;
  status: DefectStatus;
  /** how a return of it would be caught */
  regression: string;
}

/** A subjective judgement: what a person (or the agent, named as such) saw on a sheet. Never a pass. */
export interface ReviewNote {
  dimension: Dimension;
  shots: string[];
  note: string;
  by: string;
  date: string;
}

export interface VisualQualityReport {
  schema: '0.1.0';
  version: string;
  character: string;
  appearanceDir: string;
  pose: string;
  plan: { distances: string[]; lights: string[]; samples: number; size: [number, number] };
  objective: QualityCheck[];
  shots: ShotMeasure[];
  defects: Defect[];
  subjective: ReviewNote[];
  summary: Record<Dimension, { checks: number; flags: number; notMeasured: number }>;
  sheet: string;
  seconds: number;
}

export function summarise(checks: QualityCheck[]): VisualQualityReport['summary'] {
  const s = Object.fromEntries((Object.keys(DIMENSIONS) as Dimension[]).map((d) => [d, { checks: 0, flags: 0, notMeasured: 0 }])) as VisualQualityReport['summary'];
  for (const c of checks) {
    s[c.dimension].checks++;
    if (c.status === 'flag') s[c.dimension].flags++;
    if (c.status === 'not-measured') s[c.dimension].notMeasured++;
  }
  return s;
}

/** Known causes of objective flags: where the fix lives (docs/character-system/STAGE3_DEPENDENCIES.md for S3-n). */
const KNOWN: Array<{ re: RegExp; component: string; severity: Severity; fix: string; status: DefectStatus; regression: string }> = [
  {
    re: /^clothing\..*\.poke$/,
    component: 'appearance_gen.py (garment skinning, pose checks)',
    severity: 'major',
    fix: "S3-2 contact correction; at the upper arm the count is the garment's own sheets interpenetrating (C5_SLEEVE_CONTACT.md), the C5 definition is unchanged",
    status: 'stage3',
    regression: 'C5 step of the e2e runs; c5_sleeve_contact.py',
  },
  {
    re: /^clothing\..*\.layers$/,
    component: 'appearance_gen.py (layer resolve in bind only)',
    severity: 'major',
    fix: 'S3-3 per-pose layer resolve',
    status: 'stage3',
    regression: 'layerPoke in appearance.json; tests/appearance.test.ts',
  },
  {
    re: /^hands\.contact$/,
    component: 'appearance_gen.py / body_gen.py poses (no body–garment collision)',
    severity: 'minor',
    fix: 'S3-2 contact correction',
    status: 'stage3',
    regression: 'contactInside in appearance.json',
  },
  {
    re: /^equipment\./,
    component: 'appearance_gen.py (rigid parts on sockets)',
    severity: 'minor',
    fix: 'S3-4 skinned attachment or per-pose offset',
    status: 'stage3',
    regression: 'equipment.*.poses in appearance.json; tests/appearance-equipment.test.ts',
  },
  {
    re: /^hair\./,
    component: 'appearance_gen.py (hair fit)',
    severity: 'major',
    fix: 'hair fit clearance (internal Stage 2) or S3-8',
    status: 'open',
    regression: 'clippingVertices in appearance.json',
  },
  {
    re: /^eyes\.visible$/,
    component: 'head proxies (eyes, lids) or the head close-up framing',
    severity: 'minor',
    fix: 'look at the head close-up: a closed, covered or missing eye is a defect of the head proxies; an open eye that is small in a frame sized to a large head is not',
    status: 'open',
    regression: 'eyes.visible in this report; C4 proxies.eyes',
  },
  { re: /^skin\./, component: 'surfaces.ts / skin material', severity: 'minor', fix: 'material preset (internal Stage 2 look-dev)', status: 'open', regression: 'this report, skin.* checks' },
  { re: /^framing\./, component: 'quality_views.py framing', severity: 'cosmetic', fix: 'framing of the quality view (not the character)', status: 'open', regression: 'framing.* checks' },
  {
    re: /^face\.mouth-closed$/,
    component: 'body_gen.py head proxies (teeth against the inner lip)',
    severity: 'minor',
    fix: "S3-7 lip correctives; where the body report's reference head has the same contacts (C4 proxies.teeth new 0), the cause is the face targets, not the proportioning",
    status: 'stage3',
    regression: 'C4 proxies.teeth in the body report; expressions.neutral in appearance.json',
  },
  { re: /^(anatomy|face)\./, component: 'body_gen.py / head proxies', severity: 'major', fix: 'see the gate evidence', status: 'open', regression: 'e2e gate' },
];

/** One defect per flagged objective check, classified by the known-cause table (unknown → open, major). */
export function defectsFrom(checks: QualityCheck[]): Defect[] {
  return checks
    .filter((c) => c.status === 'flag')
    .map((c) => {
      const k = c.coveredBy
        ? {
            component: `${c.coveredBy} (covers the face by design)`,
            severity: 'cosmetic' as Severity,
            fix: 'none in the character: review the face on a run without the visor; the visor tint is an owner decision',
            status: 'by-design' as DefectStatus,
            regression: 'the same check on a run without the visor',
          }
        : KNOWN.find((x) => x.re.test(c.id));
      return {
        id: c.id,
        dimension: c.dimension,
        severity: k?.severity ?? 'major',
        component: k?.component ?? 'unknown',
        description: c.title,
        measurement: `${c.measured} (limit ${c.limit})`,
        renders: c.source.includes('__') ? c.source.split(', ') : [],
        fix: k?.fix ?? 'investigate',
        status: k?.status ?? 'open',
        regression: k?.regression ?? 'this report',
      };
    });
}
