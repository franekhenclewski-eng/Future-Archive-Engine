/**
 * Camera continuity (docs/production/VISUAL_QC.md): does the camera jump inside a shot? Pure: the camera of every frame
 * in (the scene contract's CameraSample, as RuntimeSession.sample gives it, without rendering a frame), findings out.
 *
 * For each of position (metres), orientation (degrees: the angle of the rotation from one frame's orientation to the
 * next) and field of view (degrees), the step between consecutive frames is compared with
 *  - a floor: the cameraQc speed (src/core/style.ts) divided by the frame rate, plus the camera noise the shot asks for
 *    (`camera.handheld` for the whole shot, the `post.shake` control frame by frame), and
 *  - `stepRatio` times a reference: the larger of the shot's median step and the median of the `window` steps on either
 *    side of it (the step itself left out). A fast but smooth move has neighbours as fast as itself and is not a
 *    finding; an isolated jump is.
 * A step above both is a finding. Two consecutive such steps around a frame whose neighbours agree with each other (the
 * frame between them is out of place: a one-frame pop) are one finding of kind `spike` at that frame; any other is a
 * `jump` at the first frame after it. Every finding asks for a person (`humanReview`): a jump can be meant (a `step`
 * easing, a whip pan).
 *
 * Report-only: production QC does not call it (VISUAL_QC.md gives the path to activation).
 */
import { cameraQc } from '../../core/style.js';
import type { CameraSample } from '../../core/scene-contract.js';
import type { Finding } from './shot-qc.js';

/** What the check reads of a camera sample. */
export type CameraPose = Pick<CameraSample, 'position' | 'quaternion' | 'fovDeg'>;

export type CameraQuantity = 'position' | 'rotation' | 'fov';

export interface CameraContinuityOptions {
  /** frames per second of the samples (the spec's format.fps) */
  fps: number;
  /** the shot's camera.handheld, 0..1 (default 0) */
  handheld?: number;
  /** the post.shake control per frame (index = frame), or one value for the whole shot; default 0 */
  shake?: number | readonly number[];
  /** limits; default cameraQc */
  limits?: CameraQcLimits;
}

export type CameraQcLimits = { readonly [K in keyof typeof cameraQc]: number };

export interface CameraFinding extends Finding {
  check: 'camera-continuity';
  quantity: CameraQuantity;
  /** jump: the camera moves and stays; spike: one frame out of place, its neighbours agree */
  kind: 'jump' | 'spike';
}

export interface StepSummary {
  /** largest step, its frame (the first frame after it) and the shot's median step, in the quantity's unit */
  max: number;
  maxAt: number;
  median: number;
  unit: string;
}

export interface CameraContinuityResult {
  frames: number;
  findings: CameraFinding[];
  steps: Record<CameraQuantity, StepSummary>;
  /** the floor of each quantity per frame without shake (with handheld), in the quantity's unit */
  floors: Record<CameraQuantity, number>;
}

const UNIT: Record<CameraQuantity, string> = { position: 'm between frames', rotation: '° between frames', fov: '° of field of view between frames' };
const NOUN: Record<CameraQuantity, string> = { position: 'position', rotation: 'orientation', fov: 'field of view' };

const r5 = (x: number) => Math.round(x * 1e5) / 1e5;

function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Angle in degrees of the rotation from a to b (quaternions x, y, z, w; normalised here). Precise for small angles. */
export function rotationAngleDeg(a: readonly number[], b: readonly number[]): number {
  const na = Math.hypot(a[0], a[1], a[2], a[3]);
  const nb = Math.hypot(b[0], b[1], b[2], b[3]);
  const [ax, ay, az, aw] = a.map((v) => v / na);
  const [bx, by, bz, bw] = b.map((v) => v / nb);
  // conj(a) · b
  const w = aw * bw + ax * bx + ay * by + az * bz;
  const x = aw * bx - ax * bw - ay * bz + az * by;
  const y = aw * by + ax * bz - ay * bw - az * bx;
  const z = aw * bz - ax * by + ay * bx - az * bw;
  return (2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w)) * 180) / Math.PI;
}

function difference(q: CameraQuantity, a: CameraPose, b: CameraPose): number {
  if (q === 'position') return distance(a.position, b.position);
  if (q === 'rotation') return rotationAngleDeg(a.quaternion, b.quaternion);
  return Math.abs(a.fovDeg - b.fovDeg);
}

function assertPose(p: CameraPose, f: number) {
  const values = [...p.position, ...p.quaternion, p.fovDeg];
  if (p.position.length !== 3 || p.quaternion.length !== 4 || values.some((v) => !Number.isFinite(v)) || Math.hypot(...p.quaternion) === 0)
    throw new TypeError(`camera sample ${f}: position [x, y, z], quaternion [x, y, z, w] (not zero) and fovDeg must be finite numbers`);
}

/**
 * Refuse an option that would make a floor or a reference NaN or infinite: no step is ever above such a limit, so the
 * check would silently find nothing.
 */
