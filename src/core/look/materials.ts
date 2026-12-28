/**
 * PBR material presets — one renderer-neutral definition per surface, mapped to both backends:
 *   Three.js  MeshPhysicalMaterial + procedural normal / roughness / colour maps (src/engines/render/runtime/pbr.ts);
 *   Cycles    the same material leaves Three.js through the set GLB (glTF core PBR + KHR_materials_clearcoat,
 *             transmission, volume, ior, sheen, specular, anisotropy) and Blender's importer builds the Principled
 *             BSDF from it; the procedural maps travel as textures. No hand-made Blender copy can drift from it.
 * Colours are sRGB hex (as authored), physical parameters are linear. The surface detail is procedural and
 * deterministic: a height field per pattern (normal map), a roughness variation and an optional wear layer.
 */
import type { ComponentMeta } from './manifest.js';

export type DetailPattern = 'none' | 'brushed' | 'scratches' | 'weave' | 'orange-peel' | 'pores' | 'grain' | 'ripstop' | 'cells';

export interface PbrPreset extends ComponentMeta {
  kind: 'material';
  family: 'metal' | 'glass' | 'fabric' | 'rubber' | 'polymer' | 'composite' | 'mineral' | 'paint' | 'coating' | 'organic' | 'skin' | 'hair' | 'eye' | 'leather' | 'mechanical';
  base: string;
  metalness: number;
  roughness: number;
  /** ± roughness variation painted by the detail pattern. */
  roughnessVariation?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** Glass: transmission 0..1, index of refraction, thickness (m), absorption colour and distance (m). */
  transmission?: number;
  ior?: number;
  thickness?: number;
  attenuationColor?: string;
  attenuationDistance?: number;
  sheen?: number;
  sheenColor?: string;
  sheenRoughness?: number;
  specularIntensity?: number;
  /** Brushed metal: anisotropic highlight strength 0..1. */
  anisotropy?: number;
  detail: { pattern: DetailPattern; /** pattern repeats per metre */ scale: number; normal: number };
  /**
   * Subsurface scattering (Cycles Principled BSDF: weight, per-channel radius in mm). glTF has no subsurface: Three.js
   * draws the surface without it (renderer support `approximate`).
   */
  subsurface?: { weight: number; radiusMm: [number, number, number] };
  /**
   * How the base colour's alpha is drawn: `cards` = hair and lash cards, alpha-tested in Three.js (sorted blending of
   * thousands of crossing cards shows dark seams) and alpha-blended in Cycles (exact in a path tracer); `blend` = a
   * smooth transparent surface (the eye's cornea). Absent: opaque.
   */
  alpha?: 'cards' | 'blend';
  /**
   * A thin sheet (a visor, a coated film): the share of the light that its surface answers for. The rest passes straight
   * through, to the camera and from the lamps alike: no refraction and no shadow. Absent: a solid surface.
   */
  opacity?: number;
  /** Worn layer revealed in patches: what lies under the surface (bare metal under paint, darker grime is not used). */
  wear?: { amount: number; base: string; metalness: number; roughness: number };
}

const meta = (id: string, description: string, renderers: ComponentMeta['renderers'] = { threejs: 'native', cycles: 'native' }, notes?: string) =>
  ({ id, version: '1.0.0', kind: 'material', description, dependencies: [] as string[], renderers, ...(notes ? { notes } : {}), status: 'experimental' }) as const;

const GLASS_NOTE = 'Three.js transmission samples a blurred screen copy (no refraction of objects behind other glass, no caustics); Cycles refracts and absorbs physically.';

