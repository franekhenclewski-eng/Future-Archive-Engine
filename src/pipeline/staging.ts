/**
 * Staging checks the story validator cannot make because they need the character library and the environment
 * anchors: can a standing character's hand actually reach what the spec tells it to press, reach for or type on?
 *
 * The body model is each cinematic identity's neutral standing pose P0 (shoulder height above the floor, shoulder
 * half-width, straight arm + hand reach to the index fingertip), measured once on the identity asset and committed
 * (character/measurements.ts), expressed as fractions of the character's height. Neither backend steps towards a target; both lean the torso in
 * for a target far away horizontally (posture.ts reachLean, the same lean in Three.js and Blender), which the check
 * includes, but neither bends at the waist for a low one, so a target beyond the reach is drawn with the hand short of it
 * (the Cycles report then shows the contact error; QC fails it). A standing adult cannot reach a keyboard on a
 * 0.79 m desk this way: seat the character (`sit`, posture.ts) and the shoulder comes down to the seated height.
 *
 * Seated characters (a `sit` action with a target): the shoulder is the seated one (seatedShoulder: hip joint
 * HIP_ABOVE_SEAT·H above the seat, the standing hip→shoulder span on top), over the seat, while its sit lasts, and every
 * seat is checked: legs that cannot reach the floor (seatedLegs) and a seat height that differs from the seat prop
 * under it. Whether there is room and time to sit down and get up is the locomotion plan's finding (story/locomotion.ts).
 * A production pinned to legacy locomotion draws one seated posture and cuts to it: a second sit, a sit that starts or ends
 * inside the shot, a sit in a walk shot and a seat away from `at` are reported there.
 */
import type { ProductionSpec } from '../core/schema.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS, locomotionModeFor } from '../core/locomotion-pin.js';
import { resolveAnchor, props as propCatalog } from '../engines/render/index.js';
import { characters, HIP_ABOVE_SEAT, leanedShoulderOffset, legChainFor, reachLean, seatedLegs, seatedShoulder, TORSO_PITCH_PER_LEAN, type CharacterDef } from '../engines/character/index.js';
import { MEASUREMENTS_FILE, referenceMeasurements } from './reference-measurements.js';

/**
 * Fallback proportions (fractions of height) for characters without reference measurements: the cinematic rig as
 * the Cycles adapter first measured it on testbed-hybrid-control S03 (operator-ops11 and security-sec02 standing,
 * both 0.814 / 0.411; shoulder half-width estimated). Superseded for cinematic identities by the neutral-pose
 * measurements (measuredBody).
 */
export const BODY = { shoulderHeight: 0.814, shoulderHalfWidth: 0.105, reach: 0.411 };

/** Leg chain of a character in metres (character engine). The locomotion plan has its own leg geometry: gait/body.ts. */
export const legChain = (def: CharacterDef) => legChainFor(def);

/** Proportions of a cinematic identity from its reference measurements in P0 (character/measurements.ts). */
export function measuredBody(def: CharacterDef): { shoulderHeight: number; shoulderHalfWidth: number; reach: number } | null {
  const m = referenceMeasurements(def);
  if (!m) return null;
  return { shoulderHeight: m.shoulderHeight / m.height, shoulderHalfWidth: m.shoulderHalfWidth / m.height, reach: m.reach / m.height };
}

export const BODY_SOURCE = `neutral standing pose P0 of each identity asset (${MEASUREMENTS_FILE}, \`fae characters measure\`); other characters: the fallback BODY measured by the Cycles adapter — docs/character-visual/09-shared-identity-models.md`;

const CONTACT_CLIPS = new Set(['press', 'reach', 'type', 'operate']);
/** `operate` works with both hands, each this far beside the target (m, character.ts): a shoulder reaches for its own hand. */
const OPERATE_BESIDE = 0.15;

export interface ReachIssue {
  severity: 'warning';
  shot: string;
  message: string;
}

