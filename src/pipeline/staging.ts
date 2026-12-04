/**
 * Staging checks the story validator cannot make because they need the character library and the environment
 * anchors: can a standing character's hand actually reach what the spec tells it to press, reach for or type on?
 *
 * The body model is the cinematic rig's rest pose as the Cycles adapter measures it (report `body`: shoulder height
 * above the floor and arm + hand reach), expressed as fractions of the character's height so it holds for every
 * identity. Neither backend steps or leans into a target, so a target beyond the reach is drawn with the hand
 * short of it (the Cycles report then shows the contact error; QC fails it).
 */
import type { ProductionSpec } from '../core/schema.js';
import { resolveAnchor } from '../engines/render/index.js';
import { characters } from '../engines/character/index.js';

/** Rest-pose proportions of the cinematic rig, as fractions of the character's height (see BODY_SOURCE). */
export const BODY = { shoulderHeight: 0.818, shoulderHalfWidth: 0.105, reach: 0.44 };
export const BODY_SOURCE = 'initial anthropometric estimate; replaced by the rig measurement in docs/character-visual/07-production-integration.md §7.4';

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
      const shoulders = [-1, 1].map((k) => [at[0] + right[0] * k * BODY.shoulderHalfWidth * h, at[1] + BODY.shoulderHeight * h, at[2] + right[2] * k * BODY.shoulderHalfWidth * h]);
      for (const a of c.actions) {
        if (!CONTACT_CLIPS.has(a.clip) || a.target === undefined) continue;
        let t: number[];
        try {
          t = resolveAnchor(env, a.target);
        } catch {
          continue;
        }
        const d = Math.min(...shoulders.map((s) => Math.hypot(t[0] - s[0], t[1] - s[1], t[2] - s[2])));
        const reach = BODY.reach * h;
        if (d > reach)
          out.push({
            severity: 'warning',
            shot: shot.id,
            message: `${c.cast} (${h} m): ${a.clip} target is ${d.toFixed(2)} m from the nearer shoulder, the arm reaches about ${reach.toFixed(2)} m — move the character ${Math.ceil((d - reach) * 100)} cm closer or the target nearer`,
          });
      }
    }
  }
  return out;
}
