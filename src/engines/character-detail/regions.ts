/**
 * Canonical regions of the character detail engine (Stage III Part V, global stage 4) and the explicit mapping of every
 * older region vocabulary of the repository onto them. Each vocabulary is imported from its owner (never copied), and
 * each of its terms has a row in the table below; `toDetailRegions` throws on a term it does not know, so a vocabulary
 * that gains a term fails loudly (tests/character-detail-visibility.test.ts walks every term of every vocabulary).
 *
 * The same word can mean different things in two vocabularies (`head` in the appearance catalog is the crown a hat
 * sits on; `head` in the deformation engine's body parts is everything above the shoulders, neck included), so a
 * lookup always names its vocabulary.
 */
import { characterSystem } from '../character/index.js';
import { BODY_PARTS } from '../deformation/index.js';
import { BODY_REGIONS } from '../physics/index.js';

const { APPEARANCE_CATALOG } = characterSystem.appearance;
const COMPONENT_REGIONS_VOCABULARY = characterSystem.REGIONS;
const { MASK_CLASSES } = characterSystem.visualQuality;
import { DETAIL_COMPONENTS, DETAIL_REGIONS, type DetailComponent, type DetailRegion } from './contracts.js';

/** The region vocabularies that exist in the repository. */
export const REGION_VOCABULARIES = ['catalog-covers', 'components', 'physics-garment', 'deformation-parts', 'mask-classes'] as const;
export type RegionVocabulary = (typeof REGION_VOCABULARIES)[number];

/** Head regions above the neck, in DETAIL_REGIONS order. */
export const HEAD_REGIONS: readonly DetailRegion[] = ['scalp', 'hairline', 'forehead', 'brows', 'eye.L', 'eye.R', 'eyelids.L', 'eyelids.R', 'nose', 'cheeks', 'ears', 'lips', 'mouth-interior', 'jaw'];
/** The face: what a full visor covers and an open-face shell leaves exposed. */
export const FACE_COVER_REGIONS: readonly DetailRegion[] = ['forehead', 'brows', 'eye.L', 'eye.R', 'eyelids.L', 'eyelids.R', 'nose', 'cheeks', 'lips', 'mouth-interior', 'jaw'];
/** Body regions below the head. */
export const BODY_DETAIL_REGIONS: readonly DetailRegion[] = ['neck', 'shoulders', 'torso', 'upper-arms', 'forearms', 'hands', 'pelvis', 'thighs', 'shins', 'feet'];

const SKIN_REGIONS = DETAIL_REGIONS.filter((r) => r !== 'eye.L' && r !== 'eye.R' && r !== 'mouth-interior');

/** Every term the appearance catalog uses in `covers` (APPEARANCE_CATALOG), in first-seen order. */
export const CATALOG_COVER_TERMS: readonly string[] = [...new Set(APPEARANCE_CATALOG.flatMap((c) => c.covers))];

/**
 * The mapping tables. Rows are explicit; the comment on a row says why it is not the obvious identity.
 *
 * - catalog-covers: `covers` of src/engines/character/system/appearance.ts (APPEARANCE_CATALOG). A suit's `torso`
 *   reaches the shoulders; `legs` is a trouser (pelvis to the ankle, so the shins too); `head` is the crown under a
 *   hat (headwear); `scalp` is where a hair item grows.
 * - components: REGIONS of src/engines/character/system/components.ts (legacy blocks). `head` there is the head
 *   without the face (crown, hairline, ears: what a hood covers); `face` is the face including the mouth.
 * - physics-garment: BODY_REGIONS of src/engines/physics/garment/contracts.ts (collision regions). Joints (elbows,
 *   wrists, knees, ankles, hips) map to the two segments they join; chest, abdomen and back are the torso.
 * - deformation-parts: BODY_PARTS of src/engines/deformation/topology.ts. `head` is every bone partOfBone() puts in
 *   it, neck bones included; `torso` holds the clavicles (shoulders); an arm runs from shoulder01 to the forearm.
 * - mask-classes: the keys of MASK_CLASSES in src/engines/character/system/visual-quality.ts (ID-mask classes of
 *   quality_views.py: brows and lashes are `hair`, headwear is `garment`, teeth and tongue are `other`, equipment is a
 *   helmet or a socket part: chest, back, belt, wrist, head-top).
 */
