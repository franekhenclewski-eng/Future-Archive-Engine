/**
 * What recorded people do when they walk, as a table of numbers: the measure for the plan's walk (tests/gait-knees.test.ts) and for the walk
 * that both renderers draw (tests/foot-contact-drawn.test.ts, tests/cycles-locomotion-blender.test.ts).
 *
 * Source: C. A. Fukuchi, R. K. Fukuchi and M. Duarte (2018), "A public dataset of overground and treadmill walking kinematics and kinetics in
 * healthy individuals", PeerJ 6:e4640, doi:10.7717/peerj.4640; data set version 6 on figshare, doi:10.6084/m9.figshare.5722711.v6. Licence:
 * CC BY 4.0, in figshare's registration of the data set's DOI (DataCite) and in PeerJ's of the article (Crossref), read on 2026-12-23; the licence
 * field of figshare's own record is empty. No recording is in this repository.
 *
 * Method: 42 people, 24 young and 18 older, walked barefoot over the ground at a slow, their own and a fast pace, and on a treadmill at eight
 * speeds: 903 mean cycles of one leg, 0.36 to 2.23 m/s. The legs within 0.12 m/s of a speed count (for the slowest walk all those up to
 * 0.5 m/s, because nobody was recorded at 0.3). Each number is taken from the mean cycle of a leg, 101 points from one landing of the foot to
 * the next: the other foot lands at 50 % of it, and this foot lifts at 50 % times (1 + double support). Double support comes from the force plates of
 * the same person at the same pace; where there are none, from a power of the speed fitted to those there are. The speed of a knee is a central
 * difference over 1 % of the cycle; the cycle lasts as long as in the same person's trials, or, where no event was measured (treadmill, third to
 * eighth speed), as long as the power law of the plan's step length gives, without its longer steps at a slow walk (params.ts, slowWalk). Step
 * length and cadence come from the heel markers of the trials over the ground, the height of the pelvis from the mean of its four markers.
 * Standing: both legs of the 42 static trials. One leg length, 1.91 m in the file, was read as 0.91. How suddenly a knee turns: hip, knee and
 * ankle markers of the trials over the ground, 150 times a second (at 0.63, 0.75, 1, 1.4 and 1.75 m/s 26, 70, 132, 114 and 62 legs), each
 * trial for itself; its largest value anywhere in the trial.
 */
import type { FootContactSample } from '../../src/engines/character/contact-metrics.js';
import { DEG } from '../../src/engines/character/gait/frame.js';
import { hipJoints, sampleAt, type CharacterPlan, type Drawer, type Side, type V3 } from '../../src/engines/character/gait/index.js';

/** Smallest value, 5 %, median, 95 % and largest value of the recorded legs. */
export type Recorded = readonly [number, number, number, number, number];

/**
 * Of one step. Knee bend, degrees (0 is straight): as the foot lands, largest in the first 30 % of the cycle, in the middle of single support,
 * straightest in single support, as the other foot lands, as the foot lifts, largest in the swing. Foot, degrees: toes up at the landing, heel up as
 * the other foot lands and as the foot lifts. Share of the cycle, %: when the swinging knee is bent most, when the pelvis is highest. Speed of
 * the knee, degrees/s: anywhere, and in the first 60 % of the cycle. How suddenly the knee turns: the largest change of its bend from one
 * frame to the next against the change before, degrees, at 60 and at 30 frames per second. Rise of the pelvis over a step, mm; step length, m;
 * steps per minute; double support, share of a step.
 */
export type WalkMeasure =
  | 'land'
  | 'load'
  | 'middle'
  | 'least'
  | 'other'
  | 'lift'
  | 'swing'
  | 'strike'
  | 'heel'
  | 'off'
  | 'swingAt'
  | 'top'
  | 'rate'
  | 'floorRate'
  | 'turn60'
  | 'turn30'
  | 'rise'
  | 'step'
  | 'cadence'
  | 'double';

