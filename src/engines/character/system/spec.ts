/**
 * Character specification (docs/character-system/GENERATION_MODEL.md): the renderer-independent description of one
 * human character, from which the character system resolves an assembly (representation.ts) for any backend.
 *
 * A spec describes intent in layers that are hashed separately (fingerprint.ts), so a change to one layer never
 * changes another layer's identity:
 *   identity    id, name, version, optional variant-of
 *   narrative   role, occupation, description: what the story needs (free text, no geometry of its own)
 *   body        stature, build, muscularity, frame, skeletal form, age and per-segment variation (anthropometry.ts)
 *   head        face visibility, facial structure variation, hair, skin
 *   wardrobe    garments by layer, footwear, gloves, headwear: building blocks by `component@version`
 *   equipment   mounted items (air unit, radio, harness …): building blocks on body sockets
 *   generation  seed and generator version: what fills unspecified values deterministically
 *
 * Every building block is addressed as `id@MAJOR.MINOR.PATCH` (components.ts), like the internal Stage 1 look library
 * (global stage 1), so a new version of a block never changes a character that pins the old one.
 *
 * Opt-in: no production uses this yet. The legacy CharacterDef library (characters.ts) stays the source of truth for
 * ARCHIVE 001–003 and for every existing cast; legacy.ts maps it into this model without changing it.
 */
import { z } from 'zod';

export const CHARACTER_SPEC_SCHEMA = '1.1.0';
/** Schemas this code reads. 1.1.0 adds optional body shape, asymmetry, hand and face parameters (additive). */
export const CHARACTER_SPEC_SCHEMAS = ['1.0.0', '1.1.0'] as const;

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SEMVER = /^\d+\.\d+\.\d+$/;
export const COMPONENT_REF = /^([a-z0-9]+(?:-[a-z0-9]+)*)@(\d+\.\d+\.\d+)$/;

const Unit = z.number().min(0).max(1);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'sRGB hex colour #rrggbb');
const Slug = z.string().regex(SLUG, 'lower-case slug');
const Ref = z.string().regex(COMPONENT_REF, 'component reference id@MAJOR.MINOR.PATCH');
/** Population variation in standard deviations (anthropometry.ts SD table); ±2.5 SD covers ~99 % of adults. */
const Sd = z.number().min(-2.5).max(2.5);

/** Anthropometric segment variation, in standard deviations from the foundation mean (0 = mean). */
export const BodyVariation = z
  .object({
    /** hip joint height: longer legs, shorter trunk (stature is fixed) */
    legLength: Sd,
    armLength: Sd,
    shoulderWidth: Sd,
    hipWidth: Sd,
    /** shoulder height below the head: a longer neck lowers the shoulders */
    neckLength: Sd,
    headSize: Sd,
    handSize: Sd,
    footSize: Sd,
    /** 1.1.0: finger length relative to the palm */
    fingerLength: Sd,
    /** 1.1.0: finger thickness */
    fingerThickness: Sd,
  })
  .partial()
  .strict();
export type BodyVariation = z.infer<typeof BodyVariation>;

export const BodySpec = z
  .object({
    /** Standing height in metres (adult range). */
    height: z.number().min(1.4).max(2.1),
    /** Adiposity: 0 lean … 1 heavy. Girth only, never stature. */
    build: Unit,
    /** 0 low … 1 high muscle mass. Girth and contour only. */
    muscularity: Unit,
    /** 0 narrow shoulders / wider pelvis … 1 broad shoulders / narrow pelvis. */
    frame: Unit,
    /**
     * Skeletal form along the human dimorphism axis: 0 female-typical … 1 male-typical proportions (pelvis, shoulder
     * girdle, hand and segment ratios). A body-shape parameter only; it says nothing about the character's identity.
     * Optional: unspecified, the resolver draws it from the seed.
     */
    skeletalForm: Unit.optional(),
    /** Age in years (adult). Affects posture and surface ageing later; not the skeleton in 1.0.0. */
    age: z.number().int().min(18).max(95).optional(),
    /**
     * Legacy place of the habitual posture (kept so existing specs parse). Posture is not anatomy: use the top-level
     * `posture` (internal Stage 2 Part III, global stage 3; docs/character-system/POSTURE_SYSTEM.md). Either place
     * goes into the posture fingerprint layer, never the body layer.
     */
    posture: z.enum(['upright', 'neutral', 'relaxed', 'stooped']).optional(),
    variation: BodyVariation.optional(),
    /**
     * 1.1.0: soft-tissue shape, in SD from what build and muscularity give: chest and waist and hip circumference, and
     * the V shape of the torso (broad back and chest over a narrow waist). Surface only; the skeleton is unchanged.
     */
    shape: z.object({ chest: Sd, waist: Sd, hips: Sd, vShape: Sd }).partial().strict().optional(),
    /**
     * 1.1.0: natural left/right asymmetry, 0 (none) … 1 (clearly visible). Its pattern comes from the seed: which side
     * has the longer arm, the higher shoulder, the wider cheekbone.
     */
    asymmetry: Unit.optional(),
    /**
     * Explicit parameters of a body foundation, overriding the mapping from the values above. For identities that
     * were approved with them (legacy cinematic identities: MakeHuman macro values), so a rebuild stays identical.
     */
    foundation: z
      .object({ id: z.literal('makehuman-macro'), params: z.object({ gender: Unit, muscle: Unit, weight: Unit, proportions: Unit }).strict() })
      .strict()
      .optional(),
  })
  .strict();
export type BodySpec = z.infer<typeof BodySpec>;