export const REGION_TABLES: Readonly<Record<RegionVocabulary, Readonly<Record<string, readonly DetailRegion[]>>>> = {
  'catalog-covers': {
    torso: ['shoulders', 'torso'],
    arms: ['upper-arms', 'forearms'],
    legs: ['pelvis', 'thighs', 'shins'],
    feet: ['feet'],
    head: ['scalp', 'hairline'],
    scalp: ['scalp'],
  },
  components: {
    head: ['scalp', 'hairline', 'ears'],
    face: ['forehead', 'brows', 'eye.L', 'eye.R', 'eyelids.L', 'eyelids.R', 'nose', 'cheeks', 'lips', 'mouth-interior', 'jaw'],
    neck: ['neck'],
    torso: ['shoulders', 'torso'],
    'upper-arms': ['upper-arms'],
    forearms: ['forearms'],
    hands: ['hands'],
    pelvis: ['pelvis'],
    thighs: ['thighs'],
    shins: ['shins'],
    feet: ['feet'],
  } satisfies Record<(typeof COMPONENT_REGIONS_VOCABULARY)[number], readonly DetailRegion[]>,
  'physics-garment': {
    head: HEAD_REGIONS,
    neck: ['neck'],
    shoulders: ['shoulders'],
    chest: ['torso'],
    abdomen: ['torso'],
    back: ['torso'],
    pelvis: ['pelvis'],
    hips: ['pelvis', 'thighs'],
    upperArms: ['upper-arms'],
    elbows: ['upper-arms', 'forearms'],
    forearms: ['forearms'],
    wrists: ['forearms', 'hands'],
    hands: ['hands'],
    thighs: ['thighs'],
    knees: ['thighs', 'shins'],
    calves: ['shins'],
    ankles: ['shins', 'feet'],
    feet: ['feet'],
  } satisfies Record<(typeof BODY_REGIONS)[number], readonly DetailRegion[]>,
  'deformation-parts': {
    torso: ['shoulders', 'torso'],
    pelvis: ['pelvis'],
    head: [...HEAD_REGIONS, 'neck'],
    'arm.L': ['shoulders', 'upper-arms', 'forearms'],
    'arm.R': ['shoulders', 'upper-arms', 'forearms'],
    'hand.L': ['hands'],
    'hand.R': ['hands'],
    'leg.L': ['thighs', 'shins'],
    'leg.R': ['thighs', 'shins'],
    'foot.L': ['feet'],
    'foot.R': ['feet'],
  } satisfies Record<(typeof BODY_PARTS)[number], readonly DetailRegion[]>,
  'mask-classes': {
    skin: SKIN_REGIONS,
    eyes: ['eye.L', 'eye.R'],
    hair: ['scalp', 'hairline', 'brows', 'eyelids.L', 'eyelids.R'],
    garment: ['scalp', 'hairline', 'shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins', 'feet'],
    equipment: [...HEAD_REGIONS.filter((r) => r !== 'mouth-interior'), 'neck', 'torso', 'pelvis', 'forearms'],
    other: ['mouth-interior'],
  } satisfies Record<keyof typeof MASK_CLASSES, readonly DetailRegion[]>,
};

/** The terms of a vocabulary as its owner defines them (imported constants, not the table's keys). */
export function vocabularyTerms(v: RegionVocabulary): readonly string[] {
  switch (v) {
    case 'catalog-covers':
      return CATALOG_COVER_TERMS;
    case 'components':
      return COMPONENT_REGIONS_VOCABULARY;
    case 'physics-garment':
      return BODY_REGIONS;
    case 'deformation-parts':
      return BODY_PARTS;
    case 'mask-classes':
      return Object.keys(MASK_CLASSES);
  }
}

const isRegion = (s: string): s is DetailRegion => (DETAIL_REGIONS as readonly string[]).includes(s);
export const isDetailRegion = isRegion;

/** Canonical regions of one term of one vocabulary. Throws on an unknown vocabulary or term (never guesses). */
export function toDetailRegions(vocabulary: RegionVocabulary, term: string): DetailRegion[] {
  const table = REGION_TABLES[vocabulary];
  if (!table) throw new Error(`regions: unknown vocabulary "${vocabulary}" (${REGION_VOCABULARIES.join(', ')})`);
  const hit = Object.prototype.hasOwnProperty.call(table, term) ? table[term] : undefined;
  if (!hit || !hit.length) throw new Error(`regions: unknown term "${term}" in vocabulary "${vocabulary}" (known: ${Object.keys(table).join(', ')})`);
  return [...hit];
}

/** Union of the canonical regions of several terms, in DETAIL_REGIONS order. */
export function toDetailRegionSet(vocabulary: RegionVocabulary, terms: readonly string[]): DetailRegion[] {
  const s = new Set<DetailRegion>();
  for (const t of terms) for (const r of toDetailRegions(vocabulary, t)) s.add(r);
  return DETAIL_REGIONS.filter((r) => s.has(r));
}

/** A list of canonical region names, checked (throws on anything that is not a DetailRegion). */
export function requireDetailRegions(names: readonly string[], context = 'regions'): DetailRegion[] {
  const bad = names.filter((n) => !isRegion(n));
  if (bad.length) throw new Error(`${context}: not canonical region(s): ${bad.join(', ')} (canonical: ${DETAIL_REGIONS.join(', ')})`);
  return [...names] as DetailRegion[];
}

/**
 * The regions each component lives on: its visibility is the coverage of these regions. Equipment and accessories
 * are the coverers themselves and live on no region (nothing the engine knows covers them).
 */
export const COMPONENT_REGIONS: Readonly<Record<DetailComponent, readonly DetailRegion[]>> = {
  'face-skin': ['forehead', 'brows', 'eyelids.L', 'eyelids.R', 'nose', 'cheeks', 'lips', 'jaw'],
  eyes: ['eye.L', 'eye.R'],
  eyelashes: ['eyelids.L', 'eyelids.R'],
  eyebrows: ['brows'],
  teeth: ['mouth-interior'],
  tongue: ['mouth-interior'],
  'oral-cavity': ['mouth-interior'],
  scalp: ['scalp', 'hairline'],
  hair: ['scalp', 'hairline'],
  ears: ['ears'],
  'body-skin': ['neck', 'shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  hands: ['hands'],
  feet: ['feet'],
  clothing: ['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  equipment: [],
  accessories: [],
};

/** Components that live on a region (inverse of COMPONENT_REGIONS). */
export function componentsOnRegion(region: DetailRegion): DetailComponent[] {
  return DETAIL_COMPONENTS.filter((c) => COMPONENT_REGIONS[c].includes(region));
}
