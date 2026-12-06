/**
 * Legacy bridge (docs/character-system/ARCHITECTURE.md §Compatibility): the existing character library
 * (characters.ts, CharacterDef) ⇄ the character specification.
 *
 *   fromLegacy(def)   a CharacterDef as a CharacterSpec, losslessly: toLegacy(fromLegacy(def)) equals def, so its
 *                     legacy identity hash (identity.ts) is unchanged (tested for every character in the library)
 *   toLegacy(spec)    the CharacterDef the existing builders draw: the Three.js runtime (outfit base, headgear, gear)
 *                     and, with a sealed suit, the Blender costume system. A new character made of blocks these
 *                     builders support is drawable today without any change to the renderers.
 *
 * The legacy library stays the source of truth for every existing cast (ARCHIVE 001–003). Nothing here writes it.
 */
import crypto from 'node:crypto';
import type { CharacterDef, Gear, Headgear, Outfit, OutfitBase } from '../characters.js';
import { CINEMATIC_SYSTEMS, SEALED_SUIT_HELMETS, SEALED_SUIT_PRESETS } from '../../../core/scene-contract.js';
import { CHARACTER_SPEC_SCHEMA, type CharacterSpec, type ItemSpec } from './spec.js';

export const LEGACY_GENERATOR = '1.0.0';
const HAIR_STYLES = ['short', 'cropped', 'bun', 'ponytail', 'shaved', 'swept'] as const;

/** A stable seed from an id (generation.seed of a converted character). */
export function seedOf(id: string): number {
  return crypto.createHash('sha256').update(id).digest().readUInt32BE(0) & 0x7fffffff;
}

function faceOf(o: Outfit): CharacterSpec['head']['face'] {
  if (o.headgear === 'helmet-visor') return o.visor === 'clear' ? 'visible' : 'covered';
  if (o.headgear === 'respirator') return 'partial';
  return 'visible';
}

function firstSentence(s: string): string {
  const t = s.split('. ')[0].replace(/\.$/, '');
  return t.length > 80 ? `${t.slice(0, 77)}...` : t;
}

export function fromLegacy(def: CharacterDef): CharacterSpec {
  const o = def.outfit;
  if (o.visor && o.headgear !== 'helmet-visor') throw new Error(`${def.id}: a visor without the helmet-visor headgear has no block`);
  const only = def.cinematic ? { renderers: ['threejs' as const] } : {};
  const colors: Record<string, string> = { primary: o.primary, secondary: o.secondary, accent: o.accent, trousers: o.trousers, boots: o.boots };
  if (o.under) colors.under = o.under;
  const wardrobe: ItemSpec[] = [{ component: `outfit-${o.base}@1.0.0`, colors, ...(o.insignia ? { marking: o.insignia } : {}), ...only }];
  if (o.gloves) wardrobe.push({ component: 'gloves-work@1.0.0', colors: { main: o.gloves }, ...only });
  if (o.headgear !== 'none') wardrobe.push({ component: `headgear-${o.headgear}@1.0.0`, ...(o.visor ? { params: { visor: o.visor } } : {}), ...only });
  const c = def.cinematic;
  if (c)
    wardrobe.push({
      component: `${c.system}@${c.systemVersion}`,
      params: { preset: c.preset, helmet: c.helmet },
      ...(c.marking ? { marking: c.marking } : {}),
      renderers: ['cycles'],
    });
  return {
    schema: CHARACTER_SPEC_SCHEMA,
    identity: { id: def.id, name: def.name, version: '1.0.0' },
    narrative: { role: firstSentence(def.description), occupation: firstSentence(def.description), description: def.description },
    body: {
      height: def.height,
      build: def.build,
      frame: def.frame,
      // the legacy Three.js body has no muscle parameter: neutral; a cinematic identity keeps its MakeHuman values
      muscularity: c ? c.body.muscle : 0.5,
      ...(c
        ? {
            skeletalForm: c.body.gender,
            foundation: { id: 'makehuman-macro' as const, params: { gender: c.body.gender, muscle: c.body.muscle, weight: c.body.weight, proportions: c.body.proportions } },
          }
        : {}),
    },
    head: { face: faceOf(o), hair: { style: def.hair.style, color: def.hair.color }, skin: { tone: def.skin } },
    wardrobe,
    equipment: o.gear.map((g) => ({ component: `gear-${g}@1.0.0`, ...only })),
    motion: { gait: def.gait },
    generation: { seed: seedOf(def.id), generator: LEGACY_GENERATOR },
  };
}

