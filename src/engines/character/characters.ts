/**
 * Character library — persistent, reusable cast definitions (shared by Node and the browser runtime).
 *
 * A character is defined ONCE here and referenced by id from any film's cast, which guarantees identical
 * proportions, wardrobe and colours across shots and across episodes. The runtime builds the body, the
 * articulated hands and the modular outfit procedurally from these numbers (src/engines/character/runtime/).
 *
 * Wardrobe is modular: one outfit *base* (garment family) + headgear + gear items. Faces are de-emphasised
 * by design — helmets, visors, hoods, respirators and framing carry identity (docs/VISUAL_BIBLE.md §7).
 */
import { wardrobe as W } from '../../core/style.js';

export const OUTFIT_BASES = {
  'expedition-parka': 'Insulated expedition parka (hood down, reflective band, pockets, yoke seam), cargo trousers, boots.',
  biosuit: 'One-piece coated biohazard suit: reinforcement panels, ribbed joints, taped glove cuffs, overboots. Pair with helmet-visor.',
  'lab-coat': 'Knee-length researcher coat (open front, lapels, pockets) over a sweater, trousers, leather shoes.',
  'tech-uniform': 'Technical coverall: reflective strips, zip, chest pockets, belt; pairs with harness, tool-belt, knee-pads.',
  civilian: 'Everyday clothes: short work jacket over a knit, jeans, worn boots.',
} as const;
export type OutfitBase = keyof typeof OUTFIT_BASES;

export const HEADGEAR = {
  none: 'Bare head (hair visible).',
  'helmet-visor': 'Sealed helmet with a large visor (tint set by outfit.visor) and a neck ring.',
  'hard-hat': 'Industrial hard hat with brim and chin strap.',
  'hood-up': 'Parka hood raised, fur-less insulated rim.',
  beanie: 'Knit cap.',
  headset: 'Single-ear headset with boom microphone (control-room operators).',
  respirator: 'Half-face respirator with twin filter cartridges.',
} as const;
export type Headgear = keyof typeof HEADGEAR;

export const GEAR = {
  goggles: 'Expedition goggles pushed up on the forehead.',
  badge: 'Clip-on ID badge on the chest.',
  headlamp: 'Elastic-strap headlamp.',
  scarf: 'Knitted scarf.',
  harness: 'Chest/shoulder harness with straps and buckles.',
  backpack: 'Compact technical backpack.',
  'tool-belt': 'Belt with pouches and a holstered tool.',
  radio: 'Shoulder radio with antenna.',
  lanyard: 'ID card on a lanyard.',
  glasses: 'Thin-rimmed glasses.',
  'oxygen-pack': 'Back-mounted air/filtration unit with a hose to the helmet.',
  'knee-pads': 'Hard knee pads.',
} as const;
export type Gear = keyof typeof GEAR;

export interface Outfit {
  base: OutfitBase;
  /** Main garment colour. */
  primary: string;
  /** Panels, yokes, reinforcements. */
  secondary: string;
  /** Trims, tapes, reflective strips (the one functional accent). */
  accent: string;
  /** Layer under an open coat/jacket. */
  under?: string;
  trousers: string;
  boots: string;
  /** Glove colour; omit for bare hands. */
  gloves?: string;
  headgear: Headgear;
  visor?: 'tinted' | 'clear' | 'mirrored';
  gear: Gear[];
  /** Text on badges/patches (e.g. the institution). */
  insignia?: string;
}

export interface CharacterDef {
  id: string;
  name: string;
  description: string;
  /** Standing height in metres. All body parts are derived from it (see docs/VISUAL_BIBLE.md §7). */
  height: number;
  /** 0 = slim, 1 = heavy. Scales girth, never height. */
  build: number;
  /** 0 = narrow shoulders / wider hips … 1 = broad shoulders / narrow hips. */
  frame: number;
  skin: string;
  hair: { style: 'short' | 'cropped' | 'bun' | 'ponytail' | 'shaved' | 'swept'; color: string };
  outfit: Outfit;
  /** Walk character: 0.85 = cautious, 1.0 = neutral, 1.15 = brisk. */
  gait: number;
}