// prettier-ignore
export const RECORDED_WALKS: ReadonlyArray<{ speed: number; recorded: string; values: Partial<Record<WalkMeasure, Recorded>> }> = [
  {
    speed: 0.3,
    recorded: '44 legs of 20 people at 0.36 to 0.50 m/s',
    values: {
      land: [-3.9, -2.9, 4.3, 17.7, 25.4],
      load: [-3.1, -2.7, 7.8, 25.3, 30],
      middle: [-7.7, -6.5, 2.4, 15.9, 17.2],
      least: [-10.7, -8.2, 1.1, 10.3, 14.4],
      other: [-9.3, -6.8, 3.3, 10.5, 14.6],
      lift: [1.6, 6.4, 17, 32.9, 44.3],
      swing: [41.1, 43.1, 51.8, 61, 62.4],
      strike: [5.2, 6.7, 11.2, 17.4, 18.9],
      heel: [-0.7, 0.6, 2.4, 8, 10.5],
      off: [8.3, 12.2, 21, 38.2, 47],
      swingAt: [72, 73, 76, 80.8, 82],
      rate: [175, 180, 224, 294, 299],
      floorRate: [45, 54, 100, 152, 174],
      double: [0.164, 0.173, 0.261, 0.319, 0.358],
    },
  },
  {
    speed: 0.63,
    recorded: '133 legs of 42 people at 0.51 to 0.75 m/s',
    values: {
      land: [-6.9, -3.7, 3.5, 13.3, 26.5],
      load: [-3.8, -2.3, 9.3, 21.3, 31.8],
      middle: [-7.6, -4.3, 3.7, 16.6, 22.3],
      least: [-9.1, -5.9, 1.7, 12.1, 20.2],
      other: [-6, -1.6, 4.4, 13.1, 20.2],
      lift: [2.3, 8.9, 20.6, 34.6, 37.4],
      swing: [43.6, 48, 55, 61.8, 71.3],
      strike: [5.6, 8.8, 14.8, 20.4, 23.7],
      heel: [0.3, 1, 4.5, 9.6, 11.3],
      off: [7.6, 13, 25.2, 44.1, 50.1],
      swingAt: [69, 71, 75, 78, 79],
      rate: [172, 215, 281, 356, 392],
      floorRate: [67, 99, 166, 250, 331],
      turn60: [1.3, 1.5, 2.3, 5, 5.6],
      turn30: [4.1, 4.1, 5.7, 10.5, 12.1],
      top: [28.1, 28.4, 32.4, 34.4, 34.8],
      rise: [14.8, 16.9, 22.3, 26.3, 28.3],
      step: [0.459, 0.467, 0.49, 0.528, 0.535],
      cadence: [75, 75, 82, 92, 94],
      double: [0.131, 0.138, 0.222, 0.304, 0.348],
    },
  },
  {
    speed: 0.75,
    recorded: '134 legs of 42 people at 0.63 to 0.87 m/s',
    values: {
      land: [-8, -4.9, 1.9, 12.5, 25.7],
      load: [-6.8, -3.2, 10.1, 21.6, 31.7],
      middle: [-7.8, -4.7, 4.1, 16.1, 21.2],
      least: [-10.6, -6.7, 1.8, 11, 14.8],
      other: [-6, -2, 5.3, 12.4, 15.3],
      lift: [5.5, 10.6, 24.2, 35.9, 40.8],
      swing: [46.5, 49.9, 57.3, 63.4, 71.3],
      strike: [10.4, 12.4, 17.5, 22.5, 25.8],
      heel: [1.5, 2.2, 5.8, 10.9, 13.7],
      off: [10.7, 14.8, 33.6, 46.8, 55.2],
      swingAt: [69, 71, 74, 77, 79],
      rate: [207, 246, 317, 398, 461],
      floorRate: [123, 141, 210, 306, 356],
      turn60: [1.3, 1.4, 2.2, 4.4, 5.6],
      turn30: [3.5, 4.2, 6.6, 9.6, 12.1],
      top: [28.1, 30, 31.9, 34.8, 37.3],
      rise: [14.8, 18.4, 24.8, 30.2, 31.6],
      step: [0.461, 0.474, 0.522, 0.557, 0.572],
      cadence: [75, 78, 90, 97, 103],
      double: [0.132, 0.149, 0.229, 0.31, 0.387],
    },
  },
  {
    speed: 1,
    recorded: '184 legs of 42 people at 0.88 to 1.11 m/s',
    values: {
      land: [-8.3, -5.8, 0.9, 10, 20.8],
      load: [-5.9, 0.5, 13, 24.6, 31.7],
      middle: [-8.6, -2.3, 5.8, 17.5, 22.2],
      least: [-9.4, -4.8, 2.2, 10.6, 19.5],
      other: [-5.1, -0.7, 6.2, 14.3, 19.6],
      lift: [14.5, 18.9, 28.2, 37.7, 54.9],
      swing: [48.6, 54.4, 60.2, 66.4, 76.9],
      strike: [12.5, 15.1, 20.1, 24.7, 27.2],
      heel: [2.1, 4, 8.4, 15.6, 17.6],
      off: [21.3, 28.7, 41.7, 55.2, 62.6],
      swingAt: [71, 72, 74, 77, 78],
      rate: [267, 297, 378, 471, 585],
      floorRate: [135, 190, 272, 349, 391],
      turn60: [1.1, 1.6, 2.6, 6.4, 11],
      turn30: [3.5, 4.8, 7.7, 13.7, 20.4],
      top: [29.4, 29.6, 31.7, 34.3, 36.5],
      rise: [15.6, 21.5, 28, 36.1, 40.2],
      step: [0.491, 0.518, 0.567, 0.63, 0.705],
      cadence: [85, 90, 103, 114, 126],
      double: [0.107, 0.187, 0.241, 0.288, 0.318],
    },
  },
  {
    speed: 1.4,
    recorded: '162 legs of 41 people at 1.28 to 1.52 m/s',
    values: {
      land: [-9.1, -4.5, 0.7, 9.5, 18.1],
      load: [2, 9.9, 17.9, 26.5, 32.6],
      middle: [-7, 0.2, 7.6, 17.5, 21.5],
      least: [-10.3, -5.8, 2.5, 10.1, 18],
      other: [-7.9, -0.4, 7.7, 16.1, 19.6],
      lift: [14.8, 19.8, 30.1, 39.5, 47.9],
      swing: [52.3, 56.8, 63.6, 69.7, 75.8],
      strike: [14.3, 18.1, 23.3, 27.8, 30],
      heel: [6.8, 7.7, 12.9, 21.5, 26.5],
      off: [30.6, 38.3, 49.5, 61.2, 64.9],
      swingAt: [70, 72, 74, 75, 77],
      rate: [291, 376, 450, 525, 623],
      floorRate: [210, 275, 357, 436, 455],
      turn60: [1.5, 2.5, 3.8, 8.5, 12.9],
      turn30: [4.7, 7, 10.4, 16.8, 24.4],
      top: [29.7, 30, 31.6, 33.5, 34.5],
      rise: [27.7, 29.2, 40.2, 51.8, 56.6],
      step: [0.57, 0.576, 0.667, 0.756, 0.791],
      cadence: [103, 109, 122, 137, 143],
      double: [0.129, 0.161, 0.205, 0.239, 0.309],
    },
  },
  {
    speed: 1.75,
    recorded: '98 legs of 29 people at 1.64 to 1.86 m/s',
    values: {
      land: [-4.9, -2.4, 2.9, 10.4, 17.4],
      load: [8.6, 14, 22.8, 30, 35.7],
      middle: [-2.2, 0, 8.2, 21.9, 25.1],
      least: [-10.9, -6.6, 1.5, 10.1, 20.4],
      other: [-8.5, 1.4, 8.9, 17.3, 21.6],
      lift: [11.8, 19.6, 30.9, 40.8, 46.5],
      swing: [53.3, 57.9, 64.9, 70.8, 77.3],
      strike: [19.5, 21.4, 25.9, 30.8, 34.1],
      heel: [10.9, 11.6, 17.6, 28.9, 32.1],
      off: [43.6, 46.5, 55.8, 65.6, 70],
      swingAt: [69, 71.8, 73, 75, 75],
      rate: [390, 408, 473, 578, 704],
      floorRate: [288, 336, 412, 518, 609],
      turn60: [2.2, 2.7, 4.1, 7.1, 9.6],
      turn30: [6, 7.1, 10.2, 17.4, 19.3],
      top: [29.8, 30.5, 32, 34.5, 34.9],
      rise: [32.7, 35.4, 50.7, 69.5, 76.6],
      step: [0.666, 0.684, 0.776, 0.845, 0.935],
      cadence: [108, 121, 131, 152, 157],
      double: [0.069, 0.118, 0.174, 0.224, 0.235],
    },
  },
];

