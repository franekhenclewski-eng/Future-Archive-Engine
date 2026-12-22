/**
 * Story worlds and staging tables — the bridge between narrative intents and the 3D library.
 *
 * A *world* groups the locations one film can use (an exterior and one or two interiors), its cast,
 * vocabulary for the narration slots and topic keywords. A *stage* describes, for one environment,
 * where things are and which controls express tension: the shot composer turns an abstract intent
 * ("operate", "discover", "reaction", …) into a concrete, renderable shot with these points.
 *
 * Points are checked by rendering composed drafts (src/cli/lookdev-story.ts) — keep them in sync when a set changes.
 */
import type { PointRef, Vec3 } from '../../core/schema.js';
import { floorAt } from '../render/index.js';

export interface Cam {
  pos: Vec3;
  target: PointRef;
  lens: number;
}

export interface Stage {
  env: string;
  scope: string;
  presets: { calm: string; work: string; tense: string; climax: string; after: string };
  /** Establishing wide (static or crane start → end). */
  wide: { from: Cam; to?: Cam };
  /** Walk-in path (first point = start). */
  entrance?: { path: Vec3[]; cam: Cam };
  /** Operator position at the main console and the point the hands work on. */
  console?: { stand: Vec3; rot: number; hands: Vec3; screen: Vec3; insert: Cam; ots: Cam; /** A second display for evidence inserts (default: the main screen, closer). */ evidence?: Cam };
  /** The key object/phenomenon and a discover move toward it. */
  key: { point: PointRef; discover: { from: Cam; to: Cam }; prop?: { asset: string; at: PointRef; rotationY?: number; params?: Record<string, string | number> } };
  /** Where a character stands for a reaction close-up, facing the key; camera in front. */
  reaction: { stand: Vec3; rot: number; cam: Cam };
  /** Surface for the final artefact (teleprinter note) and the camera on it. */
  artifact?: { at: PointRef; rot: number; cam: Cam };
  /** Control names inside the scope (without "scope."). */
  controls: Partial<Record<'screens' | 'signal' | 'alarm' | 'power' | 'flicker' | 'anomaly' | 'emergency' | 'dust', string>>;
  /** Set-specific sounds: alarm type, arrival (door), extra climax hits, ambience added in tense presets. */
  sounds?: { alarm?: string; arrive?: string; climax?: string[]; storm?: string[] };
  /** Floor height at (x, z) where the set has raised levels (characters are placed on it). */
  floor?: (x: number, z: number) => number;
  /** Per-intent lighting presets before the climax (e.g. the alarm preset when the alarms start). */
  intentPresets?: Partial<Record<string, string>>;
  /** Exposure overrides by intent, or by `intent@preset`, where a preset leaves a shot too dark or blows out paper (measured in look-dev / QC). */
  exposure?: Partial<Record<string, number>>;
  /** Extra one-off tracks for the climax (full keys). */
  climaxTracks?: Record<string, Array<[number, number]>>;
}

const P = Math.PI;

