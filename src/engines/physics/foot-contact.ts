/**
 * Foot contact and ground anchoring (Stage III Part II, global stage 4).
 *
 * Why it exists (measured, docs/physics/FOOT_ANCHORING.md): the solver's contact is a damped spring whose stiffness
 * scales with the mass of the two bodies that touch. A 0.9 kg foot proxy that carries half the body through the ankle
 * therefore sinks by the ratio of the load to its own mass (0.096 mm for a box that carries only itself, 3.6 mm for the
 * same box with 32 kg on a joint above it), and the friction that should hold it is applied to a contact that is never
 * at rest, so it creeps. Neither is a property of feet; both are a property of carrying a load through a light body.
 *
 * What it does: it says, from the motion the animation asks for, what each foot is doing at each moment (planted,
 * walking, running, lifting, sliding, passive contact), and gives every planted interval a ground anchor: joints
 * between the ground and the sole that exist for that interval only (`fae.physics.world/1` joint `window`). The load
 * then goes into the ground through the anchor, as it does through a real foot, and the anchor is let go when the foot
 * is lifted. A foot that is not planted is never held. Contact between the foot and the ground stays on while the foot
 * is anchored, so the penetration check keeps measuring the real overlap.
 */
import { FootContactSchema, type FootContactInput, type FootContactSample, type FootContactSpec, type FootState } from './garment/contracts.js';
import type { PhysicsWorldInput, SimulationResult } from './contracts.js';
import { rotate, type Quat, type Vec3 } from './units.js';

export const FOOT_CONTACT_VERSION = '1.0.0';

export type Foot = 'L' | 'R';

/** What the animation asks of one foot at one moment. */
export interface FootTrackSample {
  /** time, s */
  t: number;
  /** lowest point of the sole above the ground, m */
  heightM: number;
  /** horizontal position of the sole (any fixed point of it), m */
  position: [number, number];
  /** part of the body's weight the foot carries (0–1), when known */
  loadFraction?: number;
  /** tangential force over normal force at the sole, when known */
  tangentialRatio?: number;
}

export type FootTracks = Record<Foot, FootTrackSample[]>;

/** how long after leaving the ground a rising foot still counts as lifting, s */
const LIFT_WINDOW_S = 0.15;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * The state of each foot at each sample of its track. Detection uses height, speed, time and, when the track has
 * them, load and tangential force; `confidence` says how far inside its conditions a state is (and is lower when load
 * is unknown and had to be assumed).
 */
export function classifyFeet(tracks: FootTracks, input: FootContactInput = {}): Record<Foot, FootContactSample[]> {
  const spec = FootContactSchema.parse(input);
  const D = spec.detection;
  const ground = { heightM: spec.ground.heightM, normal: [0, 1, 0] as [number, number, number] };
  const touching = (s: FootTrackSample) => s.heightM <= D.contactHeightM;
  const out = { L: [] as FootContactSample[], R: [] as FootContactSample[] };
  for (const foot of ['L', 'R'] as const) {
    const T = tracks[foot];
    const other = tracks[foot === 'L' ? 'R' : 'L'];
    // airborne intervals of this foot that contain a moment with the other foot off the ground too: flight
    const flight = new Uint8Array(T.length);
    for (let i = 0; i < T.length;) {
      if (touching(T[i])) {
        i++;
        continue;
      }
      let j = i;
      let both = false;
      while (j < T.length && !touching(T[j])) {
        const o = other[Math.min(j, other.length - 1)];
        if (o && !touching(o)) both = true;
        j++;
      }
      if (both) for (let k = i; k < j; k++) flight[k] = 1;
      i = j;
    }
    let stillFor = 0;
    let lastTouch = -Infinity;
    let plantedAt: [number, number] | null = null;
    for (let i = 0; i < T.length; i++) {
      const s = T[i];
      const p = T[Math.max(i - 1, 0)];
      const dt = i ? s.t - p.t : 0;
      const speed = dt > 0 ? Math.hypot(s.position[0] - p.position[0], s.position[1] - p.position[1]) / dt : 0;
      const rise = dt > 0 ? (s.heightM - p.heightM) / dt : 0;
      const known = s.loadFraction !== undefined;
      const loaded = known ? s.loadFraction! >= D.minLoadFraction : true;
      const slipping = s.tangentialRatio !== undefined && s.tangentialRatio > spec.release.slideFriction;
      const gait: FootState = flight[i] ? 'running' : 'walking';
      let state: FootState;
      let confidence: number;
      if (touching(s)) {
        lastTouch = s.t;
        const still = speed < D.plantSpeedMS && !slipping;
        stillFor = still ? stillFor + dt : 0;
        const depth = clamp01((D.contactHeightM - s.heightM) / D.contactHeightM);
        if (rise > spec.release.liftSpeedMS) {
          state = 'lifting';
          confidence = clamp01(0.5 + (0.5 * (rise - spec.release.liftSpeedMS)) / spec.release.liftSpeedMS);
        } else if (!loaded) {
          state = 'passive';
          confidence = clamp01(0.5 + 0.5 * (1 - s.loadFraction! / Math.max(D.minLoadFraction, 1e-9)));
        } else if (!still) {
          state = 'sliding';
          confidence = slipping ? 1 : clamp01(0.5 + (0.5 * (speed - D.plantSpeedMS)) / D.plantSpeedMS);
        } else if (stillFor >= D.plantTimeS - 1e-12) {
          state = 'planted';
          confidence = (0.5 + 0.5 * Math.min(depth, clamp01((D.plantSpeedMS - speed) / D.plantSpeedMS))) * (known ? 1 : 0.8);
        } else {
          // touching and still, but not for long enough yet: the touch-down of a step
          state = gait;
          confidence = 0.5;
        }
      } else {
        stillFor = 0;
        if (rise > spec.release.liftSpeedMS && s.t - lastTouch <= LIFT_WINDOW_S) {
          state = 'lifting';
          confidence = clamp01(0.5 + 0.5 * (1 - (s.t - lastTouch) / LIFT_WINDOW_S));
        } else {
          state = gait;
          confidence = clamp01(0.5 + (0.5 * (s.heightM - D.contactHeightM)) / D.contactHeightM);
        }
      }
      if (state === 'planted') plantedAt ??= [s.position[0], s.position[1]];
      else plantedAt = null;
      out[foot].push({
        t: s.t,
        foot,
        state,
        confidence: Math.round(confidence * 1000) / 1000,
        heightM: s.heightM,
        speedMS: speed,
        driftM: plantedAt ? Math.hypot(s.position[0] - plantedAt[0], s.position[1] - plantedAt[1]) : 0,
        ground,
      });
    }
  }
  return out;
}

