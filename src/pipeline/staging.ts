/**
 * Staging checks the story validator cannot make because they need the character library and the environment
 * anchors: can a standing character's hand actually reach what the spec tells it to press, reach for or type on?
 *
 * The body model is each cinematic identity's neutral standing pose P0 (shoulder height above the floor, shoulder
 * half-width, straight arm + hand reach to the index fingertip), measured once on the identity asset and committed
 * (reference-measurements.ts), expressed as fractions of the character's height. Neither backend steps towards a target; both lean the torso in
 * for a target far away horizontally (posture.ts reachLean, the same lean in Three.js and Blender), which the check
 * includes, but neither bends at the waist for a low one, so a target beyond the reach is drawn with the hand short of it
 * (the Cycles report then shows the contact error; QC fails it). A standing adult cannot reach a keyboard on a
 * 0.79 m desk this way: seat the character (`sit`, posture.ts) and the shoulder comes down to the seated height.
 *
 * Seated characters (a `sit` action with a target): the shoulder is the seated one (seatedShoulder: hip joint
 * HIP_ABOVE_SEAT·H above the seat, the standing hip→shoulder span on top), and the seat itself is checked: legs
 * that cannot reach the floor (seatedLegs), a seat height that differs from the seat prop under it, a sit that
 * starts or ends inside the shot (sitting down and standing up are not animated) and a sit in a walk shot.
 */
import type { ProductionSpec } from '../core/schema.js';
import { resolveAnchor, props as propCatalog } from '../engines/render/index.js';
import { characters, HIP_ABOVE_SEAT, leanedShoulderOffset, reachLean, seatedLegs, seatedShoulder, TORSO_PITCH_PER_LEAN, type CharacterDef } from '../engines/character/index.js';
import { MEASUREMENTS_FILE, referenceMeasurements } from './reference-measurements.js';

/**
 * Fallback proportions (fractions of height) for characters without reference measurements: the cinematic rig as
 * the Cycles adapter first measured it on testbed-hybrid-control S03 (operator-ops11 and security-sec02 standing,
 * both 0.814 / 0.411; shoulder half-width estimated). Superseded for cinematic identities by the neutral-pose
 * measurements (measuredBody).
 */
export const BODY = { shoulderHeight: 0.814, shoulderHalfWidth: 0.105, reach: 0.411 };

/**
 * Fallback leg chain (fractions of height) for characters without reference measurements: the Three.js rig
 * (character/runtime/rig.ts PROPORTIONS: hip joint 0.535, thigh = shin = 0.245, ankle 0.045).
 */
export const LEGS = { hipHeight: 0.535, thigh: 0.245, shin: 0.245, ankleHeight: 0.045 };

/** Leg chain of a character in metres: measured (cinematic identities) or the fallback proportions. */
export function legChain(def: CharacterDef) {
  const m = referenceMeasurements(def);
  if (m) return { hipHeight: m.hipHeight, thigh: m.thigh, shin: m.shin, ankleHeight: m.ankleHeight };
  const h = def.height;
  return { hipHeight: LEGS.hipHeight * h, thigh: LEGS.thigh * h, shin: LEGS.shin * h, ankleHeight: LEGS.ankleHeight * h };
}

/** Proportions of a cinematic identity from its reference measurements in P0 (reference-measurements.ts). */
export function measuredBody(def: CharacterDef): { shoulderHeight: number; shoulderHalfWidth: number; reach: number } | null {
  const m = referenceMeasurements(def);
  if (!m) return null;
  return { shoulderHeight: m.shoulderHeight / m.height, shoulderHalfWidth: m.shoulderHalfWidth / m.height, reach: m.reach / m.height };
}

