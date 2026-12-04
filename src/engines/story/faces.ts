/**
 * Frontal face close-ups: warn when a close shot looks straight into an uncovered procedural face (see
 * characterStyle in core/style.ts and docs/VISUAL_BIBLE.md §7). Pure, from the spec alone: the camera's start and
 * end positions against the character's position and facing.
 */
import type { PointRef, ProductionSpec } from '../../core/schema.js';
import { characterStyle } from '../../core/style.js';
import { characters } from '../character/index.js';
import { environments } from '../render/index.js';
import type { Issue } from './text.js';

type V3 = [number, number, number];

function point(ref: PointRef, anchors: Record<string, V3 | number[]>): V3 | undefined {
  if (Array.isArray(ref)) return ref as V3;
  const a = anchors[ref];
  return Array.isArray(a) ? (a as V3) : undefined;
}

/** Camera positions at the start and end of a rig (static, dolly, crane); undefined for rigs that follow a subject. */
export function rigPositions(rig: ProductionSpec['shots'][number]['camera']['rig'], anchors: Record<string, V3 | number[]>): V3[] {
  if (rig.type === 'static') return [point(rig.position, anchors)].filter((p): p is V3 => !!p);
  if (rig.type === 'dolly' || rig.type === 'crane') return [point(rig.from.position, anchors), point(rig.to.position, anchors)].filter((p): p is V3 => !!p);
  return [];
}

/** Angle in degrees between a character's facing (rotationY) and the direction from the character to the camera. */
export function faceAngle(at: V3, rotationY: number, cam: V3): number {
  const f = [Math.sin(rotationY), Math.cos(rotationY)];
  const d = [cam[0] - at[0], cam[2] - at[2]];
  const l = Math.hypot(d[0], d[1]) || 1;
  const c = (f[0] * d[0] + f[1] * d[1]) / l;
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

export function frontalFaceIssues(spec: ProductionSpec): Issue[] {
  const out: Issue[] = [];
  for (const shot of spec.shots) {
    if (!(characterStyle.closeSizes as readonly string[]).includes(shot.camera.size)) continue;
    const env = environments[shot.environment.template];
    if (!env) continue;
    const anchors = env.anchors as Record<string, V3>;
    const cams = rigPositions(shot.camera.rig, anchors);
    if (!cams.length) continue;
    for (const c of shot.characters) {
      if (c.framing === 'offscreen') continue;
      const def = characters[spec.cast.find((m) => m.id === c.cast)?.character ?? ''];
      if (!def || (characterStyle.faceCoveringHeadgear as readonly string[]).includes(def.outfit.headgear)) continue;
      const at = point(c.at, anchors);
      if (!at) continue;
      const angle = Math.min(...cams.map((p) => faceAngle(at, c.rotationY, p)));
      if (angle <= characterStyle.frontalCloseupDeg)
        out.push({
          severity: 'warning',
          shot: shot.id,
          message: `${shot.camera.size} shot looks into ${c.cast}'s uncovered face (${angle.toFixed(0)}° off the face direction, limit ${characterStyle.frontalCloseupDeg}°): stylised faces do not hold a frontal close-up — use a lost profile, an over-the-shoulder, hands or the object, or a visor`,
        });
    }
  }
  return out;
}
