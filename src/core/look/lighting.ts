/**
 * Lighting rigs — reusable, renderer-neutral light setups placed relative to the subject and the camera.
 *
 * Every component of the light on a subject is explicit and named (doc docs/LIGHTING.md):
 *   - rig lights (key, fill, rim, kicker, practical, bounce, background, sun), each with a colour temperature, a
 *     target illuminance at the subject (so a rig looks the same at any distance), a placement relative to the
 *     camera axis, a shape and a shadow flag;
 *   - ambient: a sky/ground fill with an explicit illuminance and colour, and an explicit `threejsOcclusion`: the
 *     fraction of it that survives in the room. Cycles occludes world light with the real walls; Three.js cannot,
 *     so it applies the factor instead (Part 1 doc 09 §9.2.6 measured the unoccluded fill as 68 % of the light on a
 *     figure). The Cycles adapter divides the factor back out (contract look.ambientScale);
 *   - environment: a multiplier on the set's own lights and ambient (1 = untouched, 0 = rig only);
 *   - rect (area) lights never cast shadows: Three.js RectAreaLight has no shadow, so a soft shadowing source is a
 *     spot with a large radius (Cycles: a large soft light; Three.js: a blurred shadow map);
 *   - shadowPolicy: which lights cast shadows in BOTH renderers. "cast-shadow" = exactly the lights flagged
 *     castShadow (Three.js behaviour; the Cycles adapter follows the flag), "all" = every light in Cycles (the legacy
 *     adapter behaviour) and every rig light in Three.js.
 *   - every light stands inside the room: a wall or ceiling between a shadow-casting light and the subject blocks it in
 *     Cycles and not in Three.js, whose walls and ceilings cast no shadow. The newest version of every rig keeps
 *     them inside the lowest and narrowest room for a subject in its middle (rooms.ts, index.ts NEARER_RIGS).
 * Rigs never change a production that does not name one in its spec.
 */
import type { ComponentMeta } from './manifest.js';
import { kelvinToRgb, type Rgb } from './color.js';

export type LightRole = 'key' | 'fill' | 'rim' | 'kicker' | 'practical' | 'bounce' | 'background' | 'sun';

export interface RigLight {
  role: LightRole;
  type: 'spot' | 'point' | 'rect' | 'directional';
  /** Colour temperature in kelvin, or an explicit linear colour (gels, emergency red). */
  kelvin?: number;
  color?: Rgb;
  /** Illuminance the light delivers at the aim point (Three.js units: pixel value of a white Lambert surface × π). */
  illuminance: number;
  /** Degrees around the subject from the camera axis: 0 = from the camera, +90 = screen right, 180 = behind. */
  azimuth: number;
  /** Degrees above the aim point. */
  elevation: number;
  /** Metres from the aim point (directional lights: only the direction is used). */
  distance: number;
  /** Aim point height above the subject's ground point (default 1.35 m: chest/face of a standing figure). */
  aimHeight?: number;
  /** Spot cone half-angle in degrees and penumbra 0..1. */
  angle?: number;
  penumbra?: number;
  /** Rect light size in metres. */
  size?: [number, number];
  /** Light source radius in metres (shadow softness; Cycles shadow_soft_size, Three.js shadow blur). */
  radius?: number;
  shadow: boolean;
}

export interface LightingRig extends ComponentMeta {
  kind: 'lighting';
  lights: RigLight[];
  ambient: { illuminance: number; kelvin: number; /** ground colour = sky colour × ground */ ground: number; threejsOcclusion: number };
  /** Multiplier on the environment's own lights and hemisphere ambient. */
  environment: number;
  shadowPolicy: 'cast-shadow' | 'all';
}

export interface ResolvedLight {
  id: string;
  role: LightRole;
  type: RigLight['type'];
  color: Rgb;
  /** Three.js intensity: candela (spot/point), lux (directional), nits (rect). */
  intensity: number;
  position: [number, number, number];
  target: [number, number, number];
  angle?: number;
  penumbra?: number;
  width?: number;
  height?: number;
  radius: number;
  castShadow: boolean;
}

type V = [number, number, number];

/**
 * Place a rig's lights for a subject standing at `subject` (ground point) seen from `camera`. Pure; used by the
 * Three.js runtime (src/engines/render/runtime/look.ts), whose lights the scene contract then carries to Cycles.
 */
