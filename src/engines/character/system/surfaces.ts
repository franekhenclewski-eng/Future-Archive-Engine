/**
 * Character surfaces (internal Stage 2 Part IV, global stage 3; docs/character-system/MATERIAL_ARCHITECTURE.md): which
 * look-library material preset each part of a dressed character uses, and how that preset becomes a Cycles Principled
 * BSDF and a Three.js MeshPhysicalMaterial. One definition, two renderer conversions, versioned with the preset
 * (`id@version`), so a material change is traceable and only invalidates what uses that material.
 *
 * Textured items (the MakeHuman pack) keep their own textures (colour, normal, alpha); the preset gives the scalar
 * response: roughness, specular level, sheen, coat, subsurface and how alpha is drawn. Untextured items take the
 * preset's base colour too.
 */
import { materials as lookMaterials } from '../../../core/look/index.js';
import type { PbrPreset } from '../../../core/look/materials.js';

export const SURFACES_VERSION = '1.0.0';

/** What a part of a character is made of. */
export type SurfaceClass = 'skin' | 'hair' | 'brows' | 'lashes' | 'eye' | 'teeth' | 'tongue' | 'garment' | 'shoes' | 'headwear' | 'equipment';

/** Default preset per class; garments and shoes are refined per catalog item below. */
export const CLASS_PRESETS: Record<SurfaceClass, string> = {
  skin: 'skin-subsurface@1.0.0',
  hair: 'hair-cards@1.0.0',
  brows: 'hair-cards@1.0.0',
  lashes: 'hair-cards@1.0.0',
  eye: 'eye-wet@1.0.0',
  teeth: 'teeth-enamel@1.0.0',
  tongue: 'organic-specimen@1.0.0',
  garment: 'fabric-cotton@1.0.0',
  shoes: 'leather-smooth@1.0.0',
  headwear: 'fabric-canvas@1.0.0',
  equipment: 'mechanical-assembly@1.0.0',
};

/** The fabric of each catalog item, from what the asset depicts (its texture and name). */
export const ITEM_PRESETS: Record<string, string> = {
  female_sportsuit01: 'fabric-knit@1.0.0',
  female_casualsuit01: 'fabric-cotton@1.0.0',
  female_elegantsuit01: 'fabric-cotton@1.0.0',
  male_casualsuit02: 'fabric-cotton@1.0.0',
  male_worksuit01: 'fabric-technical@1.0.0',
  shoes01: 'leather-smooth@1.0.0',
  shoes02: 'rubber-matte@1.0.0',
  shoes06: 'leather-smooth@1.0.0',
  fedora01: 'fabric-canvas@1.0.0',
};

export function surfacePreset(cls: SurfaceClass, itemId?: string, preset?: string): PbrPreset {
  const ref = preset || (itemId && ITEM_PRESETS[itemId]) || CLASS_PRESETS[cls];
  return lookMaterials.require(ref);
}

const hexLinear = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)];
};
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * Principled BSDF inputs (Blender 4.x/5.x names). Specular: glTF/Three.js `specularIntensity` 1 is F0 0.04, which is
 * Blender's `Specular IOR Level` 0.5 (the glTF exporter writes level × 2), so level = intensity / 2.
 */
export function principledInputs(p: PbrPreset, textured: boolean): Record<string, number | number[]> {
  const out: Record<string, number | number[]> = {
    Metallic: p.metalness,
    Roughness: p.roughness,
    'Specular IOR Level': r4((p.specularIntensity ?? 1) * 0.5),
  };
  if (!textured) out['Base Color'] = [...hexLinear(p.base).map(r4), 1];
  if (p.ior !== undefined) out.IOR = p.ior;
  if (p.clearcoat) {
    out['Coat Weight'] = p.clearcoat;
    out['Coat Roughness'] = p.clearcoatRoughness ?? 0.03;
  }
  if (p.sheen) {
    out['Sheen Weight'] = p.sheen;
    out['Sheen Roughness'] = p.sheenRoughness ?? 0.5;
    out['Sheen Tint'] = [...hexLinear(p.sheenColor ?? '#ffffff').map(r4), 1];
  }
  if (p.subsurface) {
    out['Subsurface Weight'] = p.subsurface.weight;
    out['Subsurface Radius'] = [...p.subsurface.radiusMm]; // a copy: the preset's own array stays out of every request
    out['Subsurface Scale'] = 0.001;
  }
  if (p.transmission) out['Transmission Weight'] = p.transmission;
  if (p.opacity !== undefined) out.Alpha = p.opacity;
  return out;
}

/** MeshPhysicalMaterial parameters (Three.js), and how its alpha is drawn. */
export interface ThreeSurface {
  metalness: number;
  roughness: number;
  specularIntensity: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  sheenRoughness?: number;
  sheenColor?: string;
  /** glass (the visor): transmitted share, index of refraction, thickness (m) */
  transmission?: number;
  ior?: number;
  thickness?: number;
  /** cards: alphaTest (opaque pass, no sorting); blend: sorted transparency; opaque: alpha ignored */
  alpha: 'cards' | 'blend' | 'opaque';
  alphaTest?: number;
  /** a thin sheet (the see-through visor): the share its surface answers for; it casts no shadow */
  opacity?: number;
  /** what Three.js cannot draw of this preset */
  dropped: string[];
}

/** Alpha threshold for card hair in Three.js: below it a texel is discarded. */
export const CARD_ALPHA_TEST = 0.4;

export function threeSurface(p: PbrPreset): ThreeSurface {
  return {
    metalness: p.metalness,
    roughness: p.roughness,
    specularIntensity: p.specularIntensity ?? 1,
    ...(p.clearcoat ? { clearcoat: p.clearcoat, clearcoatRoughness: p.clearcoatRoughness ?? 0.03 } : {}),
    ...(p.sheen ? { sheen: p.sheen, sheenRoughness: p.sheenRoughness ?? 0.5, sheenColor: p.sheenColor ?? '#ffffff' } : {}),
    ...(p.transmission ? { transmission: p.transmission, ior: p.ior ?? 1.5, thickness: p.thickness ?? 0 } : {}),
    alpha: p.alpha ?? 'opaque',
    ...(p.alpha === 'cards' ? { alphaTest: CARD_ALPHA_TEST } : {}),
    ...(p.opacity !== undefined ? { opacity: p.opacity } : {}),
    dropped: [
      ...(p.subsurface ? ['subsurface'] : []),
      ...(p.alpha === 'cards' ? ['soft card edges (alpha-tested)'] : []),
      ...(p.transmission ? ['refraction of other transmissive surfaces and absorption (screen-space transmission)'] : []),
    ],
  };
}

/** What the appearance request carries for one surface: the preset reference and both conversions. */
export interface SurfaceAssignment {
  cls: SurfaceClass;
  preset: string;
  cycles: Record<string, number | number[]>;
  three: ThreeSurface;
  /** recolour of the surface's texture (the brows take the hair colour) */
  tint?: { method: 'luminance' | 'regions'; colours: string[] };
}

export function surfaceAssignment(cls: SurfaceClass, opts: { itemId?: string; textured: boolean; preset?: string }): SurfaceAssignment {
  const p = surfacePreset(cls, opts.itemId, opts.preset);
  return { cls, preset: `${p.id}@${p.version}`, cycles: principledInputs(p, opts.textured), three: threeSurface(p) };
}

/** Whether a reference names a material preset of the look library. */
export function isPreset(ref: string): boolean {
  return !!lookMaterials.get(ref);
}
