import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIGHTING_RIGS, LOOK_PRESETS, ROOMS, lighting, looks, lookIssues, refOf, resolveRig, rigOutsideRoom, type LightingRig } from '../src/core/look/index.js';
import { FLOORS } from '../src/engines/render/library/floors.js';
import { loadTestbed } from '../src/pipeline/reference-library.js';
import type { ShotSpec } from '../src/core/schema.js';

type V = [number, number, number];
/** The rig's placed lights (not the sun: a direction, no place) for a subject at `at`, seen along +z. */
const placed = (rig: LightingRig, at: V = [0, 0, 0]) => resolveRig(rig, at, [at[0], at[1] + 1.5, at[2] + 4]).filter((l) => l.type !== 'directional');
const lowest = Math.min(...Object.values(ROOMS).flatMap((rs) => rs.map((r) => r.height)));
/** from the middle of the narrowest room to its wall; placed() looks along the room */
const narrowest = Math.min(...Object.values(ROOMS).flatMap((rs) => rs.map((r) => Math.min(r.x[1] - r.x[0], r.z[1] - r.z[0]) / 2)));
/** outside the lowest and narrowest room: a wall blocks only a light that casts shadows (rect fills do not, in either renderer) */
const outsideRooms = (l: ReturnType<typeof placed>[number]) => l.position[1] >= lowest || (l.castShadow && Math.abs(l.position[0]) >= narrowest);
const newest = [...new Set(LIGHTING_RIGS.map((r) => r.id))].map((id) => lighting.latest(id)!);

describe('rigs and rooms', () => {
  it("the rooms are the set builders' own boxes", () => {
    const src = (f: string) => fs.readFileSync(`src/engines/render/runtime/environments/${f}.ts`, 'utf8');
    const box = (r: { x: number[]; z: number[] }) => `x ∈ [${r.x.join(',')}], z ∈ [${r.z.join(',')}]`;
    for (const [set, file] of Object.entries({ 'lab-interior': 'lab', 'biotech-lab': 'biotech', 'control-center': 'control', 'service-corridor': 'corridor' })) {
      const code = src(file);
      const [main, side] = ROOMS[set];
      expect(Number(/^const H = ([\d.]+);/m.exec(code)?.[1]), set).toBe(main.height);
      expect(code.replaceAll('−', '-'), set).toContain(box(main));
      if (side) {
        expect(code).toContain(`const RX: [number, number] = [${side.x.join(', ')}];`);
        expect(code).toContain(`const RZ: [number, number] = [${side.z.join(', ')}];`);
        expect(code).toMatch(new RegExp(`x: RX,\\s*z: RZ,\\s*height: ${side.height},`));
      }
    }
    expect(Object.keys(ROOMS).length).toBe(4);
  });

  it('every light of the newest version of every rig stands inside the lowest and narrowest room', () => {
    expect([lowest, narrowest]).toEqual([3, 1.6]);
    for (const rig of newest)
      for (const l of placed(rig)) {
        expect(l.position[1], `${refOf(rig)} ${l.role}`).toBeGreaterThan(0);
        // 0.1 m for the fixtures that hang from the ceiling
        expect(l.position[1], `${refOf(rig)} ${l.role}`).toBeLessThan(lowest - 0.1);
        expect(outsideRooms(l), `${refOf(rig)} ${l.role}`).toBe(false);
      }
    // the raised floors (tiers, platforms) lift the rig with its subject
    for (const [set, rooms] of Object.entries(ROOMS))
      for (const level of FLOORS[set]?.levels ?? [])
        for (const rig of newest) for (const l of placed(rig, [0, level.y, 0])) expect(l.position[1], `${set} ${level.name}: ${refOf(rig)} ${l.role}`).toBeLessThan(rooms[0].height);
  });

  it('1.1.0 moves the 1.0.0 lights outside that room, with the same light on the subject', () => {
    const outside = LIGHTING_RIGS.filter((r) => r.version === '1.0.0').flatMap((r) =>
      placed(r)
        .filter(outsideRooms)
        .map((l) => `${r.id} ${l.role}`),
    );
    expect(outside).toEqual(['laboratory key', 'laboratory rim', 'industrial key', 'emergency key', 'warm-interior rim', 'high-contrast key', 'low-key key']);
    const moved: string[] = [];
    for (const rig of LIGHTING_RIGS.filter((r) => r.version === '1.1.0')) {
      const old = lighting.require(`${rig.id}@1.0.0`);
      expect({ ...rig, version: '', description: '', lights: [] }).toEqual({ ...old, version: '', description: '', lights: [] });
      rig.lights.forEach((l, i) => {
        const o = old.lights[i];
        if (JSON.stringify(l) === JSON.stringify(o)) return;
        moved.push(`${rig.id} ${l.role}`);
        expect({ ...l, elevation: 0, distance: 0, angle: 0, radius: 0 }).toEqual({ ...o, elevation: 0, distance: 0, angle: 0, radius: 0 });
        // the lit circle at the subject and the apparent size of the source stay
        const circle = (x: typeof l) => x.distance * Math.tan((x.angle! * Math.PI) / 180);
        expect(Math.abs(circle(l) / circle(o) - 1), `${rig.id} ${l.role}`).toBeLessThan(0.03);
        expect(Math.abs(l.radius! / l.distance / (o.radius! / o.distance) - 1), `${rig.id} ${l.role}`).toBeLessThan(0.15);
      });
    }
    // and the two rims of backlight-rim, which a figure near a wall lost in Cycles (S08 below)
    expect(moved).toEqual([...outside, 'backlight-rim rim', 'backlight-rim rim']);
  });

  it('1.2.0 looks are their 1.1.0 with the 1.1.0 rig, and the newest look of every id uses the newest rig', () => {
    const v12 = LOOK_PRESETS.filter((l) => l.version === '1.2.0');
    expect(v12.map((l) => l.id).sort()).toEqual(['emergency-alert', 'industrial-dust', 'lab-clean', 'low-key-mystery', 'noir-contrast', 'rim-silhouette', 'warm-interior']);
    for (const l of v12) {
      const old = looks.require(`${l.id}@1.1.0`);
      expect(l.lighting).toBe(old.lighting.replace('@1.0.0', '@1.1.0'));
      expect(l.dependencies).toEqual([l.lighting, l.atmosphere, l.camera, l.grade]);
      expect({ ...l, version: '', description: '', lighting: '', dependencies: [] }).toEqual({ ...old, version: '', description: '', lighting: '', dependencies: [] });
    }
    for (const id of new Set(LOOK_PRESETS.map((l) => l.id))) {
      const rig = looks.latest(id)!.lighting;
      if (rig) expect(rig, id).toBe(refOf(lighting.latest(rig.split('@')[0])!));
    }
  });
});

