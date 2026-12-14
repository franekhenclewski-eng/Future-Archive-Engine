/**
 * Simulation fingerprints. The input fingerprint names everything that decides a result: the parsed spec, the
 * solver package and version, the solver settings, the physical material tables and the engine version. Two runs
 * with the same input fingerprint must give the same state hash (tested, see tests/physics-determinism.test.ts);
 * the cache relies on it.
 */
import { createHash } from 'node:crypto';
import { PHYSICS_CONTRACT, type PhysicsWorldSpec } from './contracts.js';
import { CLOTH_MATERIALS, PHYSICAL_MATERIALS_VERSION, RIGID_MATERIALS, SOFT_MATERIALS } from './materials.js';
import { manifest } from './manifest.js';

/** JSON with sorted keys and no whitespace: the same value always gives the same text */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number ${v}`);
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export const sha256 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');

export interface SolverIdentity {
  id: string;
  package: string;
  version: string;
}

/** materials actually referenced by the spec, so an unrelated preset change does not invalidate the cache */
function usedMaterials(spec: PhysicsWorldSpec) {
  const rigid = new Set(spec.bodies.flatMap((b) => b.colliders.map((c) => c.material)));
  const cloth = new Set(spec.cloths.map((c) => c.material));
  const soft = new Set(spec.softBodies.map((c) => c.material));
  return {
    version: PHYSICAL_MATERIALS_VERSION,
    rigid: RIGID_MATERIALS.filter((m) => rigid.has(m.id)),
    cloth: CLOTH_MATERIALS.filter((m) => cloth.has(m.id)),
    soft: SOFT_MATERIALS.filter((m) => soft.has(m.id)),
  };
}

export function inputFingerprint(spec: PhysicsWorldSpec, solver: SolverIdentity): string {
  return sha256(
    canonicalJson({
      contract: PHYSICS_CONTRACT,
      engine: manifest.version,
      solver,
      spec,
      materials: usedMaterials(spec),
    }),
  ).slice(0, 24);
}

/** hash of an exact numeric state: values are written as float64 bit patterns, so any change shows */
export function stateHash(values: ArrayLike<number>): string {
  const f = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) f[i] = values[i];
  return sha256(new Uint8Array(f.buffer)).slice(0, 24);
}
