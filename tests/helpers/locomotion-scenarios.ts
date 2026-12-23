/**
 * Locomotion scenarios of the runtime tests (design §7.1, the node-harness column): small placements on the flat part
 * of lab-interior (x −3…3, z −1…5; the receiver platform is behind z −1.1), one copy of ARCHIVE 001 S06 with the pin
 * lifted, walks over the steps of three sets, and runs. Each scenario is evaluated in the node harness with the drawn rig and
 * measured by contact-metrics.ts.
 */
import type { CharacterPlacement, Vec3 } from '../../src/core/schema.js';
import { characters, type CharacterDef } from '../../src/engines/character/characters.js';
import { resolveTarget } from '../../src/engines/render/library/catalog.js';
import type { HarnessCharacter } from './character-harness.js';

export interface Scenario {
  name: string;
  /** design §7.1 row */
  row: number;
  chars: HarnessCharacter[];
  until: number;
  targets?: Record<string, Vec3>;
  envId?: string;
}

const deg = Math.PI / 180;
type Actions = CharacterPlacement['actions'];
const one = (actions: Actions, o: { at?: Vec3; rotationY?: number; character?: string | CharacterDef; holding?: string } = {}): HarnessCharacter[] => [
  {
    character: o.character ?? 'operator-hale',
    placement: { cast: 'c', at: o.at ?? [0, 0, -0.6], rotationY: o.rotationY ?? 0, ...(o.holding ? { holding: o.holding } : {}), actions } as HarnessCharacter['placement'],
  },
];
/** A point at `d` m from `from` in direction `deg` (0 = +z, 90 = +x). */
const towards = (from: Vec3, angle: number, d: number): Vec3 => [from[0] + Math.sin(angle * deg) * d, 0, from[2] + Math.cos(angle * deg) * d];
const walk = (start: number, path: Vec3[], speed = 1): Actions[number] => ({ clip: 'walk', start, speed, path });

const unit7Core = (): Vec3 => {
  const r = resolveTarget('lab-interior', '@unit7.core', { props: [{ id: 'unit7', asset: 'unit7', at: [0, 0.12, -2.6] }] as never, cast: [] });
  if (r.kind !== 'static') throw new Error('unit7.core is not static');
  return r.position as Vec3;
};

/** Variant of a library character with another height and gait (proportions row). */
export const variant = (id: string, height: number, gait: number): CharacterDef => ({ ...characters[id], height, gait });