export const STAGES: Record<string, Stage> = {
  'lab-interior': {
    env: 'lab-interior',
    scope: 'lab',
    presets: { calm: 'dormant', work: 'work', tense: 'flashlights', climax: 'anomaly', after: 'aftermath' },
    wide: { from: { pos: [3.6, 1.7, 4.6], target: [-1.5, 1.2, -4], lens: 20 }, to: { pos: [3.0, 1.65, 3.6], target: [-1.6, 1.2, -4], lens: 20 } },
    entrance: {
      path: [
        [-2.65, 0, -10.2], // past the leaf of the open door, which ends at x -2.27
        [-2.65, 0, -6.8],
        [-1.7, 0, -5.7],
      ],
      cam: { pos: [-0.5, 1.5, -4.1], target: [-2.2, 1.2, -7.0], lens: 30 },
    },
    console: {
      stand: [-2.85, 0, -0.6],
      rot: -P / 2,
      hands: [-3.62, 0.93, -0.4],
      screen: [-3.62, 1.16, -0.25],
      insert: { pos: [-2.95, 1.22, -0.2], target: [-3.62, 1.16, -0.25], lens: 45 },
      ots: { pos: [-1.6, 1.65, 0.35], target: [-3.4, 1.15, -0.5], lens: 35 },
      evidence: { pos: [-3.15, 1.13, -1.16], target: [-3.6, 1.12, -1.2], lens: 55 },
    },
    key: {
      point: [0, 1.3, -2.6],
      discover: { from: { pos: [2.2, 1.6, 1.8], target: [0, 1.2, -2.6], lens: 30 }, to: { pos: [1.2, 1.45, 0.2], target: [0, 1.25, -2.6], lens: 32 } },
      prop: { asset: 'unit7', at: [0, 0.12, -2.6], params: { assembled: '11 / {future}' } },
    },
    reaction: { stand: [0.9, 0, -0.6], rot: -2.7, cam: { pos: [0.55, 1.6, -1.4], target: [0.9, 1.58, -0.6], lens: 50 } },
    artifact: { at: 'noteSpot', rot: 1.42, cam: { pos: [-3.5, 1.45, 0.33], target: [-3.79, 0.9, 0.25], lens: 42 } },
    controls: { screens: 'screens', signal: 'signal', alarm: 'alarm', power: 'power', flicker: 'flicker', emergency: 'emergency', dust: 'dust' },
  },
  'station-exterior': {
    env: 'station-exterior',
    scope: 'ext',
    presets: { calm: 'night', work: 'night', tense: 'storm', climax: 'storm', after: 'night' },
    wide: { from: { pos: [-3.0, 1.4, -10.5], target: [1.0, 3.0, -24], lens: 28 }, to: { pos: [-2.4, 2.7, -13.2], target: [1.0, 3.3, -24], lens: 28 } },
    entrance: {
      path: [
        [-1.5, 0, -6],
        [-0.5, 0, -13],
      ],
      cam: { pos: [1.8, 1.5, -3.5], target: [-0.8, 1.3, -11], lens: 32 },
    },
    key: { point: 'labWindow', discover: { from: { pos: [-1.0, 1.4, -8], target: [4, 14, -40], lens: 22 }, to: { pos: [-0.6, 1.2, -9], target: [6, 18, -40], lens: 22 } } },
    reaction: { stand: [-0.6, 0, -12], rot: P, cam: { pos: [-0.4, 1.6, -13.1], target: [-0.6, 1.6, -12], lens: 50 } },
    controls: { anomaly: 'aurora' },
  },
  'biotech-lab': {
    env: 'biotech-lab',
    scope: 'bio',
    sounds: { alarm: 'klaxon', arrive: 'door-hiss' },
    presets: { calm: 'night', work: 'clean', tense: 'night', climax: 'breach', after: 'sealed' },
    wide: { from: { pos: [3.5, 1.7, 4.6], target: [-0.5, 1.2, -4], lens: 18 }, to: { pos: [2.8, 1.75, 3.6], target: [-0.6, 1.2, -4], lens: 18 } },
    entrance: {
      path: [
        [-3, 0, 6.0],
        [-3, 0, 3.6],
        [-2.3, 0, 1.4],
      ],
      cam: { pos: [-0.6, 1.55, -0.6], target: [-2.8, 1.2, 4.0], lens: 28 },
    },
    console: {
      stand: [4.45, 0, -0.6],
      rot: P / 2,
      hands: [5.05, 0.85, -0.6],
      screen: [5.25, 1.33, -0.6],
      insert: { pos: [4.45, 1.36, -0.55], target: [5.25, 1.33, -0.6], lens: 40 },
      ots: { pos: [3.0, 1.7, 0.6], target: [5.2, 1.2, -0.8], lens: 32 },
      evidence: { pos: [-1.55, 1.62, -5.15], target: 'tankMonitor', lens: 50 },
    },
    key: { point: 'tank2Core', discover: { from: { pos: [0.4, 1.6, -1.2], target: 'tank2Core', lens: 30 }, to: { pos: [0.2, 1.45, -4.4], target: 'tank2Core', lens: 34 } } },
    reaction: { stand: [0, 0, -2.2], rot: P, cam: { pos: [0.42, 1.62, -2.85], target: [0, 1.6, -2.2], lens: 50 } },
    artifact: { at: [0.5, 0.945, 1.0], rot: -0.2, cam: { pos: [0.75, 1.4, 0.35], target: [0.5, 0.94, 1.0], lens: 45 } },
    controls: { screens: 'screens', signal: 'signal', alarm: 'alarm', power: 'power', flicker: 'flicker', anomaly: 'specimen', emergency: 'emergency', dust: 'haze' },
  },
  'control-center': {
    env: 'control-center',
    scope: 'ctl',
    sounds: { alarm: 'klaxon' },
    presets: { calm: 'operations', work: 'operations', tense: 'night', climax: 'alert', after: 'night' },
    // the night preset keeps the room dark around the monitor wall: lift faces and the over-shoulder shot
    exposure: { reaction: 1.75, aftermath: 1.9, 'artifact@operations': 0.22 },
    // the alarms start in the escalation shot: its red rotating light also lights the operator
    intentPresets: { escalate: 'alert' },
    // tiers: the set's floor data (render/library/floors.ts), shared with the builder and the validator
    floor: (x, z) => floorAt('control-center', x, z).y ?? 0,
    wide: { from: { pos: [5.5, 2.6, 5.2], target: [-1, 1.6, -8], lens: 18 }, to: { pos: [4.6, 2.5, 4.2], target: [-1, 1.7, -8], lens: 18 } },
    entrance: {
      path: [
        [2, 0.7, 5.3],
        [2, 0.7, 3.4],
        [4.6, 0.7, 2.0],
      ],
      cam: { pos: [3.2, 2.4, 0.3], target: [2.4, 1.5, 5.0], lens: 26 },
    },
    console: {
      stand: [0, 0, -4.15],
      rot: P,
      hands: [0, 0.84, -4.75],
      screen: [0.0, 1.27, -5.29],
      insert: { pos: [0.2, 1.33, -4.45], target: [0.0, 1.27, -5.29], lens: 38 },
      ots: { pos: [0.9, 1.75, -2.9], target: [-0.2, 1.2, -5.2], lens: 30 },
      evidence: { pos: [6.9, 1.75, -6.4], target: 'radarScreen', lens: 50 },
    },
    key: { point: 'mainDisplay', discover: { from: { pos: [0, 2.1, 2.4], target: 'mainDisplay', lens: 24 }, to: { pos: [0, 1.75, -2.6], target: 'mainDisplay', lens: 26 } } },
    reaction: { stand: [-1.5, 0, -6.6], rot: P, cam: { pos: [-1.25, 1.6, -7.55], target: [-1.5, 1.6, -6.6], lens: 50 } },
    artifact: { at: [1.0, 0.792, -4.72], rot: 0.15, cam: { pos: [1.35, 1.25, -4.2], target: [1.0, 0.79, -4.72], lens: 45 } },
    controls: { screens: 'screens', signal: 'signal', alarm: 'alarm', power: 'power', emergency: 'emergency', dust: 'haze' },
  },
  'service-corridor': {
    env: 'service-corridor',
    scope: 'cor',
    sounds: { alarm: 'klaxon', climax: ['steam-burst'] },
    presets: { calm: 'normal', work: 'normal', tense: 'failing', climax: 'emergency', after: 'dark' },
    wide: { from: { pos: [0.3, 1.6, 3.4], target: [0, 1.3, -14], lens: 20 }, to: { pos: [0.2, 1.55, 1.8], target: [0, 1.3, -14], lens: 20 } },
    entrance: {
      path: [
        [0.2, 0, 3.4],
        [0.2, 0, -3.0],
        [0.4, 0, -5.6],
      ],
      cam: { pos: [-0.9, 1.5, -8.6], target: [0.2, 1.2, -1.0], lens: 28 },
    },
    console: {
      stand: [6.3, 0, -6.2],
      rot: P / 2,
      hands: [6.85, 1.25, -6.2],
      screen: [6.94, 1.55, -6.2],
      insert: { pos: [6.3, 1.55, -6.15], target: [6.94, 1.55, -6.2], lens: 40 },
      ots: { pos: [4.6, 1.75, -5.4], target: [6.8, 1.3, -6.3], lens: 30 },
    },
    key: { point: 'endDoor', discover: { from: { pos: [0, 1.6, -11.5], target: [0, 1.3, -21.6], lens: 26 }, to: { pos: [0, 1.5, -17.6], target: [0, 1.3, -21.6], lens: 28 } } },
    reaction: { stand: [0, 0, -18.2], rot: P, cam: { pos: [0.3, 1.6, -19.3], target: [0, 1.6, -18.2], lens: 45 } },
    artifact: { at: [4.6, 0.935, -10.25], rot: 0.2, cam: { pos: [4.9, 1.4, -9.7], target: [4.6, 0.93, -10.25], lens: 45 } },
    controls: { screens: 'screens', signal: 'signal', alarm: 'alarm', power: 'power', flicker: 'flicker', emergency: 'emergency' },
    climaxTracks: {
      'cor.endDoor': [
        [0, 0],
        [2.5, 0.35],
      ],
      'cor.steam': [
        [0, 0.4],
        [1.5, 1],
      ],
    },
  },
  observatory: {
    env: 'observatory',
    scope: 'obs',
    sounds: { climax: ['servo'] },
    presets: { calm: 'closed', work: 'observing', tense: 'observing', climax: 'sighting', after: 'dawn' },
    wide: { from: { pos: [4.6, 1.6, 4.6], target: [0, 3.5, -2], lens: 16 }, to: { pos: [4.0, 1.4, 4.9], target: [0, 3.8, -2], lens: 16 } },
    entrance: {
      path: [
        [6.2, 0, 0.6],
        [3.2, 0, 3.4],
        [-3.2, 0, 3.9],
      ],
      cam: { pos: [-3.4, 1.6, 1.4], target: [4.0, 1.2, 2.6], lens: 24 },
    },
    console: {
      stand: [-3.7, 0, 3.7],
      rot: -P / 4,
      hands: [-4.2, 0.85, 4.2],
      screen: [-4.55, 1.3, 4.55],
      insert: { pos: [-3.85, 1.38, 3.95], target: [-4.55, 1.3, 4.55], lens: 40 },
      ots: { pos: [-2.2, 1.65, 2.4], target: [-4.4, 1.2, 4.4], lens: 30 },
    },
    key: { point: 'sky', discover: { from: { pos: [0.4, 1.0, 5.6], target: [0, 5.5, -4.5], lens: 22 }, to: { pos: [0.2, 1.4, 4.2], target: 'sky', lens: 30 } } },
    reaction: { stand: [0, 0, 3.1], rot: P, cam: { pos: [0.35, 1.68, 2.25], target: [0, 1.62, 3.1], lens: 50 } },
    artifact: { at: [-4.15, 0.792, 4.15], rot: 0.8, cam: { pos: [-3.65, 1.25, 3.85], target: [-4.15, 0.79, 4.15], lens: 45 } },
    controls: { screens: 'screens', signal: 'signal', alarm: 'alarm', power: 'work', anomaly: 'anomaly', dust: 'dust' },
  },
  'research-platform': {
    env: 'research-platform',
    scope: 'rig',
    sounds: { climax: ['thunder'], storm: ['rain-deck'] },
    presets: { calm: 'calm', work: 'night', tense: 'storm', climax: 'storm', after: 'blackout' },
    wide: { from: { pos: [9, 7, 16], target: [-2, 1, -4], lens: 18 }, to: { pos: [8, 8.5, 14], target: [-2, 0.8, -4], lens: 18 } },
    entrance: {
      path: [
        [-6, 0, -6.1], // clear of the painted line at z = −6.5
        [-3, 0, 0],
        [-0.8, 0, 5.2],
      ],
      cam: { pos: [2.6, 1.6, 6.4], target: [-4, 1.1, -3], lens: 26 },
    },
    key: { point: 'probe', discover: { from: { pos: [-3, 1.7, 2], target: 'probe', lens: 26 }, to: { pos: [-1.4, 1.5, 5.2], target: 'probe', lens: 30 } } },
    reaction: { stand: [-4.5, 0, 9.0], rot: 0, cam: { pos: [-4.2, 1.62, 9.75], target: [-4.5, 1.6, 9.0], lens: 45 } },
    controls: { alarm: 'alarm', power: 'floods', signal: 'signal', anomaly: 'lightning' },
    climaxTracks: {
      'rig.probe': [
        [0, 0.33],
        [3, 1],
      ],
    },
  },
  'array-exterior': {
    env: 'array-exterior',
    scope: 'arr',
    sounds: { climax: ['servo'] },
    presets: { calm: 'dusk', work: 'night', tense: 'night', climax: 'anomaly', after: 'dawn' },
    wide: { from: { pos: [-3, 1.7, 26], target: [10, 5, -40], lens: 24 }, to: { pos: [-2.4, 3.2, 22], target: [10, 6, -40], lens: 24 } },
    entrance: {
      path: [
        [3, 0, -6],
        [1, 0, -14],
        [0.4, 0, -20.5],
      ],
      cam: { pos: [-4, 1.6, -4], target: [1.2, 1.2, -16], lens: 28 },
    },
    key: { point: 'anomaly', discover: { from: { pos: [3, 1.6, -8], target: [40, 20, -80], lens: 20 }, to: { pos: [6, 3, -4], target: 'anomaly', lens: 28 } } },
    reaction: { stand: [4, 0, -11], rot: 2.64, cam: { pos: [4.43, 1.62, -11.8], target: [4, 1.6, -11], lens: 45 } },
    controls: { anomaly: 'anomaly', dust: 'dust' },
    climaxTracks: {
      'arr.dishAz': [
        [0, 0.4],
        [3, 0.0],
      ],
    },
  },
};

