/**
 * Physical material presets (versioned), separate from the visual PBR presets of src/core/look/materials.ts.
 *
 * A visual preset says how a surface looks; a physical preset says how it moves, collides and deforms. The two are
 * linked by `VISUAL_TO_PHYSICAL`, so a prop drawn with `metal-brushed` simulates as `steel` unless its physics spec
 * names another preset. The mapping is explicit for every visual preset: an unmapped visual preset is a test
 * failure, not a silent default.
 *
 * Values are typical engineering values (densities from material data sheets, friction and restitution from
 * dry-contact tables), chosen inside the published range and rounded. They are not measured by FAE; `basis` says
 * so for each preset. Change a value → bump `PHYSICAL_MATERIALS_VERSION` (it is part of every simulation
 * fingerprint).
 */
import { MATERIAL_PRESETS } from '../../core/look/materials.js';

export const PHYSICAL_MATERIALS_VERSION = '1.0.0';

export type PhysicalFamily = 'metal' | 'glass' | 'polymer' | 'elastomer' | 'composite' | 'mineral' | 'organic' | 'textile' | 'tissue';

export interface RigidMaterial {
  id: string;
  family: PhysicalFamily;
  description: string;
  densityKgM3: number;
  /** Coulomb friction coefficient against a like surface (dynamic); the engine combines pairs by the mean */
  friction: number;
  /** coefficient of restitution; pairs take the larger value */
  restitution: number;
  basis: string;
}

/** woven or knitted fabric: a thin sheet, parameterised per square metre */
export interface ClothMaterial {
  id: string;
  family: 'textile';
  description: string;
  arealDensityKgM2: number;
  /** in-plane stretch stiffness (2-D modulus), N/m, warp and weft */
  stretchNPerM: [number, number];
  /** in-plane shear stiffness, N/m */
  shearNPerM: number;
  /** bending stiffness, N·m (per unit width); small for drapey fabric */
  bendNm: number;
  /** fraction of critical damping applied to the stretch constraints */
  dampingRatio: number;
  /** collision thickness of the sheet, m */
  thicknessM: number;
  friction: number;
  basis: string;
}

/** volumetric soft solid (tissue, foam): linear-elastic constants used by FEM solvers */
export interface SoftMaterial {
  id: string;
  family: 'tissue' | 'elastomer' | 'polymer';
  description: string;
  densityKgM3: number;
  youngModulusPa: number;
  poissonRatio: number;
  dampingRatio: number;
  friction: number;
  basis: string;
}

const TABLE = 'typical engineering value inside the published range (data sheets, dry-contact friction tables); not measured by FAE';

export const RIGID_MATERIALS: RigidMaterial[] = [
  { id: 'steel', family: 'metal', description: 'Carbon or stainless steel.', densityKgM3: 7850, friction: 0.5, restitution: 0.6, basis: TABLE },
  { id: 'aluminium', family: 'metal', description: 'Aluminium alloy (6061 class).', densityKgM3: 2700, friction: 0.45, restitution: 0.5, basis: TABLE },
  { id: 'glass', family: 'glass', description: 'Soda-lime glass.', densityKgM3: 2500, friction: 0.4, restitution: 0.6, basis: TABLE },
  { id: 'polycarbonate', family: 'polymer', description: 'Hard engineering plastic (PC, ABS).', densityKgM3: 1200, friction: 0.35, restitution: 0.5, basis: TABLE },
  { id: 'rubber', family: 'elastomer', description: 'Vulcanised rubber.', densityKgM3: 1150, friction: 0.9, restitution: 0.7, basis: TABLE },
  { id: 'carbon-composite', family: 'composite', description: 'Carbon fibre epoxy laminate.', densityKgM3: 1600, friction: 0.3, restitution: 0.4, basis: TABLE },
  { id: 'concrete', family: 'mineral', description: 'Cast concrete.', densityKgM3: 2400, friction: 0.6, restitution: 0.2, basis: TABLE },
  { id: 'ceramic', family: 'mineral', description: 'Fired, glazed ceramic.', densityKgM3: 2400, friction: 0.5, restitution: 0.5, basis: TABLE },
  { id: 'leather', family: 'organic', description: 'Tanned leather (rigid approximation for straps and boots).', densityKgM3: 860, friction: 0.6, restitution: 0.2, basis: TABLE },
  { id: 'enamel', family: 'mineral', description: 'Tooth enamel (rigid).', densityKgM3: 2900, friction: 0.3, restitution: 0.4, basis: TABLE },
  {
    id: 'soft-tissue-contact',
    family: 'tissue',
    description: 'Human skin and soft tissue as a rigid contact surface (proxies, collision only).',
    densityKgM3: 1050,
    friction: 0.5,
    restitution: 0.1,
    basis: TABLE,
  },
];