/** Knee bend of people who stand still, degrees. */
export const RECORDED_STANDING: Recorded = [-11.7, -9.8, 0.2, 12.8, 19.7];

/** Bend of a knee (degrees, 0 is straight) from the distance of hip and ankle. */
export function kneeBend(distance: number, thigh: number, shin: number): number {
  const d = Math.min(thigh + shin, distance);
  return 180 - Math.acos((thigh ** 2 + shin ** 2 - d ** 2) / (2 * thigh * shin)) / DEG;
}

/** Knee bend and foot pitch (degrees, toes up positive) of a leg of the plan. */
export function plannedLeg(plan: CharacterPlan, t: number, side: Side, drawer: Drawer): { knee: number; pitch: number } {
  const s = sampleAt(plan, t, drawer);
  const { thigh, shin, hipHalfWidth } = plan.drawers[drawer].leg;
  const centre = s.root.map((x, i) => x + s.pelvis.offset[i]) as V3;
  const hip = hipJoints(centre, s.heading, s.pelvis.yaw, s.pelvis.list, hipHalfWidth)[side];
  const [x, y, z, w] = s.feet[side].sole.quat;
  return { knee: kneeBend(Math.hypot(...hip.map((v, i) => v - s.feet[side].ankleTarget[i])), thigh, shin), pitch: Math.asin(2 * (y * z - w * x)) / DEG };
}