export interface World {
  id: string;
  name: string;
  /** Topic words that select this world. */
  lexicon: string[];
  exterior?: string;
  main: string;
  second?: string;
  cast: Array<{ id: string; character: string; role: string }>;
  /** Narration vocabulary. */
  vocab: {
    site: string; // "Kessler Deep Array"
    siteNoun: string; // "array"
    region: string;
    team: string; // "Two night operators"
    thing: string; // "the signal"
    instrument: string; // "the receivers"
    room: string; // "the control room"
    purpose: string; // completes "{site} was built to …"
    setting: string; // one-sentence description for spec.setting
  };
  /** Era range for the archive year. */
  era: [number, number];
  /** Environment params shared by the world's sets (names on signage/screens). */
  params: Record<string, Record<string, string>>;
}

export const WORLDS: Record<string, World> = {
  'polar-station': {
    id: 'polar-station',
    name: 'Remote polar listening station',
    lexicon: ['ice', 'polar', 'arctic', 'antarctic', 'station', 'snow', 'outpost', 'listening', 'device', 'machine'],
    exterior: 'station-exterior',
    main: 'lab-interior',
    cast: [
      { id: 'lead', character: 'ilse-maren', role: 'Recovery team lead' },
      { id: 'tech', character: 'jonah-okafor', role: 'Field technician' },
    ],
    vocab: {
      site: '{station} Station',
      siteNoun: 'station',
      region: 'Northern Ice Shelf',
      team: 'A two-person recovery team',
      thing: 'the machine',
      instrument: 'the receivers',
      room: 'the signal lab',
      purpose: 'listen to the ice',
      setting: 'A remote listening station on an ice plateau: two-tone concrete labs, analog instruments, expedition-orange modules on stilts.',
    },
    era: [1974, 1989],
    params: { 'lab-interior': { station: '{station}', originYear: '{future}', clock: '{hour}' } },
  },
  'deep-array': {
    id: 'deep-array',
    name: 'Radio telescope array and its control room',
    lexicon: ['array', 'telescope', 'radio', 'dish', 'seti', 'sky', 'space', 'star', 'reply', 'message', 'transmission', 'signal', 'astronom'],
    exterior: 'array-exterior',
    main: 'control-center',
    second: 'observatory',
    cast: [
      { id: 'lead', character: 'operator-hale', role: 'Night operator' },
      { id: 'tech', character: 'ana-petrov', role: 'Duty astronomer' },
    ],
    vocab: {
      site: '{station} Deep Array',
      siteNoun: 'array',
      region: 'Salt Basin',
      team: 'Two night operators',
      thing: 'the reply',
      instrument: 'the dishes',
      room: 'the control room',
      purpose: 'listen to the sky',
      setting: 'A near-future radio telescope array on a salt flat: eight 12 m dishes, a monitoring centre with a curved monitor wall, an optical dome on the ridge.',
    },
    era: [2029, 2041],
    params: {
      'control-center': { centre: '{station} Array Control', target: 'SKY SECTOR 7 / LIVE', originYear: '{future}', clock: '{hour}' },
      'array-exterior': { facility: '{station} Deep Array' },
      observatory: { observatory: '{station} Ridge 2.1 m' },
    },
  },
  offshore: {
    id: 'offshore',
    name: 'Offshore research platform with a containment lab',
    lexicon: ['ocean', 'sea', 'deep', 'trench', 'platform', 'offshore', 'water', 'probe', 'seabed', 'organism', 'sample', 'specimen'],
    exterior: 'research-platform',
    main: 'biotech-lab',
    cast: [
      { id: 'lead', character: 'kaito-reyes', role: 'Deck engineer' },
      { id: 'tech', character: 'mira-solberg', role: 'Containment biologist' },
    ],
    vocab: {
      site: '{station} Deep',
      siteNoun: 'platform',
      region: 'North Atlantic',
      team: 'A crew of eleven',
      thing: 'the sample',
      instrument: 'the probe',
      room: 'the lab module',
      purpose: 'study the deep',
      setting: 'An offshore research platform: a rain-swept steel deck with a deployment A-frame, and a containment lab module with specimen tanks.',
    },
    era: [2027, 2036],
    params: { 'research-platform': { platform: '{station} Deep' }, 'biotech-lab': { facility: '{station} Deep Lab', sample: 'SAMPLE 04-B' } },
  },
  containment: {
    id: 'containment',
    name: 'Underground biocontainment facility',
    lexicon: ['virus', 'lab', 'laboratory', 'biolog', 'containment', 'experiment', 'cell', 'underground', 'bunker', 'facility'],
    main: 'biotech-lab',
    second: 'service-corridor',
    cast: [
      { id: 'lead', character: 'kaito-reyes', role: 'Facility engineer' },
      { id: 'tech', character: 'mira-solberg', role: 'Containment biologist' },
    ],
    vocab: {
      site: '{station} Biosciences',
      siteNoun: 'facility',
      region: 'Level −2',
      team: 'The night shift',
      thing: 'the culture',
      instrument: 'the monitors',
      room: 'containment zone B',
      purpose: 'contain what it studied',
      setting: 'An underground containment laboratory: clean anteroom, glass airlock, specimen tanks; long service corridors and plant rooms around it.',
    },
    era: [2024, 2034],
    params: { 'biotech-lab': { facility: '{station} Biosciences', sample: 'CULTURE 7' }, 'service-corridor': { facility: '{station}', level: 'LEVEL -2' } },
  },
  'grid-control': {
    id: 'grid-control',
    name: 'Infrastructure control centre and its service tunnels',
    lexicon: ['grid', 'power', 'network', 'control', 'blackout', 'city', 'infrastructure', 'satellite', 'system', 'machine', 'computer'],
    main: 'control-center',
    second: 'service-corridor',
    cast: [
      { id: 'lead', character: 'kaito-reyes', role: 'Shift engineer' },
      { id: 'tech', character: 'operator-hale', role: 'Grid operator' },
    ],
    vocab: {
      site: '{station} Control',
      siteNoun: 'control centre',
      region: 'Northern Grid',
      team: 'Two shift engineers',
      thing: 'the load',
      instrument: 'the grid monitors',
      room: 'the control room',
      purpose: 'keep the grid alive',
      setting: 'A regional infrastructure control centre: tiers of operator desks before a monitor wall, service tunnels and pump rooms below.',
    },
    era: [2026, 2038],
    params: {
      'control-center': { centre: '{station} Grid Control', target: 'NORTHERN GRID / LIVE', originYear: '{future}', clock: '{hour}' },
      'service-corridor': { facility: '{station}', level: 'LEVEL -3' },
    },
  },
};

export const STATION_NAMES = ['Meridian', 'Kessel', 'Halvard', 'Norrland', 'Vesper', 'Calder', 'Ostrova', 'Tamsin', 'Kessler', 'Aldermoor', 'Sundby', 'Varga'];

/** Pick the world whose lexicon best matches the topic (ties → order of WORLDS). */
export function pickWorld(topic: string): { world: World; score: number } {
  const t = topic.toLowerCase();
  let best = { world: WORLDS['polar-station'], score: 0 };
  for (const w of Object.values(WORLDS)) {
    const score = w.lexicon.filter((k) => t.includes(k)).length;
    if (score > best.score) best = { world: w, score };
  }
  return best;
}