export interface PlantInterval {
  foot: Foot;
  fromS: number;
  /** undefined: planted to the end of the track */
  untilS?: number;
}

/** The planted intervals of classified feet: from the first planted sample to the first that is not. */
export function plantedIntervals(samples: Record<Foot, FootContactSample[]>): PlantInterval[] {
  const out: PlantInterval[] = [];
  for (const foot of ['L', 'R'] as const) {
    let from: number | null = null;
    for (const s of samples[foot]) {
      if (s.state === 'planted' && from === null) from = s.t;
      else if (s.state !== 'planted' && from !== null) {
        out.push({ foot, fromS: from, untilS: s.t });
        from = null;
      }
    }
    if (from !== null) out.push({ foot, fromS: from });
  }
  return out.sort((a, b) => a.fromS - b.fromS || (a.foot < b.foot ? -1 : 1));
}

/* ---------------------------------------------------------------- anchors in a physics world */

export interface FootBodies {
  /** body ids of the two feet and of the ground in the world */
  L: string;
  R: string;
  ground: string;
}

interface Sole {
  heel: Vec3;
  ball: Vec3;
  centre: Vec3;
  corners: Vec3[];
}

/** Points of a foot body's sole in its own frame, from its box collider (local +Z is the toe, −Y the sole). */
function soleOf(world: PhysicsWorldInput, id: string, spec: FootContactSpec): { sole: Sole; position: Vec3; rotation: Quat } {
  const b = world.bodies?.find((x) => x.id === id);
  if (!b) throw new Error(`foot contact: no body ${id}`);
  const c = b.colliders[0];
  if (c.shape.type !== 'box') throw new Error(`foot contact: ${id} needs a box collider (the foot proxy), not ${c.shape.type}`);
  const [hx, hy, hz] = c.shape.halfExtents;
  const q = (c.offset?.rotation ?? [0, 0, 0, 1]) as Quat;
  const o = (c.offset?.position ?? [0, 0, 0]) as Vec3;
  const at = (x: number, z: number): Vec3 => {
    const v = rotate(q, [x, -hy, z]);
    return [v[0] + o[0], v[1] + o[1], v[2] + o[2]];
  };
  const along = (f: number) => -hz + 2 * hz * f;
  return {
    sole: { heel: at(0, along(spec.anchor.heelAt)), ball: at(0, along(spec.anchor.ballAt)), centre: at(0, 0), corners: [at(-hx, -hz), at(hx, -hz), at(-hx, hz), at(hx, hz)] },
    position: b.position as Vec3,
    rotation: (b.rotation ?? [0, 0, 0, 1]) as Quat,
  };
}

const toWorld = (p: Vec3, q: Quat, l: Vec3): Vec3 => {
  const v = rotate(q, l);
  return [p[0] + v[0], p[1] + v[1], p[2] + v[2]];
};

/**
 * The world with a ground anchor for every planted interval: spherical joints between the ground and the sole that
 * exist for that interval only and are made where the foot is when the interval begins, at the ground's height.
 * Contact between the foot and the ground stays enabled.
 */