export interface WalkStep {
  side: Side;
  /** the foot lands, the other foot has left the floor, the other foot lands, this foot lifts, it lands again */
  at: { land: number; alone: number; other: number; lift: number; next: number };
  /** step length to the next footprint, m */
  length: number;
}

/** The steps of a walk between its start and its stop. */
export function steadySteps(plan: CharacterPlan): WalkStep[] {
  const w = plan.walks[0];
  const walk = plan.stances.filter((s) => s.kind === 'walk').sort((a, b) => a.hs - b.hs);
  return walk.flatMap((s, i) => {
    const [before, other, next] = [walk[i - 1], walk[i + 1], walk[i + 2]];
    if (!before || !next || s.hs < w.tGo + w.accel || next.hs > w.tArrive - w.decel) return [];
    const [ahead, across] = [other.footprint.origin[2] - s.footprint.origin[2], other.footprint.origin[0] - s.footprint.origin[0]];
    // (a straight walk: its steps are measured along the way)
    const length = Math.abs(ahead * Math.cos(s.footprint.yaw) + across * Math.sin(s.footprint.yaw));
    return [{ side: s.side, at: { land: s.hs, alone: before.to, other: other.hs, lift: s.to, next: next.hs }, length }];
  });
}

/** The bend of a knee that a renderer drew, degrees, from the three joints of the drawn leg. */
function drawnKnee(s: FootContactSample, side: Side): number {
  const { hip, knee, ankle } = s.feet[side].joints;
  const apart = (a: V3, b: V3) => Math.hypot(...a.map((v, i) => v - b[i]));
  return kneeBend(apart(hip, ankle), apart(hip, knee), apart(knee, ankle));
}

/** The drawn knees (a renderer's foot-contact samples) that are bent by more than 0.5 degrees otherwise than in the plan. */
export function kneesOffPlan(samples: FootContactSample[], plan: CharacterPlan): string[] {
  return samples.flatMap((s) =>
    (['L', 'R'] as const).flatMap((side) => {
      const [drawn, planned] = [drawnKnee(s, side), plannedLeg(plan, s.t, side, s.drawer).knee];
      return Math.abs(drawn - planned) <= 0.5 ? [] : [`${side}, frame ${s.frame}: ${drawn.toFixed(2)} degrees, planned ${planned.toFixed(2)}`];
    }),
  );
}

/**
 * The drawn knees of a walk at a recorded speed, as each foot lands and in the middle of its single support (the nearest frame): how many were
 * compared, and which are bent by an angle that no recorded walker had.
 */
export function drawnKnees(samples: FootContactSample[], plan: CharacterPlan, speed: number): { compared: number; outside: string[] } {
  const { land, middle } = RECORDED_WALKS.find((w) => w.speed === speed)!.values as Record<WalkMeasure, Recorded>;
  const seen = steadySteps(plan).flatMap(({ side, at }) =>
    (
      [
        ['at the landing', at.land, land],
        ['in the middle of single support', (at.alone + at.other) / 2, middle],
      ] as const
    ).map(([what, when, range]) => {
      const s = samples.reduce((a, b) => (Math.abs(b.t - when) < Math.abs(a.t - when) ? b : a));
      const drawn = drawnKnee(s, side);
      return drawn >= range[0] && drawn <= range[4] ? '' : `${side} ${what}, frame ${s.frame}: ${drawn.toFixed(2)} degrees, recorded ${range[0]} to ${range[4]}`;
    }),
  );
  return { compared: seen.length, outside: seen.filter(Boolean) };
}
