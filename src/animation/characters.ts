/**
 * Character library — persistent, reusable cast definitions.
 *
 * A character is defined ONCE here and referenced by id from any film's cast,
 * which guarantees identical proportions, outfit and colors across shots and
 * across episodes. The runtime builds the mesh rig procedurally from these
 * numbers (src/animation/runtime/character.ts).
 */
import { palette } from '../core/style.js';

export interface CharacterDef {
  id: string;
  name: string;
  description: string;
  /** Standing height in metres. All body parts are derived from it (see VISUAL_BIBLE.md §Characters). */
  height: number;
  /** 0 = slim, 1 = heavy. Scales girth, never height. */
  build: number;
  skin: string;
  hair: { style: 'short' | 'cropped' | 'bun' | 'hood-up'; color: string };
  outfit: {
    coat: string; // expedition parka
    coatTrim: string; // reflective / contrasting band
    trousers: string;
    boots: string;
    gloves: string;
  };
  accessories: Array<'goggles' | 'badge' | 'headlamp' | 'scarf'>;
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
    skin: '#8e5f45',
    hair: { style: 'bun', color: '#4a3426' },
    outfit: {
      coat: palette.expeditionOrange,
      coatTrim: '#8c8a80',
      trousers: '#2d3033',
      boots: '#1d1b19',
      gloves: '#26292c',
    },
    accessories: ['goggles', 'badge'],
    gait: 0.9,
  },
  'jonah-okafor': {
    id: 'jonah-okafor',
    name: 'Jonah Okafor',
    description: 'Field technician. Taller, broader, olive parka with scarf, carries the team flashlight.',
    height: 1.86,
    build: 0.6,
    skin: '#6b4632',
    hair: { style: 'cropped', color: '#141110' },
    outfit: {
      coat: palette.parkaOlive,
      coatTrim: '#8c8a7a',
      trousers: '#24272a',
      boots: '#1a1816',
      gloves: '#2a2622',
    },
    accessories: ['scarf', 'headlamp'],
    gait: 1.0,
  },
};
