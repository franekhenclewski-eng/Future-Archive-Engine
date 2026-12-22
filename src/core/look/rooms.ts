/**
 * The closed rooms of the interior sets, for placing look rigs. A shadow-casting light behind a wall or above the
 * ceiling does not reach the subject in Cycles, which traces shadows against the whole set, and does reach it in
 * Three.js, whose walls and ceilings cast no shadow: one rig then gives two pictures (docs/LIGHTING.md, "Rigs and
 * rooms").
 *
 * The boxes are the builders' own (src/engines/render/runtime/environments/<set>.ts); tests/look-rooms.test.ts reads
 * them there. Not listed: the exteriors, and the observatory, whose dome starts at the top of a 3.2 m wall and rises.
 */
import type { CameraRig, PointRef } from '../schema.js';
import { resolveRig, type LightingRig, type LightRole } from './lighting.js';

type V = [number, number, number];

export interface Room {
  x: [number, number];
  z: [number, number];
  /** ceiling height above the set's floor (m) */
  height: number;
}

export const ROOMS: Record<string, Room[]> = {
  'lab-interior': [{ x: [-5, 5], z: [-8, 6], height: 3.6 }],
  'biotech-lab': [{ x: [-6, 6], z: [-9, 5], height: 3.2 }],
  'control-center': [{ x: [-8, 8], z: [-10, 6], height: 4.5 }],
  // the corridor and its plant room
  'service-corridor': [
    { x: [-1.6, 1.6], z: [-22, 4], height: 3 },
    { x: [1.6, 7], z: [-11, -5], height: 3.4 },
  ],
};

/** The staging a rig is placed from (the fields of a spec's shot that decide it). */
export interface StagedShot {
  environment?: { template: string };
  characters?: Array<{ cast: string; at: PointRef }>;
  camera?: { rig: CameraRig };
}

export interface LightOutside {
  role: LightRole;
  /** metres past the ceiling or the wall */
  by: number;
  side: 'above the ceiling' | 'outside the west wall' | 'outside the east wall' | 'outside the north wall' | 'outside the south wall';
}

const point = (p: PointRef | undefined): V | undefined => (Array.isArray(p) ? (p as V) : undefined);

/** The camera's place on the first frame (runtime/camera.ts); undefined when an anchor or a pose decides it. */
function cameraStart(rig: CameraRig, characters: StagedShot['characters']): V | undefined {
  if (rig.type === 'static') return point(rig.position);
  if (rig.type === 'dolly' || rig.type === 'crane') return point(rig.from.position);
  if (rig.type === 'orbit') {
    const c = point(rig.center);
    const a = (rig.fromAngle * Math.PI) / 180;
    return c && [c[0] + Math.sin(a) * rig.radius, c[1] + rig.height, c[2] + Math.cos(a) * rig.radius];
  }
  if (rig.type === 'track') {
    const s = point(characters?.find((c) => c.cast === rig.subject)?.at);
    return s && [s[0] + rig.offset[0], s[1] + rig.offset[1], s[2] + rig.offset[2]];
  }
  return undefined;
}

/**
 * The shadow-casting lights of `rig` that stand outside the room its subject is in, for this shot's staging. Empty for
 * a set without a listed room, and when an anchor or a runtime target names the subject or the camera (only the
 * runtime resolves those). `subject` is the look's own subject; without one the rig is placed as runtime/look.ts does:
 * around the first character, else under a static camera's target.
 */
export function rigOutsideRoom(rig: LightingRig, subject: PointRef | undefined, shot: StagedShot): LightOutside[] {
  const rooms = ROOMS[shot.environment?.template ?? ''];
  const cam = shot.camera?.rig;
  if (!rooms || !cam) return [];
  const camera = cameraStart(cam, shot.characters);
  let at: V | undefined = [0, 0, 0];
  if (subject !== undefined) at = point(subject);
  else if (shot.characters?.length) at = point(shot.characters[0].at);
  else if (cam.type === 'static') {
    const t = point(cam.target);
    at = t && [t[0], 0, t[2]];
  }
  const room = at && rooms.find((r) => at[0] >= r.x[0] && at[0] <= r.x[1] && at[2] >= r.z[0] && at[2] <= r.z[1]);
  if (!at || !room || !camera) return [];
  const out: LightOutside[] = [];
  for (const l of resolveRig(rig, at, camera)) {
    if (!l.castShadow || l.type === 'directional') continue;
    const [x, y, z] = l.position;
    const past: Array<[number, LightOutside['side']]> = [
      [y - room.height, 'above the ceiling'],
      [room.x[0] - x, 'outside the west wall'],
      [x - room.x[1], 'outside the east wall'],
      [room.z[0] - z, 'outside the north wall'],
      [z - room.z[1], 'outside the south wall'],
    ];
    for (const [by, side] of past) if (by > 0) out.push({ role: l.role, by, side });
  }
  return out;
}
