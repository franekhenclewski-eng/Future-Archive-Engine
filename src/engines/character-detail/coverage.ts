/**
 * Coverage of the canonical regions by worn items (Stage III Part V, §3; global stage 4): which regions a helmet, hood,
 * glove, boot, garment, mask, pair of glasses or hat covers, how (opaque, transparent, partly) and whether it encloses
 * them. Data, not geometry: the numbers are the share of a region an item hides, chosen per kind and documented here;
 * the measured ones say where they were measured.
 *
 * Combination per region (monotone: adding a cover never makes a region more visible): any opaque cover makes it
 * opaque; partial fractions combine as independent covers (1 − Π(1 − f)) and a transparent cover over a partly covered
 * region keeps it partial, its uncovered share seen through the cover (`transmission`); transmissions of transparent
 * covers multiply; `contains` if any item contains.
 */
import { characterSystem, type HEADGEAR } from '../character/index.js';

const { catalogItem, VISOR_DEFAULT_PRESET } = characterSystem.appearance;
type Headgear = keyof typeof HEADGEAR;
import { materials as lookMaterials } from '../../core/look/index.js';
import { presetOptics } from './optics.js';
import { DETAIL_REGIONS, HAIR_STYLES, WornItemSchema, type DetailRegion, type HairStyle, type RegionCoverage, type VisorState, type WornItem } from './contracts.js';
import { FACE_COVER_REGIONS, requireDetailRegions, toDetailRegionSet } from './regions.js';

export type CoverageMap = Record<DetailRegion, RegionCoverage>;
export type PartialCoverage = Partial<Record<DetailRegion, RegionCoverage>>;

export const EXPOSED: Readonly<RegionCoverage> = Object.freeze({ state: 'exposed', fraction: 0, transmission: 1, contains: false });

/** Defaults of the coverage model, each with its basis. */
export const COVERAGE_DEFAULTS = {
  /** clear visor: uncoated polycarbonate loses ~4–5 % per surface to Fresnel reflection (n ≈ 1.58): ≈ 0.9 through two */
  clearVisorTransmission: 0.9,
  /** glasses: crown glass n ≈ 1.52, ≈ 4 % per surface: ≈ 0.92 through two */
  glassesTransmission: 0.92,
  /**
   * a cover, or a stack of covers, whose transmission (for a visor preset: the effective value of optics.ts, both
   * surfaces of the shell) is at or below this is opaque (combineRegion; coverageFromAppearance for visor presets)
   */
  opaqueBelowTransmission: 0.02,
  /**
   * lowest point of the rim below the head joint (m), per kind:
   * helmet 0.035 measured: Eq_helmet_shell of e2e-01-helmet (output/_detail/head/e2e-01-helmet.json, neutral state,
   * head-bone frame) reaches 35 mm below the head joint; hood 0.10 estimate (the opening ends at the collar); hat 0
   * estimate (a hat band sits above the ears, i.e. above the head joint).
   */
  rimDrop: { helmet: 0.035, hood: 0.1, hat: 0 } as Record<'helmet' | 'hood' | 'hat', number>,
  /** hair tucks under a rim by up to this much before it shows below it (m, estimate) */
  rimTuck: 0.01,
} as const;

/**
 * How far each hair style hangs below the head joint (m, head-bone frame) and how high its crown reaches above it.
 * Measured on the exports of output/_detail/head (neutral state): short02 (short) 0.040 below / 0.167 above on e2e-01,
 * ponytail01 (ponytail) 0.216 below / 0.159 above on e2e-01-field. The other styles are estimates from the catalog's
 * look: buzz to the nape hairline, bob to the chin (the chin is 83 mm below the joint on e2e-01), afro a nape volume,
 * long and braid to the shoulder blades.
 */
