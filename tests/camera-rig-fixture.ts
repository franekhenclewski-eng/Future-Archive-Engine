/**
 * The camera-rig matrix fixture (X11; shared with tests/continuity-runtime.test.ts): six one-second lab-interior shots,
 * one per rig type of the spec (static, dolly, orbit, track, crane, pov), with two cast members. Built in memory: never
 * an archive spec and never written to disk as a project.
 */
import { parseProductionSpec, type CameraRig, type ProductionSpec, type ShotSpec } from '../src/core/schema.js';

export const RIGS = ['static', 'dolly', 'orbit', 'track', 'crane', 'pov'] as const;
export type RigType = (typeof RIGS)[number];
const BEATS = ['hook', 'setup', 'development', 'escalation', 'climax', 'resolution'] as const;
/** The still: the middle frame of a one-second shot at 30 fps (the track shot's walk is under way). */
export const FRAME = 15;

/** Where the cast stands: the researcher walks in the track shot only, the operator stands for the pov shot. */
export const RESEARCHER_AT: [number, number, number] = [1.2, 0, 1.6];
export const OPERATOR_AT: [number, number, number] = [-0.6, 0, -0.4];

export const CAMERAS: Record<RigType, { size: ShotSpec['camera']['size']; lens: number; rig: CameraRig; subject: 'researcher' | 'operator' }> = {
  static: { size: 'medium-wide', lens: 32, rig: { type: 'static', position: [2.6, 1.5, 4.6], target: [0.8, 1.1, 1.4] }, subject: 'researcher' },
  dolly: {
    size: 'medium-wide',
    lens: 32,
    rig: { type: 'dolly', from: { position: [2.9, 1.6, 4.9], target: [0.8, 1.1, 1.4] }, to: { position: [2.4, 1.5, 4.2], target: [0.8, 1.1, 1.4] }, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  orbit: {
    size: 'medium-wide',
    lens: 32,
    rig: { type: 'orbit', center: RESEARCHER_AT, radius: 2.6, height: 1.5, fromAngle: 20, toAngle: 50, targetHeight: 1.1, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  track: { size: 'medium-wide', lens: 32, rig: { type: 'track', subject: 'researcher', offset: [0.4, 1.5, 2.6], targetOffset: [0, 1.2, 0], lag: 0.15 }, subject: 'researcher' },
  crane: {
    size: 'medium-wide',
    lens: 30,
    rig: { type: 'crane', from: { position: [2.4, 0.8, 4.6], target: [0.9, 1.0, 1.4] }, to: { position: [2.7, 2.2, 4.8], target: [0.8, 1.2, 1.4] }, easing: 'easeInOutSine' },
    subject: 'researcher',
  },
  pov: { size: 'pov', lens: 24, rig: { type: 'pov', subject: 'researcher', lookAt: '@operator.head' }, subject: 'operator' },
};

/** The fixture: six one-second shots in the lab, one per rig type, the same cast and light in each. */
export function rigMatrixSpec(): ProductionSpec {
  const shots = RIGS.map((rig, i) => {
    const cam = CAMERAS[rig];
    const walk = rig === 'track' ? [{ clip: 'walk', start: 0, path: [[-0.8, 0, 1.6]], speed: 1 }] : [];
    return {
      id: `S0${i + 1}`,
      beat: BEATS[i],
      duration: 1,
      description: `Camera-rig matrix: the ${rig} rig.`,
      environment: { template: 'lab-interior', params: {} },
      props: [],
      characters: [
        { cast: 'researcher', at: RESEARCHER_AT, rotationY: -Math.PI / 2 + 0.35, holding: 'none', expression: 'neutral', actions: walk },
        { cast: 'operator', at: OPERATOR_AT, rotationY: 1.0, holding: 'none', expression: 'neutral', actions: [] },
      ],
      camera: { size: cam.size, lens: cam.lens, rig: cam.rig, handheld: 0, roll: 0, dof: 'off' },
      lighting: { preset: 'work', exposure: 1 },
      audio: { ambience: ['lab-room-tone'], footsteps: false },
    };
  });
  return parseProductionSpec({
    schemaVersion: 1,
    id: 'testbed-camera-rig-matrix',
    archiveNumber: 999,
    title: 'Testbed Camera Rig Matrix',
    topic: 'Test fixture: one shot per camera rig type',
    logline: 'Two crew members in the lab, filmed once by every camera rig. A test fixture, not a film.',
    format: { width: 1080, height: 1920, fps: 30, minDuration: 5, maxDuration: 45 },
    concept: { title: 'Testbed Camera Rig Matrix', premise: 'Every rig once.', hook: 'Six cameras.', twist: 'One room.', ending: 'The stills are checked.' },
    setting: { location: 'Signal laboratory (procedural)', era: '2031', description: 'The lab-interior environment template.' },
    cast: [
      { id: 'researcher', character: 'researcher-hb04', role: 'Researcher' },
      { id: 'operator', character: 'operator-ops11', role: 'Operator' },
    ],
    voice: { provider: 'kokoro', voice: 'af_heart' },
    music: { cue: 'quiet-hours', seed: 9 },
    seed: 999,
    shots,
  });
}
