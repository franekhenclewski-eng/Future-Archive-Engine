/**
 * Garment material presets (Stage III Part II, global stage 4). They extend the cloth materials of Part I
 * (`ClothMaterial`) with what a garment in contact needs: air permeability for drag and how far the sheet's thickness
 * compresses in a pinch.
 *
 * Every value is a **calibrated approximation**: a typical value inside the range published for that kind of fabric
 * (fabric weights, KES-F tensile, shear and bending tests, leather data sheets), checked here only for its mechanical
 * consequences in the solver (docs/physics/MATERIAL_CALIBRATION.md). None was measured on a real sample by FAE. The
 * `basis` field says what each preset rests on.
 */
import type { ClothMaterial } from '../materials.js';

export const GARMENT_MATERIALS_VERSION = '1.0.0';

export interface GarmentMaterial extends ClothMaterial {
  /** 0: air-tight (leather, coated shell); 1: fully open. Scales the normal air drag */
  airPermeability: number;
  /** fraction of the thickness left when the sheet is pinched between two surfaces (0.5: compresses to half) */
  compressedThicknessFraction: number;
  /** compression stiffness against in-plane shortening as a fraction of the stretch stiffness (cloth buckles) */
  compressionRatio: number;
}

const APPROX = 'calibrated approximation, not measured by FAE';

export const GARMENT_MATERIALS: GarmentMaterial[] = [
  {
    id: 'cotton',
    family: 'textile',
    description: 'Plain-weave cotton shirting or light suiting.',
    arealDensityKgM2: 0.15,
    stretchNPerM: [2000, 1500],
    shearNPerM: 50,
    bendNm: 1e-5,
    dampingRatio: 1,
    thicknessM: 0.0005,
    friction: 0.5,
    airPermeability: 0.3,
    compressedThicknessFraction: 0.7,
    compressionRatio: 0.1,
    basis: `fabric weights 120–180 g/m²; KES-F order of magnitude for tensile and shear; ${APPROX}`,
  },
  {
    id: 'denim',
    family: 'textile',
    description: '12 oz cotton denim twill.',
    arealDensityKgM2: 0.4,
    stretchNPerM: [8000, 6000],
    shearNPerM: 300,
    bendNm: 3e-4,
    dampingRatio: 1,
    thicknessM: 0.0009,
    friction: 0.55,
    airPermeability: 0.1,
    compressedThicknessFraction: 0.8,
    compressionRatio: 0.2,
    basis: `12 oz/yd² = 407 g/m²; stiff twill, bending two orders above shirting; ${APPROX}`,
  },
  {
    id: 'wool',
    family: 'textile',
    description: 'Worsted wool suiting or flannel.',
    arealDensityKgM2: 0.28,
    stretchNPerM: [1200, 1000],
    shearNPerM: 40,
    bendNm: 2e-5,
    dampingRatio: 1,
    thicknessM: 0.0009,
    friction: 0.6,
    airPermeability: 0.4,
    compressedThicknessFraction: 0.5,
    compressionRatio: 0.1,
    basis: `suiting 240–320 g/m²; lofty and compressible; ${APPROX}`,
  },
  {
    id: 'polyester',
    family: 'textile',
    description: 'Woven polyester (lining, uniform shirting).',
    arealDensityKgM2: 0.12,
    stretchNPerM: [3000, 2500],
    shearNPerM: 60,
    bendNm: 8e-6,
    dampingRatio: 1,
    thicknessM: 0.0003,
    friction: 0.35,
    airPermeability: 0.2,
    compressedThicknessFraction: 0.85,
    compressionRatio: 0.1,
    basis: `woven polyester 90–150 g/m²; smoother and stiffer in tension than cotton; ${APPROX}`,
  },
  {
    id: 'nylon',
    family: 'textile',
    description: 'Nylon taffeta or light ripstop.',
    arealDensityKgM2: 0.07,
    stretchNPerM: [3500, 3000],
    shearNPerM: 70,
    bendNm: 5e-6,
    dampingRatio: 1,
    thicknessM: 0.0002,
    friction: 0.3,
    airPermeability: 0.05,
    compressedThicknessFraction: 0.9,
    compressionRatio: 0.1,
    basis: `taffeta 50–90 g/m²; ${APPROX}`,
  },
  {
    id: 'leather',
    family: 'textile',
    description: 'Garment leather, about 0.9 mm.',
    arealDensityKgM2: 0.85,
    stretchNPerM: [20000, 20000],
    shearNPerM: 2000,
    bendNm: 2e-3,
    dampingRatio: 1,
    thicknessM: 0.0009,
    friction: 0.6,
    airPermeability: 0,
    compressedThicknessFraction: 0.9,
    compressionRatio: 0.5,
    basis: `density about 950 kg/m³ × 0.9 mm; Young's modulus 20–50 MPa × thickness; plate bending E·t³/12; ${APPROX}`,
  },
  {
    id: 'technical',
    family: 'textile',
    description: 'Three-layer technical shell (laminated woven).',
    arealDensityKgM2: 0.2,
    stretchNPerM: [6000, 6000],
    shearNPerM: 150,
    bendNm: 8e-5,
    dampingRatio: 1,
    thicknessM: 0.0005,
    friction: 0.35,
    airPermeability: 0.02,
    compressedThicknessFraction: 0.9,
    compressionRatio: 0.2,
    basis: `hardshell laminates 150–250 g/m²; ${APPROX}`,
  },
  {
    id: 'stretch',
    family: 'textile',
    description: 'Elastane jersey (sportswear, base layers).',
    arealDensityKgM2: 0.22,
    stretchNPerM: [150, 100],
    shearNPerM: 15,
    bendNm: 4e-6,
    dampingRatio: 1,
    thicknessM: 0.0006,
    friction: 0.6,
    airPermeability: 0.5,
    compressedThicknessFraction: 0.6,
    compressionRatio: 0.1,
    basis: `elastane jersey 180–260 g/m²; knit moduli an order below woven; ${APPROX}`,
  },
];