export const HAIR_EXTENT: Readonly<Record<HairStyle, { drop: number; crown: number; source: 'measured' | 'estimate' }>> = {
  buzz: { drop: 0.025, crown: 0.155, source: 'estimate' },
  short: { drop: 0.04, crown: 0.167, source: 'measured' },
  bob: { drop: 0.1, crown: 0.165, source: 'estimate' },
  ponytail: { drop: 0.216, crown: 0.159, source: 'measured' },
  long: { drop: 0.3, crown: 0.165, source: 'estimate' },
  afro: { drop: 0.06, crown: 0.21, source: 'estimate' },
  braid: { drop: 0.3, crown: 0.162, source: 'estimate' },
};

const opaque = (contains = false): RegionCoverage => ({ state: 'covered-opaque', fraction: 1, transmission: 0, contains });
const clear = (transmission: number, contains = false): RegionCoverage => ({ state: 'covered-transparent', fraction: 1, transmission, contains });
const partial = (fraction: number, contains = false): RegionCoverage => ({ state: 'partial', fraction, transmission: 1, contains });

function put(out: PartialCoverage, regions: readonly DetailRegion[], c: RegionCoverage): void {
  for (const r of regions) out[r] = { ...c };
}

/** Validates an item and refuses fields that do not apply to its kind (never ignores them silently). */
export function validateWornItem(item: WornItem): WornItem {
  const it = WornItemSchema.parse(item);
  const bad: string[] = [];
  if (it.visor !== undefined && it.kind !== 'helmet') bad.push('visor (helmet only)');
  if (it.up !== undefined && it.kind !== 'hood') bad.push('up (hood only)');
  if (it.covers !== undefined && it.kind !== 'garment') bad.push('covers (garment only)');
  if (it.rimDrop !== undefined && !['helmet', 'hood', 'hat'].includes(it.kind)) bad.push('rimDrop (helmet, hood or hat only)');
  if (it.transmission !== undefined && !(it.kind === 'glasses' || (it.kind === 'helmet' && it.visor === 'clear'))) bad.push('transmission (clear visor or glasses only)');
  if (bad.length) throw new Error(`coverage: item ${it.id} (${it.kind}) has field(s) that do not apply: ${bad.join(', ')}`);
  if (it.kind === 'garment') {
    if (!it.covers?.length) throw new Error(`coverage: garment ${it.id} needs covers (canonical regions)`);
    requireDetailRegions(it.covers, `coverage: garment ${it.id}`);
  }
  return it;
}

/** The regions one item covers and how. Regions it does not touch are absent (exposed). */
export function coverageOf(item: WornItem): PartialCoverage {
  const it = validateWornItem(item);
  const out: PartialCoverage = {};
  switch (it.kind) {
    case 'helmet': {
      const visor: VisorState = it.visor ?? 'none';
      put(out, ['scalp', 'ears'], opaque(true));
      if (visor === 'opaque') {
        put(out, ['hairline', ...FACE_COVER_REGIONS], opaque(true));
      } else if (visor === 'clear') {
        // measured on e2e-01-helmet: the fringe of short02 is seen through the visor from the front, so the hairline
        // is behind the glass, inside the helmet
        put(out, ['hairline', ...FACE_COVER_REGIONS], clear(it.transmission ?? COVERAGE_DEFAULTS.clearVisorTransmission, true));
      } else {
        // open-face shell, or the visor raised: the face is exposed, the shell (and a raised visor) over the brow
        put(out, ['hairline'], opaque(true));
        put(out, ['forehead'], partial(visor === 'open' ? 0.5 : 0.35));
      }
      return out;
    }
    case 'hood': {
      if (it.up === false) {
        put(out, ['shoulders'], partial(0.3));
        return out;
      }
      put(out, ['scalp', 'hairline', 'ears'], opaque(true));
      put(out, ['forehead'], partial(0.25));
      put(out, ['neck'], partial(0.5));
      return out;
    }
    case 'gloves':
      put(out, ['hands'], opaque());
      put(out, ['forearms'], partial(0.25));
      return out;
    case 'boots':
      put(out, ['feet'], opaque());
      put(out, ['shins'], partial(0.4));
      return out;
    case 'garment':
      put(out, requireDetailRegions(it.covers!, `coverage: garment ${it.id}`), opaque());
      return out;
    case 'mask':
      put(out, ['lips', 'mouth-interior', 'nose'], opaque());
      put(out, ['cheeks'], partial(0.5));
      put(out, ['jaw'], partial(0.6));
      return out;
    case 'glasses':
      put(out, ['eye.L', 'eye.R', 'eyelids.L', 'eyelids.R'], clear(it.transmission ?? COVERAGE_DEFAULTS.glassesTransmission));
      return out;
    case 'hat':
      put(out, ['scalp'], opaque(true));
      put(out, ['hairline'], partial(0.5));
      return out;
  }
}

