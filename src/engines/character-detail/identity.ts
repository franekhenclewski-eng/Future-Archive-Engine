/**
 * Identity parameters of a character's detail (Stage III Part V, §9; global stage 4) and their consistency across LOD
 * levels, equipment states and shots. Every parameter has a validated range; a value outside it is refused, never
 * clamped. Requests the engine cannot honour (facial hair, expressions and visemes, tattoos, scars, prosthetics,
 * makeup) are reported as unsupported, never silently dropped.
 *
 * What the colour check can and cannot say: it compares the colours each LOD representation *declares* (a card
 * texture's mean, a shell's base colour); it does not render anything, so the colour a renderer finally produces is
 * NOT TESTED here.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { stableJson } from '../../core/generation/artifact.js';
import { characterSystem } from '../character/index.js';

const { EYES, SKINS } = characterSystem.appearance;
import { HAIR_STYLES, type DetailCheck, type LodLevel } from './contracts.js';

export const IDENTITY_SCHEMA = 'fae.character-detail.identity/1';

/** Skin tones, by index: the keys of the appearance catalog's SKINS, in their order. */
export const SKIN_TONES: readonly string[] = Object.keys(SKINS);

const unit = z.number().min(0).max(1);

/**
 * Ranges and their basis:
 * - irisScale 0.91–1.09: adult visible iris diameter is 11.7 mm with a standard deviation of ~0.5 mm, so ≈ 10.7–12.7
 *   mm (± 2 SD, ±1 mm = ±8.5 %) across adults; 0.91–1.09 (10.65–12.75 mm) covers that range to the nearest 1 %;
 * - browDensity 0.25–1.5: hair cards per brow relative to the default groom (sparse to dense);
 * - lashLength 6–12 mm: typical upper-lash length range;
 * - hairColour: linear RGB 0..1 (the groom's colour space, contracts.ts GroomSpec.colour).
 */
export const IdentityParamsSchema = z
  .object({
    eyeColour: z.enum(EYES),
    irisScale: z.number().min(0.91).max(1.09).default(1),
    hairColour: z.tuple([unit, unit, unit]),
    hairStyle: z.enum(HAIR_STYLES),
    browDensity: z.number().min(0.25).max(1.5).default(1),
    lashLength: z.number().min(0.006).max(0.012).default(0.009),
    skinToneIndex: z
      .number()
      .int()
      .min(0)
      .max(SKIN_TONES.length - 1),
  })
  .strict();
export type IdentityParamsInput = z.input<typeof IdentityParamsSchema>;
export type IdentityParams = z.infer<typeof IdentityParamsSchema>;

/** Requests outside the engine's scope, by the keys a request may use (matched case-insensitively). */
export const UNSUPPORTED_IDENTITY_FEATURES: Readonly<Record<string, string>> = {
  beard: 'facial hair',
  moustache: 'facial hair',
  mustache: 'facial hair',
  stubble: 'facial hair',
  facialhair: 'facial hair',
  expression: 'expressions and visemes',
  expressions: 'expressions and visemes',
  viseme: 'expressions and visemes',
  visemes: 'expressions and visemes',
  tattoo: 'tattoos',
  tattoos: 'tattoos',
  scar: 'scars',
  scars: 'scars',
  prosthetic: 'prosthetics',
  prosthetics: 'prosthetics',
  makeup: 'makeup',
};

export interface IdentityParse {
  ok: boolean;
  params?: IdentityParams;
  errors: string[];
  unsupported: Array<{ key: string; feature: string }>;
}

/** Validate an identity request: out-of-range values are errors, unsupported features are listed. */
export function parseIdentity(input: unknown): IdentityParse {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['identity: not an object'], unsupported: [] };
  const rest: Record<string, unknown> = {};
  const unsupported: IdentityParse['unsupported'] = [];
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const feature = UNSUPPORTED_IDENTITY_FEATURES[k.toLowerCase().replace(/[^a-z]/g, '')];
    if (feature) unsupported.push({ key: k, feature });
    else rest[k] = v;
  }
  const r = IdentityParamsSchema.safeParse(rest);
  const errors = r.success ? [] : r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  return { ok: r.success && !unsupported.length, ...(r.success ? { params: r.data } : {}), errors, unsupported };
}