export const garmentMaterial = (id: string): GarmentMaterial | undefined => GARMENT_MATERIALS.find((m) => m.id === id);

/** Internal Stage 2 (global stage 3) visual fabric presets to garment materials (a garment with no physical material named falls back to cotton). */
export const FABRIC_TO_GARMENT: Record<string, string> = {
  'fabric-cotton': 'cotton',
  'fabric-denim': 'denim',
  'fabric-wool': 'wool',
  'fabric-synthetic': 'polyester',
  'fabric-technical': 'technical',
  'fabric-leather': 'leather',
  'fabric-knit': 'stretch',
};

/** Layer of an internal Stage 2 garment to a default material, where the appearance names none. */
export const STAGE2_LAYER_MATERIAL: Record<string, string> = { base: 'stretch', mid: 'cotton', outer: 'technical' };

/** Problems in the preset table (used by tests): ids unique, every value inside its plausible range. */
export function garmentMaterialIssues(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of GARMENT_MATERIALS) {
    if (seen.has(m.id)) out.push(`${m.id}: duplicate id`);
    seen.add(m.id);
    if (!(m.arealDensityKgM2 >= 0.03 && m.arealDensityKgM2 <= 1.5)) out.push(`${m.id}: areal density ${m.arealDensityKgM2} kg/m² outside 0.03–1.5`);
    if (!(m.thicknessM >= 0.0001 && m.thicknessM <= 0.003)) out.push(`${m.id}: thickness ${m.thicknessM} m outside 0.1–3 mm`);
    if (!(m.stretchNPerM[0] >= 50 && m.stretchNPerM[0] <= 1e5 && m.stretchNPerM[1] >= 50 && m.stretchNPerM[1] <= 1e5)) out.push(`${m.id}: stretch outside 50–1e5 N/m`);
    if (!(m.shearNPerM > 0 && m.shearNPerM < Math.min(...m.stretchNPerM))) out.push(`${m.id}: shear must be positive and below stretch`);
    if (!(m.bendNm >= 1e-7 && m.bendNm <= 1e-2)) out.push(`${m.id}: bending ${m.bendNm} N·m outside 1e-7–1e-2`);
    if (!(m.friction >= 0.1 && m.friction <= 1)) out.push(`${m.id}: friction outside 0.1–1`);
    if (!(m.airPermeability >= 0 && m.airPermeability <= 1)) out.push(`${m.id}: air permeability outside 0–1`);
    if (!(m.compressedThicknessFraction > 0 && m.compressedThicknessFraction <= 1)) out.push(`${m.id}: compressed thickness fraction outside (0, 1]`);
    if (!m.basis.includes('not measured by FAE')) out.push(`${m.id}: the basis must say the values are not measured by FAE`);
  }
  return out;
}
