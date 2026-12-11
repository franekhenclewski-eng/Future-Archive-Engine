/**
 * Conversion of a garment result to what a renderer takes. The result itself (`fae.physics.garment-result/1`) is in
 * the rig's space (metres, +Z up, the character faces −Y) and names no renderer; this layer is the only place that
 * knows a renderer's conventions.
 *
 * - three: +Y up (x, z, −y), Float32Array per garment, ready for a BufferAttribute;
 * - blender, cycles: the rig's space as it is (the Blender scene is +Z up).
 *
 * The positions are those of the posed garment. No renderer reads them yet: the production renderers do not draw the
 * dressed cast (S3-9, Part VI), and writing a posed correction back into a skinned Blender mesh needs the inverse of
 * its skinning, which belongs to that integration. Part II stops at this data contract and its tests.
 */
import { fromZUp } from '../units.js';

export type RendererTarget = 'three' | 'blender' | 'cycles';

export interface PositionsByItem {
  garments: Record<string, { positions: ArrayLike<number> }>;
  equipment: Record<string, { positions: ArrayLike<number> }>;
}

export interface RendererGeometry {
  target: RendererTarget;
  up: '+Y' | '+Z';
  garments: Record<string, Float32Array>;
  equipment: Record<string, Float32Array>;
}

function convert(p: ArrayLike<number>, target: RendererTarget): Float32Array {
  const out = new Float32Array(p.length);
  if (target === 'three') {
    for (let i = 0; i < p.length; i += 3) {
      const v = fromZUp([p[i], p[i + 1], p[i + 2]]);
      out[i] = v[0];
      out[i + 1] = v[1];
      out[i + 2] = v[2];
    }
  } else for (let i = 0; i < p.length; i++) out[i] = p[i];
  return out;
}

export function toRenderer(result: PositionsByItem, target: RendererTarget): RendererGeometry {
  return {
    target,
    up: target === 'three' ? '+Y' : '+Z',
    garments: Object.fromEntries(Object.entries(result.garments).map(([id, g]) => [id, convert(g.positions, target)])),
    equipment: Object.fromEntries(Object.entries(result.equipment).map(([id, g]) => [id, convert(g.positions, target)])),
  };
}