describe('validator: a rig light outside the room', () => {
  const cinematic = loadTestbed('testbed-cinematic-reference');
  const matrix = loadTestbed('testbed-lighting-matrix');
  const outside = (shot: ShotSpec, look: ShotSpec['look']) => lookIssues('testbed-x', undefined, [{ ...shot, look }]).warnings.filter((w) => /Cycles blocks it/.test(w));
  const of = (spec: typeof cinematic, id: string) => spec.shots.find((s) => s.id === id)!;

  it('names the light, the distance and the side', () => {
    expect(outside(of(matrix, 'S04'), { lighting: 'emergency@1.0.0' })).toEqual([
      expect.stringMatching(/^shot S04: emergency@1\.0\.0 puts its key light 0\.57 m above the ceiling of lab-interior: Cycles blocks it, Three\.js does not/),
    ]);
    expect(outside(of(cinematic, 'S05'), { preset: 'emergency-alert@1.1.0' })[0]).toMatch(/key light 0\.97 m above the ceiling of biotech-lab/);
    expect(outside(of(cinematic, 'S11'), { preset: 'industrial-dust@1.1.0' })[0]).toMatch(/key light 1\.34 m above the ceiling of service-corridor/);
    expect(outside(of(cinematic, 'S04'), { preset: 'low-key-mystery@1.1.0' })[0]).toMatch(/key light 0\.69 m outside the east wall of service-corridor/);
    expect(outside(of(cinematic, 'S08'), { preset: 'rim-silhouette@1.1.0' })[0]).toMatch(/rim light 0\.83 m outside the west wall of control-center/);
  });

  it('is silent for a rig inside the room, an open set and a light that casts no shadow', () => {
    expect(outside(of(matrix, 'S01'), { lighting: 'laboratory@1.0.0' })).toEqual([]);
    expect(outside(of(matrix, 'S04'), { lighting: 'emergency@1.1.0' })).toEqual([]);
    expect(outside(of(cinematic, 'S10'), { preset: 'emergency-alert@1.1.0' })).toEqual([]);
    // the fill 0.4 m from the west wall stands behind it, but no renderer shadows a rect light
    const shot = of(matrix, 'S01');
    const near = { ...shot, characters: [{ ...shot.characters[0], at: [-4.6, 0, 1.2] as V }] };
    const rig = lighting.require('laboratory@1.0.0');
    expect(resolveRig(rig, [-4.6, 0, 1.2], [1.6, 1.4, 4.2]).some((l) => l.type === 'rect' && !l.castShadow)).toBe(true);
    expect(rigOutsideRoom(rig, undefined, near).every((l) => l.role !== 'fill')).toBe(true);
  });

  it('places the rig from the first frame of every camera rig, and says nothing when an anchor decides', () => {
    const rig = lighting.require('emergency@1.0.0');
    const shot = of(matrix, 'S04');
    const at: V = [0, 0, 0];
    const by = (camera: unknown, subject?: V | string, characters = [{ cast: 'a', at }]) =>
      rigOutsideRoom(rig, subject, { environment: { template: 'lab-interior' }, camera: { rig: camera as never }, characters }).map((l) => l.side);
    const up = ['above the ceiling'];
    expect(by({ type: 'dolly', from: { position: [0, 1, 3], target: at }, to: { position: [0, 1, 2], target: at } })).toEqual(up);
    expect(by({ type: 'orbit', center: at, radius: 2, height: 1, fromAngle: 0, toAngle: 90 })).toEqual(up);
    expect(by({ type: 'track', subject: 'a', offset: [2, 1.6, 0] })).toEqual(up);
    expect(by(shot.camera.rig, undefined, [])).toEqual(up);
    expect(by({ type: 'orbit', center: at, radius: 2, height: 1, fromAngle: 0, toAngle: 90 }, undefined, [])).toEqual(up);
    expect(by(shot.camera.rig, 'bench')).toEqual([]);
    expect(by({ type: 'static', position: 'door', target: at })).toEqual([]);
    expect(by({ type: 'pov', subject: 'a', lookAt: at })).toEqual([]);
  });
});