export const SCENARIOS: Scenario[] = [
  { name: 'straight-1.0', row: 1, chars: one([walk(0, [[0, 0, 3.4]])]), until: 6.5 },
  { name: 'straight-0.3', row: 2, chars: one([walk(0, [[0, 0, 0.9]], 0.3)]), until: 7.5 },
  { name: 'straight-1.6', row: 3, chars: one([walk(0, [[0, 0, 4.6]], 1.6)], { at: [0, 0, -0.8] }), until: 5.5 },
  { name: 'start-from-stand', row: 4, chars: one([walk(0.5, [[0, 0, 2.4]])]), until: 5.5 },
  { name: 'stop-closing', row: 5, chars: one([walk(0, [[0, 0, 1.8]])]), until: 5 },
  {
    name: 'start-stop-x3',
    row: 6,
    chars: one([walk(0, [[0, 0, 0.6]], 0.8), walk(2.6, [[0, 0, 1.8]], 0.8), walk(5.2, [[0, 0, 3.0]], 0.8)]),
    until: 9.5,
  },
  { name: 'corner-62', row: 7, chars: one([walk(0, [[0, 0, 1.4], towards([0, 0, 1.4], 62, 2.0)])]), until: 6.5 },
  { name: 'corner-120', row: 8, chars: one([walk(0, [[0, 0, 1.6], towards([0, 0, 1.6], 120, 1.6)])]), until: 7 },
  { name: 'start-turn-169', row: 8, chars: one([walk(0.5, [[0, 0, 3.2]])], { at: [0, 0, 0.2], rotationY: 169 * deg }), until: 7 },
  {
    name: 'face-target-12-90',
    row: 8,
    chars: one(
      [
        { clip: 'stare', start: 0.3, end: 2.4, target: towards([0, 0, 0.5], 12, 3).map((v, i) => (i === 1 ? 1.5 : v)) as Vec3 },
        { clip: 'turn', start: 2.6, target: towards([0, 0, 0.5], 102, 3).map((v, i) => (i === 1 ? 1.5 : v)) as Vec3 },
        { clip: 'look', start: 5.2, end: 6.5, target: towards([0, 0, 0.5], 192, 3).map((v, i) => (i === 1 ? 1.5 : v)) as Vec3 },
      ],
      { at: [0, 0, 0.5] },
    ),
    until: 7,
  },
  {
    name: 'archive-001-s06',
    row: 8,
    chars: [
      {
        character: 'ilse-maren',
        placement: {
          cast: 'lead',
          at: [0.4, 0, 1.6],
          holding: 'flashlight',
          actions: [walk(0, [[0.85, 0, -0.75]], 0.85), { clip: 'stare', start: 2.2, target: '@unit7.core' }],
        } as HarnessCharacter['placement'],
      },
      {
        character: 'jonah-okafor',
        placement: { cast: 'tech', at: [1.6, 0, -0.6], rotationY: -2.2, holding: 'flashlight', actions: [{ clip: 'look', start: 0, target: '@unit7.core' }] } as HarnessCharacter['placement'],
      },
    ],
    targets: { '@unit7.core': unit7Core() },
    until: 4.2,
  },
  {
    name: 'walk-type-walk',
    row: 9,
    chars: one([walk(0, [[0, 0, 1.0]]), { clip: 'type', start: 2.8, end: 5.0, target: [0, 1.0, 1.55] }, walk(5.4, [[0.8, 0, 2.6]])]),
    until: 8.5,
  },
  {
    name: 'recoil-startle',
    row: 9,
    chars: one(
      [
        { clip: 'recoil', start: 0.4, end: 2.2 },
        { clip: 'startle', start: 3.0, end: 4.6, target: [1.5, 1.6, 2.5] },
      ],
      { at: [0, 0, 0.5] },
    ),
    until: 5.5,
  },
  {
    name: 'walk-kneel-walk',
    row: 9,
    chars: one([walk(0, [[0, 0, 1.0]]), { clip: 'kneel', start: 2.6, end: 5.0, target: [0, 0.2, 1.6] }, walk(5.6, [[0, 0, 2.6]])]),
    until: 8.5,
  },
  { name: 'crouch', row: 9, chars: one([{ clip: 'crouch-inspect', start: 0.4, end: 3.0, target: [0, 0.1, 1.2] }], { at: [0, 0, 0.5] }), until: 4 },
  { name: 'walk-stare-layer', row: 9, chars: one([walk(0, [[0, 0, 3.0]]), { clip: 'stare', start: 0.8, end: 2.6, target: [1.5, 1.6, 2.0] }]), until: 6 },
  { name: 'tablet-carry', row: 9, chars: one([walk(0, [[0, 0, 2.8]], 0.9)], { holding: 'tablet' }), until: 6 },
  { name: 'proportions-1.50-0.85', row: 11, chars: one([walk(0, [[0.6, 0, 3.0]])], { character: variant('operator-hale', 1.5, 0.85) }), until: 6.5 },
  { name: 'proportions-1.95-1.05', row: 11, chars: one([walk(0, [[0.6, 0, 3.4]])], { character: variant('operator-hale', 1.95, 1.05) }), until: 6.5 },
  // steps (row 13, the extension): one foot on every tread, up and down, on the steps of three sets
  { name: 'platform-down', row: 13, chars: one([walk(0, [[0, 0, 1.2]])], { at: [0, 0.12, -1.5] }), until: 5 },
  { name: 'tiers-down', row: 13, envId: 'control-center', chars: one([walk(0, [[7.2, 0, -5.5]])], { at: [7.2, 0.7, 1.5], rotationY: Math.PI }), until: 11 },
  { name: 'tiers-up-long-boots', row: 13, envId: 'control-center', chars: one([walk(0, [[7.2, 0.7, 1.5]])], { at: [7.2, 0, -5.5], character: 'jonah-okafor' }), until: 11 },
  { name: 'telescope-up', row: 13, envId: 'observatory', chars: one([walk(0, [[0, 0.6, 1.62]])], { at: [0, 0, 4.6], rotationY: Math.PI }), until: 7 },
  { name: 'telescope-down', row: 13, envId: 'observatory', chars: one([walk(0, [[0, 0, 4.6]])], { at: [0, 0.6, 1.62] }), until: 7 },
  // runs (row 14, the extension): a flight in every step, from standing to standing and between two walks, with short and long legs
  { name: 'run-2.5', row: 14, envId: 'service-corridor', chars: one([{ ...walk(0, [[0, 0, -5]], 2.5), gait: 'run' }], { at: [0, 0, 3], rotationY: Math.PI }), until: 5.6 },
  {
    name: 'walk-run-walk',
    row: 14,
    envId: 'service-corridor',
    chars: one([{ ...walk(0, [[0, 0, 0.6], [0, 0, -7], [0, 0, -9.4]], 1.2), pace: [{ from: 0, speed: 2.5, gait: 'run' }, { from: 1, speed: 1.2 }] }], { at: [0, 0, 3], rotationY: Math.PI, character: 'mira-solberg' }), // prettier-ignore
    until: 8.4,
  },
  {
    name: 'run-3.0-long-legs',
    row: 14,
    envId: 'service-corridor',
    chars: one([{ ...walk(0, [[0, 0, -6]], 3), gait: 'run' }], { at: [0, 0, 3], rotationY: Math.PI, character: variant('operator-hale', 1.95, 1) }),
    until: 5.6,
  },
];
