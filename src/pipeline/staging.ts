/**
 * Staging checks the story validator cannot make because they need the character library and the environment
 * anchors: can a standing character's hand actually reach what the spec tells it to press, reach for or type on?
 *
 * The body model is the cinematic rig's rest pose as the Cycles adapter measures it (report `body`: shoulder height
 * above the floor and arm + hand reach), expressed as fractions of the character's height so it holds for every
 * identity. Neither backend steps towards a target, and neither bends at the waist for a low one (Three.js leans a
 * little only for targets far away horizontally), so a target beyond the reach is drawn with the hand short of it
 * (the Cycles report then shows the contact error; QC fails it). A standing adult cannot reach a keyboard on a
 * 0.79 m desk this way; there is no seated or bending pose yet (proposed), so put the target at standing height.
 */
import type { ProductionSpec } from '../core/schema.js';
import { resolveAnchor } from '../engines/render/index.js';
import { characters } from '../engines/character/index.js';

/**
 * Rest-pose proportions of the cinematic rig as fractions of the character's height, measured by the Cycles adapter
 * (report `body`: shoulder joint height above the floor; straight arm + wrist-to-index-tip) on testbed-hybrid-control
 * S03, where operator-ops11 (1.79 m) and security-sec02 (1.84 m) stand: both 0.814 / 0.411. The researcher-hb04
 * body (1.66 m) has proportionally shorter arms (reach from bone lengths, 0.378); her shoulder height was only seen
 * while walking (0.755–0.780 H between runs, the walk lowers the body), so the standing figure is kept for it.
 * The shoulder half-width is an estimate (the adapter now reports it: researcher 0.161 m = 0.097 H).
 */
export const BODY = { shoulderHeight: 0.814, shoulderHalfWidth: 0.105, reach: 0.411 };
export const MEASURED_BODY: Record<string, { shoulderHeight?: number; reach: number }> = {
  'researcher-hb04': { reach: 0.378 },
  'operator-ops11': { shoulderHeight: 0.814, reach: 0.411 },
  'security-sec02': { shoulderHeight: 0.814, reach: 0.411 },
};
export const BODY_SOURCE =
  'measured on the cinematic rig by the Cycles adapter (testbed-hybrid-control S02/S03 reports, Blender 4.5); shoulder half-width estimated — docs/character-visual/07-production-integration.md §7.4.5';

const CONTACT_CLIPS = new Set(['press', 'reach', 'type']);

export interface ReachIssue {
  severity: 'warning';
  shot: string;
  message: string;
}

export function reachIssues(spec: ProductionSpec): ReachIssue[] {
  const out: ReachIssue[] = [];
  for (const shot of spec.shots) {
    const env = shot.environment.template;
    for (const c of shot.characters) {
      if (c.actions.some((a) => a.clip === 'walk')) continue; // position at the action time depends on the walk
      const def = characters[spec.cast.find((m) => m.id === c.cast)?.character ?? ''];
      if (!def) continue;
      let at: number[];
      try {
        at = resolveAnchor(env, c.at);
      } catch {
        continue; // unknown anchors are the story validator's error
      }
      const r = c.rotationY;
      const right = [-Math.cos(r), 0, Math.sin(r)];
      const h = def.height;
      const body = { ...BODY, ...MEASURED_BODY[def.id] };
      const shoulders = [-1, 1].map((k) => [at[0] + right[0] * k * body.shoulderHalfWidth * h, at[1] + body.shoulderHeight * h, at[2] + right[2] * k * body.shoulderHalfWidth * h]);
      for (const a of c.actions) {
        if (!CONTACT_CLIPS.has(a.clip) || a.target === undefined) continue;
        let t: number[];
        try {
          t = resolveAnchor(env, a.target);
        } catch {
          continue;
        }
        const d = Math.min(...shoulders.map((s) => Math.hypot(t[0] - s[0], t[1] - s[1], t[2] - s[2])));
        const reach = body.reach * h;
        if (d > reach) {
          // a target far below the shoulder (a keyboard on a seated-height desk) cannot be fixed by stepping closer:
          // the body would have to bend, which neither backend does
          const drop = shoulders[0][1] - t[1];
          const fix =
            drop > 0.8 * reach
              ? `the shoulder is ${drop.toFixed(2)} m above it, too low to reach standing (no seated or bending pose exists yet) — use a target at standing height`
              : `move the character ${Math.ceil((d - reach) * 100)} cm closer or the target nearer`;
          out.push({
            severity: 'warning',
            shot: shot.id,
            message: `${c.cast} (${h} m): ${a.clip} target is ${d.toFixed(2)} m from the nearer shoulder, the arm reaches about ${reach.toFixed(2)} m — ${fix}`,
          });
        }
      }
    }
  }
  return out;
}