export function resolveRig(rig: LightingRig, subject: V, camera: V): ResolvedLight[] {
  let dx = camera[0] - subject[0];
  let dz = camera[2] - subject[2];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) [dx, dz] = [0, 1];
  else [dx, dz] = [dx / len, dz / len];
  // screen right seen from the camera: forward (-dx, -dz) × up
  const rx = dz;
  const rz = -dx;
  return rig.lights.map((l, i) => {
    const a = (l.azimuth * Math.PI) / 180;
    const e = (l.elevation * Math.PI) / 180;
    const aim: V = [subject[0], subject[1] + (l.aimHeight ?? 1.35), subject[2]];
    const hx = dx * Math.cos(a) + rx * Math.sin(a);
    const hz = dz * Math.cos(a) + rz * Math.sin(a);
    const d = l.distance;
    const position: V = [aim[0] + hx * Math.cos(e) * d, aim[1] + Math.sin(e) * d, aim[2] + hz * Math.cos(e) * d];
    const color = l.color ?? kelvinToRgb(l.kelvin ?? 5600);
    const w = l.size?.[0] ?? 1;
    const h = l.size?.[1] ?? 1;
    const intensity = l.type === 'directional' ? l.illuminance : l.type === 'rect' ? (l.illuminance * d * d) / (w * h) : l.illuminance * d * d;
    return {
      id: `look-${l.role}-${i}`,
      role: l.role,
      type: l.type,
      color,
      intensity,
      position,
      target: aim,
      ...(l.type === 'spot' ? { angle: ((l.angle ?? 30) * Math.PI) / 180, penumbra: l.penumbra ?? 0.4 } : {}),
      ...(l.type === 'rect' ? { width: w, height: h } : {}),
      radius: l.radius ?? (l.type === 'rect' ? Math.max(w, h) / 2 : 0.05),
      castShadow: l.type !== 'rect' && (l.shadow || rig.shadowPolicy === 'all'),
    };
  });
}

const meta = (id: string, description: string, notes?: string) =>
  ({
    id,
    version: '1.0.0',
    kind: 'lighting',
    description,
    dependencies: [] as string[],
    renderers: { threejs: 'native', cycles: 'native' },
    notes:
      notes ??
      'Same lights in both; Three.js shadows are shadow maps (softness approximated by blur), Cycles traces them; ambient occlusion by geometry is native in Cycles and the explicit threejsOcclusion factor in Three.js.',
    status: 'experimental',
  }) as const;

const amb = (illuminance: number, kelvin: number, threejsOcclusion = 0.35, ground = 0.35) => ({ illuminance, kelvin, ground, threejsOcclusion });