export const CLOTH_MATERIALS: ClothMaterial[] = [
  {
    id: 'cotton-woven',
    family: 'textile',
    description: 'Plain-weave cotton shirting.',
    arealDensityKgM2: 0.15,
    stretchNPerM: [2000, 1500],
    shearNPerM: 50,
    bendNm: 1e-5,
    dampingRatio: 1,
    thicknessM: 0.0005,
    friction: 0.5,
    basis: 'areal density from fabric weights (120–180 g/m²); moduli of the order published for KES-F tensile/shear tests; not measured by FAE',
  },
  {
    id: 'knit-jersey',
    family: 'textile',
    description: 'Single jersey knit: stretchy, drapey.',
    arealDensityKgM2: 0.18,
    stretchNPerM: [300, 150],
    shearNPerM: 20,
    bendNm: 5e-6,
    dampingRatio: 1,
    thicknessM: 0.0007,
    friction: 0.6,
    basis: 'jersey weights 150–220 g/m²; knit moduli are an order below woven; not measured by FAE',
  },
  {
    id: 'technical-ripstop',
    family: 'textile',
    description: 'Nylon ripstop / technical shell fabric.',
    arealDensityKgM2: 0.12,
    stretchNPerM: [4000, 4000],
    shearNPerM: 80,
    bendNm: 2e-5,
    dampingRatio: 1,
    thicknessM: 0.0004,
    friction: 0.35,
    basis: 'ripstop 80–150 g/m²; stiff woven synthetic; not measured by FAE',
  },
  {
    id: 'canvas-heavy',
    family: 'textile',
    description: 'Heavy cotton canvas / workwear duck.',
    arealDensityKgM2: 0.4,
    stretchNPerM: [6000, 5000],
    shearNPerM: 200,
    bendNm: 2e-4,
    dampingRatio: 1,
    thicknessM: 0.001,
    friction: 0.6,
    basis: 'duck canvas 300–500 g/m²; not measured by FAE',
  },
];

export const SOFT_MATERIALS: SoftMaterial[] = [
  {
    id: 'soft-tissue',
    family: 'tissue',
    description: 'Human soft tissue (fat and relaxed muscle), linear-elastic approximation.',
    densityKgM3: 1050,
    youngModulusPa: 3e4,
    poissonRatio: 0.45,
    dampingRatio: 1,
    friction: 0.5,
    basis: 'in-vivo indentation moduli of soft tissue are 10⁴–10⁵ Pa, nearly incompressible; not measured by FAE',
  },
  {
    id: 'foam-padding',
    family: 'polymer',
    description: 'Open-cell polyurethane foam (seat and helmet padding).',
    densityKgM3: 40,
    youngModulusPa: 5e4,
    poissonRatio: 0.3,
    dampingRatio: 1,
    friction: 0.7,
    basis: 'flexible PU foam 20–60 kg/m³, compressive modulus 10⁴–10⁵ Pa; not measured by FAE',
  },
  {
    id: 'rubber-soft',
    family: 'elastomer',
    description: 'Soft rubber part (grips, seals).',
    densityKgM3: 1150,
    youngModulusPa: 2e6,
    poissonRatio: 0.48,
    dampingRatio: 0.5,
    friction: 0.9,
    basis: 'rubber 1–5 MPa, nearly incompressible; not measured by FAE',
  },
];

/**
 * Visual preset → physical preset. Every visual preset of src/core/look/materials.ts appears here; the kind says
 * which table the physical id is in. Composite objects (`mechanical-assembly`) take the dominant material.
 */
