/**
 * Layout data for the lab-interior console (first step of document 08 E1/E2: layout as data, derived surfaces).
 *
 * The set builder (runtime/environments/lab.ts) places the console desk and its keyboard from these numbers, and
 * the catalog publishes the surfaces derived from them, so the validator (reach, sitting) and the geometry cannot
 * drift apart. Plain data, no THREE: shared by the browser runtime and Node. Changing a number here changes the
 * set: bump LAB_LAYOUT_VERSION and re-check the films that use lab-interior (ARCHIVE 001).
 */
import type { Vec3 } from '../../../../core/schema.js';

export const LAB_LAYOUT_VERSION = '1.0.0';

/** Console desk against the left wall (x = desk depth, z = desk length). */
export const LAB_CONSOLE = {
  desk: { x0: -4.4, x1: -3.5, z0: -2.3, z1: 1.2, topCentreY: 0.875, topThickness: 0.05 },
  pedestal: { width: 0.75, height: 0.8, depth: 0.5, inset: 0.3 },
  keyboard: { centre: [-3.7, 0.915, -0.25] as Vec3, size: [0.2, 0.035, 0.46] as Vec3 },
};

/** A named point on a horizontal working surface: `point` is on the surface, `height` its y. */
export interface Surface {
  point: Vec3;
  height: number;
  description: string;
}

export function labSurfaces(): Record<string, Surface> {
  const d = LAB_CONSOLE.desk;
  const top = d.topCentreY + d.topThickness / 2;
  const kb = LAB_CONSOLE.keyboard;
  const kbTop = kb.centre[1] + kb.size[1] / 2;
  const p = LAB_CONSOLE.pedestal;
  // knee space: between the two drawer pedestals, under the desk top
  const kneeZ0 = d.z0 + p.inset + p.depth / 2;
  const kneeZ1 = d.z1 - p.inset - p.depth / 2;
  return {
    consoleDeskEdge: { point: [d.x1, top, (d.z0 + d.z1) / 2], height: top, description: 'Console desk top, front edge, middle of its length' },
    consoleKeyboard: { point: [kb.centre[0], kbTop, kb.centre[2]], height: kbTop, description: 'Top of the console keyboard (centre of the keys)' },
    consoleKneeSpace: {
      point: [d.x1, top - d.topThickness, (kneeZ0 + kneeZ1) / 2],
      height: top - d.topThickness,
      description: `Underside of the desk between the pedestals (z ${kneeZ0.toFixed(2)}…${kneeZ1.toFixed(2)}): knee clearance for a seated operator`,
    },
  };
}