const idOf = (ref: string) => ref.split('@')[0];
const forThree = (i: ItemSpec) => !i.renderers || i.renderers.includes('threejs');

/** Why a spec cannot be drawn by the legacy builders (empty = it can). */
export function legacyIssues(spec: CharacterSpec): string[] {
  const out: string[] = [];
  const three = [...spec.wardrobe, ...spec.equipment].filter(forThree);
  const outfits = three.filter((i) => idOf(i.component).startsWith('outfit-'));
  if (outfits.length !== 1) out.push(`the Three.js runtime draws exactly one outfit base (found ${outfits.length})`);
  for (const k of ['primary', 'secondary', 'accent', 'trousers', 'boots']) if (outfits[0] && !outfits[0].colors?.[k]) out.push(`the outfit needs the colour "${k}"`);
  const heads = three.filter((i) => idOf(i.component).startsWith('headgear-'));
  if (heads.length > 1) out.push(`the Three.js runtime draws one headgear (found ${heads.length})`);
  for (const i of three) {
    const id = idOf(i.component);
    if (!/^(outfit|headgear|gear)-/.test(id) && id !== 'gloves-work') out.push(`${i.component} has no legacy Three.js builder`);
  }
  if (!spec.head.hair || !(HAIR_STYLES as readonly string[]).includes(spec.head.hair.style)) out.push(`the Three.js runtime needs a hair style of ${HAIR_STYLES.join(', ')}`);
  const suits = spec.wardrobe.filter((i) => (CINEMATIC_SYSTEMS as readonly string[]).includes(idOf(i.component)));
  if (suits.length > 1) out.push('one cinematic costume at most');
  if (suits.length && !spec.body.foundation) out.push('a cinematic costume needs the body foundation parameters (makehuman-macro)');
  return out;
}

export function toLegacy(spec: CharacterSpec): CharacterDef {
  const issues = legacyIssues(spec);
  if (issues.length) throw new Error(`${spec.identity.id} is not drawable by the legacy builders: ${issues.join('; ')}`);
  const three = [...spec.wardrobe, ...spec.equipment].filter(forThree);
  const of = (prefix: string) => three.find((i) => idOf(i.component).startsWith(prefix));
  const o = of('outfit-')!;
  const head = of('headgear-');
  const gloves = three.find((i) => idOf(i.component) === 'gloves-work');
  const outfit: Outfit = {
    base: idOf(o.component).slice('outfit-'.length) as OutfitBase,
    primary: o.colors!.primary,
    secondary: o.colors!.secondary,
    accent: o.colors!.accent,
    ...(o.colors!.under ? { under: o.colors!.under } : {}),
    trousers: o.colors!.trousers,
    boots: o.colors!.boots,
    ...(gloves ? { gloves: gloves.colors!.main } : {}),
    headgear: head ? (idOf(head.component).slice('headgear-'.length) as Headgear) : 'none',
    ...(head?.params?.visor ? { visor: head.params.visor as Outfit['visor'] } : {}),
    gear: three.filter((i) => idOf(i.component).startsWith('gear-')).map((i) => idOf(i.component).slice('gear-'.length) as Gear),
    ...(o.marking ? { insignia: o.marking } : {}),
  };
  const suit = spec.wardrobe.find((i) => (CINEMATIC_SYSTEMS as readonly string[]).includes(idOf(i.component)));
  const def: CharacterDef = {
    id: spec.identity.id,
    name: spec.identity.name,
    description: spec.narrative.description,
    height: spec.body.height,
    build: spec.body.build,
    frame: spec.body.frame,
    skin: spec.head.skin.tone,
    hair: { style: spec.head.hair!.style as CharacterDef['hair']['style'], color: spec.head.hair!.color },
    outfit,
    gait: spec.motion?.gait ?? 1,
  };
  if (suit) {
    const p = spec.body.foundation!.params;
    def.cinematic = {
      system: idOf(suit.component) as (typeof CINEMATIC_SYSTEMS)[number],
      systemVersion: suit.component.split('@')[1],
      body: { gender: p.gender, muscle: p.muscle, weight: p.weight, proportions: p.proportions },
      preset: suit.params!.preset as (typeof SEALED_SUIT_PRESETS)[number],
      helmet: suit.params!.helmet as (typeof SEALED_SUIT_HELMETS)[number],
      ...(suit.marking ? { marking: suit.marking } : {}),
    };
  }
  return def;
}