export const VISUAL_TO_PHYSICAL: Record<string, { kind: 'rigid' | 'cloth' | 'soft'; id: string; note?: string }> = {
  'metal-brushed': { kind: 'rigid', id: 'steel' },
  'metal-polished': { kind: 'rigid', id: 'steel' },
  'metal-anodized': { kind: 'rigid', id: 'aluminium' },
  'metal-painted': { kind: 'rigid', id: 'steel' },
  'metal-scratched': { kind: 'rigid', id: 'steel' },
  'metal-worn': { kind: 'rigid', id: 'steel' },
  'glass-clear': { kind: 'rigid', id: 'glass' },
  'glass-tinted': { kind: 'rigid', id: 'glass' },
  'glass-visor': { kind: 'rigid', id: 'polycarbonate', note: 'helmet visors are polycarbonate, not glass' },
  'glass-reflective': { kind: 'rigid', id: 'glass' },
  'glass-frosted': { kind: 'rigid', id: 'glass' },
  'glass-layered': { kind: 'rigid', id: 'glass' },
  'fabric-canvas': { kind: 'cloth', id: 'canvas-heavy' },
  'rubber-matte': { kind: 'rigid', id: 'rubber' },
  'polymer-glossy': { kind: 'rigid', id: 'polycarbonate' },
  'plastic-matte': { kind: 'rigid', id: 'polycarbonate' },
  'carbon-fibre': { kind: 'rigid', id: 'carbon-composite' },
  'composite-panel': { kind: 'rigid', id: 'carbon-composite' },
  concrete: { kind: 'rigid', id: 'concrete' },
  'paint-wall': { kind: 'rigid', id: 'concrete', note: 'paint is a coating: the wall behind it collides' },
  'ceramic-glazed': { kind: 'rigid', id: 'ceramic' },
  'floor-epoxy': { kind: 'rigid', id: 'concrete', note: 'epoxy coating on a concrete slab' },
  'equipment-powdercoat': { kind: 'rigid', id: 'aluminium', note: 'powder-coated equipment housings are mostly aluminium' },
  'eye-wet': { kind: 'soft', id: 'soft-tissue' },
  'teeth-enamel': { kind: 'rigid', id: 'enamel' },
  'fabric-cotton': { kind: 'cloth', id: 'cotton-woven' },
  'fabric-knit': { kind: 'cloth', id: 'knit-jersey' },
  'fabric-technical': { kind: 'cloth', id: 'technical-ripstop' },
  'leather-smooth': { kind: 'rigid', id: 'leather' },
  'mechanical-assembly': { kind: 'rigid', id: 'aluminium', note: 'mixed assembly: dominant material' },
  'fabric-suit': { kind: 'cloth', id: 'technical-ripstop', note: 'the suit fabric is ripstop nylon' },
  'organic-specimen': { kind: 'soft', id: 'soft-tissue' },
  'skin-subsurface': { kind: 'rigid', id: 'soft-tissue-contact', note: 'body collision proxies; deforming tissue is the soft preset soft-tissue' },
  'hair-cards': { kind: 'rigid', id: 'soft-tissue-contact', note: 'hair is not simulated in Stage III Part I (global stage 4): the head proxy collides for it' },
};

export const rigidMaterial = (id: string): RigidMaterial | undefined => RIGID_MATERIALS.find((m) => m.id === id);
export const clothMaterial = (id: string): ClothMaterial | undefined => CLOTH_MATERIALS.find((m) => m.id === id);
export const softMaterial = (id: string): SoftMaterial | undefined => SOFT_MATERIALS.find((m) => m.id === id);

/** physical preset for a visual preset id, or undefined when the visual id is unknown */
export function physicalFor(visualId: string): RigidMaterial | ClothMaterial | SoftMaterial | undefined {
  const m = VISUAL_TO_PHYSICAL[visualId];
  if (!m) return undefined;
  return m.kind === 'rigid' ? rigidMaterial(m.id) : m.kind === 'cloth' ? clothMaterial(m.id) : softMaterial(m.id);
}

/** problems in the tables: unknown ids, visual presets without a mapping, implausible values */
export function materialIssues(): string[] {
  const out: string[] = [];
  for (const v of MATERIAL_PRESETS) if (!VISUAL_TO_PHYSICAL[v.id]) out.push(`visual preset ${v.id} has no physical mapping`);
  for (const [v, m] of Object.entries(VISUAL_TO_PHYSICAL)) {
    if (!MATERIAL_PRESETS.some((p) => p.id === v)) out.push(`mapping names unknown visual preset ${v}`);
    if (!physicalFor(v)) out.push(`mapping ${v} → ${m.kind}:${m.id} names no physical preset`);
  }
  const ids = [...RIGID_MATERIALS, ...CLOTH_MATERIALS, ...SOFT_MATERIALS].map((m) => m.id);
  for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) out.push(`duplicate physical preset ${id}`);
  for (const m of RIGID_MATERIALS) {
    if (m.densityKgM3 < 10 || m.densityKgM3 > 22000) out.push(`${m.id}: density ${m.densityKgM3} kg/m³ outside 10–22 000`);
    if (m.friction < 0 || m.friction > 2) out.push(`${m.id}: friction ${m.friction} outside 0–2`);
    if (m.restitution < 0 || m.restitution > 1) out.push(`${m.id}: restitution ${m.restitution} outside 0–1`);
  }
  for (const m of CLOTH_MATERIALS) if (m.arealDensityKgM2 <= 0 || m.arealDensityKgM2 > 2) out.push(`${m.id}: areal density ${m.arealDensityKgM2} kg/m² outside (0, 2]`);
  for (const m of SOFT_MATERIALS) if (m.poissonRatio < 0 || m.poissonRatio >= 0.5) out.push(`${m.id}: Poisson ratio ${m.poissonRatio} outside [0, 0.5)`);
  return out;
}
