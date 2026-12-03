/**
 * Scene catalog — the declarative index of everything the 3D engine can build.
 *
 * Shared by:
 *  - the Story validator (Node) to reject specs that reference unknown
 *    environments, anchors, props, lighting presets or animation controls;
 *  - the browser runtime, which positions content using the same anchors.
 *
 * Coordinates: metres, Y up. Characters face +Z at rotationY = 0.
 * Rotation about Y by θ turns the facing vector (0,0,1) into (sin θ, 0, cos θ).
 */
import type { Vec3 } from '../../core/schema.js';

export interface EnvironmentEntry {
  id: string;
  /** Prefix for this environment's animation controls, e.g. "lab" → "lab.power". */
  scope: string;
  description: string;
  anchors: Record<string, Vec3>;
  controls: Record<string, string>; // control → description
  lightingPresets: Record<string, string>;
  footstepSurface: 'concrete' | 'snow';
  defaultAmbience: string[];
  /** Documented static parameters (shot.environment.params). */
  params?: Record<string, string>;
}

export interface PropEntry {
  id: string;
  description: string;
  controls: Record<string, string>; // addressed as "<placementId>.<control>"
  /** Approximate bounding size in metres, used for layout sanity checks. */
  size: Vec3;
  /** Documented static parameters (placement.params). */
  params?: Record<string, string>;
}

export const POST_CONTROLS: Record<string, string> = {
  flash: 'White flash / overexposure 0..1',
  shake: 'Camera shake amount 0..1 (additive to handheld)',
  exposure: 'Exposure multiplier (1 = neutral)',
  glitch: 'Signal interference: line tearing + chroma split 0..1',
  fade: 'Fade to black 0..1',
};

export const environments: Record<string, EnvironmentEntry> = {
  'lab-interior': {
    id: 'lab-interior',
    scope: 'lab',
    description:
      'Signal laboratory of a remote 1980s research station: institutional two-tone concrete room, ' +
      'instrument racks, operator console with CRTs and an oscilloscope, cable runs converging on a central platform.',
    anchors: {
      center: [0, 0, 0],
      platform: [0, 0, -2.6],
      door: [-2.4, 0, -7.85],
      doorInside: [-2.4, 0, -6.6],
      walkway: [-1.2, 0, -4.4],
      console: [-3.75, 0, -0.6],
      consoleOperator: [-2.85, 0, -0.6],
      oscilloscope: [-3.6, 1.12, -1.2],
      terminal: [-3.62, 1.16, -0.25],
      racksBack: [1.5, 0, -7.4],
      racksRight: [4.35, 0, -2.0],
      tapeMachine: [4.3, 0, 1.2],
      noteSpot: [-3.78, 0.905, 0.25],
      cornerFront: [3.6, 0, 4.6],
    },
    controls: {
      power: 'Main fluorescent lighting 0..1',
      emergency: 'Emergency amber/red practicals 0..1',
      flicker: 'Fluorescent flicker amount 0..1',
      alarm: 'Rotating alarm beacon 0..1',
      screens: 'CRT / instrument display activity 0..1',
      signal: 'Signal amplitude shown on scopes and meters 0..1',
      countdown: 'Countdown digits on terminals (value = number shown, <0 hides)',
      dust: "Airborne dust density 0..1",
      corridor: "Cold light spilling from the corridor beyond the door 0..1.5",
    },
    lightingPresets: {
      dormant: 'Power off: cold spill from the door, emergency practicals only',
      flashlights: 'Dark room explored with handheld flashlights',
      work: 'Fluorescents on, warm desk lamps, instruments glowing',
      anomaly: 'Room dominated by the device glow, fluorescents struggling',
      aftermath: 'Grey dawn spill, dust hanging, no device light',
    },
    params: { station: 'Station name on signage and terminal (default Meridian)', originYear: 'Impossible year shown on the terminal (default 2031)' },
    footstepSurface: 'concrete',
    defaultAmbience: ['lab-room-tone'],
  },
  'station-exterior': {
    id: 'station-exterior',
    scope: 'ext',
    description:
      'Remote research station on a polar ice plateau at night: modular buildings on stilts, a lattice radio mast ' +
      'with a red beacon, drifting snow, one window still lit.',
    anchors: {
      station: [0, 0, -26],
      labWindow: [0.88, 3.34, -21.2],
      mast: [9, 0, -30],
      mastTop: [9, 22, -30],
      dish: [-9, 0, -24],
      approach: [0, 0, -8],
      ridge: [-4, 0, 12],
      center: [0, 0, 0],
    },
    controls: {
      snow: 'Snowfall density 0..1',
      wind: 'Wind strength 0..1 (snow drift speed)',
      beacon: 'Mast beacon blink 0..1',
      windowLight: 'Lab window glow 0..1',
      aurora: 'Faint anomalous aurora 0..1',
    },
    lightingPresets: {
      night: 'Cold moonlight, sodium window glow, red beacon',
      storm: 'Low visibility, dense snow, flattened moonlight',
    },
    footstepSurface: 'snow',
    defaultAmbience: ['exterior-wind'],
  },
};

export const props: Record<string, PropEntry> = {
  unit7: {
    id: 'unit7',
    description:
      'The anomalous device: a machined pedestal holding three nested counter-rotating rings around a violet-white core, ' +
      'serial plate on its base. Its light is the only use of the anomaly color.',
    controls: {
      intensity: 'Core energy 0..1 (glow, light, ring vibration)',
      spin: 'Ring rotation speed multiplier 0..2',
      present: 'Visibility 0/1 (0 = device gone)',
      scorch: 'Burn ring on the floor 0..1',
    },
    size: [1.6, 2.2, 1.6],
    params: { assembled: 'Text after ASSEMBLED on the serial plate (default "11 / 2031")' },
  },
  'teleprinter-note': {
    id: 'teleprinter-note',
    description: 'A torn teleprinter printout lying on the console. Text from params.text.',
    controls: { reveal: 'Fraction of characters visible 0..1' },
    size: [0.22, 0.01, 0.3],
    params: { text: 'Message body', station: 'Station name in the header (default Meridian)', date: 'DD.MM.YYYY (default 04.03.1987)', time: 'HH:MM (default 02:14)' },
  },
  'office-chair': {
    id: 'office-chair',
    description: 'Worn swivel chair. params.tipped=true lays it on its side.',
    controls: {},
    size: [0.6, 1.0, 0.6],
  },
  'equipment-case': {
    id: 'equipment-case',
    description: 'Ribbed aluminium field case left by the recovery team.',
    controls: {},
    size: [0.7, 0.35, 0.45],
  },
  'dropped-flashlight': {
    id: 'dropped-flashlight',
    description: 'A flashlight lying on the floor, still on, beam raking across the floor.',
    controls: { on: 'Flashlight on 0..1' },
    size: [0.3, 0.05, 0.05],
  },
  'work-lamp': {
    id: 'work-lamp',
    description: 'Battery work lamp on a short tripod casting warm sodium light.',
    controls: { on: 'Lamp on 0..1' },
    size: [0.4, 1.4, 0.4],
  },
};

/** Shared lookup used by both validator and runtime. */
export function resolveAnchor(envId: string, ref: Vec3 | string): Vec3 {
  if (Array.isArray(ref)) return ref as Vec3;
  const env = environments[envId];
  const a = env?.anchors[ref];
  if (!a) throw new Error(`Unknown anchor "${ref}" in environment "${envId}"`);
  return a;
}
