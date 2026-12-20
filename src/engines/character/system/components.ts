/**
 * Character building blocks (docs/character-system/ASSET_LIBRARY.md): garments, footwear, gloves, headwear and
 * equipment, each addressed as `id@MAJOR.MINOR.PATCH` and immutable once published (tests snapshot them).
 *
 * A block declares what it covers on the body, which layer it occupies, where it mounts, which palette and material
 * slots and parameters it accepts, how it changes the face's visibility, and — honestly — which backend can build it
 * today. Blocks describe capabilities; they are not finished characters. A character combines any number of them.
 *
 * Version 1.0.0 of the legacy blocks describes exactly what the existing builders draw:
 *   Three.js  the procedural outfit system (runtime/outfits.ts): one outfit base, one headgear, gear items
 *   Cycles    the sealed-suit costume system (cycles/blender/costume.py): suit, gloves, boots, helmet and modules
 * A future block (layered garments on any body, rebuilt per body) gets a new id; nothing here changes for it.
 */
import { GEAR, HEADGEAR, OUTFIT_BASES, type Gear, type Headgear, type OutfitBase } from '../characters.js';
import { SEALED_SUIT_HELMETS, SEALED_SUIT_PRESETS } from '../../../core/scene-contract.js';

/** Body regions a block covers (clothing fit, layer conflicts, coverage checks). */
export const REGIONS = ['head', 'face', 'neck', 'torso', 'upper-arms', 'forearms', 'hands', 'pelvis', 'thighs', 'shins', 'feet'] as const;
export type Region = (typeof REGIONS)[number];

/** Garment layers from the skin outwards. Two blocks may share a region only on different layers. */
export const LAYERS = ['base', 'mid', 'outer', 'shell'] as const;
export type Layer = (typeof LAYERS)[number];

/** Body sockets: where rigid equipment mounts (positions from the proportions, representation.ts). */
export const SOCKETS = ['head-top', 'face', 'neck', 'chest', 'back', 'waist', 'hip-l', 'hip-r', 'shoulder-l', 'shoulder-r', 'wrist-l', 'wrist-r', 'knee-l', 'knee-r', 'thigh-l', 'thigh-r'] as const;
export type Socket = (typeof SOCKETS)[number];

export type ComponentKind = 'garment' | 'footwear' | 'gloves' | 'headwear' | 'equipment';

/** native: the backend builds it; approximate: builds a documented stand-in; none: cannot build it. */
export type BuildSupport = 'native' | 'approximate' | 'none';

export interface ParamDef {
  type: 'number' | 'enum' | 'boolean';
  range?: [number, number];
  values?: readonly string[];
}

export interface CharacterComponent {
  id: string;
  version: string;
  kind: ComponentKind;
  description: string;
  covers: Region[];
  /** garments, footwear, gloves, headwear */
  layer?: Layer;
  /** equipment: default socket; `exclusive` = nothing else may mount there */
  socket?: { default: Socket; exclusive: boolean };
  /** colour slots (`colors`); the first is required */
  palette: string[];
  /** material slots (`materials` → internal Stage 1 (global stage 1) PBR preset) */
  materialSlots: string[];
  params: Record<string, ParamDef>;
  /** how the block changes the face's visibility; `param` = decided by a parameter value (visor) */
  face: 'none' | 'partial' | 'covered' | { param: string; covered: string[]; partial: string[] };
  build: { threejs: BuildSupport; cycles: BuildSupport };
  /** where the builder lives (code paths) */
  builders: Partial<Record<'threejs' | 'cycles', string>>;
  status: 'stable' | 'experimental';
}

export const refOf = (c: { id: string; version: string }) => `${c.id}@${c.version}`;

const THREE_OUTFITS = 'src/engines/character/runtime/outfits.ts';
const COSTUME = 'src/engines/cycles/blender/costume.py';

/** Regions of each legacy outfit base (it includes trousers and boots). */
const OUTFIT_COVERS: Region[] = ['torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins', 'feet'];

const outfit = (base: OutfitBase): CharacterComponent => ({
  id: `outfit-${base}`,
  version: '1.0.0',
  kind: 'garment',
  description: OUTFIT_BASES[base],
  covers: base === 'biosuit' ? [...OUTFIT_COVERS, 'neck'] : OUTFIT_COVERS,
  layer: 'outer',
  palette: ['primary', 'secondary', 'accent', 'under', 'trousers', 'boots'],
  materialSlots: [],
  params: {},
  face: 'none',
  build: { threejs: 'native', cycles: 'none' },
  builders: { threejs: THREE_OUTFITS },
  status: 'stable',
});

