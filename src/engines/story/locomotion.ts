/**
 * Locomotion rules of the validator (locomotion 2.0.0, docs/FOOT_CONTACT.md). For a production that is not pinned to
 * legacy locomotion (src/core/locomotion-pin.ts) every shot is planned with `planShot`, the code rendering uses, and
 * the plan's findings become issues:
 *
 *   error    a walk speed outside the character's walking band, or a run speed (`gait: 'run'`) outside its running band, which
 *            begins where the walking band ends and goes up to 3 m/s; a run on steps or open ground, or without room for
 *            two flights between its first and last walking steps; steps on the way that no walk can take: crossed sideways,
 *            too high, too shallow for a foot, or with the walk starting, turning or ending on them (gait/flight.ts);
 *            a foot that cannot be placed: a footprint or a swing over no floor, a level edge under a sole or in the
 *            way of a swing, open ground steeper than a foot lies on (8°) or creased under a sole; a walk `end` the plan
 *            cannot meet; a walk that arrives after the shot ends
 *            where its authored arrival is inside it; a root-turning action aimed at a moving target; a walk whose steps the
 *            legs cannot reach without crouching (a pelvis drop above maxDropFrac), or that no number of steps fits; a
 *            heading further from a planted foot than the hip turns (hipTwistMax); a change of speed (`pace`) without
 *            room for its ramp; a kneel or crouch that overlaps a walk, a sit or another kneel or crouch; a recoil that
 *            begins during a kneel; a kneel too short to step back and up again; a sit that cannot be planned: no time to
 *            sit down and get up again, no seat, or a seat that is not behind the character
 *   warning  an arrival moved by more than one frame (no `end` given), of a run or a walk over steps too: they take longer
 *            than their speeds alone, and the message names the reason and what a corner costs; a corner cut by more
 *            than 0.25 m; turn steps
 *            slower than the turn; a change of speed more than 0.25 m away from its path point; a recoil without floor
 *            for its balance step; a sit that begins later or ends earlier than authored because of a walk, by more than
 *            one frame
 *   note     a cruise speed changed by more than 2 %, to keep the authored arrival or for whole steps; `animation.contact`
 *            (ignored)
 *
 * A pinned production keeps legacy locomotion 1.0.0 and only the pinned rules apply: legacy keeps contact model 1 and has
 * no `pace` and no `gait`.
 */
import type { ProductionSpec } from '../../core/schema.js';
import { shotEndSeconds } from '../../core/timeline.js';
import { locomotionModeFor, LEGACY_LOCOMOTION_PRODUCTIONS } from '../../core/locomotion-pin.js';
import { PLAN_DEFAULT_WALK_SPEED, planInputs, planShot, runLimits, speedBand, type CharacterPlan } from '../character/index.js';
import type { Issue } from './text.js';

export type LocomotionIssue = Omit<Issue, 'severity'> & { severity: Issue['severity'] | 'note' };

export interface LocomotionIssueOptions {
  /** the pinned productions (default: LEGACY_LOCOMOTION_PRODUCTIONS) */
  pins?: readonly string[];
  /** shots not to plan (they have errors that make them unrenderable) */
  skip?: ReadonlySet<string>;
  /** filled with the plans of each planned shot, by its index, for the rules that read them after this one */
  plans?: Map<number, Record<string, CharacterPlan>>;
}

/** Arrival past the shot end, cruise changes and `end` feasibility are compared within this (s). */
const EPS = 1e-6;
/** A cruise speed change reported as a note above this share. */
const CRUISE_NOTE = 0.02;
/** A corner cut, or a change of speed away from its path point, reported as a warning above this (m). */
const CORNER_CUT = 0.25;

const bands = new Map<string, { min: number; max: number }>();
/** The walking band of a body (memoised: it plans a few test walks). */
function bandOf(input: Parameters<typeof speedBand>[0]): { min: number; max: number } {
  const key = JSON.stringify([input.body, input.drawers, input.castDef]);
  let b = bands.get(key);
  if (!b) bands.set(key, (b = speedBand(input)));
  return b;
}

