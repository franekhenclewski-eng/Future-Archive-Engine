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
import type { Vec3 } from '../../../core/schema.js';
import { alongSlope, restingPlace } from './floors.js';
import { LAB_LAYOUT_VERSION, labSurfaces, type Surface } from './layouts/lab-interior.js';

export type FootstepSurface = 'concrete' | 'snow' | 'metal' | 'tile' | 'gravel';

export interface EnvironmentEntry {
  id: string;
  /** Prefix for this environment's animation controls, e.g. "lab" → "lab.power". */
  scope: string;
  description: string;
  anchors: Record<string, Vec3>;
  controls: Record<string, string>; // control → description
  lightingPresets: Record<string, string>;
  footstepSurface: FootstepSurface;
  /** Interior/exterior — used by audio (reverb) and QC (exposure expectations). */
  space: 'interior' | 'exterior';
  defaultAmbience: string[];
  /** Documented static parameters (shot.environment.params). */
  params?: Record<string, string>;
  /** Set version (semver): bumped when the set's layout or look changes (document 08 E5). */
  version: string;
  /**
   * Named points on working surfaces derived from the set's layout data (document 08 E2), usable wherever an anchor
   * is (`"target": "consoleKeyboard"`); only sets whose layout is data publish them (lab-interior so far).
   */
  surfaces?: Record<string, Surface>;
}