export const LIGHTING_RIGS: LightingRig[] = [
  {
    ...meta('laboratory', 'Clean laboratory: broad cool-white overhead softbox key, low warm fill, neutral rim.'),
    lights: [
      { role: 'key', type: 'spot', kelvin: 5000, illuminance: 5, azimuth: 25, elevation: 50, distance: 2.4, angle: 45, penumbra: 0.8, radius: 0.3, shadow: true },
      { role: 'fill', type: 'rect', kelvin: 4200, illuminance: 1.4, azimuth: -55, elevation: 12, distance: 3, size: [1, 1], shadow: false },
      { role: 'rim', type: 'spot', kelvin: 6500, illuminance: 3.5, azimuth: 160, elevation: 35, distance: 3, angle: 25, radius: 0.08, shadow: true },
    ],
    ambient: amb(0.35, 5500),
    environment: 0.55,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('industrial', 'Industrial bay: hard high sodium key, cool bounce fill, warm work-lamp practical.'),
    lights: [
      { role: 'key', type: 'spot', kelvin: 2400, illuminance: 7, azimuth: 60, elevation: 58, distance: 4, angle: 32, radius: 0.04, shadow: true },
      { role: 'bounce', type: 'rect', kelvin: 6000, illuminance: 1.1, azimuth: -40, elevation: -10, distance: 2.5, size: [1.5, 1], shadow: false },
      { role: 'practical', type: 'point', kelvin: 2900, illuminance: 1.6, azimuth: -100, elevation: 5, distance: 1.6, radius: 0.04, shadow: true },
    ],
    ambient: amb(0.25, 6200),
    environment: 0.7,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('emergency', 'Emergency: saturated red key from above, amber rim, almost no fill.'),
    lights: [
      { role: 'key', type: 'spot', color: [1, 0.06, 0.03], illuminance: 6, azimuth: 30, elevation: 70, distance: 3, angle: 40, radius: 0.05, shadow: true },
      { role: 'rim', type: 'spot', kelvin: 1800, illuminance: 4, azimuth: -150, elevation: 25, distance: 3, angle: 25, radius: 0.05, shadow: true },
    ],
    ambient: amb(0.06, 4000),
    environment: 0.3,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('cold-scifi', 'Cold science fiction: blue-white soft key, ice rim, cyan fill.'),
    lights: [
      { role: 'key', type: 'spot', kelvin: 9000, illuminance: 4.5, azimuth: -35, elevation: 30, distance: 2.6, angle: 40, penumbra: 0.7, radius: 0.25, shadow: true },
      { role: 'rim', type: 'spot', kelvin: 14000, illuminance: 6, azimuth: 150, elevation: 30, distance: 3, angle: 22, radius: 0.04, shadow: true },
      { role: 'fill', type: 'rect', color: [0.35, 0.9, 1], illuminance: 0.8, azimuth: 70, elevation: 0, distance: 3, size: [1, 1.5], shadow: false },
    ],
    ambient: amb(0.3, 10000),
    environment: 0.5,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('warm-interior', 'Warm interior: tungsten lamp key, soft warm fill, gentle cooler rim.'),
    lights: [
      { role: 'key', type: 'spot', kelvin: 3000, illuminance: 5, azimuth: 50, elevation: 25, distance: 2.2, angle: 40, penumbra: 0.7, radius: 0.12, shadow: true },
      { role: 'fill', type: 'rect', kelvin: 3400, illuminance: 1.5, azimuth: -45, elevation: 10, distance: 2.8, size: [1.2, 1.2], shadow: false },
      { role: 'rim', type: 'spot', kelvin: 4300, illuminance: 2, azimuth: 165, elevation: 40, distance: 3, angle: 25, radius: 0.08, shadow: true },
    ],
    ambient: amb(0.35, 3200),
    environment: 0.6,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('high-contrast', 'High contrast: one hard daylight key from the side, no fill, minimal ambient.'),
    lights: [{ role: 'key', type: 'spot', kelvin: 5600, illuminance: 10, azimuth: 75, elevation: 35, distance: 3.5, angle: 28, penumbra: 0.15, radius: 0.02, shadow: true }],
    ambient: amb(0.06, 6000),
    environment: 0.25,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('low-key', 'Low key: dim side key, thin rim, the room falls to black (lighting.intent low-key).'),
    lights: [
      { role: 'key', type: 'spot', kelvin: 4300, illuminance: 3.5, azimuth: 95, elevation: 20, distance: 2.5, angle: 30, penumbra: 0.5, radius: 0.06, shadow: true },
      { role: 'rim', type: 'spot', kelvin: 6500, illuminance: 2.5, azimuth: -155, elevation: 30, distance: 3, angle: 20, radius: 0.05, shadow: true },
    ],
    ambient: amb(0.04, 6000),
    environment: 0.15,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('exterior', 'Exterior: low sun, bright sky ambient, set lights untouched.', 'Sun and sky in both; the sky is a uniform hemisphere (no sky texture) in both.'),
    lights: [{ role: 'sun', type: 'directional', kelvin: 5200, illuminance: 4, azimuth: 120, elevation: 32, distance: 10, radius: 0.1, shadow: true }],
    ambient: amb(0.9, 9000, 0.9, 0.45),
    environment: 1,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('backlight-rim', 'Backlight: two strong rims outline the figure, faint frontal fill.'),
    lights: [
      { role: 'rim', type: 'spot', kelvin: 6500, illuminance: 8, azimuth: 150, elevation: 30, distance: 3, angle: 22, radius: 0.05, shadow: true },
      { role: 'rim', type: 'spot', kelvin: 6500, illuminance: 6, azimuth: -150, elevation: 30, distance: 3, angle: 22, radius: 0.05, shadow: true },
      { role: 'fill', type: 'rect', kelvin: 5000, illuminance: 0.6, azimuth: 0, elevation: 10, distance: 3, size: [1.5, 1.5], shadow: false },
    ],
    ambient: amb(0.1, 6000),
    environment: 0.3,
    shadowPolicy: 'cast-shadow',
  },
  {
    ...meta('practicals', 'Practicals: the light comes from motivated sources near the subject (desk lamp, screen glow).'),
    lights: [
      { role: 'practical', type: 'point', kelvin: 2700, illuminance: 3, azimuth: 60, elevation: 10, distance: 1.2, radius: 0.04, shadow: true },
      { role: 'practical', type: 'rect', kelvin: 7500, illuminance: 1.4, azimuth: -10, elevation: -5, distance: 0.9, size: [0.5, 0.3], shadow: false },
    ],
    ambient: amb(0.12, 5000),
    environment: 0.4,
    shadowPolicy: 'cast-shadow',
  },
];
