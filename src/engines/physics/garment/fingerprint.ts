/**
 * Fingerprint of a garment solve: everything that decides its result and nothing else. Two solves with the same
 * fingerprint give the same positions (tested), so a stored result may be reused; any change of a physical input gives
 * another fingerprint, so a stale result is never reused.
 *
 * In: the body's surface and regions, its collision parameters, every garment's mesh, simulation kind, physical
 * material values and largest distance, the layer relations and order, the fit options, the pose (body and garment
 * positions), the rigid parts (mesh, pose, which garments lie under them, clearance) and the versions of the fit and
 * of the material table.
 *
 * Not in: names and descriptions of materials, colours, textures, the character's name or appearance id, file paths,
 * the run mode: none of them changes a position.
 */
import { canonicalJson, sha256 } from '../fingerprint.js';
import type { BodyCollisionSpec, LayerRelation } from './contracts.js';
import { GARMENT_CONTRACT } from './contracts.js';
import { DEFAULT_FIT_OPTIONS, GARMENT_FIT_VERSION, type FitCollider, type FitGarment, type FitOptions } from './fit.js';
import { GARMENT_MATERIALS_VERSION, type GarmentMaterial } from './materials.js';

/** hash of numbers as float64 bit patterns: any change of any value shows */
export function hashNumbers(values: ArrayLike<number>): string {
  const f = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) f[i] = Number(values[i]);
  return sha256(new Uint8Array(f.buffer)).slice(0, 24);
}

/** the values of a material that enter the solve */
export function physicalMaterial(m: GarmentMaterial) {
  return {
    arealDensityKgM2: m.arealDensityKgM2,
    stretchNPerM: m.stretchNPerM,
    shearNPerM: m.shearNPerM,
    bendNm: m.bendNm,
    dampingRatio: m.dampingRatio,
    thicknessM: m.thicknessM,
    friction: m.friction,
    airPermeability: m.airPermeability,
    compressedThicknessFraction: m.compressedThicknessFraction,
    compressionRatio: m.compressionRatio,
  };
}

export interface GarmentFingerprintInput {
  body: { tris: ArrayLike<number>; bind: ArrayLike<number>; regions?: { region: ArrayLike<number>; side: ArrayLike<number> }; visible?: ArrayLike<boolean | number> };
  collision: BodyCollisionSpec;
  garments: FitGarment[];
  relations: LayerRelation[];
  order: string[];
  options?: Partial<FitOptions>;
  pose: { body: ArrayLike<number>; targets: Record<string, ArrayLike<number>> };
  colliders?: FitCollider[];
}

/** what of the system does not change from pose to pose (hash it once per character) */
export function systemFingerprint(i: Omit<GarmentFingerprintInput, 'pose' | 'colliders'>): string {
  const options = { ...DEFAULT_FIT_OPTIONS, ...(i.options ?? {}), enable: { ...DEFAULT_FIT_OPTIONS.enable, ...(i.options?.enable ?? {}) } };
  return sha256(
    canonicalJson({
      contract: GARMENT_CONTRACT,
      fit: GARMENT_FIT_VERSION,
      materials: GARMENT_MATERIALS_VERSION,
      body: {
        tris: hashNumbers(i.body.tris),
        bind: hashNumbers(i.body.bind),
        regions: i.body.regions ? [hashNumbers(i.body.regions.region), hashNumbers(i.body.regions.side)] : null,
        visible: i.body.visible ? hashNumbers(Array.from(i.body.visible, (v) => (v ? 1 : 0))) : null,
      },
      collision: i.collision,
      garments: i.garments.map((g) => ({
        id: g.id,
        simulation: g.simulation,
        material: physicalMaterial(g.material),
        tris: hashNumbers(g.tris),
        bind: hashNumbers(g.bind),
        maxDistanceM: g.maxDistanceM,
        pinned: g.pinned ? hashNumbers(Array.from(g.pinned)) : null,
      })),
      relations: i.relations.map((r) => ({ inner: r.inner, outer: r.outer, collide: r.collide, gapM: r.gapM, priority: r.priority, regions: r.regions ?? null })),
      order: i.order,
      options,
    }),
  ).slice(0, 24);
}

/** the fingerprint of one solve: the system, the pose and the rigid parts in it */
export function garmentFingerprint(i: GarmentFingerprintInput, system = systemFingerprint(i)): string {
  return sha256(
    canonicalJson({
      system,
      pose: { body: hashNumbers(i.pose.body), targets: Object.fromEntries(Object.entries(i.pose.targets).map(([id, p]) => [id, hashNumbers(p)])) },
      colliders: (i.colliders ?? []).map((c) => ({ id: c.id, tris: hashNumbers(c.tris), positions: hashNumbers(c.positions), under: [...c.under].sort(), clearanceM: c.clearanceM })),
    }),
  ).slice(0, 24);
}
