/**
 * The garment fit on a dressed character exported from the character engine (dressed.ts): builds the
 * solver's input from the export (regions from the dominant bones, layer relations from the fit report, materials by
 * layer unless named) and solves poses, with the internal Stage 2 (global stage 3) measurements before and after.
 */
import {
  BodyCollisionSchema,
  DEFAULT_BODY_COLLISION,
  GarmentSchema,
  STAGE2_LAYER,
  type BodyCollisionInput,
  type ContactDiagnostic,
  type LayerIssue,
  type LayerRelation,
  type LayerRelationInput,
} from './contracts.js';
import type { DressedPoses } from './dressed.js';
import { resolveLayers } from './layers.js';
import { STAGE2_LAYER_MATERIAL, garmentMaterial } from './materials.js';
import { c5Checks, measurePose, type C5Check, type PoseContact } from './measure.js';
import { bodyRegions, type BodyRegionMap } from './regions.js';
import { systemFingerprint, type GarmentFingerprintInput } from './fingerprint.js';
import { GarmentFit, type FitCollider, type FitGarment, type FitInput, type FitOptions, type FitResult, type FitStats } from './fit.js';

export interface DressedSolveOptions {
  collision?: BodyCollisionInput;
  /** garment id -> material preset id (default: by internal Stage 2 layer) */
  materials?: Record<string, string>;
  /** relations added to (and overriding) those of the fit report */
  relations?: LayerRelationInput[];
  fit?: Partial<FitOptions>;
  /** garment id -> largest distance from the skinned position, m */
  maxDistanceM?: Record<string, number>;
}

export interface DressedSystem {
  fit: GarmentFit;
  regions: BodyRegionMap;
  relations: LayerRelation[];
  layerOrder: string[];
  layerIssues: LayerIssue[];
  materials: Record<string, string>;
  /** fingerprint of everything that does not change from pose to pose (fingerprint.ts) */
  fingerprint: string;
  /** the inputs the fingerprint of a pose is made from */
  input: Omit<GarmentFingerprintInput, 'pose' | 'colliders'>;
}

/** Explicit layer relations of a dressed export: each item's `under` list from the internal Stage 2 fit report. */
export function dressedRelations(d: DressedPoses): LayerRelationInput[] {
  const out: LayerRelationInput[] = [];
  for (const [id, it] of Object.entries(d.items)) for (const u of it.under) if (d.items[u]) out.push({ inner: u, outer: id, source: 'explicit' });
  return out;
}

export function buildDressedSystem(d: DressedPoses, o: DressedSolveOptions = {}): DressedSystem {
  const tris = Uint32Array.from(d.body.tris.flat());
  const bind = Float64Array.from(d.body.positions.bind);
  const regions = bodyRegions(d.body.dom, bind, tris);
  const specs = Object.entries(d.items).map(([id, it]) =>
    GarmentSchema.parse({
      id,
      layer: STAGE2_LAYER[it.layer] ?? 'shirt',
      material: o.materials?.[id] ?? STAGE2_LAYER_MATERIAL[it.layer] ?? 'cotton',
      simulation: it.kind === 'shoes' ? 'rigid' : 'cloth',
      ...(o.maxDistanceM?.[id] ? { maxDistanceM: o.maxDistanceM[id] } : {}),
    }),
  );
  const garments: FitGarment[] = specs.map((g) => {
    const it = d.items[g.id];
    const material = garmentMaterial(g.material);
    if (!material) throw new Error(`dressed solve: unknown garment material ${g.material} for ${g.id}`);
    return {
      id: g.id,
      simulation: g.simulation,
      material,
      tris: Uint32Array.from(it.tris.flat()),
      bind: Float64Array.from(it.positions.bind),
      maxDistanceM: g.maxDistanceM,
      cover: { skin: it.cover, garments: it.coverItems },
    };
  });
  const materials = Object.fromEntries(specs.map((g) => [g.id, g.material]));
  const explicit = [...(o.relations ?? []), ...dressedRelations(d)];
  const plan = resolveLayers(
    specs.map((g) => ({ id: g.id, layer: g.layer })),
    explicit,
    explicit.map((r) => [r.inner, r.outer]),
  );
  const collision = BodyCollisionSchema.parse(o.collision ?? DEFAULT_BODY_COLLISION);
  const input: FitInput = { body: { tris, bind, regions, visible: d.body.visible }, collision, garments, relations: plan.relations, order: plan.order, options: o.fit };
  const fit = new GarmentFit(input);
  return { fit, regions, relations: plan.relations, layerOrder: plan.order, layerIssues: plan.issues, materials, fingerprint: systemFingerprint(input), input };
}

export interface PoseSolve {
  pose: string;
  positions: Record<string, Float64Array>;
  stats: FitStats;
  diagnostics: ContactDiagnostic[];
  before: PoseContact;
  after: PoseContact;
  c5Before: C5Check[];
  c5After: C5Check[];
}

/** Solve one pose and measure it with the internal Stage 2 measurements before and after. */
export function solveDressedPose(
  d: DressedPoses,
  sys: DressedSystem,
  pose: string,
  colliders: FitCollider[] = [],
  equipment?: Record<string, Float64Array>,
  /** a fit of this pose with these colliders that was already solved (it is measured, not solved again) */
  solved?: FitResult,
  /** per part: the garments stated to pass over it (measured the other way round, see measure.ts) */
  covering?: Record<string, string[]>,
): PoseSolve {
  const targets: Record<string, number[]> = {};
  for (const [id, it] of Object.entries(d.items)) targets[id] = it.positions[pose];
  const r = solved ?? sys.fit.solve(d.body.positions[pose], targets, colliders);
  const before = measurePose(d, pose, covering ? { covering } : {});
  const after = measurePose(d, pose, { items: r.positions, ...(equipment ? { equipment } : {}), ...(covering ? { covering } : {}) });
  return { pose, positions: r.positions, stats: r.stats, diagnostics: r.diagnostics, before, after, c5Before: c5Checks(before), c5After: c5Checks(after) };
}