function assertOptions(opts: CameraContinuityOptions, L: CameraQcLimits, frames: number) {
  if (!(Number.isFinite(opts.fps) && opts.fps > 0)) throw new TypeError(`fps must be a positive finite number (got ${opts.fps})`);
  if (opts.handheld !== undefined && !Number.isFinite(opts.handheld)) throw new TypeError(`handheld must be a finite number (got ${opts.handheld})`);
  if (typeof opts.shake === 'number' && !Number.isFinite(opts.shake)) throw new TypeError(`shake must be a finite number (got ${opts.shake})`);
  if (Array.isArray(opts.shake))
    for (let f = 0; f < Math.min(opts.shake.length, frames); f++) if (!Number.isFinite(opts.shake[f])) throw new TypeError(`shake at frame ${f} must be a finite number (got ${opts.shake[f]})`);
  for (const [k, v] of Object.entries(L))
    if (!Number.isFinite(v) || v < 0 || (k === 'stepRatio' && v === 0)) throw new TypeError(`limit ${k} must be a finite number ${k === 'stepRatio' ? 'above' : 'of at least'} 0 (got ${v})`);
}

/** Find the frames where the camera jumps. See the module comment. */
export function cameraContinuity(samples: readonly CameraPose[], opts: CameraContinuityOptions): CameraContinuityResult {
  const L = opts.limits ?? cameraQc;
  assertOptions(opts, L, samples.length);
  samples.forEach(assertPose);
  const handheld = Math.max(0, opts.handheld ?? 0);
  const shakeAt = (f: number) => Math.max(0, typeof opts.shake === 'number' ? opts.shake : (opts.shake?.[f] ?? 0));
  const base: Record<CameraQuantity, { floor: number; handheld: number; shake: number }> = {
    position: { floor: L.positionFloor, handheld: L.handheldPosition, shake: L.shakePosition },
    rotation: { floor: L.rotationFloor, handheld: L.handheldRotation, shake: L.shakeRotation },
    fov: { floor: L.fovFloor, handheld: 0, shake: 0 },
  };
  // the floor of the step from frame t − 1 to frame t, in the quantity's unit per frame
  const floorAt = (q: CameraQuantity, t: number) => (base[q].floor + handheld * base[q].handheld + Math.max(shakeAt(t - 1), shakeAt(t)) * base[q].shake) / opts.fps;

  const findings: CameraFinding[] = [];
  const steps = {} as Record<CameraQuantity, StepSummary>;
  const floors = {} as Record<CameraQuantity, number>;
  const W = Math.max(1, Math.round(L.window));
  for (const q of ['position', 'rotation', 'fov'] as const) {
    floors[q] = r5((base[q].floor + handheld * base[q].handheld) / opts.fps);
    // d[t]: the step from frame t − 1 to frame t (d[0] unused)
    const d = samples.map((s, t) => (t === 0 ? 0 : difference(q, samples[t - 1], s)));
    const all = d.slice(1);
    const shotMedian = median(all);
    const maxStep = all.length ? Math.max(...all) : 0;
    steps[q] = { max: r5(maxStep), maxAt: all.length ? all.indexOf(maxStep) + 1 : 0, median: r5(shotMedian), unit: UNIT[q] };
    const limitAt = (t: number) => {
      const around = [...d.slice(Math.max(1, t - W), t), ...d.slice(t + 1, Math.min(d.length, t + 1 + W))];
      return Math.max(floorAt(q, t), L.stepRatio * Math.max(shotMedian, median(around)));
    };
    const over = d.map((v, t) => t > 0 && v > limitAt(t));
    for (let t = 1; t < d.length; t++) {
      if (!over[t]) continue;
      // a frame out of place: the steps into and out of frame t are both over, and frames t − 1 and t + 1 agree (they
      // are no further apart than one step may be)
      const limit = over[t + 1] ? Math.max(limitAt(t), limitAt(t + 1)) : 0;
      if (over[t + 1] && difference(q, samples[t - 1], samples[t + 1]) <= limit) {
        // the size of the excursion: the mean of the steps out and back (a move during it adds to one, takes from the other)
        const value = (d[t] + d[t + 1]) / 2;
        findings.push({
          check: 'camera-continuity',
          class: 'anomaly',
          quantity: q,
          kind: 'spike',
          frame: t,
          value: r5(value),
          limit: r5(limit),
          unit: UNIT[q],
          explanation: `the camera's ${NOUN[q]} is out of place on this one frame: it steps away and back while the frames before and after agree`,
          humanReview: true,
        });
        t++;
        continue;
      }
      findings.push({
        check: 'camera-continuity',
        class: 'anomaly',
        quantity: q,
        kind: 'jump',
        frame: t,
        lastFrame: t,
        value: r5(d[t]),
        limit: r5(limitAt(t)),
        unit: UNIT[q],
        explanation: `the camera's ${NOUN[q]} jumps between frames ${t - 1} and ${t}: a step far beyond the move around it`,
        humanReview: true,
      });
    }
  }
  findings.sort((a, b) => a.frame - b.frame);
  return { frames: samples.length, findings, steps, floors };
}