export interface PropEntry {
  id: string;
  description: string;
  controls: Record<string, string>; // addressed as "<placementId>.<control>"
  /** Approximate bounding size in metres, used for layout sanity checks. */
  size: Vec3;
  /** Documented static parameters (placement.params). */
  params?: Record<string, string>;
  /** Seats only: height of the sitting surface above the prop's origin (m), the y of a `sit` target on it. */
  seatHeight?: number;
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
    version: LAB_LAYOUT_VERSION,
    surfaces: labSurfaces(),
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
      terminal: [-3.84, 1.16, -0.25], // the housing behind the keyboard, not over it (layouts/lab-interior.ts)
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
      dust: 'Airborne dust density 0..1',
      corridor: 'Cold light spilling from the corridor beyond the door 0..1.5',
    },
    lightingPresets: {
      dormant: 'Power off: cold spill from the door, emergency practicals only',
      flashlights: 'Dark room explored with handheld flashlights',
      work: 'Fluorescents on, warm desk lamps, instruments glowing',
      anomaly: 'Room dominated by the device glow, fluorescents struggling',
      aftermath: 'Grey dawn spill, dust hanging, no device light',
    },
    params: {
      station: 'Station name on signage and terminal (default Meridian)',
      originYear: 'Impossible year shown on the terminal (default 2031)',
      clock: 'HH:MM the wall clock stopped at (default 02:14)',
    },
    footstepSurface: 'concrete',
    space: 'interior',
    defaultAmbience: ['lab-room-tone'],
  },
  'station-exterior': {
    id: 'station-exterior',
    version: '1.0.0',
    scope: 'ext',
    description: 'Remote research station on a polar ice plateau at night: modular buildings on stilts, a lattice radio mast ' + 'with a red beacon, drifting snow, one window still lit.',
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
    space: 'exterior',
    defaultAmbience: ['exterior-wind'],
  },
  'biotech-lab': {
    id: 'biotech-lab',
    version: '1.1.0',
    scope: 'bio',
    description:
      'Containment laboratory: clean anteroom with analysis benches, microscope station and monitoring desk; ' +
      'a glass partition with a sliding airlock; behind it three lit specimen tanks, a biosafety cabinet and incubators.',
    anchors: {
      center: [0, 0, 0],
      entrance: [-3, 0, 4.4],
      airlock: [0, 0, -3],
      airlockFront: [0, 0, -2.2],
      airlockBehind: [0, 0, -3.9],
      tank1: [-3.2, 0, -6.8],
      tank2: [0, 0, -6.8],
      tank3: [3.2, 0, -6.8],
      tank2Front: [0, 0, -5.9],
      tank2Core: [0, 1.25, -6.8],
      cabinet: [-5.5, 0, -4.6],
      cabinetOperator: [-4.7, 0, -4.6],
      microscope: [-5.3, 0.94, -0.2],
      microscopeOperator: [-4.55, 0, -0.2],
      bench: [-0.2, 0, 1.7],
      monitorDesk: [5.4, 0, -0.6],
      monitorOperator: [4.45, 0, -0.6],
      deskScreens: [5.1, 1.3, -0.6],
      tankMonitor: [-1.6, 1.6, -5.85],
      lockers: [-5.7, 0, 3.0],
      suits: [-2.75, 0, -2.65],
    },
    controls: {
      power: 'Clean ceiling lighting 0..1',
      flicker: 'Lighting flicker 0..1',
      emergency: 'Amber emergency practicals 0..1',
      alarm: 'Containment alarm: rotating red beacon + BREACH sign 0..1',
      tanks: 'Specimen tank light 0..1',
      specimen: 'Anomalous activity of the specimen in tank 2 (anomaly glow) 0..1',
      screens: 'Monitor activity 0..1',
      signal: 'Readout intensity on monitors 0..1',
      airlock: 'Airlock door open 0..1 (amber strobe while open)',
      haze: 'Airborne particulate 0..1',
    },
    lightingPresets: {
      clean: 'Daytime operation: even cool light, tanks lit, airlock sealed',
      night: 'Skeleton night lighting: tanks and screens dominate, emergency lamps low',
      breach: 'Containment breach: red alarm, flicker, specimen active, airlock ajar',
      sealed: 'Facility shut down and sealed: emergency light, dim tanks',
    },
    params: { facility: 'Facility name on signage and screens (default Halden Biosciences)', sample: 'Sample id on displays (default SAMPLE 04-B)' },
    footstepSurface: 'tile',
    space: 'interior',
    defaultAmbience: ['biolab-air'],
  },
  'control-center': {
    id: 'control-center',
    version: '1.0.0',
    scope: 'ctl',
    description:
      'Monitoring / mission control room: a curved wall of monitors around a large live map, three tiers of ' + 'operator desks facing it, server racks along the west wall, dim downlights.',
    anchors: {
      center: [0, 0, 0],
      entrance: [2, 0, 5.4],
      mainDisplay: [0, 2.42, -9.8],
      wallLeft: [-4.9, 1.8, -9.5],
      wallRight: [4.9, 1.8, -9.5],
      deskA: [0, 0, -5],
      operatorA: [0, 0, -4.15],
      operatorALeft: [-4.4, 0, -4.15],
      deskB: [0, 0.35, -2],
      operatorB: [0, 0.35, -1.15],
      operatorBRight: [4.4, 0.35, -1.15],
      deskC: [0, 0.7, 1],
      supervisor: [0, 0.7, 1.85],
      aisleWest: [-7.2, 0, -3],
      aisleEast: [7.2, 0, -3],
      racks: [-7.5, 0, -6.6],
      radarScreen: [7.9, 1.75, -6.5],
      backWall: [0, 0.7, 5.5],
    },
    controls: {
      power: 'Room lighting (downlights) 0..1',
      screens: 'Desk monitor activity 0..1',
      wall: 'Monitor wall + main display brightness 0..1',
      signal: 'Signal amplitude on all displays 0..1',
      alarm: 'Red alert lights (pulsing) 0..1',
      emergency: 'Amber emergency practicals 0..1',
      countdown: 'Countdown digits on terminal displays (<0 hides)',
      haze: 'Airborne dust 0..1',
    },
    lightingPresets: {
      operations: 'Normal shift: dim room, monitor wall as key light, warm task lights',
      night: 'Night shift: room lights low, screens dominate',
      alert: 'Alert: red pulsing lights, all displays live, signal high',
      blackout: 'Power loss: emergency lamps only, displays dying',
    },
    params: {
      centre: 'Name on the wall sign and displays (default Northern Array Control)',
      target: 'Title on the main map (default SECTOR 7 / LIVE)',
      originYear: 'Year shown on terminals',
      clock: 'UTC time HH:MM on the clock display (default 02:14)',
    },
    footstepSurface: 'tile',
    space: 'interior',
    defaultAmbience: ['control-room-hum'],
  },
  'service-corridor': {
    id: 'service-corridor',
    version: '1.1.0',
    scope: 'cor',
    description:
      'Long service corridor of a research facility: two-tone paint, pipes, cable tray and duct overhead, bulkhead lamps, ' +
      'a floor-grating section lit from below, a side plant room with pumps and gauges, a heavy pressure door at the far end.',
    anchors: {
      center: [0, 0, -9], // on the grating
      start: [0, 0, 2.5],
      mid: [0, 0, -6],
      grating: [0, 0, -9.8],
      far: [0, 0, -18],
      endDoor: [0, 0, -21.6],
      sideDoor: [1.3, 0, -6.4],
      sideDoorOutside: [0.6, 0, -6.4],
      plantRoom: [4.2, 0, -7.6],
      manifold: [6.4, 0, -8.0],
      gauges: [6.67, 1.7, -8.0],
      plantPanel: [6.94, 1.55, -6.2],
      workbench: [4.6, 0, -10.2],
      westDoor: [-1.3, 0, -14],
      steam: [-0.7, 2.2, -12.2],
    },
    controls: {
      power: 'Fluorescent strips 0..1',
      flicker: 'Fluorescent flicker 0..1',
      emergency: 'Amber bulkhead lamps 0..1',
      alarm: 'Rotating red beacons 0..1',
      steam: 'Steam leak density 0..1',
      door: 'Plant room door open 0..1',
      endDoor: 'Pressure door open 0..1',
      screens: 'Plant room panel activity 0..1',
      signal: 'Gauge/panel signal level 0..1',
      underfloor: 'Light under the grating 0..1',
    },
    lightingPresets: {
      normal: 'Working facility: fluorescents on, plant room lit',
      failing: 'Failing power: heavy flicker, steam leak',
      emergency: 'Emergency: only bulkhead lamps and red beacons, steam, pressure door cracking open',
      dark: 'Abandoned: almost no light',
    },
    params: { level: 'Level marking on the sign (default LEVEL -2)', facility: 'Facility name (default Meridian)' },
    footstepSurface: 'concrete',
    space: 'interior',
    defaultAmbience: ['corridor-machinery'],
  },
  observatory: {
    id: 'observatory',
    version: '1.0.0',
    scope: 'obs',
    description:
      'Astronomical observatory dome at night: telescope on a pier with an observing platform, rotating dome with an ' +
      'open slit onto a star field, control desk with guide-camera displays, red night-vision lighting.',
    anchors: {
      center: [0, 0, 0],
      telescope: [0, 0, 0],
      eyepiece: [0, 1.4, 1.2],
      platformEdge: [0, 0.6, 1.7],
      platformSteps: [0, 0, 2.9],
      desk: [-4.4, 0, 4.4],
      deskOperator: [-3.7, 0, 3.7],
      deskScreens: [-4.6, 1.3, 4.6],
      door: [6.6, 0, 0],
      slit: [0, 6.2, -4.5],
      sky: [0, 230, -160],
      wallNorth: [0, 0, -6.4],
    },
    controls: {
      shutter: 'Dome shutter open 0..1',
      domeAz: 'Dome rotation (radians, slit direction)',
      telAz: 'Telescope azimuth (radians, 0 = −Z)',
      telAlt: 'Telescope altitude (radians above horizon)',
      red: 'Red night-vision lighting 0..1',
      work: 'White work lights 0..1',
      screens: 'Desk displays 0..1',
      signal: 'Display signal / detection level 0..1',
      anomaly: 'The object in the slit sky (anomaly glow) 0..1',
      alarm: 'Amber warning lamp blink 0..1',
      dust: 'Dust in the air 0..1',
    },
    lightingPresets: {
      observing: 'Shutter open, red light only, telescope on target',
      closed: 'Shutter closed, work lights on, telescope parked at zenith',
      sighting: 'The anomaly visible in the slit; screens reacting',
      dawn: 'Night ending: shutter half closed, weak work light',
    },
    params: { observatory: 'Name on signage/displays (default Cerro Alto 2.1 m)', coordinates: 'Target coordinates on displays' },
    footstepSurface: 'metal',
    space: 'interior',
    defaultAmbience: ['dome-interior'],
  },
  'research-platform': {
    id: 'research-platform',
    version: '1.1.0',
    scope: 'rig',
    description:
      'Offshore research platform at night in the rain: steel deck with hazard markings, a two-storey lab module with lit ' +
      'windows, a deck crane over the sea, a deployment A-frame with an instrument probe on a winch cable, comms mast with a dish.',
    anchors: {
      center: [0, 0, 0],
      moduleDoor: [-6, 0, -7.9],
      moduleFront: [-6, 0, -6.6],
      upperWalkway: [-6, 3.17, -7.45],
      stairsBottom: [-1.4, 0, -1.3],
      crane: [8, 0, -9],
      aFrame: [0, 0, 9.2],
      cradle: [0, 0, 7.6],
      deployZone: [0, 0, 6.6],
      railSouth: [-5, 0, 9.6],
      railEast: [11.6, 0, 2],
      mast: [-9, 0, 6],
      crates: [6.8, 0, 2.6],
      probe: [0, 1.0, 7.6],
      sea: [0, -16, 40],
    },
    controls: {
      rain: 'Rain density 0..1 (also wets the deck)',
      wind: 'Wind 0..1 (rain slant, probe swing)',
      sea: 'Sea state / wave height 0..1',
      floods: 'Deck floodlights 0..1',
      beacon: 'Red obstruction lights 0..1',
      windowLight: 'Lab module windows + door lamp 0..1',
      probe: 'Probe deployment 0..1 (0 cradle, 0.33 hoisted outboard, 1 deep in the sea)',
      alarm: 'Red alarm light at the module 0..1',
      lightning: 'Lightning flash rate 0..1',
      signal: 'Probe status lamp activity 0..1',
    },
    lightingPresets: {
      night: 'Night, steady rain, sodium floodlights',
      storm: 'Storm: heavy rain, high sea, wind',
      calm: 'Calm night, no rain',
      blackout: 'Power loss: floods off, alarm, windows dark',
    },
    params: { platform: 'Platform name on signage and the probe (default Halvard Deep)' },
    footstepSurface: 'metal',
    space: 'exterior',
    defaultAmbience: ['sea-swell', 'exterior-wind'],
  },
  'array-exterior': {
    id: 'array-exterior',
    version: '1.1.0',
    scope: 'arr',
    description:
      'Near-future radio telescope array on a salt flat at dusk: a line of eight 12 m dishes receding to the mountains, ' +
      'a long facility building with lit ribbon windows and a glass atrium, access road with lamps.',
    anchors: {
      center: [0, 0, 0],
      road: [0, 0, 10],
      roadNear: [0, 0, 24],
      entrance: [0, 0, -21],
      atrium: [0, 4.5, -25],
      truck: [5, 0, -18],
      dish1: [10, 0, -14],
      dish1Base: [10, 0, -9],
      dish2: [17.9, 0, -26.1],
      arrayLine: [36, 0, -55],
      shed: [30, 0, -40],
      anomaly: [140, 40, -260],
      horizon: [0, 10, -400],
    },
    controls: {
      dusk: 'Sky state 0 = night .. 1 = sunset afterglow (sun, sky, fog)',
      windowLight: 'Facility windows, atrium and LED line 0..1',
      dishAz: 'Array azimuth (radians)',
      dishAlt: 'Array altitude (radians)',
      beacon: 'Red aircraft-warning lights on the dishes 0..1',
      dust: 'Wind-blown salt dust 0..1',
      wind: 'Wind 0..1',
      anomaly: 'Column of light on the horizon (anomaly) 0..1',
      roadLights: 'Road lamps and truck headlights 0..1',
    },
    lightingPresets: {
      dusk: 'Sunset afterglow, warm horizon, first stars',
      night: 'Clear night, lit facility, road lamps',
      anomaly: 'Late dusk; a column of anomalous light behind the array, dishes turned to it',
      dawn: 'Cold dawn, dust in the wind, facility lights fading',
    },
    params: { facility: 'Facility name on the building (default Kessler Deep Array)' },
    footstepSurface: 'gravel',
    space: 'exterior',
    defaultAmbience: ['desert-wind'],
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
    description: 'Worn swivel chair. params.tipped=true lays it on its side. Sitting surface 0.51 m (sit target y).',
    controls: {},
    size: [0.6, 1.0, 0.6],
    seatHeight: 0.51,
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
  'lab-bench': {
    id: 'lab-bench',
    description: 'Resin-top laboratory bench with reagent shelf, glassware, test-tube rack and sink.',
    controls: {},
    size: [2.4, 1.9, 0.8],
    params: { length: 'Bench length in metres (default 2.4)' },
  },
  workbench: { id: 'workbench', description: 'Steel workbench with pegboard, hand tools, vise and parts.', controls: {}, size: [1.8, 1.9, 0.75], params: { length: 'Length in metres (default 1.8)' } },
  'server-rack': { id: 'server-rack', description: '19-inch equipment rack with blinking LEDs (static).', controls: {}, size: [0.6, 2.0, 0.8], params: { variant: 'Panel layout variant (integer)' } },
  crate: {
    id: 'crate',
    description: 'Ribbed painted transport crate, optional stencil.',
    controls: {},
    size: [1.0, 0.7, 0.7],
    params: { w: 'Width', h: 'Height', d: 'Depth', stencil: 'Stencil text' },
  },
  'gas-cylinders': { id: 'gas-cylinders', description: 'Chained cluster of gas cylinders.', controls: {}, size: [0.8, 1.55, 0.3], params: { count: 'Number of cylinders (default 3)' } },
  'tool-cart': { id: 'tool-cart', description: 'Red rolling tool chest with tools on top.', controls: {}, size: [0.75, 0.9, 0.45] },
  stool: { id: 'stool', description: 'Lab/operator stool with backrest. Sitting surface 0.65 m (sit target y).', controls: {}, size: [0.45, 1.05, 0.45], seatHeight: 0.65 },
  microscope: { id: 'microscope', description: 'Binocular laboratory microscope (bench-top, place at bench height).', controls: {}, size: [0.22, 0.48, 0.3] },
  centrifuge: { id: 'centrifuge', description: 'Bench-top centrifuge with a lit display.', controls: {}, size: [0.55, 0.35, 0.6] },
  incubator: { id: 'incubator', description: 'Glass-door incubator with culture dishes.', controls: {}, size: [0.7, 0.85, 0.7] },
  'specimen-tank': {
    id: 'specimen-tank',
    description: 'Cylindrical glass specimen tank with lit fluid and a suspended organic specimen.',
    controls: { glow: 'Fluid light 0..1', anomaly: 'Anomalous glow of the specimen 0..1' },
    size: [1.0, 2.3, 1.0],
  },
  monitor: {
    id: 'monitor',
    description: 'Flat/CRT monitor on a desk stand showing a live display (kinds: scope, terminal, spectrum, radar, map, telemetry, specimen, starcam).',
    controls: { activity: 'Display activity 0..1', signal: 'Signal level 0..1' },
    size: [0.62, 0.55, 0.2],
    params: { kind: 'Display kind (default telemetry)', w: 'Screen width (default 0.6)', h: 'Screen height (default 0.4)', title: 'Title text', station: 'Station/facility name' },
  },
  'wall-sign': {
    id: 'wall-sign',
    description: 'Printed sign; text lines separated by "|".',
    controls: {},
    size: [1.2, 0.3, 0.01],
    params: { text: 'Lines separated by |', w: 'Width', h: 'Height', style: 'room | hazard | emergency' },
  },
  'material-swatches': {
    id: 'material-swatches',
    description:
      'Material reference row: one 30 cm sphere per PBR preset of the look library (src/core/look/materials.ts) on matte pedestals, ' +
      'spheres centred 1.05 m above the floor, 0.38 m apart. Look development and the cinematic reference suite only.',
    controls: {},
    size: [2.7, 1.2, 0.35],
    params: { set: 'metals | glass | soft | surfaces (default metals)', version: 'Preset version (default 1.0.0)' },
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
  const a = env?.anchors[ref] ?? env?.surfaces?.[ref]?.point;
  if (!a) throw new Error(`Unknown anchor "${ref}" in environment "${envId}"`);
  return a;
}

// ---------------------------------------------------------------------------------------------------------------------
// `@` targets (shared contract with the runtime's ctx.targets: render/runtime/props.ts, environments/*, and the
// character runtime). The validator refuses a target this table cannot resolve; the locomotion plan turns the root
// toward static targets, follows cast targets through the other characters' root tracks, and never turns the root
// toward a moving one.

/** Prop target points: offset in the prop's frame (rotated by rotationY, scaled), or a world offset from its origin. */
export const PROP_TARGETS: Record<string, Record<string, { local?: Vec3; world?: Vec3 }>> = {
  unit7: { '': { world: [0, 1.0, 0] }, core: { local: [0, 1.38, 0] }, plate: { local: [0, 0.22, 0.5] } },
  'teleprinter-note': { '': { local: [0, 0, 0] } },
};

/** Environment targets: a fixed world point, or moving (its position is known only to the runtime). */
export const ENV_TARGETS: Record<string, Record<string, { at: Vec3 } | { moving: true }>> = {
  observatory: { 'telescope.eyepiece': { at: [0, 1.4, 1.2] } },
  'array-exterior': { 'array.dish': { moving: true } },
  'research-platform': { probe: { moving: true } },
};

/** Parts of a character a target may name (`@cast`, `@cast.head`, …; `.prop` only while holding something). */
export const CAST_TARGET_PARTS = ['', 'head', 'eyes', 'hand', 'handL', 'feet', 'prop'] as const;

export type TargetResolution = { kind: 'static'; position: Vec3 } | { kind: 'cast'; cast: string } | { kind: 'moving'; ref: string };

export interface TargetContext {
  /** the props of the shot, in the order they are listed (and built) */
  props: ReadonlyArray<{ id: string; asset: string; at: Vec3 | string; rotationY?: number; scale?: number }>;
  /** the cast members placed in the shot, with what they hold */
  cast: ReadonlyArray<{ cast: string; holding?: string }>;
  /** the scene's seed (core/scenes.ts setSeedOf), for the height of a prop on open ground */
  seed?: number;
}

const targetName = (id: string, part: string) => (part ? `${id}.${part}` : id);

/** The part of `id` that a target name asks for ('' for the id itself), or null when it names something else. */
function partOf(name: string, id: string): string | null {
  return name === id ? '' : name.startsWith(`${id}.`) ? name.slice(id.length + 1) : null;
}

/**
 * Resolve an `@` target of a shot (anchors and literal points resolve with `resolveAnchor`). Throws with the reason when
 * nothing in the shot or the set provides it — the runtime would throw "Unknown target" at that frame.
 *
 * Names are looked up as the runtime leaves them (render/runtime/main.ts): it registers the set's targets, then each
 * prop's, then each character's, and a later one replaces an earlier one of the same name. So a character comes before a
 * prop, a later prop before an earlier one, and the set last. A prop is placed when it is built, so its own `at` can only
 * be a target of the set or of a prop listed before it: that is the context `{ props: <the props before it>, cast: [] }`.
 */
export function resolveTarget(envId: string, ref: string, ctx: TargetContext): TargetResolution {
  if (!ref.startsWith('@')) return { kind: 'static', position: resolveAnchor(envId, ref) };
  const name = ref.slice(1);
  const holds = (c: { holding?: string }) => (c.holding ?? 'none') !== 'none';
  for (const c of [...ctx.cast].reverse()) if (CAST_TARGET_PARTS.some((part) => targetName(c.cast, part) === name && (part !== 'prop' || holds(c)))) return { kind: 'cast', cast: c.cast };
  for (let i = ctx.props.length - 1; i >= 0; i--) {
    const prop = ctx.props[i];
    const part = partOf(name, prop.id);
    const point = part === null ? undefined : PROP_TARGETS[prop.asset]?.[part];
    if (point) return propTarget(envId, ref, ctx, i, point);
  }
  const env = ENV_TARGETS[envId]?.[name];
  if (env) return 'moving' in env ? { kind: 'moving', ref } : { kind: 'static', position: env.at };

  // nothing of that name: say why, for a character or prop that is there
  const member = ctx.cast.find((c) => partOf(name, c.cast) !== null);
  if (member) {
    const id = member.cast;
    if (partOf(name, id) === 'prop') throw new Error(`"${ref}": ${id} holds nothing`);
    throw new Error(`"${ref}": a character target is @${id} or @${id}.{${CAST_TARGET_PARTS.filter(Boolean).join(',')}}`);
  }
  const prop = ctx.props.find((p) => partOf(name, p.id) !== null);
  if (prop) {
    const parts = Object.keys(PROP_TARGETS[prop.asset] ?? {});
    throw new Error(`"${ref}": prop ${prop.id} (${prop.asset}) has ${parts.length ? `the targets ${parts.map((p) => `@${targetName(prop.id, p)}`).join(', ')}` : 'no target points'}`);
  }
  throw new Error(`"${ref}" is not in this shot (no cast member, prop or ${envId} target of that name)`);
}

/** A point of the spec before the shot runs (a literal, an anchor or a target); null: only the running shot knows it. */
export const fixedPoint =
  (envId: string, ctx: TargetContext) =>
  (ref: Vec3 | string): Vec3 | null => {
    if (typeof ref !== 'string') return ref;
    const target = resolveTarget(envId, ref, ctx);
    return target.kind === 'static' ? target.position : null;
  };

/** The world position of a target point of prop `index`, wherever the prop itself is placed. */
function propTarget(envId: string, ref: string, ctx: TargetContext, index: number, point: { local?: Vec3; world?: Vec3 }): TargetResolution {
  const prop = ctx.props[index];
  let at: Vec3;
  let slope: [number, number] = [0, 0];
  if (typeof prop.at === 'string' && prop.at.startsWith('@')) {
    let place: TargetResolution;
    try {
      place = resolveTarget(envId, prop.at, { ...ctx, props: ctx.props.slice(0, index), cast: [] });
    } catch (e) {
      throw new Error(`"${ref}": prop ${prop.id} cannot be placed at "${prop.at}", which is no target of the set or of a prop listed before it (${(e as Error).message})`);
    }
    if (place.kind !== 'static') return { kind: 'moving', ref }; // placed at a moving target: only the runtime knows where
    at = place.position;
  } else ({ at, slope } = restingPlace(envId, resolveAnchor(envId, prop.at), ctx.seed));
  const s = prop.scale ?? 1;
  const r = prop.rotationY ?? 0;
  if (point.world) return { kind: 'static', position: [at[0] + point.world[0], at[1] + point.world[1], at[2] + point.world[2]] };
  const [x, y, z] = point.local!;
  const [dx, dy, dz] = alongSlope([x * Math.cos(r) + z * Math.sin(r), y, -x * Math.sin(r) + z * Math.cos(r)], slope);
  return { kind: 'static', position: [at[0] + s * dx, at[1] + s * dy, at[2] + s * dz] };
}