export const BODY_SOURCE = `neutral standing pose P0 of each identity asset (${MEASUREMENTS_FILE}, \`fae characters measure\`); other characters: the fallback BODY measured by the Cycles adapter — docs/character-visual/09-shared-identity-models.md`;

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
      const warn = (message: string) => out.push({ severity: 'warning', shot: shot.id, message });
      const sits = c.actions.filter((a) => a.clip === 'sit');
      const walking = c.actions.some((a) => a.clip === 'walk');
      if (sits.length && walking) warn(`${c.cast}: sit and walk in the same shot — sitting down / standing up are not animated; split the shot`);
      if (walking) continue; // position at the action time depends on the walk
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
      const body = measuredBody(def) ?? BODY;
      let shoulderY = at[1] + body.shoulderHeight * h;
      let hipY = at[1] + legChain(def).hipHeight;
      const sit = sits[0];
      if (sits.length > 1) warn(`${c.cast}: ${sits.length} sit actions — one seated posture per shot is drawn (the first)`);
      if (sit && sit.target === undefined) warn(`${c.cast}: sit without a target — the target is the seat point (its height is the sitting surface)`);
      if (sit?.target !== undefined) {
        let seat: number[] | null = null;
        try {
          seat = resolveAnchor(env, sit.target);
        } catch {
          seat = null;
        }
        if (seat) {
          const seatH = seat[1] - at[1];
          const legs = legChain(def);
          const fit = seatedLegs(legs, seatH, h);
          if (fit.problem) warn(`${c.cast} (${h} m): ${fit.problem}`);
          if (Math.hypot(seat[0] - at[0], seat[2] - at[2]) > 0.05)
            warn(`${c.cast}: the sit target is ${Math.hypot(seat[0] - at[0], seat[2] - at[2]).toFixed(2)} m from \`at\` — \`at\` is the floor point under the seat`);
          if (sit.start > 0.01 || (sit.end !== undefined && sit.end < shot.duration - 0.01))
            warn(
              `${c.cast}: the sit runs ${sit.start}–${sit.end ?? shot.duration} s of a ${shot.duration} s shot — sitting down and standing up are not animated (the pose cuts); seat the character for the whole shot`,
            );
          // the seat prop under the sit target, if any: its sitting surface must match the target height
          for (const p of shot.props) {
            const surface = propCatalog[p.asset]?.seatHeight;
            if (surface === undefined) continue;
            let pa: number[];
            try {
              pa = resolveAnchor(env, p.at);
            } catch {
              continue;
            }
            if (Math.hypot(pa[0] - seat[0], pa[2] - seat[2]) > 0.3) continue;
            const want = pa[1] + surface;
            if (Math.abs(want - seat[1]) > 0.02) warn(`${c.cast}: sit target height ${seat[1].toFixed(2)} m, but the ${p.asset} "${p.id}" seat is at ${want.toFixed(2)} m — use ${want.toFixed(2)}`);
          }
          const m = referenceMeasurements(def);
          shoulderY = seatedShoulder(m ? m.shoulderHeight : body.shoulderHeight * h, legs.hipHeight, seat[1], h).y;
          hipY = seat[1] + HIP_ABOVE_SEAT * h;
        }
      }
      const shoulders = [-1, 1].map((k) => [at[0] + right[0] * k * body.shoulderHalfWidth * h, shoulderY, at[2] + right[2] * k * body.shoulderHalfWidth * h]);
      for (const a of c.actions) {
        if (!CONTACT_CLIPS.has(a.clip) || a.target === undefined) continue;
        let t: number[];
        try {
          t = resolveAnchor(env, a.target);
        } catch {
          continue;
        }
        // both backends lean in towards a target beyond comfortable reach (posture.ts reachLean): the torso pitches
        // about the hip and the shoulders come forward and down
        const lean = reachLean(Math.hypot(t[0] - at[0], t[2] - at[2]), h) * TORSO_PITCH_PER_LEAN[sit ? 'seated' : 'standing'];
        const off = leanedShoulderOffset(shoulderY - hipY, lean);
        const fwd = [Math.sin(r), 0, Math.cos(r)];
        const leaned = shoulders.map((s) => [s[0] + fwd[0] * off.forward, s[1] - off.down, s[2] + fwd[2] * off.forward]);
        const d = Math.min(...leaned.map((s) => Math.hypot(t[0] - s[0], t[1] - s[1], t[2] - s[2])));
        const reach = body.reach * h;
        if (d > reach) {
          // a target far below the shoulder (a keyboard on a seated-height desk) cannot be fixed by stepping closer:
          // the body would have to bend, which neither backend does
          const drop = leaned[0][1] - t[1];
          const fix =
            drop > 0.8 * reach && !sit
              ? `the shoulder is ${drop.toFixed(2)} m above it, too low to reach standing — seat the character (sit) or use a target at standing height`
              : `move the character ${Math.ceil((d - reach) * 100)} cm closer or the target nearer`;
          const leaning = lean > 0.01 ? `, leaning ${Math.round((lean * 180) / Math.PI)}°` : '';
          warn(`${c.cast} (${h} m)${sit ? ' seated' : ''}${leaning}: ${a.clip} target is ${d.toFixed(2)} m from the nearer shoulder, the arm reaches about ${reach.toFixed(2)} m — ${fix}`);
        }
      }
    }
  }
  return out;
}