/** Facial structure variation in SD units (consumed by the future head generator; recorded and hashed now). */
export const FaceStructure = z
  .object({
    faceLength: Sd,
    jawWidth: Sd,
    cheekbones: Sd,
    browRidge: Sd,
    noseLength: Sd,
    noseWidth: Sd,
    lipFullness: Sd,
    eyeSpacing: Sd,
    chin: Sd,
    /** 1.1.0 */
    headWidth: Sd,
    chinHeight: Sd,
    mouthWidth: Sd,
    eyeSize: Sd,
    earSize: Sd,
  })
  .partial()
  .strict();

export const HeadSpec = z
  .object({
    /**
     * How much of the face the character shows by design: visible (detailed face required), partial (glasses,
     * respirator, hood) or covered (helmet with an opaque visor). Both visible and covered faces are first-class.
     */
    face: z.enum(['visible', 'partial', 'covered']),
    structure: FaceStructure.optional(),
    hair: z.object({ style: Slug, color: Hex }).strict().optional(),
    facialHair: z.object({ style: Slug, color: Hex }).strict().optional(),
    skin: z.object({ tone: Hex, roughness: z.number().min(0).max(1).optional() }).strict(),
  })
  .strict();
export type HeadSpec = z.infer<typeof HeadSpec>;

/** One building block worn or carried, with its colours and material choices. */
export const ItemSpec = z
  .object({
    component: Ref,
    /** Palette slots of the component (primary, secondary, accent …) → sRGB colour. */
    colors: z.record(Slug, Hex).optional(),
    /** Material slots of the component → internal Stage 1 PBR preset `id@version` (src/core/look/materials.ts). */
    materials: z.record(Slug, Ref).optional(),
    /** Component parameters (each component declares the names and ranges it accepts). */
    params: z.record(Slug, z.union([z.number(), z.string(), z.boolean()])).optional(),
    /** Equipment only: the body socket to mount on, when not the component's default. */
    mount: Slug.optional(),
    /** Text printed on the item (insignia, name tape, unit marking). */
    marking: z.string().max(32).optional(),
    /**
     * Restricts the item to some backends. Only for legacy identities, whose two backends were built with different
     * costume systems (a Three.js outfit and a Cycles sealed suit for one design). New characters leave it out.
     */
    renderers: z
      .array(z.enum(['threejs', 'cycles']))
      .min(1)
      .optional(),
  })
  .strict();
export type ItemSpec = z.infer<typeof ItemSpec>;

export const CharacterSpec = z
  .object({
    schema: z.enum(CHARACTER_SPEC_SCHEMAS),
    identity: z
      .object({
        id: Slug,
        name: z.string().min(1).max(80),
        version: z.string().regex(SEMVER),
        /** A variant shares the body and head of another identity (`id@version`) and changes wardrobe/equipment. */
        variantOf: Ref.optional(),
        /**
         * Internal Stage 2 Part III: identity-level changes a variant declares on purpose (hair style, facial hair,
         * skin material, age). Anything else that differs from the base's body or head is drift
         * (docs/character-system/CHARACTER_IDENTITY_VARIANTS.md).
         */
        variantChanges: z.array(z.enum(['hair', 'facialHair', 'skinMaterial', 'age'])).optional(),
      })
      .strict(),
    narrative: z
      .object({
        role: z.string().min(1).max(80),
        occupation: z.string().min(1).max(80),
        description: z.string().max(600),
        setting: z.string().max(200).optional(),
        traits: z.array(z.string().max(40)).max(12).optional(),
      })
      .strict(),
    body: BodySpec,
    head: HeadSpec,
    wardrobe: z.array(ItemSpec).min(1),
    equipment: z.array(ItemSpec).default([]),
    /**
     * Internal Stage 2 Part III: how the character habitually holds the body, separate from the body itself.
     * Changing it changes neither the body, the identity nor the appearance fingerprint
     * (docs/character-system/POSTURE_SYSTEM.md).
     */
    posture: z
      .object({ habitual: z.enum(['upright', 'neutral', 'relaxed', 'stooped']) })
      .strict()
      .optional(),
    /** Movement character (global stage 4 owns motion; the walk tempo is part of identity already). */
    motion: z
      .object({ gait: z.number().min(0.7).max(1.3) })
      .strict()
      .optional(),
    generation: z
      .object({
        seed: z
          .number()
          .int()
          .min(0)
          .max(2 ** 31 - 1),
        /** Version of the character system the character was approved with (resolution rules, foundations). */
        generator: z.string().regex(SEMVER),
      })
      .strict(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.posture && c.body.posture && c.posture.habitual !== c.body.posture)
      ctx.addIssue({ code: 'custom', message: `posture.habitual ${c.posture.habitual} and the legacy body.posture ${c.body.posture} disagree: keep one (posture.habitual)` });
    if (c.schema !== '1.0.0') return;
    const v = c.body.variation ?? {};
    const f = c.head.structure ?? {};
    const later = [
      c.body.shape && 'body.shape',
      c.body.asymmetry !== undefined && 'body.asymmetry',
      ...(['fingerLength', 'fingerThickness'] as const).filter((k) => v[k] !== undefined).map((k) => `body.variation.${k}`),
      ...(['headWidth', 'chinHeight', 'mouthWidth', 'eyeSize', 'earSize'] as const).filter((k) => f[k] !== undefined).map((k) => `head.structure.${k}`),
    ].filter(Boolean);
    if (later.length) ctx.addIssue({ code: 'custom', message: `schema 1.0.0 has no ${later.join(', ')}: declare schema 1.1.0` });
  });
export type CharacterSpec = z.infer<typeof CharacterSpec>;
export type CharacterSpecInput = z.input<typeof CharacterSpec>;

export function parseCharacterSpec(input: unknown): CharacterSpec {
  return CharacterSpec.parse(input);
}