/** Combine the coverage of several items into one entry per canonical region. */
export function combineCoverage(items: readonly WornItem[]): CoverageMap {
  const per = items.map(coverageOf);
  const out = {} as CoverageMap;
  for (const r of DETAIL_REGIONS) {
    const cs = per.map((p) => p[r]).filter((c): c is RegionCoverage => !!c);
    out[r] = combineRegion(cs);
  }
  return out;
}

/** Combine the covers of one region (see the module comment). */
export function combineRegion(cs: readonly RegionCoverage[]): RegionCoverage {
  if (!cs.length) return { ...EXPOSED };
  const contains = cs.some((c) => c.contains);
  if (cs.some((c) => c.state === 'covered-opaque')) return { state: 'covered-opaque', fraction: 1, transmission: 0, contains };
  // transparent covers multiply; a partial cover's opaque share stays opaque under (or over) a transparent cover, and
  // its uncovered share is seen through it: adding a cover never makes a region more visible
  const glass = cs.filter((c) => c.state === 'covered-transparent').reduce((p, c) => p * c.transmission, 1);
  const parts = cs.filter((c) => c.state === 'partial');
  const hasGlass = cs.some((c) => c.state === 'covered-transparent');
  // a cover (or a stack of them) that lets almost no light through is opaque, whichever way it was given (engine 0.1.0 kept
  // any transparent cover see-through, even at transmission 0, unless it came from a visor preset)
  const opaque = (t: number): boolean => t <= COVERAGE_DEFAULTS.opaqueBelowTransmission;
  if (hasGlass && opaque(glass)) return { state: 'covered-opaque', fraction: 1, transmission: 0, contains };
  if (parts.length) {
    const fraction = 1 - parts.reduce((p, c) => p * (1 - c.fraction), 1);
    const over = parts.reduce((p, c) => p * c.transmission, 1) * glass;
    // the uncovered share is seen through `over`: when that is opaque, nothing of the region is seen
    if (opaque(over)) return { state: 'covered-opaque', fraction: 1, transmission: 0, contains };
    return { state: 'partial', fraction, transmission: over, contains };
  }
  if (hasGlass) return { state: 'covered-transparent', fraction: 1, transmission: glass, contains };
  return { ...EXPOSED, contains };
}

// ---------------------------------------------------------------------------------------------------------------
// Hair under a rim

export interface HairContainment {
  /** an item encloses the scalp (helmet, hood up, hat) */
  contained: boolean;
  /** share of the hair's vertical extent below the rim (visible below a helmet or hood), 0..1 */
  emergentFraction: number;
  /** the lowest rim of the enclosing items (m below the head joint), null when nothing encloses the hair */
  rimDrop: number | null;
  hairDrop: number;
  /** coverage of the hair as a whole: covered-opaque + contains, or partial + contains when it emerges */
  coverage: RegionCoverage;
  reasons: string[];
}