/** `pins`: the productions pinned to legacy locomotion (default: LEGACY_LOCOMOTION_PRODUCTIONS). */
export function reachIssues(spec: ProductionSpec, pins: readonly string[] = LEGACY_LOCOMOTION_PRODUCTIONS): ReachIssue[] {
  const out: ReachIssue[] = [];
  const legacy = locomotionModeFor(spec.id, pins) === 'legacy';
  for (const shot of spec.shots) {
    const env = shot.environment.template;
    for (const c of shot.characters) {
      const warn = (message: string) => out.push({ severity: 'warning', shot: shot.id, message });
      const sits = c.actions.filter((a) => a.clip === 'sit');
      const walking = c.actions.some((a) => a.clip === 'walk');
      if (legacy && sits.length && walking) warn(`${c.cast}: sit and walk in the same shot — sitting down / standing up are not animated; split the shot`);
      if (walking && (legacy || !sits.length)) continue; // position at the action time depends on the walk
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
      const m = referenceMeasurements(def);
      const standing = { x: at[0], z: at[2], shoulderY: at[1] + body.shoulderHeight * h, hipY: at[1] + legChain(def).hipHeight };
      if (legacy && sits.length > 1) warn(`${c.cast}: ${sits.length} sit actions — one seated posture per shot is drawn (the first)`);
      // (a walk ends in front of the seat: its last point is on the seat's floor)
      const last = c.actions
        .filter((a) => a.path?.length)
        .pop()
        ?.path?.slice(-1)[0];
      let floorY = at[1];
      if (last !== undefined) {
        try {
          floorY = resolveAnchor(env, last)[1];
        } catch {
          continue;
        }
      }
      const seats: Array<typeof standing & { from: number; to: number }> = [];
      for (const sit of legacy ? sits.slice(0, 1) : sits) {
        if (sit.target === undefined) {
          warn(`${c.cast}: sit without a target — the target is the seat point (its height is the sitting surface)`);
          continue;
        }
        let seat: number[];
        try {
          seat = resolveAnchor(env, sit.target);
        } catch {
          continue;
        }
        const legs = legChain(def);
        const fit = seatedLegs(legs, seat[1] - floorY, h);
        if (fit.problem) warn(`${c.cast} (${h} m): ${fit.problem}`);
        const off = Math.hypot(seat[0] - at[0], seat[2] - at[2]);
        if (legacy && off > 0.05) warn(`${c.cast}: the sit target is ${off.toFixed(2)} m from \`at\` — \`at\` is the floor point under the seat`);
        if (legacy && (sit.start > 0.01 || (sit.end !== undefined && sit.end < shot.duration - 0.01)))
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
        seats.push({
          x: legacy ? at[0] : seat[0],
          z: legacy ? at[2] : seat[2],
          shoulderY: seatedShoulder(m ? m.shoulderHeight : body.shoulderHeight * h, legs.hipHeight, seat[1], h).y,
          hipY: seat[1] + HIP_ABOVE_SEAT * h,
          from: legacy ? 0 : sit.start,
          to: legacy ? Infinity : (sit.end ?? Infinity),
        });
      }
      if (walking) continue; // where it stands and faces at the action time depends on the walk
      for (const a of c.actions) {
        if (!CONTACT_CLIPS.has(a.clip) || a.target === undefined) continue;
        // seated or standing: as it is halfway through the action
        const half = (a.start + Math.min(a.end ?? shot.duration, shot.duration)) / 2;
        const sit = seats.find((s) => half >= s.from && half < s.to);
        const { x, z, shoulderY, hipY } = sit ?? standing;
        const shoulders = [-1, 1].map((k) => [x + right[0] * k * body.shoulderHalfWidth * h, shoulderY, z + right[2] * k * body.shoulderHalfWidth * h]);
        let t: number[];
        try {
          t = resolveAnchor(env, a.target);
        } catch {
          continue;
        }
        // both backends lean in towards a target beyond comfortable reach (posture.ts reachLean): the torso pitches
        // about the hip and the shoulders come forward and down
        const lean = reachLean(Math.hypot(t[0] - x, t[2] - z), h) * TORSO_PITCH_PER_LEAN[sit ? 'seated' : 'standing'];
        const off = leanedShoulderOffset(shoulderY - hipY, lean);
        const fwd = [Math.sin(r), 0, Math.cos(r)];
        const leaned = shoulders.map((s) => [s[0] + fwd[0] * off.forward, s[1] - off.down, s[2] + fwd[2] * off.forward]);
        const beside = a.clip === 'operate' ? OPERATE_BESIDE : 0;
        const d = Math.min(...leaned.map((s, i) => Math.hypot(t[0] + right[0] * (2 * i - 1) * beside - s[0], t[1] - s[1], t[2] + right[2] * (2 * i - 1) * beside - s[2])));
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
