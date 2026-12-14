/**
 * A dressed character in its reference poses, as exported from the character engine's dressed.blend by
 * `src/engines/physics/blender/export_dressed.py` (schema `fae.physics.dressed-poses/1`). The physics engine reads it;
 * it never writes the character engine's files.
 *
 * Space: the rig's space, metres, Z up (the generator's convention). Pose names are those of the appearance generator:
 * bind, stand, walk, sit, reach, overhead, present.
 */
import fs from 'node:fs';
import { z } from 'zod';
import type { TriMesh } from './mesh.js';

export const DRESSED_SCHEMA = 'fae.physics.dressed-poses/1';

const Positions = z.record(z.string(), z.array(z.number()));

export const DressedItemSchema = z.object({
  kind: z.enum(['garment', 'shoes']),
  layer: z.string(),
  clearance: z.number().nonnegative(),
  under: z.array(z.string()),
  covers: z.array(z.string()).default([]),
  /** body vertices this item covers in bind (signed distance in (-4 cm, 0), lateral offset <= coverLateral) */
  cover: z.array(z.number().int().nonnegative()),
  /** per item under this one: its vertices this item covers in bind */
  coverItems: z.record(z.string(), z.array(z.number().int().nonnegative())),
  tris: z.array(z.array(z.number().int().nonnegative()).length(3)),
  positions: Positions,
});

export const DressedEquipmentSchema = z.object({
  shape: z.string().nullable().optional(),
  bone: z.string().nullable().optional(),
  socket: z.string().nullable().optional(),
  surface: z.string().nullable().optional(),
  liftMm: z.number().nullable().optional(),
  tris: z.array(z.array(z.number().int().nonnegative()).length(3)),
  positions: Positions,
});

export const DressedPosesSchema = z.object({
  schema: z.literal(DRESSED_SCHEMA),
  appearance: z.string(),
  appearanceVersion: z.string().nullable().optional(),
  units: z.string(),
  poses: z.array(z.string()).min(1),
  pokeTolerance: z.number().positive(),
  coverLateral: z.number().positive(),
  body: z.object({
    tris: z.array(z.array(z.number().int().nonnegative()).length(3)),
    dom: z.array(z.string()),
    visible: z.array(z.boolean()),
    positions: Positions,
  }),
  items: z.record(z.string(), DressedItemSchema),
  equipment: z.record(z.string(), DressedEquipmentSchema),
  sockets: z.record(z.string(), z.unknown()).default({}),
});

export type DressedPoses = z.infer<typeof DressedPosesSchema>;
export type DressedItem = z.infer<typeof DressedItemSchema>;

export function parseDressed(input: unknown): DressedPoses {
  const d = DressedPosesSchema.parse(input);
  const nb = d.body.dom.length;
  if (d.body.visible.length !== nb) throw new Error(`dressed poses: body visible mask has ${d.body.visible.length} entries for ${nb} vertices`);
  for (const p of d.poses) {
    if ((d.body.positions[p]?.length ?? 0) !== nb * 3) throw new Error(`dressed poses: body positions for pose ${p} do not match ${nb} vertices`);
    for (const [id, it] of Object.entries(d.items)) if (!it.positions[p]) throw new Error(`dressed poses: item ${id} has no positions for pose ${p}`);
  }
  return d;
}

export function readDressed(file: string): DressedPoses {
  return parseDressed(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function toMesh(tris: number[][], positions: number[]): TriMesh {
  return { positions: Float64Array.from(positions), tris: Uint32Array.from(tris.flat()) };
}

export function bodyMesh(d: DressedPoses, pose: string): TriMesh {
  return toMesh(d.body.tris, d.body.positions[pose]);
}

export function itemMesh(d: DressedPoses, id: string, pose: string): TriMesh {
  const it = d.items[id];
  if (!it) throw new Error(`dressed poses: no item ${id}`);
  return toMesh(it.tris, it.positions[pose]);
}