const HEADWEAR_COVERS: Record<Exclude<Headgear, 'none'>, Region[]> = {
  'helmet-visor': ['head', 'face', 'neck'],
  'hard-hat': ['head'],
  'hood-up': ['head', 'neck'],
  beanie: ['head'],
  headset: ['head'],
  respirator: ['face'],
};

const headwear = (h: Exclude<Headgear, 'none'>): CharacterComponent => ({
  id: `headgear-${h}`,
  version: '1.0.0',
  kind: 'headwear',
  description: HEADGEAR[h],
  covers: HEADWEAR_COVERS[h],
  layer: 'shell',
  palette: [],
  materialSlots: [],
  params: h === 'helmet-visor' ? { visor: { type: 'enum', values: ['tinted', 'clear', 'mirrored'] } } : {},
  face: h === 'helmet-visor' ? { param: 'visor', covered: ['tinted', 'mirrored'], partial: [] } : h === 'respirator' ? 'partial' : 'none',
  build: { threejs: 'native', cycles: 'none' },
  builders: { threejs: THREE_OUTFITS },
  status: 'stable',
});

const GEAR_SOCKET: Record<Gear, { default: Socket; exclusive: boolean; face?: 'partial' }> = {
  goggles: { default: 'head-top', exclusive: false },
  badge: { default: 'chest', exclusive: false },
  headlamp: { default: 'head-top', exclusive: false },
  scarf: { default: 'neck', exclusive: true },
  harness: { default: 'chest', exclusive: false },
  backpack: { default: 'back', exclusive: true },
  'tool-belt': { default: 'waist', exclusive: true },
  radio: { default: 'shoulder-l', exclusive: true },
  lanyard: { default: 'neck', exclusive: false },
  glasses: { default: 'face', exclusive: true },
  'oxygen-pack': { default: 'back', exclusive: true },
  'knee-pads': { default: 'knee-l', exclusive: true },
};

const gear = (g: Gear): CharacterComponent => ({
  id: `gear-${g}`,
  version: '1.0.0',
  kind: 'equipment',
  description: GEAR[g],
  covers: [],
  socket: { default: GEAR_SOCKET[g].default, exclusive: GEAR_SOCKET[g].exclusive },
  palette: [],
  materialSlots: [],
  params: {},
  face: 'none',
  build: { threejs: 'native', cycles: 'none' },
  builders: { threejs: THREE_OUTFITS },
  status: 'stable',
});

/** Gloves drawn by the Three.js outfit system from one colour. */
const GLOVES: CharacterComponent = {
  id: 'gloves-work',
  version: '1.0.0',
  kind: 'gloves',
  description: 'Work gloves over the procedural hand (one colour; the fingers keep their joints).',
  covers: ['hands'],
  layer: 'outer',
  palette: ['main'],
  materialSlots: [],
  params: {},
  face: 'none',
  build: { threejs: 'native', cycles: 'none' },
  builders: { threejs: THREE_OUTFITS },
  status: 'stable',
};

/**
 * The Cycles costume system as one block: suit derived from the body mesh (inherits its skin weights), gloves, boots,
 * helmet with visor and the preset's rigid modules. Version = the costume system version identities pin.
 */
const SEALED_SUIT: CharacterComponent = {
  id: 'sealed-suit',
  version: '0.2.0',
  kind: 'garment',
  description: 'Sealed protective suit built from the body mesh (Blender costume system): suit, gloves, boots, helmet with visor and role modules.',
  covers: ['head', 'face', 'neck', 'torso', 'upper-arms', 'forearms', 'hands', 'pelvis', 'thighs', 'shins', 'feet'],
  layer: 'shell',
  palette: [],
  materialSlots: [],
  params: { preset: { type: 'enum', values: SEALED_SUIT_PRESETS }, helmet: { type: 'enum', values: SEALED_SUIT_HELMETS } },
  face: 'covered',
  build: { threejs: 'none', cycles: 'native' },
  builders: { cycles: COSTUME },
  status: 'experimental',
};

export const COMPONENTS: CharacterComponent[] = [
  ...(Object.keys(OUTFIT_BASES) as OutfitBase[]).map(outfit),
  ...(Object.keys(HEADGEAR) as Headgear[]).filter((h): h is Exclude<Headgear, 'none'> => h !== 'none').map(headwear),
  ...(Object.keys(GEAR) as Gear[]).map(gear),
  GLOVES,
  SEALED_SUIT,
];

const BY_REF = new Map(COMPONENTS.map((c) => [refOf(c), c]));
if (BY_REF.size !== COMPONENTS.length) throw new Error('duplicate character component reference');

export function component(ref: string): CharacterComponent | undefined {
  return BY_REF.get(ref);
}