export const MATERIAL_PRESETS: PbrPreset[] = [
  // metals
  {
    ...meta('metal-brushed', 'Brushed stainless steel: directional fine grooves, anisotropic highlight.'),
    family: 'metal',
    base: '#b9bbbd',
    metalness: 1,
    roughness: 0.32,
    roughnessVariation: 0.08,
    anisotropy: 0.6,
    detail: { pattern: 'brushed', scale: 6, normal: 0.25 },
  },
  {
    ...meta('metal-polished', 'Polished chrome / mirror steel.'),
    family: 'metal',
    base: '#d8dadc',
    metalness: 1,
    roughness: 0.06,
    roughnessVariation: 0.02,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('metal-anodized', 'Anodized aluminium, slate blue, satin.'),
    family: 'metal',
    base: '#5b6b7c',
    metalness: 1,
    roughness: 0.38,
    roughnessVariation: 0.05,
    detail: { pattern: 'orange-peel', scale: 14, normal: 0.08 },
  },
  {
    ...meta('metal-painted', 'Painted steel panel: semi-gloss enamel with a thin clear coat.'),
    family: 'paint',
    base: '#59655a',
    metalness: 0,
    roughness: 0.42,
    roughnessVariation: 0.06,
    clearcoat: 0.25,
    clearcoatRoughness: 0.3,
    detail: { pattern: 'orange-peel', scale: 10, normal: 0.12 },
  },
  {
    ...meta('metal-scratched', 'Bare steel with use scratches: random fine lines that catch the light.'),
    family: 'metal',
    base: '#a7a9aa',
    metalness: 1,
    roughness: 0.28,
    roughnessVariation: 0.14,
    detail: { pattern: 'scratches', scale: 3, normal: 0.35 },
  },
  {
    ...meta('metal-worn', 'Worn painted metal: industrial paint chipped to bare steel at wear patches.'),
    family: 'paint',
    base: '#7a5a2e',
    metalness: 0,
    roughness: 0.55,
    roughnessVariation: 0.1,
    detail: { pattern: 'grain', scale: 8, normal: 0.15 },
    wear: { amount: 0.22, base: '#8f9294', metalness: 1, roughness: 0.35 },
  },
  // glass
  {
    ...meta('glass-clear', 'Clear float glass.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#ffffff',
    metalness: 0,
    roughness: 0.02,
    transmission: 1,
    ior: 1.5,
    thickness: 0.01,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('glass-tinted', 'Smoked / grey-green tinted glass.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#ffffff',
    metalness: 0,
    roughness: 0.03,
    transmission: 1,
    ior: 1.52,
    thickness: 0.02,
    attenuationColor: '#6f8a80',
    attenuationDistance: 0.05,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('glass-visor', 'Helmet visor: thin polycarbonate with a gold reflective coating, dark from outside.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#3a2c12',
    metalness: 0.65,
    roughness: 0.05,
    transmission: 0.25,
    ior: 1.58,
    thickness: 0.003,
    specularIntensity: 1,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('glass-reflective', 'Mirror-coated one-way glass.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#9aa3a8',
    metalness: 0.85,
    roughness: 0.04,
    transmission: 0.12,
    ior: 1.5,
    thickness: 0.01,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('glass-frosted', 'Acid-etched frosted glass: diffuse transmission.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#f4f6f7',
    metalness: 0,
    roughness: 0.38,
    transmission: 1,
    ior: 1.5,
    thickness: 0.01,
    detail: { pattern: 'pores', scale: 60, normal: 0.05 },
  },
  {
    ...meta('glass-layered', 'Laminated safety glass: green-edged body under a glossy coat.', undefined, GLASS_NOTE),
    family: 'glass',
    base: '#ffffff',
    metalness: 0,
    roughness: 0.08,
    transmission: 0.95,
    ior: 1.52,
    thickness: 0.03,
    attenuationColor: '#7fb39a',
    attenuationDistance: 0.12,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  // fabrics, rubber, polymers, composites
  {
    ...meta(
      'fabric-suit',
      'Technical suit fabric: ripstop nylon with a soft sheen.',
      { threejs: 'native', cycles: 'approximate' },
      'Sheen via KHR_materials_sheen; Blender maps it to Principled sheen (different sheen model).',
    ),
    family: 'fabric',
    base: '#c9c4b8',
    metalness: 0,
    roughness: 0.82,
    roughnessVariation: 0.05,
    sheen: 0.6,
    sheenColor: '#ffffff',
    sheenRoughness: 0.5,
    detail: { pattern: 'ripstop', scale: 60, normal: 0.3 },
  },
  {
    ...meta('fabric-canvas', 'Heavy canvas / webbing.', { threejs: 'native', cycles: 'approximate' }, 'Sheen model differs between renderers.'),
    family: 'fabric',
    base: '#6e6a58',
    metalness: 0,
    roughness: 0.9,
    sheen: 0.35,
    sheenColor: '#d8d2c0',
    sheenRoughness: 0.7,
    detail: { pattern: 'weave', scale: 40, normal: 0.45 },
  },
  {
    ...meta('rubber-matte', 'Black moulded rubber (boot soles, seals).'),
    family: 'rubber',
    base: '#1c1c1d',
    metalness: 0,
    roughness: 0.78,
    roughnessVariation: 0.06,
    detail: { pattern: 'pores', scale: 50, normal: 0.2 },
  },
  {
    ...meta('polymer-glossy', 'Glossy injection-moulded polymer (ABS housings).'),
    family: 'polymer',
    base: '#d9d6cf',
    metalness: 0,
    roughness: 0.18,
    roughnessVariation: 0.04,
    specularIntensity: 1,
    detail: { pattern: 'orange-peel', scale: 30, normal: 0.04 },
  },
  {
    ...meta('plastic-matte', 'Matte textured plastic (equipment covers).'),
    family: 'polymer',
    base: '#3d4146',
    metalness: 0,
    roughness: 0.62,
    roughnessVariation: 0.05,
    detail: { pattern: 'pores', scale: 80, normal: 0.25 },
  },
  {
    ...meta('carbon-fibre', 'Twill carbon fibre under clear lacquer.'),
    family: 'composite',
    base: '#1b1d20',
    metalness: 0.2,
    roughness: 0.35,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    anisotropy: 0.4,
    detail: { pattern: 'weave', scale: 25, normal: 0.3 },
  },
  {
    ...meta('composite-panel', 'Glass-fibre composite panel, satin gel coat.'),
    family: 'composite',
    base: '#b8b4a6',
    metalness: 0,
    roughness: 0.45,
    roughnessVariation: 0.06,
    clearcoat: 0.3,
    clearcoatRoughness: 0.4,
    detail: { pattern: 'cells', scale: 6, normal: 0.06 },
  },
  // environment surfaces
  {
    ...meta('concrete', 'Cast concrete with pores and aggregate.'),
    family: 'mineral',
    base: '#8a8780',
    metalness: 0,
    roughness: 0.88,
    roughnessVariation: 0.08,
    detail: { pattern: 'grain', scale: 4, normal: 0.5 },
  },
  {
    ...meta('paint-wall', 'Institutional emulsion wall paint over plaster.'),
    family: 'paint',
    base: '#a9ad9f',
    metalness: 0,
    roughness: 0.75,
    roughnessVariation: 0.05,
    detail: { pattern: 'orange-peel', scale: 8, normal: 0.12 },
  },
  {
    ...meta('ceramic-glazed', 'Glazed ceramic tile.'),
    family: 'mineral',
    base: '#e6e8e4',
    metalness: 0,
    roughness: 0.08,
    clearcoat: 0.6,
    clearcoatRoughness: 0.05,
    detail: { pattern: 'cells', scale: 6.6, normal: 0.25 },
  },
  {
    ...meta('floor-epoxy', 'Epoxy floor coating: glossy grey with fine flakes and scuffs.'),
    family: 'coating',
    base: '#5d6266',
    metalness: 0,
    roughness: 0.22,
    roughnessVariation: 0.15,
    clearcoat: 0.5,
    clearcoatRoughness: 0.15,
    detail: { pattern: 'scratches', scale: 1.5, normal: 0.06 },
  },
  {
    ...meta('equipment-powdercoat', 'Powder-coated equipment surface, light grey, fine texture.'),
    family: 'coating',
    base: '#c3c5c2',
    metalness: 0,
    roughness: 0.55,
    roughnessVariation: 0.05,
    detail: { pattern: 'orange-peel', scale: 40, normal: 0.18 },
  },
  {
    ...meta(
      'organic-specimen',
      'Organic tissue: waxy, translucent-looking, irregular cells.',
      { threejs: 'approximate', cycles: 'approximate' },
      'No subsurface scattering in glTF: both renderers use sheen + low roughness.',
    ),
    family: 'organic',
    base: '#b07a6e',
    metalness: 0,
    roughness: 0.35,
    roughnessVariation: 0.12,
    sheen: 0.4,
    sheenColor: '#ffd2c4',
    sheenRoughness: 0.4,
    detail: { pattern: 'cells', scale: 30, normal: 0.35 },
  },
  // character surfaces (internal Stage 2 Part IV, global stage 3): textured MakeHuman items take the scalar
  // parameters (roughness, sheen, specular, subsurface, alpha handling); their own textures replace `base` and the
  // procedural detail
  {
    ...meta(
      'skin-subsurface',
      'Human skin: dielectric with subsurface scattering, mid roughness.',
      { threejs: 'approximate', cycles: 'native' },
      'Cycles scatters under the surface (radius per channel); glTF has no subsurface, so Three.js draws the diffuse texture only.',
    ),
    family: 'skin',
    base: '#c89a80',
    metalness: 0,
    // the values of SKIN_OPTICS (src/engines/character/system/appearance.ts): Jensen et al. 2001 skin1 mean free
    // paths, epidermis IOR 1.4; weight and roughness are look estimates
    roughness: 0.5,
    ior: 1.4,
    subsurface: { weight: 1, radiusMm: [3.67, 1.37, 0.68] },
    detail: { pattern: 'pores', scale: 400, normal: 0.05 },
  },
  {
    ...meta(
      'hair-cards',
      'Card hair: textured, alpha-cut strips; low, broad specular so stacked cards do not whiten.',
      { threejs: 'approximate', cycles: 'native' },
      'Three.js alpha-tests the cards (no sorting seams, hard edges); Cycles blends the alpha exactly. Neither has a strand (Marschner) model.',
    ),
    family: 'hair',
    base: '#4a3626',
    metalness: 0,
    roughness: 0.62,
    specularIntensity: 0.25,
    alpha: 'cards',
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('eye-wet', 'Eye: wet, glossy surface over the iris texture; the cornea layer blends.', { threejs: 'native', cycles: 'native' }),
    family: 'eye',
    base: '#f2f0ea',
    metalness: 0,
    roughness: 0.08,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    alpha: 'blend',
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('teeth-enamel', 'Tooth enamel: off-white, satin, slightly translucent.', { threejs: 'approximate', cycles: 'native' }, 'No subsurface in Three.js.'),
    family: 'organic',
    base: '#e6dfcc',
    metalness: 0,
    roughness: 0.3,
    subsurface: { weight: 0.1, radiusMm: [0.6, 0.5, 0.4] },
    detail: { pattern: 'none', scale: 1, normal: 0 },
  },
  {
    ...meta('fabric-cotton', 'Woven cotton (shirts, casual trousers, jeans): matte, faint sheen.', { threejs: 'native', cycles: 'approximate' }, 'Sheen model differs between renderers.'),
    family: 'fabric',
    base: '#6b7179',
    metalness: 0,
    roughness: 0.86,
    roughnessVariation: 0.04,
    sheen: 0.3,
    sheenColor: '#ffffff',
    sheenRoughness: 0.6,
    detail: { pattern: 'weave', scale: 220, normal: 0.12 },
  },
  {
    ...meta('fabric-knit', 'Knit (sportswear, jersey): very matte, soft sheen.', { threejs: 'native', cycles: 'approximate' }, 'Sheen model differs between renderers.'),
    family: 'fabric',
    base: '#4d5560',
    metalness: 0,
    roughness: 0.9,
    sheen: 0.5,
    sheenColor: '#ffffff',
    sheenRoughness: 0.45,
    detail: { pattern: 'weave', scale: 320, normal: 0.08 },
  },
  {
    ...meta('fabric-technical', 'Technical polyester / nylon work fabric: satin, tight weave.', { threejs: 'native', cycles: 'approximate' }, 'Sheen model differs between renderers.'),
    family: 'fabric',
    base: '#3f4a52',
    metalness: 0,
    roughness: 0.55,
    roughnessVariation: 0.05,
    sheen: 0.2,
    sheenColor: '#ffffff',
    sheenRoughness: 0.35,
    detail: { pattern: 'ripstop', scale: 120, normal: 0.1 },
  },
  {
    ...meta('leather-smooth', 'Smooth finished leather (shoes, belts, straps): grain, thin wax coat.'),
    family: 'leather',
    base: '#3a2a20',
    metalness: 0,
    roughness: 0.42,
    roughnessVariation: 0.08,
    clearcoat: 0.2,
    clearcoatRoughness: 0.35,
    detail: { pattern: 'grain', scale: 60, normal: 0.2 },
  },
  {
    ...meta('mechanical-assembly', 'Mechanical hardware: dark powder-coated housing worn to steel at edges and fasteners.'),
    family: 'mechanical',
    base: '#2f3336',
    metalness: 0,
    roughness: 0.5,
    roughnessVariation: 0.08,
    detail: { pattern: 'orange-peel', scale: 30, normal: 0.12 },
    wear: { amount: 0.12, base: '#9a9da0', metalness: 1, roughness: 0.3 },
  },
];
