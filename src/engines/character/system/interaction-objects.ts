/**
 * Reference interaction objects for the grasp engine (grasp.ts; docs/character-system/OBJECT_INTERACTION_SPEC.md).
 *
 * One object per class the engine must handle: a flat device (the tablet, the regression case), a cylinder, a
 * handled object, a small precision object, a thin object for a lateral pinch, a large object that needs two hands,
 * an object with a control, and an irregular object. Dimensions are design values; masses are design values or
 * estimates and say so (`massSource`). The tablet, flashlight, sample vial, scanner, equipment case and analyser
 * extend the prop library entries of the same name (props.ts) with affordances, forbidden zones and controls.
 */
import type { InteractionObject } from './grasp.js';

const Z = [0, 0, 1] as [number, number, number];
const NZ = [0, 0, -1] as [number, number, number];
const X = [1, 0, 0] as [number, number, number];
const NX = [-1, 0, 0] as [number, number, number];
const NY = [0, -1, 0] as [number, number, number];

export const INTERACTION_OBJECTS: InteractionObject[] = [
  {
    id: 'tablet',
    version: '1.0.0',
    description: 'Handheld tablet, screen on the front (+Z) face; the regression case of the tablet grip contract.',
    prop: 'tablet@1.0.0',
    shape: { kind: 'box', size: [0.25, 0.18, 0.012] },
    mass: 0.6,
    massSource: 'design value',
    affordances: [
      { id: 'back-face', strategies: ['flat'], frame: { position: [0, 0, -0.006], palmNormal: Z, fingerAxis: [0, 1, 0] }, aperture: 0.012, hands: 'either' },
      { id: 'top-edge', strategies: ['edge-pinch'], frame: { position: [0, 0.09, 0], palmNormal: NY, fingerAxis: NZ }, aperture: 0.012, hands: 'either' },
      { id: 'left-edge', strategies: ['edge-pinch'], frame: { position: [-0.125, 0, 0], palmNormal: X, fingerAxis: NZ }, aperture: 0.012, hands: 'L' },
      { id: 'right-edge', strategies: ['edge-pinch'], frame: { position: [0.125, 0, 0], palmNormal: NX, fingerAxis: NZ }, aperture: 0.012, hands: 'R' },
    ],
    // the screen: the front face inside a 12 mm bezel
    forbidden: [{ id: 'screen', reason: 'touch screen', shape: { kind: 'box', size: [0.226, 0.156, 0.002] }, at: [0, 0, 0.006] }],
    controls: [],
    intents: [
      { id: 'read', hands: 1, affordances: ['back-face'], up: Z },
      { id: 'carry', hands: 1, affordances: ['top-edge'] },
      { id: 'present', hands: 2, affordances: ['left-edge', 'right-edge'] },
    ],
  },
  {
    id: 'flashlight',
    version: '1.0.0',
    description: 'Torch: a 42 mm barrel along +Y, lens at the +Y end, a side switch.',
    prop: 'flashlight@1.0.0',
    shape: { kind: 'cylinder', radius: 0.021, length: 0.29, axis: 'y' },
    mass: 0.35,
    massSource: 'design value',
    affordances: [{ id: 'barrel', strategies: ['cylindrical', 'wrap'], frame: { position: [0, -0.03, -0.021], palmNormal: Z, fingerAxis: X }, aperture: 0.042, hands: 'either' }],
    forbidden: [{ id: 'lens', reason: 'the lens and the beam', shape: { kind: 'box', size: [0.05, 0.012, 0.05] }, at: [0, 0.139, 0] }],
    controls: [],
    intents: [{ id: 'aim', hands: 1, affordances: ['barrel'] }],
  },
  {
    id: 'equipment-case',
    version: '1.0.0',
    description: 'Hard case with a top handle bar (25 mm) across X.',
    prop: 'equipment-case@0.1.0',
    shape: {
      kind: 'compound',
      parts: [
        { id: 'body', shape: { kind: 'box', size: [0.45, 0.32, 0.14] }, at: [0, 0, 0] },
        { id: 'handle', shape: { kind: 'cylinder', radius: 0.0125, length: 0.12, axis: 'x' }, at: [0, 0.2, 0] },
      ],
    },
    mass: 4,
    massSource: 'design value',
    affordances: [{ id: 'handle', strategies: ['hook', 'handle'], frame: { position: [0, 0.2125, 0], palmNormal: NY, fingerAxis: Z }, aperture: 0.025, hands: 'either' }],
    forbidden: [],
    controls: [],
    intents: [{ id: 'carry', hands: 1, affordances: ['handle'] }],
  },
  {
    id: 'sample-vial',
    version: '1.0.0',
    description: 'Glass vial, 21 mm across, along +Y.',
    prop: 'sample-vial@1.0.0',
    shape: { kind: 'cylinder', radius: 0.0105, length: 0.1, axis: 'y' },
    mass: 0.03,
    massSource: 'design value',
    affordances: [{ id: 'body', strategies: ['precision'], frame: { position: [0, 0, -0.0105], palmNormal: Z, fingerAxis: X }, aperture: 0.021, hands: 'either' }],
    forbidden: [],
    controls: [],
    intents: [{ id: 'inspect', hands: 1, affordances: ['body'] }],
  },
  {
    id: 'access-card',
    version: '1.0.0',
    description: 'ID card (ISO/IEC 7810 ID-1 size), held between the thumb and the side of the index.',
    shape: { kind: 'box', size: [0.0856, 0.054, 0.0008] },
    mass: 0.005,
    massSource: 'estimate',
    // the face that rests on the side of the index: −Z for the right hand, +Z for the left (the thumb presses the other)
    affordances: [
      { id: 'face-r', strategies: ['lateral'], frame: { position: [0.01, -0.012, -0.0004], palmNormal: [0, 1, 0], fingerAxis: X }, aperture: 0.0008, hands: 'R' },
      { id: 'face-l', strategies: ['lateral'], frame: { position: [0.01, -0.012, 0.0004], palmNormal: [0, 1, 0], fingerAxis: X }, aperture: 0.0008, hands: 'L' },
    ],
    forbidden: [],
    controls: [],
    intents: [{ id: 'show', hands: 1, affordances: ['face-r', 'face-l'] }],
  },
  {
    id: 'supply-crate',
    version: '1.0.0',
    description: 'Crate with a hand-hold bar on each side; too heavy for one hand.',
    shape: {
      kind: 'compound',
      parts: [
        { id: 'body', shape: { kind: 'box', size: [0.5, 0.35, 0.35] }, at: [0, 0, 0] },
        { id: 'left-bar', shape: { kind: 'cylinder', radius: 0.014, length: 0.12, axis: 'z' }, at: [-0.31, 0.1, 0] },
        { id: 'right-bar', shape: { kind: 'cylinder', radius: 0.014, length: 0.12, axis: 'z' }, at: [0.31, 0.1, 0] },
      ],
    },
    mass: 14,
    massSource: 'design value',
    affordances: [
      { id: 'left-bar', strategies: ['hook', 'handle'], frame: { position: [-0.31, 0.114, 0], palmNormal: NY, fingerAxis: X }, aperture: 0.028, hands: 'either' },
      { id: 'right-bar', strategies: ['hook', 'handle'], frame: { position: [0.31, 0.114, 0], palmNormal: NY, fingerAxis: NX }, aperture: 0.028, hands: 'either' },
    ],
    forbidden: [],
    controls: [],
    intents: [{ id: 'lift', hands: 'auto', affordances: ['left-bar', 'right-bar'] }],
  },
  {
    id: 'portable-analyser',
    version: '1.0.0',
    description: 'Field analyser with two side handles (32 mm), operated with both hands.',
    prop: 'portable-analyser@0.1.0',
    shape: {
      kind: 'compound',
      parts: [
        { id: 'body', shape: { kind: 'box', size: [0.34, 0.12, 0.22] }, at: [0, 0, 0] },
        { id: 'left-handle', shape: { kind: 'cylinder', radius: 0.016, length: 0.14, axis: 'z' }, at: [-0.2, 0, 0] },
        { id: 'right-handle', shape: { kind: 'cylinder', radius: 0.016, length: 0.14, axis: 'z' }, at: [0.2, 0, 0] },
      ],
    },
    mass: 2.8,
    massSource: 'design value',
    affordances: [
      { id: 'left-handle', strategies: ['handle'], frame: { position: [-0.216, 0, 0], palmNormal: X, fingerAxis: [0, 1, 0] }, aperture: 0.032, hands: 'L' },
      { id: 'right-handle', strategies: ['handle'], frame: { position: [0.216, 0, 0], palmNormal: NX, fingerAxis: [0, 1, 0] }, aperture: 0.032, hands: 'R' },
    ],
    forbidden: [{ id: 'display', reason: 'the display on top', shape: { kind: 'box', size: [0.24, 0.004, 0.14] }, at: [0, 0.062, 0] }],
    controls: [],
    intents: [{ id: 'operate', hands: 2, affordances: ['left-handle', 'right-handle'] }],
  },
  {
    id: 'trigger-scanner',
    version: '1.0.0',
    description: 'Scanner with a pistol grip (34 mm, along +Y) and an index trigger; the sensor window must stay clear.',
    prop: 'scanner@1.0.0',
    shape: {
      kind: 'compound',
      parts: [
        { id: 'grip', shape: { kind: 'cylinder', radius: 0.017, length: 0.11, axis: 'y' }, at: [0, 0, 0] },
        { id: 'head', shape: { kind: 'box', size: [0.05, 0.05, 0.14] }, at: [0, 0.08, 0.03] },
      ],
    },
    mass: 0.45,
    massSource: 'design value',
    // the thumb side up (towards the head) for either hand: the fingers run −X for the right hand, +X for the left
    affordances: [
      { id: 'grip-r', strategies: ['handle', 'wrap'], frame: { position: [0, 0, -0.017], palmNormal: Z, fingerAxis: NX }, aperture: 0.034, hands: 'R' },
      { id: 'grip-l', strategies: ['handle', 'wrap'], frame: { position: [0, 0, -0.017], palmNormal: Z, fingerAxis: X }, aperture: 0.034, hands: 'L' },
    ],
    forbidden: [{ id: 'sensor', reason: 'the sensor window', shape: { kind: 'box', size: [0.04, 0.04, 0.004] }, at: [0, 0.08, 0.1] }],
    // where the index pad meets the grip's front, just under the head (the R hand wraps from −Z round +X to +Z)
    controls: [{ id: 'trigger', digit: 'index', at: [0.0, 0.035, 0.017], reach: 0.025, action: 'trigger' }],
    intents: [
      { id: 'scan', hands: 1, affordances: ['grip-r', 'grip-l'], control: 'trigger' },
      { id: 'hold', hands: 1, affordances: ['grip-r', 'grip-l'] },
    ],
  },
  {
    id: 'rock-sample',
    version: '1.0.0',
    description: 'Irregular rock sample: three fused lobes, taken in a wrap.',
    shape: {
      kind: 'compound',
      parts: [
        { id: 'a', shape: { kind: 'sphere', radius: 0.03 }, at: [0, 0, 0] },
        { id: 'b', shape: { kind: 'sphere', radius: 0.024 }, at: [0.028, 0.012, 0.006] },
        { id: 'c', shape: { kind: 'sphere', radius: 0.02 }, at: [-0.022, 0.02, -0.004] },
      ],
    },
    mass: 0.35,
    massSource: 'estimate',
    affordances: [{ id: 'body', strategies: ['wrap'], frame: { position: [0, 0, -0.03], palmNormal: Z, fingerAxis: X }, aperture: 0.06, hands: 'either' }],
    forbidden: [],
    controls: [],
    intents: [{ id: 'hold', hands: 1, affordances: ['body'] }],
  },
];

export function interactionObject(id: string): InteractionObject {
  const o = INTERACTION_OBJECTS.find((x) => x.id === id);
  if (!o) throw new Error(`unknown interaction object ${id}`);
  return o;
}
