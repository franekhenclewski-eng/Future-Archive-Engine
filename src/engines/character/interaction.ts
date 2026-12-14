/**
 * Held-object interaction contract (docs/TABLET_GRIP.md): one renderer-neutral description of how a character holds
 * a tablet, implemented by the Three.js controller (character/runtime/character.ts) and the Blender adapter
 * (cycles/blender/acting.py hold_tablet / read_tablet).
 *
 * Two grips exist, selectable per character in a shot (`grip` next to `holding`):
 *   read   the tablet rests on the left palm in front of the body, screen up, forearm forward (the reading
 *          posture); fingers flat under the back face, thumb free
 *   carry  the tablet hangs upright beside the left thigh, its top edge pinched between the fingers (back face)
 *          and the thumb (front face), the arm nearly straight
 *
 * Without `grip` each renderer keeps its legacy interpretation (Part 1 doc 09 §9.2.7): Three.js reads, Cycles
 * carries. That keeps ARCHIVE 001–003 exactly as they render today; choosing one grip for a production is a
 * creative decision (the spec says it explicitly).
 */
export type TabletGrip = 'read' | 'carry';

export interface GripContract {
  id: TabletGrip;
  version: string;
  /** the holding hand; the other hand stays free for actions (press, point, …) */
  hand: 'L';
  /** where the object sits relative to the hand */
  placement: 'palm-support' | 'edge-pinch';
  /** board orientation: screen normal and the board's "up" (top edge) direction, in the character's frame */
  screenNormal: 'up' | 'inward';
  boardUp: 'forward' | 'up';
  /** hand and finger contacts the implementations must produce (measured where the renderer can: Blender gaps) */
  contacts: string[];
  /** arm and wrist constraint (character frame): what the arm does */
  arm: { shoulder: string; elbowFlexDeg: [number, number]; wrist: string };
  /** how much the holding arm swings while walking (fraction of the free arm's swing) */
  walkSwing: number;
}

export const TABLET_GRIPS: Record<TabletGrip, GripContract> = {
  read: {
    id: 'read',
    version: '1.0.0',
    hand: 'L',
    placement: 'palm-support',
    screenNormal: 'up',
    boardUp: 'forward',
    contacts: ['palm and fingers 2–5 under the back face (no penetration)', 'thumb free beside the board'],
    arm: { shoulder: 'upper arm slightly forward of vertical', elbowFlexDeg: [65, 90], wrist: 'supinated, palm up' },
    walkSwing: 0,
  },
  carry: {
    id: 'carry',
    version: '1.0.0',
    hand: 'L',
    placement: 'edge-pinch',
    screenNormal: 'inward',
    boardUp: 'up',
    contacts: ['fingers 2–5 on the back face', 'top edge in the crease of the knuckles', 'thumb over the edge on the front face'],
    arm: { shoulder: 'hanging, slightly out', elbowFlexDeg: [10, 20], wrist: 'neutral, palm towards the thigh' },
    walkSwing: 0.3,
  },
};

/** Each renderer's interpretation when the spec names no grip (legacy; ARCHIVE 001–003 rely on it). */
export const LEGACY_TABLET_GRIP: Record<'threejs' | 'cycles', TabletGrip> = { threejs: 'read', cycles: 'carry' };

/** The grip a renderer draws for a character: the spec's choice, else its legacy one. */
export function tabletGrip(renderer: 'threejs' | 'cycles', grip: TabletGrip | undefined): TabletGrip {
  return grip ?? LEGACY_TABLET_GRIP[renderer];
}