/** Whether long hair emerges below the rim of a helmet, hood or hat. */
export function hairContainment(items: readonly WornItem[], style: HairStyle): HairContainment {
  if (!(HAIR_STYLES as readonly string[]).includes(style)) throw new Error(`coverage: unknown hair style "${style}" (${HAIR_STYLES.join(', ')})`);
  const ext = HAIR_EXTENT[style];
  const rims: number[] = [];
  const reasons: string[] = [];
  for (const raw of items) {
    const it = validateWornItem(raw);
    const encloses = it.kind === 'helmet' || it.kind === 'hat' || (it.kind === 'hood' && it.up !== false);
    if (!encloses) continue;
    const rim = it.rimDrop ?? COVERAGE_DEFAULTS.rimDrop[it.kind as 'helmet' | 'hood' | 'hat'];
    rims.push(rim);
    reasons.push(`${it.id} (${it.kind}) encloses the scalp, rim ${(rim * 1000).toFixed(0)} mm below the head joint`);
  }
  if (!rims.length) return { contained: false, emergentFraction: 0, rimDrop: null, hairDrop: ext.drop, coverage: { ...EXPOSED }, reasons: ['nothing encloses the hair'] };
  const rimDrop = Math.max(...rims);
  const below = ext.drop - rimDrop;
  const emergent = below > COVERAGE_DEFAULTS.rimTuck ? Math.min(1, below / (ext.drop + ext.crown)) : 0;
  if (emergent > 0) reasons.push(`${style} hair hangs ${(ext.drop * 1000).toFixed(0)} mm below the joint (${ext.source}): ${(emergent * 100).toFixed(0)} % of it emerges below the rim`);
  else reasons.push(`${style} hair (${(ext.drop * 1000).toFixed(0)} mm below the joint, ${ext.source}) stays inside`);
  const coverage: RegionCoverage = emergent > 0 ? { state: 'partial', fraction: 1 - emergent, transmission: 1, contains: true } : opaque(true);
  return { contained: true, emergentFraction: emergent, rimDrop, hairDrop: ext.drop, coverage, reasons };
}

// ---------------------------------------------------------------------------------------------------------------
// From a character appearance

/** The parts of an appearance spec or request this module reads (src/engines/character/system/appearance.ts). */
export interface AppearanceCoverageInput {
  /** catalog item ids (AppearanceSpec) or request items with kind and covers (AppearanceRequest) */
  items?: ReadonlyArray<string | { id: string; kind?: string; covers?: readonly string[] }>;
  /** EquipmentSpec (visorPreset) or AppearanceRequestEquipment (visor.preset) */
  equipment?: ReadonlyArray<{ id: string; shape: string; visorPreset?: string; visor?: { preset?: string } }>;
}

export interface AppearanceCoverage {
  items: WornItem[];
  hair: { id: string; style: HairStyle } | null;
  /** what was not turned into a coverer, and why */
  notes: string[];
}

/** The hair style of a catalog hair item id (short02 → short, ponytail01 → ponytail, …). Throws on an unknown id. */
export function hairStyleOfItem(id: string): HairStyle {
  const m = /^(buzz|short|bob|ponytail|long|afro|braid)\d*$/.exec(id);
  if (!m) throw new Error(`coverage: no hair style for item "${id}"`);
  return m[1] as HairStyle;
}

/**
 * Effective transmission of a look-library visor preset along a line of sight, as the renderer draws it: the visor is
 * a solidified shell (appearance_gen.py HELMET_VISOR thickness 3 mm), so the line crosses two surfaces, each evaluated
 * in full (optics.ts `double`). Not the preset's `transmission` field: glass-visor@1.0.0 declares 0.25 but is 65 %
 * metallic with a dark amber base, which lets about 5e-6 through (the Part V helmet renders show no face behind it).
 * Throws on an unknown preset.
 */
export function visorPresetTransmission(ref: string): number {
  if (!(ref.includes('@') ? lookMaterials.get(ref) : lookMaterials.latest(ref))) throw new Error(`coverage: unknown visor preset ${ref}`);
  return presetOptics(ref).double;
}