export const characters: Record<string, CharacterDef> = {
  'ilse-maren': {
    id: 'ilse-maren',
    name: 'Dr. Ilse Maren',
    description: 'Recovery team lead, signal engineer. Measured, deliberate movement. Faded expedition-orange parka.',
    height: 1.72,
    build: 0.35,
    frame: 0.35,
    skin: '#8e5f45',
    hair: { style: 'bun', color: '#4a3426' },
    outfit: {
      base: 'expedition-parka',
      primary: W.parkaOrange,
      secondary: '#7a3c20',
      accent: W.parkaTrim,
      trousers: '#2d3033',
      boots: W.boots,
      gloves: W.gloveDark,
      headgear: 'none',
      gear: ['goggles', 'badge'],
      insignia: 'MERIDIAN',
    },
    gait: 0.9,
  },
  'jonah-okafor': {
    id: 'jonah-okafor',
    name: 'Jonah Okafor',
    description: 'Field technician. Taller, broader, olive parka with scarf, carries the team flashlight.',
    height: 1.86,
    build: 0.6,
    frame: 0.8,
    skin: '#6b4632',
    hair: { style: 'cropped', color: '#141110' },
    outfit: {
      base: 'expedition-parka',
      primary: W.parkaOlive,
      secondary: '#36372a',
      accent: '#8c8a7a',
      trousers: '#24272a',
      boots: '#1a1816',
      gloves: '#2a2622',
      headgear: 'none',
      gear: ['scarf', 'headlamp'],
    },
    gait: 1.0,
  },
  'mira-solberg': {
    id: 'mira-solberg',
    name: 'Dr. Mira Solberg',
    description: 'Containment biologist. Sealed biosuit with tinted visor and air unit; precise, economical hand work.',
    height: 1.68,
    build: 0.3,
    frame: 0.3,
    skin: '#c79a7e',
    hair: { style: 'ponytail', color: '#6b4a32' },
    outfit: {
      base: 'biosuit',
      primary: W.biosuit,
      secondary: W.biosuitPanel,
      accent: W.hazardTape,
      trousers: W.biosuit,
      boots: W.biosuitSeal,
      gloves: W.gloveNitrile,
      headgear: 'helmet-visor',
      visor: 'tinted',
      gear: ['oxygen-pack', 'harness', 'badge'],
      insignia: 'CONTAINMENT 4',
    },
    gait: 0.92,
  },
  'teodor-vance': {
    id: 'teodor-vance',
    name: 'Prof. Teodor Vance',
    description: 'Observatory astronomer, sixties. Long researcher coat over a dark sweater, glasses, ID on a lanyard. Unhurried.',
    height: 1.79,
    build: 0.45,
    frame: 0.55,
    skin: '#b98b6e',
    hair: { style: 'swept', color: '#8d877d' },
    outfit: {
      base: 'lab-coat',
      primary: W.labCoat,
      secondary: '#a9a395',
      accent: '#5a5f66',
      under: W.sweater,
      trousers: W.trousers,
      boots: '#2b2119',
      headgear: 'none',
      gear: ['glasses', 'lanyard'],
      insignia: 'KESTREL OBS.',
    },
    gait: 0.85,
  },
  'kaito-reyes': {
    id: 'kaito-reyes',
    name: 'Kaito Reyes',
    description: 'Platform systems technician. Slate coverall with reflective strips, harness, tool belt, hard hat, radio.',
    height: 1.76,
    build: 0.5,
    frame: 0.7,
    skin: '#a87650',
    hair: { style: 'short', color: '#1b1612' },
    outfit: {
      base: 'tech-uniform',
      primary: W.coverall,
      secondary: W.coverallPanel,
      accent: W.reflective,
      trousers: W.coverall,
      boots: W.boots,
      gloves: '#3a3630',
      headgear: 'hard-hat',
      gear: ['harness', 'tool-belt', 'radio', 'knee-pads'],
      insignia: 'RIG 7',
    },
    gait: 1.05,
  },
  'ana-petrov': {
    id: 'ana-petrov',
    name: 'Ana Petrov',
    description: 'Civilian witness, local radio operator. Work jacket over a knit, jeans, scarf. Cautious.',
    height: 1.65,
    build: 0.4,
    frame: 0.25,
    skin: '#d2a789',
    hair: { style: 'ponytail', color: '#2e231c' },
    outfit: { base: 'civilian', primary: W.civilianJacket, secondary: '#463a2f', accent: '#8a7d6c', under: W.knit, trousers: W.denim, boots: '#2b2420', headgear: 'none', gear: ['scarf'] },
    gait: 0.88,
  },
  'operator-hale': {
    id: 'operator-hale',
    name: 'Sam Hale',
    description: 'Control-room operator on night shift. Technical uniform, headset, sleeves down, no gloves.',
    height: 1.74,
    build: 0.55,
    frame: 0.6,
    skin: '#7a5440',
    hair: { style: 'cropped', color: '#191512' },
    outfit: { base: 'tech-uniform', primary: '#454c52', secondary: '#33393e', accent: '#8f9296', trousers: '#33393e', boots: W.boots, headgear: 'headset', gear: ['badge'], insignia: 'CONTROL' },
    gait: 0.95,
  },
};