/** The validated identity; throws listing every error and every unsupported request. */
export function requireIdentity(input: unknown): IdentityParams {
  const r = parseIdentity(input);
  if (r.ok && r.params) return r.params;
  const lines = [...r.errors, ...r.unsupported.map((u) => `${u.key}: unsupported (${u.feature})`)];
  throw new Error(`identity refused:\n- ${lines.join('\n- ')}`);
}

const canon = (p: IdentityParams): IdentityParams => {
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return { ...p, irisScale: r(p.irisScale), hairColour: p.hairColour.map(r) as [number, number, number], browDensity: r(p.browDensity), lashLength: r(p.lashLength) };
};

/**
 * sha256 (16 hex) of the identity parameters, numbers rounded to 1e-6: a cache key. Two values within 1e-6 of each
 * other that fall on opposite sides of a rounding boundary get different fingerprints (a cache miss, never a wrong
 * hit); checkIdentityConsistency therefore compares values with a tolerance, not fingerprints.
 */
export function identityFingerprint(p: IdentityParams): string {
  return crypto
    .createHash('sha256')
    .update(stableJson({ schema: IDENTITY_SCHEMA, params: canon(IdentityParamsSchema.parse(p)) }))
    .digest('hex')
    .slice(0, 16);
}

// ---------------------------------------------------------------------------------------------------------------
// Colour

export type LinearRgb = [number, number, number];

/** CIE L*a*b* (D65) of a linear-sRGB colour. */
export function linearRgbToLab(c: LinearRgb): [number, number, number] {
  const [r, g, b] = c;
  const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 colour difference of two linear-sRGB colours. */
export function deltaE76(a: LinearRgb, b: LinearRgb): number {
  const p = linearRgbToLab(a);
  const q = linearRgbToLab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** ΔE76 ≈ 2.3 is the just-noticeable difference (Sharma 2003); representations of one identity must stay under it. */
export const MAX_REPRESENTATION_DELTA_E = 2.3;

// ---------------------------------------------------------------------------------------------------------------
// Consistency

export interface IdentityRepresentation {
  component: 'hair' | 'eyebrows' | 'eyelashes' | 'eyes';
  level: LodLevel;
  /** the colour the representation declares (linear RGB) */
  colour: LinearRgb;
}

/** One use of an identity: in a shot, at a LOD level, in an equipment state. */
export interface IdentityUse {
  shot: string;
  lod?: LodLevel;
  equipment?: string;
  params: IdentityParams;
  representations?: IdentityRepresentation[];
}

export interface IdentityDifference {
  field: keyof IdentityParams;
  values: Array<{ value: unknown; uses: string[] }>;
}

const useLabel = (u: IdentityUse) => [u.shot, u.lod, u.equipment].filter(Boolean).join('/');

/** Numbers closer than this are the same identity value (absolute, in the parameter's own unit). */
export const IDENTITY_TOLERANCE = 1e-6;

const sameValue = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= IDENTITY_TOLERANCE;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  return stableJson(a) === stableJson(b);
};

/** A declared representation colour must be linear RGB: three finite values in 0..1. Anything else is refused. */
function requireColour(c: unknown, where: string): LinearRgb {
  if (!Array.isArray(c) || c.length !== 3 || !c.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1))
    throw new Error(`identity: ${where} colour ${JSON.stringify(c)} refused (linear RGB: three finite values in 0..1)`);
  return c as LinearRgb;
}

/**
 * Checks that the identity parameters are identical in every use (LOD levels, equipment states, shots) and that the
 * declared colours of hair (with brows, which take the hair colour) and eye representations stay within
 * MAX_REPRESENTATION_DELTA_E of each other and of the identity's hair colour.
 */