export function withFootAnchors(world: PhysicsWorldInput, feet: FootBodies, intervals: PlantInterval[], input: FootContactInput = {}): PhysicsWorldInput {
  const spec = FootContactSchema.parse(input);
  if (!spec.anchor.enabled || !intervals.length) return world;
  const joints = [...(world.joints ?? [])];
  intervals.forEach((iv, k) => {
    const id = feet[iv.foot];
    const { sole, position, rotation } = soleOf(world, id, spec);
    const points: Array<[string, Vec3]> =
      spec.anchor.points === 'centre'
        ? [['centre', sole.centre]]
        : [
            ['heel', sole.heel],
            ['ball', sole.ball],
          ];
    for (const [name, local] of points) {
      joints.push({
        id: `anchor-${id}-${name}-${k}`,
        type: 'spherical',
        bodyA: feet.ground,
        bodyB: id,
        anchor: toWorld(position, rotation, local),
        collideConnected: true,
        window: { fromS: iv.fromS, ...(iv.untilS !== undefined ? { untilS: iv.untilS } : {}), attach: 'at-activation', snapY: spec.ground.heightM },
      });
    }
  });
  return { ...world, joints };
}

/** The track a foot body followed in a simulation result (lowest sole corner, sole centre), to classify or compare. */
export function footTracksFromResult(world: PhysicsWorldInput, result: SimulationResult, feet: FootBodies, input: FootContactInput = {}): FootTracks {
  const spec = FootContactSchema.parse(input);
  const out: FootTracks = { L: [], R: [] };
  for (const foot of ['L', 'R'] as const) {
    const { sole } = soleOf(world, feet[foot], spec);
    for (const s of result.samples) {
      const b = s.bodies[feet[foot]];
      if (!b) continue;
      let low = Infinity;
      for (const c of sole.corners) low = Math.min(low, toWorld(b.p, b.q, c)[1]);
      const c = toWorld(b.p, b.q, sole.centre);
      out[foot].push({ t: s.t, heightM: low - spec.ground.heightM, position: [c[0], c[2]] });
    }
  }
  return out;
}

export interface FootReport {
  foot: Foot;
  /** deepest the sole went under the ground while planted, and at the end, m (positive: penetration) */
  maxPenetrationM: number;
  finalPenetrationM: number;
  /** largest horizontal distance from where the foot was planted, m, and its mean rate over the planted time, m/s */
  maxDriftM: number;
  driftRateMS: number;
  /** time in each state, s */
  timeInState: Record<FootState, number>;
  meanConfidence: number;
}

/** Penetration and drift of the feet in a simulation result, from the track they actually followed. */
export function footReport(world: PhysicsWorldInput, result: SimulationResult, feet: FootBodies, input: FootContactInput = {}): { samples: Record<Foot, FootContactSample[]>; feet: FootReport[] } {
  const tracks = footTracksFromResult(world, result, feet, input);
  const samples = classifyFeet(tracks, input);
  const reports: FootReport[] = [];
  for (const foot of ['L', 'R'] as const) {
    const S = samples[foot];
    const time = { planted: 0, walking: 0, running: 0, lifting: 0, sliding: 0, passive: 0 } as Record<FootState, number>;
    let pen = 0,
      drift = 0,
      conf = 0,
      plantedS = 0;
    let p0: [number, number] | null = null;
    for (let i = 0; i < S.length; i++) {
      const dt = i ? S[i].t - S[i - 1].t : 0;
      time[S[i].state] += dt;
      conf += S[i].confidence;
      const touching = S[i].state === 'planted' || S[i].state === 'sliding' || S[i].state === 'passive';
      if (touching) {
        pen = Math.max(pen, -S[i].heightM);
        // drift is measured from the first moment on the ground, so that a creeping foot is not reset by the
        // classifier calling it sliding
        const at = tracks[foot][i].position;
        p0 ??= [at[0], at[1]];
        drift = Math.max(drift, Math.hypot(at[0] - p0[0], at[1] - p0[1]));
        plantedS += dt;
      } else p0 = null;
    }
    reports.push({
      foot,
      maxPenetrationM: pen,
      finalPenetrationM: S.length ? Math.max(0, -S[S.length - 1].heightM) : 0,
      maxDriftM: drift,
      driftRateMS: plantedS > 0 ? drift / plantedS : 0,
      timeInState: time,
      meanConfidence: S.length ? conf / S.length : 0,
    });
  }
  return { samples, feet: reports };
}

/** The track of a foot that stands still on the ground for `durationS`, carrying `loadFraction` of the body. */
export function standingTrack(durationS: number, sampleHz = 240, loadFraction = 0.5, position: [number, number] = [0, 0]): FootTrackSample[] {
  const n = Math.round(durationS * sampleHz);
  return Array.from({ length: n + 1 }, (_, i) => ({ t: i / sampleHz, heightM: 0, position, loadFraction }));
}
