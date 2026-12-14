/**
 * Camera profiles and composition presets.
 *
 * A camera profile is the "body and lens" of a production: sensor, default aperture, lens character (vignetting,
 * barrel distortion, lateral chromatic aberration — applied by the shared post stage, so both renderers get the same
 * pixels) and shutter (motion blur, Cycles only: Three.js has no motion blur, docs/CAMERA_SYSTEM.md). The shot keeps
 * its own lens, rig, focus and handheld amount in the spec; a profile only fills what the shot does not say.
 *
 * Composition presets turn a subject into a camera placement for the vertical 9:16 frame (composeCamera), so a
 * new production can block standard sizes consistently: wide, medium, close-up, extreme close-up, over-the-shoulder,
 * detail and moving (tracking offset).
 */
import type { ComponentMeta } from './manifest.js';
import type { Rgb } from './color.js';

export interface CameraProfile extends ComponentMeta {
  kind: 'camera';
  /** Sensor size in mm (the spec's lens is a vertical full-frame equivalent; the sensor scales depth of field). */
  sensor: [number, number];
  /** Aperture used when a shot sets none (else the size-based default of runtime/optics.ts). */
  fStop?: number;
  /** Lens vignetting 0..1, barrel distortion k1 (-0.1..0.1), lateral chromatic aberration (uv shift at the corner). */
  vignette: number;
  distortion: number;
  chromaticAberration: number;
  /** Shutter as a fraction of the frame interval (0.5 = 180°); 0 = no motion blur. */
  shutter: number;
}

const meta = (id: string, description: string) =>
  ({
    id,
    version: '1.0.0',
    kind: 'camera',
    description,
    dependencies: [] as string[],
    renderers: { threejs: 'approximate', cycles: 'approximate' },
    notes: 'Lens character is applied identically by the shared post stage; motion blur only in Cycles; depth of field is a Bokeh pass in Three.js and a thin lens in Cycles.',
    status: 'experimental',
  }) as const;

export const CAMERA_PROFILES: CameraProfile[] = [
  {
    ...meta('documentary-s35', 'Super 35 documentary camera, clean modern zoom: light vignette, 180° shutter.'),
    sensor: [24.9, 18.7],
    vignette: 0.18,
    distortion: 0,
    chromaticAberration: 0.0006,
    shutter: 0.5,
  },
  {
    ...meta('cinema-ff-prime', 'Full-frame cinema prime wide open: shallow focus, visible vignette, slight barrel.'),
    sensor: [36, 24],
    fStop: 2,
    vignette: 0.32,
    distortion: 0.02,
    chromaticAberration: 0.001,
    shutter: 0.5,
  },
  {
    ...meta('vintage-anamorphic-look', 'Older glass: strong vignette, more lateral CA and barrel (spherical; no anamorphic squeeze).'),
    sensor: [24.9, 18.7],
    fStop: 2.8,
    vignette: 0.45,
    distortion: 0.045,
    chromaticAberration: 0.002,
    shutter: 0.5,
  },
  {
    ...meta('clean-reference', 'Neutral reference camera: no lens character, no motion blur (comparisons, material checks).'),
    sensor: [36, 24],
    vignette: 0,
    distortion: 0,
    chromaticAberration: 0,
    shutter: 0,
  },
];

export type Composition = 'wide' | 'medium' | 'close-up' | 'extreme-close-up' | 'over-the-shoulder' | 'detail' | 'moving';

/** Per preset: shot size, lens (mm, inside style.ts lensGrammar for the size), metres of subject visible vertically,
 *  frame centre and camera height as fractions of the subject's height. */
export const COMPOSITIONS: Record<Composition, { size: string; lens: number; frame: number; centre: number; eye: number }> = {
  wide: { size: 'wide', lens: 24, frame: 2.4, centre: 0.75, eye: 0.86 },
  medium: { size: 'medium', lens: 40, frame: 0.62, centre: 0.8, eye: 0.86 },
  'close-up': { size: 'close', lens: 65, frame: 0.3, centre: 0.91, eye: 0.93 },
  'extreme-close-up': { size: 'extreme-close', lens: 100, frame: 0.13, centre: 0.94, eye: 0.94 },
  'over-the-shoulder': { size: 'medium-close', lens: 50, frame: 0.5, centre: 0.86, eye: 0.9 },
  detail: { size: 'insert', lens: 60, frame: 0.3, centre: 0, eye: 0 },
  moving: { size: 'medium-wide', lens: 32, frame: 1.3, centre: 0.62, eye: 0.82 },
};

export interface Composed {
  size: string;
  lens: number;
  position: Rgb;
  target: Rgb;
  /** For "moving": the offset of a track rig (camera minus subject ground point) and its target offset. */
  offset: Rgb;
  targetOffset: Rgb;
}

/**
 * Place a camera for a composition preset. `subject` is the ground point of a standing figure of `height` metres
 * facing `heading` (radians, facing (sin h, 0, cos h)); the camera sits at `azimuth` degrees from the subject's
 * facing direction (0 = straight on). "detail" frames the point `subject` itself (height ignored) from above-front;
 * "over-the-shoulder" frames `towards` past the subject's shoulder (subject = the foreground figure).
 */
export function composeCamera(preset: Composition, opts: { subject: Rgb; height?: number; heading?: number; azimuth?: number; towards?: Rgb }): Composed {
  const c = COMPOSITIONS[preset];
  const H = opts.height ?? 1.75;
  const fov = 2 * Math.atan(18 / c.lens); // vertical, full-frame 36 mm gate (core/framing.ts lensToFov)
  const visible = preset === 'detail' ? c.frame : c.frame * H;
  const dist = visible / 2 / Math.tan(fov / 2);
  const s = opts.subject;
  if (preset === 'over-the-shoulder') {
    const t = opts.towards ?? [s[0] + Math.sin(opts.heading ?? 0) * 2, s[1], s[2] + Math.cos(opts.heading ?? 0) * 2];
    const dx = t[0] - s[0];
    const dz = t[2] - s[2];
    const l = Math.hypot(dx, dz) || 1;
    const [ux, uz] = [dx / l, dz / l];
    // behind and beside the foreground shoulder (0.35 m to its right), at eye height, looking at the other face
    const position: Rgb = [s[0] - ux * 0.75 + uz * 0.35, s[1] + H * c.eye, s[2] - uz * 0.75 - ux * 0.35];
    const target: Rgb = [t[0], t[1] + H * c.centre, t[2]];
    return { size: c.size, lens: c.lens, position, target, offset: sub(position, s), targetOffset: sub(target, s) };
  }
  const a = (opts.heading ?? 0) + ((opts.azimuth ?? 0) * Math.PI) / 180;
  const [fx, fz] = [Math.sin(a), Math.cos(a)];
  if (preset === 'detail') {
    const position: Rgb = [s[0] + fx * dist * 0.8, s[1] + dist * 0.6, s[2] + fz * dist * 0.8];
    return { size: c.size, lens: c.lens, position, target: [...s] as Rgb, offset: sub(position, s), targetOffset: [0, 0, 0] };
  }
  const target: Rgb = [s[0], s[1] + H * c.centre, s[2]];
  const camY = s[1] + H * c.eye;
  const horiz = Math.sqrt(Math.max(0.01, dist * dist - (camY - target[1]) ** 2));
  const position: Rgb = [s[0] + fx * horiz, camY, s[2] + fz * horiz];
  return { size: c.size, lens: c.lens, position, target, offset: sub(position, s), targetOffset: sub(target, s) };
}

const sub = (a: Rgb, b: Rgb): Rgb => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
