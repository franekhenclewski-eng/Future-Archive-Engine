/**
 * How much light a covering material lets through, as the renderer draws it (Stage III Part V, global stage 4;
 * §3 and §5; docs/character-detail/VISUAL_VALIDATION.md, "Helmet").
 *
 * Why this exists: the look preset `glass-visor@1.0.0` declares `transmission: 0.25`, and reading that number as "a quarter
 * of the light passes" makes the face behind a closed visor look visible (through-transparent). The e2e-01-helmet
 * renders show nothing of the face, at any light, even in an eye close-up. In a Principled BSDF (Cycles; Three.js
 * MeshPhysicalMaterial behaves the same way here):
 *  - the metallic fraction is an opaque metal lobe: only `1 − metalness` of the surface is dielectric;
 *  - `transmission` is the share of that dielectric part that transmits;
 *  - the transmitted light is tinted by the base colour (Principled has no separate transmission colour);
 *  - each interface reflects the Fresnel fraction R0 = ((n − 1) / (n + 1))² at normal incidence.
 * glass-visor@1.0.0: (1 − 0.65) × 0.25 × luminance(#3a2c12 linear) 0.027 × (1 − 0.051) ≈ 0.0023 for one surface, and the
 * square of that for a solidified shell, whose two surfaces a line of sight crosses (5e-6): effectively opaque. The
 * renderer evaluates the BSDF at each surface it hits, so the metallic share, the transmission weight, the tint and
 * the Fresnel loss all apply at both (1.0.0 applied the first two once: fixed in 1.1.0).
 *
 * A thin sheet (1.2.0; a preset with an `opacity`, glass-visor@1.1.0) lets everything but that share straight through:
 * 0.94 for one surface and 0.88 for the shell of the see-through visor.
 *
 * Simplifications, said plainly: normal incidence only (grazing angles reflect more), luminance only (the tint's hue is
 * dropped), no multiple reflections inside the shell, no roughness blur, no attenuation colour/distance (the tinted
 * glass presets use them; they only lower the value further). The value is for deciding whether detail behind a
 * cover can be seen, not for shading.
 */
import { hexToLinear, luminance, materials as lookMaterials, type PbrPreset } from '../../core/look/index.js';

export const OPTICS_VERSION = '1.2.0';

export interface CoverOptics {
  /** the look preset, when there is one */
  preset?: string;
  metalness: number;
  transmission: number;
  ior: number;
  /** linear luminance of the base colour (the transmission tint) */
  tint: number;
  /** Fresnel reflectance at normal incidence for one interface */
  fresnel0: number;
  /** luminance transmission through one surface (a thin sheet drawn as a single surface) */
  single: number;
  /** through a solidified shell: a line of sight crosses two surfaces, each evaluated in full (single²) */
  double: number;
}

export function fresnel0(ior: number): number {
  return ((ior - 1) / (ior + 1)) ** 2;
}

const round = (x: number): number => Number(x.toPrecision(4));

/** Effective transmission of a Principled-style material: see the module comment for what is and is not modelled. */
export function coverOptics(m: { metalness: number; transmission?: number; ior?: number; base: string; opacity?: number }, preset?: string): CoverOptics {
  const metalness = Math.min(1, Math.max(0, m.metalness));
  const transmission = Math.min(1, Math.max(0, m.transmission ?? 0));
  const ior = m.ior ?? 1.5;
  const tint = luminance(hexToLinear(m.base));
  const r0 = fresnel0(ior);
  const opacity = Math.min(1, Math.max(0, m.opacity ?? 1));
  const one = 1 - opacity + opacity * (1 - metalness) * transmission * tint * (1 - r0);
  return {
    ...(preset ? { preset } : {}),
    metalness,
    transmission,
    ior,
    tint: round(tint),
    fresnel0: round(r0),
    single: round(one),
    double: round(one * one),
  };
}

/** The optics of a look material preset: `glass-visor@1.0.0`, or a bare id for its latest version. */
export function presetOptics(ref: string): CoverOptics {
  const p = (ref.includes('@') ? lookMaterials.get(ref) : lookMaterials.latest(ref)) as PbrPreset | undefined;
  if (!p) throw new Error(`optics: unknown material preset ${ref}`);
  return coverOptics(p, `${p.id}@${p.version}`);
}

/**
 * Light through thin sheets in series, each drawn as one surface (a film, a lens): the product of their `single`
 * transmissions. A solidified shell such as a visor is crossed at two surfaces: list it twice, or use its `double`.
 */
export function combinedTransmission(covers: readonly CoverOptics[]): number {
  return round(covers.reduce((t, c) => t * c.single, 1));
}
