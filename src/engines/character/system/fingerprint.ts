/**
 * Layered content fingerprints (docs/character-system/IDENTITY_AND_VERSIONING.md).
 *
 * Each layer of a spec is hashed on its own, so a change is traceable to the layer it touched and cannot leak:
 *   body       body spec + seed + generator   (the seed fills unspecified body values, the generator resolves them)
 *   head       head spec + seed + generator
 *   wardrobe   garments, footwear, gloves, headwear (+ generator)
 *   equipment  mounted equipment (+ generator)
 *   motion     movement character
 *   narrative  story text: never part of the appearance
 * and combined:
 *   identity   who the character is: id + body + head. Clothing, equipment and held props never change it.
 *   appearance what a renderer draws: body + head + wardrobe + equipment.
 * Held props are not in the spec at all (they belong to a shot), so they cannot change any of these.
 *
 * An approval pins the appearance fingerprint and the generator version. approvalStatus() reports which layers
 * changed since, so a change to a shared building block or to the generator never passes silently.
 */
import { stableJson } from '../identity.js';
import crypto from 'node:crypto';
import type { CharacterSpec } from './spec.js';

export const LAYERS = ['body', 'head', 'wardrobe', 'equipment', 'motion', 'narrative'] as const;
export type SpecLayer = (typeof LAYERS)[number];

export const hash16 = (v: unknown) => crypto.createHash('sha256').update(stableJson(v)).digest('hex').slice(0, 16);

export interface Fingerprints {
  layers: Record<SpecLayer, string>;
  identity: string;
  appearance: string;
  spec: string;
}

export function fingerprints(spec: CharacterSpec): Fingerprints {
  const g = spec.generation;
  const layers: Record<SpecLayer, string> = {
    body: hash16({ body: spec.body, seed: g.seed, generator: g.generator }),
    head: hash16({ head: spec.head, seed: g.seed, generator: g.generator }),
    wardrobe: hash16({ wardrobe: spec.wardrobe, generator: g.generator }),
    equipment: hash16({ equipment: spec.equipment, generator: g.generator }),
    motion: hash16({ motion: spec.motion ?? null }),
    narrative: hash16({ narrative: spec.narrative }),
  };
  return {
    layers,
    identity: hash16({ id: spec.identity.id, body: layers.body, head: layers.head }),
    appearance: hash16({ body: layers.body, head: layers.head, wardrobe: layers.wardrobe, equipment: layers.equipment }),
    spec: hash16(spec),
  };
}

/** Layers whose fingerprints differ between two versions of a character. */
export function changedLayers(a: CharacterSpec, b: CharacterSpec): SpecLayer[] {
  const fa = fingerprints(a).layers;
  const fb = fingerprints(b).layers;
  return LAYERS.filter((l) => fa[l] !== fb[l]);
}

/** A person's approval of a character's appearance, as recorded (docs/character-system/VISUAL_QUALITY.md). */
export interface ApprovalRecord {
  identity: string;
  version: string;
  appearance: string;
  layers: Record<SpecLayer, string>;
  generator: string;
  /** what was approved: a review sheet, a render run */
  evidence: string;
  approvedBy: string;
  date: string;
}

export type ApprovalStatus = { state: 'current' } | { state: 'changed'; layers: SpecLayer[]; generatorChanged: boolean; message: string } | { state: 'other-identity'; message: string };

export function approvalStatus(record: ApprovalRecord, spec: CharacterSpec): ApprovalStatus {
  if (record.identity !== spec.identity.id) return { state: 'other-identity', message: `approval is for ${record.identity}, not ${spec.identity.id}` };
  const f = fingerprints(spec);
  if (f.appearance === record.appearance) return { state: 'current' };
  const layers = LAYERS.filter((l) => l !== 'narrative' && l !== 'motion' && f.layers[l] !== record.layers[l]);
  const generatorChanged = record.generator !== spec.generation.generator;
  return {
    state: 'changed',
    layers,
    generatorChanged,
    message: `appearance changed since approval (${layers.join(', ') || 'none'}${generatorChanged ? `; generator ${record.generator} → ${spec.generation.generator}` : ''}): needs a new review`,
  };
}

/** A variant keeps its base identity's body and head; only wardrobe, equipment, motion and narrative may differ. */
export function variantIssues(base: CharacterSpec, variant: CharacterSpec): string[] {
  const out: string[] = [];
  const ref = `${base.identity.id}@${base.identity.version}`;
  if (variant.identity.variantOf !== ref) out.push(`variant names ${variant.identity.variantOf ?? 'no base'}, not ${ref}`);
  const fb = fingerprints(base).layers;
  const fv = fingerprints(variant).layers;
  for (const l of ['body', 'head'] as const) if (fb[l] !== fv[l]) out.push(`variant changes the ${l} of ${ref}: a different body or head is a different identity`);
  return out;
}