export function checkIdentityConsistency(uses: readonly IdentityUse[], opts: { maxDeltaE?: number } = {}): { checks: DetailCheck[]; differences: IdentityDifference[] } {
  const maxDeltaE = opts.maxDeltaE ?? MAX_REPRESENTATION_DELTA_E;
  const checks: DetailCheck[] = [];
  const differences: IdentityDifference[] = [];
  if (!uses.length) return { checks: [{ id: 'identity.params', status: 'NOT TESTED', detail: 'no uses given' }], differences };
  const parsed = uses.map((u) => ({ u, p: IdentityParamsSchema.parse(u.params) }));
  for (const u of uses) for (const r of u.representations ?? []) requireColour(r.colour, `${useLabel(u)}:${r.component}@${r.level}`);
  for (const field of Object.keys(parsed[0].p) as Array<keyof IdentityParams>) {
    // values within IDENTITY_TOLERANCE of a group's first value join it (no rounding boundary can split them)
    const groups: Array<{ value: unknown; uses: string[] }> = [];
    for (const { u, p } of parsed) {
      const g = groups.find((x) => sameValue(x.value, p[field]));
      if (g) g.uses.push(useLabel(u));
      else groups.push({ value: p[field], uses: [useLabel(u)] });
    }
    if (groups.length > 1) differences.push({ field, values: groups });
  }
  const prints = new Set(parsed.map(({ p }) => identityFingerprint(p)));
  checks.push({
    id: 'identity.params',
    status: differences.length ? 'FAIL' : 'PASS',
    value: differences.length,
    limit: 0,
    unit: 'differing fields',
    detail: differences.length
      ? `identity differs across ${uses.length} uses: ${differences.map((d) => `${d.field} (${d.values.map((v) => `${JSON.stringify(v.value)} in ${v.uses.join(', ')}`).join(' vs ')})`).join('; ')}`
      : `${prints.size === 1 ? `one fingerprint (${[...prints][0]})` : `${prints.size} fingerprints (values within ${IDENTITY_TOLERANCE} that round apart)`} across ${uses.length} uses (${[...new Set(uses.map((u) => u.shot))].length} shots, levels ${[...new Set(uses.map((u) => u.lod ?? '-'))].join(', ')}, equipment ${[...new Set(uses.map((u) => u.equipment ?? '-'))].join(', ')})`,
  });
  const colourCheck = (id: string, comps: IdentityRepresentation['component'][], reference: LinearRgb | null, what: string) => {
    const reps = uses.flatMap((u) => (u.representations ?? []).filter((r) => comps.includes(r.component)).map((r) => ({ r, where: `${useLabel(u)}:${r.component}@${r.level}` })));
    if (!reps.length) {
      checks.push({ id, status: 'NOT TESTED', detail: `no declared ${what} representation colours` });
      return;
    }
    let worst = 0;
    let pair = '';
    const all = reference ? [{ r: { colour: reference } as IdentityRepresentation, where: 'identity.hairColour' }, ...reps] : reps;
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const d = deltaE76(all[i].r.colour, all[j].r.colour);
        if (d > worst) {
          worst = d;
          pair = `${all[i].where} vs ${all[j].where}`;
        }
      }
    checks.push({
      id,
      status: worst <= maxDeltaE ? 'PASS' : 'FAIL',
      value: Math.round(worst * 100) / 100,
      limit: maxDeltaE,
      unit: 'ΔE76',
      detail: `largest difference between ${all.length} declared ${what} colours${pair ? `: ${pair}` : ''} (declared colours only; rendered colour not measured)`,
    });
  };
  const oneHairColour = !differences.some((d) => d.field === 'hairColour');
  colourCheck('identity.colour.hair', ['hair', 'eyebrows'], oneHairColour ? parsed[0].p.hairColour : null, 'hair and brow');
  colourCheck('identity.colour.eyes', ['eyes'], null, 'eye');
  checks.push({ id: 'identity.colour.rendered', status: 'NOT TESTED', detail: 'the colour a renderer produces for each LOD representation is not measured by this module' });
  return { checks, differences };
}