export function locomotionIssues(spec: ProductionSpec, opts: LocomotionIssueOptions = {}): LocomotionIssue[] {
  const pins = opts.pins ?? LEGACY_LOCOMOTION_PRODUCTIONS;
  const out: LocomotionIssue[] = [];
  const pinned = locomotionModeFor(spec.id, pins) === 'legacy';
  const contact = spec.animation?.contact;
  if (contact !== undefined) {
    if (pinned && contact !== 1) out.push({ severity: 'error', message: `animation.contact ${contact} in a production pinned to legacy locomotion 1.0.0 (legacy keeps contact model 1)` });
    if (!pinned) out.push({ severity: 'note', message: `animation.contact ${contact} is ignored since locomotion 2.0.0 (the plan locks every foot)` });
  }
  if (pinned) {
    for (const shot of spec.shots)
      for (const c of shot.characters) {
        if (c.actions.some((a) => a.pace))
          out.push({ severity: 'error', shot: shot.id, message: `${c.cast} walks with "pace" in a production pinned to legacy locomotion 1.0.0 (legacy walks at one speed)` });
        if (c.actions.some((a) => a.gait)) out.push({ severity: 'error', shot: shot.id, message: `${c.cast} has a "gait" in a production pinned to legacy locomotion 1.0.0 (legacy only walks)` });
      }
    return out;
  }

  const frame = 1 / spec.format.fps;
  spec.shots.forEach((shot, i) => {
    const S = shot.id;
    const end = shotEndSeconds(spec, i); // the plan itself goes on past it (its horizon)
    if (opts.skip?.has(S) || !shot.characters.length) return;
    const seen = new Set<string>();
    const push = (severity: LocomotionIssue['severity'], message: string) => {
      if (seen.has(message)) return;
      seen.add(message);
      out.push({ severity, shot: S, message });
    };
    let inputs: ReturnType<typeof planInputs>['inputs'];
    let plans: Record<string, CharacterPlan>;
    try {
      inputs = planInputs(spec, i).inputs; // unresolvable `@` targets are reported by validateSpec's reference check
      plans = planShot(spec, i, { pins }).plans;
      opts.plans?.set(i, plans);
    } catch (e) {
      push('error', `locomotion cannot be planned: ${(e as Error).message}`);
      return;
    }
    for (const input of inputs) {
      const cast = input.placement.cast;
      const plan = plans[cast];
      if (!plan) continue;
      const band = bandOf(input);
      const authored = input.placement.actions.filter((a) => a.clip === 'walk' && a.path?.length);
      // (a run begins where the walk of the character ends: between the two bands there is no speed without a gait)
      const run = { min: band.max, max: runLimits(input.body.legLength).max };
      let outside = false;
      const inBand = (v: number, gait: 'walk' | 'run' | undefined, where: string) => {
        const runs = gait === 'run';
        const { min, max } = runs ? run : band;
        if (v >= min - EPS && v <= max + EPS) return;
        outside = true;
        const other = runs && v < min ? '; it walks at this speed, without "gait": "run"' : !runs && v > max ? '; to run, give the walk "gait": "run"' : '';
        push(
          'error',
          `${cast} ${runs ? 'runs' : 'walks'} at ${v.toFixed(2)} m/s ${where}: outside the ${runs ? 'running' : 'walking'} band ${min.toFixed(2)}–${max.toFixed(2)} m/s of this character${other}`,
        );
      };
      for (const a of authored) {
        inBand((a.speed ?? PLAN_DEFAULT_WALK_SPEED) * input.castDef.gait, a.gait, `(walk at ${a.start}s)`);
        for (const p of a.pace ?? []) inBand(p.speed * input.castDef.gait, p.gait, `from path point ${p.from} on (walk at ${a.start}s)`);
      }
      // (a walk that cannot take its steps is planned without them: what its legs and feet do there is no finding of its own)
      const blocked = plan.issues.some((i) => i.code === 'stairs');
      for (const iss of plan.issues.filter((i) => !blocked || !['reach', 'uneven-floor'].includes(i.code)))
        switch (iss.code) {
          case 'stairs':
          case 'off-floor':
          case 'uneven-floor':
          case 'steep':
          case 'hip-twist':
            push('error', `${cast}: ${iss.detail}`);
            break;
          case 'moving-target':
            push('error', `${cast}: ${iss.detail}; aim it at a fixed point or use look`);
            break;
          case 'corner-cut':
            if (iss.value > CORNER_CUT) push('warning', `${cast}: ${iss.detail} (more than ${CORNER_CUT} m from the authored path)`);
            break;
          case 'pace-room':
            push('error', `${cast}: ${iss.detail}; give them a longer path or fewer speeds`);
            break;
          case 'run-room':
            push('error', `${cast}: ${iss.detail}; give it a longer path, or let it walk`);
            break;
          case 'run-ground':
            push('error', `${cast}: ${iss.detail}; let it walk there`);
            break;
          case 'pace-shift':
            if (iss.value > CORNER_CUT) push('warning', `${cast}: ${iss.detail}`);
            break;
          case 'acting-walk':
          case 'kneel-room':
          case 'sit-room':
            push('error', `${cast}: ${iss.detail}`);
            break;
          case 'turn-slow':
          case 'no-balance':
            if (iss.t <= end) push('warning', `${cast}: ${iss.detail}`);
            break;
          case 'sit-shift':
            if (iss.value > frame && iss.t <= end) push('warning', `${cast}: ${iss.detail}`);
            break;
          case 'reach':
            // the plan already tried other step counts, a lower cruise and the short templates; a speed outside the
            // band explains itself
            if (!outside) push('error', `${cast}: ${iss.detail}`);
            break;
          default:
            break; // speed-band (above, against the reach-limited band), arrival-shift (below, per walk)
        }
      /** the authored walk a leg belongs to (one with sharp corners is planned leg by leg, with a stand between them) */
      const walkOf = (w: CharacterPlan['walks'][number]) => authored.filter((a) => a.start <= w.start + EPS).pop();
      for (const w of plan.walks) {
        const walk = walkOf(w);
        const legs = plan.walks.filter((x) => x.start <= w.start + EPS && walkOf(x) === walk);
        // what its corners cost: a stand between two legs, or slower than any speed it was given on a path with an arc
        const stands = legs.slice(1).map((x, i) => [legs[i].tArrive, x.tGo] as const);
        const given = [w.speed, ...authored.flatMap((x) => (x.pace ?? []).map((p) => p.speed * input.castDef.gait))];
        const slowest = Math.min(...legs.flatMap((x) => (x.ramps ?? []).map((r) => r.to)));
        const over = legs.some((x) => x.climb); // (the slowest of a walk over steps is its pace on them)
        const slow = !over && legs.some((x) => x.path.some((p) => p.kind === 'arc')) && slowest < 0.85 * Math.min(...given) - EPS;
        const corners = [...(slow ? [`it slows down to ${slowest.toFixed(2)} m/s at a corner`] : []), ...stands.map(([a, b]) => `it stands at a corner from ${a.toFixed(2)} to ${b.toFixed(2)}s`)];
        if (Math.abs(w.arrivalShift) > frame) {
          const a = authored.find((x) => x.end !== undefined && Math.abs(x.end - w.arrivalTarget) < EPS);
          if (a) push('error', `${cast}: walk at ${a.start}s cannot end at ${a.end}s (${w.arrivalShift > 0 ? 'earliest' : 'latest'} feasible end ${w.tArrive.toFixed(2)}s at a walking speed)`);
          else
            push(
              'warning',
              `${cast}: walk arrives at ${w.tArrive.toFixed(2)}s, ${w.arrivalShift >= 0 ? '+' : ''}${w.arrivalShift.toFixed(2)}s from its authored ${w.arrivalTarget.toFixed(2)}s${corners.length ? `: ${corners.join(', ')}` : ''}`,
            );
        }
        if (w.arrivalTarget <= end + EPS && w.tArrive > end + EPS)
          push('error', `${cast}: walk arrives at ${w.tArrive.toFixed(2)}s, after the shot ends (${end.toFixed(2)}s), +${w.arrivalShift.toFixed(2)}s from its authored ${w.arrivalTarget.toFixed(2)}s`);
        // (a walk that takes the time it takes: its author counts on the speeds alone)
        if (w.asked !== undefined && w.asked <= end + EPS && w.tArrive - w.asked > frame) {
          const past = w.tArrive > end + EPS;
          const why = [over ? `steps are walked at their own pace${slowest < w.speed ? ` (${slowest.toFixed(2)} m/s)` : ''}` : 'a run starts and stops as a walk', ...corners];
          push(
            past ? 'error' : 'warning',
            `${cast}: walk arrives at ${w.tArrive.toFixed(2)}s, ${past ? `after the shot ends (${end.toFixed(2)}s), ` : ''}+${(w.tArrive - w.asked).toFixed(2)}s from the ${w.asked.toFixed(2)}s of its speeds alone: ${why.join(', ')}`,
          );
        }
        if (Math.abs(w.cruiseRatio - 1) > CRUISE_NOTE)
          push(
            'note',
            `${cast}: walk at ${w.start}s cruises at ${w.cruise.toFixed(2)} m/s, ${((w.cruiseRatio - 1) * 100).toFixed(1)} % from its authored ${w.speed.toFixed(2)} m/s, ${w.cruise > w.speed || Math.abs(w.arrivalShift) <= frame ? 'to keep its arrival' : 'for whole steps'}`,
          );
      }
    }
  });
  return out;
}