/** Worn items of a character appearance: garments, shoes, headwear, helmets; the hair item's style. */
export function coverageFromAppearance(app: AppearanceCoverageInput): AppearanceCoverage {
  const items: WornItem[] = [];
  const notes: string[] = [];
  let hair: AppearanceCoverage['hair'] = null;
  for (const raw of app.items ?? []) {
    const ref = typeof raw === 'string' ? catalogItem(raw) : raw.kind && raw.covers ? raw : { ...catalogItem(raw.id), ...raw };
    const kind = ref.kind;
    const covers = ref.covers ?? [];
    switch (kind) {
      case 'garment':
        items.push({ id: ref.id, kind: 'garment', covers: toDetailRegionSet('catalog-covers', covers) });
        break;
      case 'shoes':
        // a catalog shoe declares covers ['feet', 'legs'] for fitting (its upper reaches the shin under the hem);
        // for visibility it is footwear: the feet covered, the shins partly
        items.push({ id: ref.id, kind: 'boots' });
        notes.push(`${ref.id}: shoes treated as footwear (feet covered, shins partly)`);
        break;
      case 'headwear':
        items.push({ id: ref.id, kind: 'hat' });
        break;
      case 'hair':
        if (hair) throw new Error(`coverage: two hair items (${hair.id}, ${ref.id})`);
        hair = { id: ref.id, style: hairStyleOfItem(ref.id) };
        break;
      default:
        throw new Error(`coverage: item ${ref.id} has an unknown kind "${String(kind)}"`);
    }
  }
  for (const e of app.equipment ?? []) {
    if (e.shape === 'helmet') {
      const preset = e.visorPreset ?? e.visor?.preset ?? VISOR_DEFAULT_PRESET;
      const t = visorPresetTransmission(preset);
      if (t <= COVERAGE_DEFAULTS.opaqueBelowTransmission) {
        items.push({ id: e.id, kind: 'helmet', visor: 'opaque' });
        notes.push(`${e.id}: visor preset ${preset} lets ${t} through (effective, optics.ts): treated as opaque`);
      } else {
        items.push({ id: e.id, kind: 'helmet', visor: 'clear', transmission: t });
        notes.push(`${e.id}: helmet with a closed see-through visor (${preset}, effective transmission ${t})`);
      }
    } else notes.push(`${e.id}: ${e.shape} on a socket is an accessory, not a coverer`);
  }
  return { items, hair, notes };
}

// ---------------------------------------------------------------------------------------------------------------
// The legacy Three.js headgear (src/engines/character/runtime/outfits.ts headgear())

export type LegacyVisor = 'tinted' | 'clear' | 'mirrored';

/**
 * Worn items of a legacy headgear. A tinted or mirrored visor is opaque here, as the legacy builder treats it (it does
 * not build the face behind it); a headset covers nothing the engine tracks; a respirator is a mask.
 */
export const LEGACY_HEADGEAR: Readonly<Record<Headgear, (visor?: LegacyVisor) => WornItem[]>> = {
  none: () => [],
  'helmet-visor': (visor) => [{ id: 'helmet-visor', kind: 'helmet', visor: visor === 'clear' ? 'clear' : 'opaque' }],
  'hard-hat': () => [{ id: 'hard-hat', kind: 'hat' }],
  'hood-up': () => [{ id: 'hood-up', kind: 'hood', up: true }],
  beanie: () => [{ id: 'beanie', kind: 'hat' }],
  headset: () => [],
  respirator: () => [{ id: 'respirator', kind: 'mask' }],
};

export function legacyHeadgearItems(headgear: string, visor?: LegacyVisor): WornItem[] {
  const f = (LEGACY_HEADGEAR as Record<string, (v?: LegacyVisor) => WornItem[]>)[headgear];
  if (!f) throw new Error(`coverage: unknown legacy headgear "${headgear}" (${Object.keys(LEGACY_HEADGEAR).join(', ')})`);
  return f(visor);
}

/** Regions whose opaque cover means "do not build the face" in the legacy sense. */
export const LEGACY_FACE_REGIONS: readonly DetailRegion[] = ['eye.L', 'eye.R', 'nose', 'lips', 'cheeks'];

/**
 * The legacy builder's two flags from a coverage map: coversHair = the scalp is enclosed by an opaque item (the hair is
 * not built); coversFace = every legacy face region is covered opaquely (the face is not built).
 */
export function legacyFlags(c: CoverageMap): { coversHair: boolean; coversFace: boolean } {
  return {
    coversHair: c.scalp.state === 'covered-opaque' && c.scalp.contains,
    coversFace: LEGACY_FACE_REGIONS.every((r) => c[r].state === 'covered-opaque'),
  };
}
