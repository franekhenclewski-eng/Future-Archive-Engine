/**
 * Environment: control-center — monitoring / mission control room.
 *
 * Layout (metres): x ∈ [-8,8], z ∈ [-10,6], ceiling 4.5.
 *  - north wall (z=-10): curved monitor wall (6×3 panels) around a large central map display
 *  - three tiers of operator desks facing north: row A z=-5 (floor), row B z=-2 (+0.35), row C z=1 (+0.7)
 *  - entrance in the south wall (x=2, z=6, on the top tier), supervisor position on row C centre
 * Light: dim recessed downlights, desk task lights, the monitor wall as the key light; red alert wash.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import type { Vec3 } from '../../../../core/schema.js';
import { clockLines } from '../../../../core/clock.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, mesh, worldPlane } from '../geometry.js';
import { particleField } from '../atmosphere.js';
import { ceilingRig, doorway, practicalLamp, railing, room, stairs } from '../kit/architecture.js';
import { controlDesk, drawMonitors, ledField, monitor, monitorWall, place, serverRack, sign, stool, toWorld, type MonitorHandle } from '../kit/equipment.js';
import { createScreen } from '../screens.js';
import { CONTROL_DESKS, CONTROL_EDGES, CONTROL_TIERS, CONTROL_TIER_LEAD, controlSteps } from '../../library/floors.js';

const X: [number, number] = [-8, 8];
const Z: [number, number] = [-10, 6];
const H = 4.5;
/** The entrance in the south wall, on the top tier, and behind it the passage people come from (floors.ts, "entrance landing"). */
const DOOR = { x: 2, y: CONTROL_TIERS[CONTROL_TIERS.length - 1].y, width: 1.6, height: 2.1 };
// the tiers are floor data shared with the validator (library/floors.ts)
export { CONTROL_TIERS };

const PRESETS: Record<string, Record<string, number>> = {
  operations: { power: 0.7, screens: 1, wall: 1, signal: 0.3, alarm: 0, emergency: 0, countdown: -1, haze: 0.2 },
  night: { power: 0.2, screens: 0.85, wall: 0.8, signal: 0.2, alarm: 0, emergency: 0.15, countdown: -1, haze: 0.3 },
  alert: { power: 0.35, screens: 1, wall: 1, signal: 1, alarm: 1, emergency: 0.5, countdown: -1, haze: 0.45 },
  blackout: { power: 0, screens: 0.15, wall: 0.1, signal: 0, alarm: 0, emergency: 0.8, countdown: -1, haze: 0.5 },
};

export function buildControlCenter(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.operations;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`ctl.${k}`, v);
  const rand = prng(ctx.payload.seed + 404);
  const params = ctx.shot.environment.params;
  const centre = String(params.centre ?? 'Northern Array Control');
  const target = String(params.target ?? 'SECTOR 7 / LIVE');
  const text = { station: centre, originYear: String(params.originYear ?? '2031'), title: target };

  scene.background = new THREE.Color('#020304');
  scene.fog = new THREE.FogExp2('#06090c', 0.018);

  // ------------------------------------------------------------------ shell
  const acoustic = M.surface('darkConcrete', { key: 'ctlWall', color: '#7d848a' });
  room(ctx, {
    x: X,
    z: Z,
    height: H,
    floor: M.surface('carpetTile'),
    ceiling: M.surface('ceiling', { key: 'ctlCeil', color: '#55585a' }),
    wall: acoustic,
    lower: { material: M.surface('facadePanel', { key: 'ctlLower', color: '#3b4146' }), height: 1.1, rail: M.plain('ctlRail', { color: '#1b1e21', roughness: 0.4, metalness: 0.6 }) },
    openings: [{ wall: 's', at: X[1] - DOOR.x, width: DOOR.width, height: DOOR.height, sill: DOOR.y }],
    floorTile: 4,
  });
  // the entrance on the top tier; it stands open in a shot in which someone comes through it
  const leaf = M.surface('paintedMetal', { key: 'ctlDoor', color: '#4a5258' });
  const door = doorway(ctx, M.surface('brushedSteel'), leaf, new THREE.Vector3(DOOR.x, DOOR.y, Z[1]), Math.PI, DOOR.width, DOOR.height, { sliding: true });
  door.set(ctx.action.some((p) => Math.abs(p.x - DOOR.x) < 1 && p.z > Z[1] - 1) ? 1 : 0);
  for (const [pos, rot, w, h] of [
    [[0, 0, 2.1], [-Math.PI / 2, 0, 0], DOOR.width, 3.8],
    [[0, DOOR.height, 2.1], [Math.PI / 2, 0, 0], DOOR.width, 3.8],
    [[-DOOR.width / 2, DOOR.height / 2, 2.1], [0, Math.PI / 2, 0], 3.8, DOOR.height],
    [[DOOR.width / 2, DOOR.height / 2, 2.1], [0, -Math.PI / 2, 0], 3.8, DOOR.height],
    [[0, DOOR.height / 2, 4], [0, Math.PI, 0], DOOR.width, DOOR.height],
  ] as Array<[Vec3, Vec3, number, number]>) {
    const side = mesh(worldPlane(w, h, 2), acoustic, [DOOR.x + pos[0], DOOR.y + pos[1], Z[1] + pos[2]], rot);
    side.receiveShadow = true;
    scene.add(side);
  }

  // tiers: raised floor platforms with edge strips, railings and steps
  const tierMat = M.surface('carpetTile', { key: 'tier' });
  const edgeMat = M.plain('tierEdge', { color: '#1c1f22', roughness: 0.4, metalness: 0.5 });
  const stripMat = M.emissive('tierStrip', '#7d9bc4', 0.6);
  for (let i = 1; i < CONTROL_TIERS.length; i++) {
    const { z, y } = CONTROL_TIERS[i];
    const z0 = z - CONTROL_TIER_LEAD;
    const depth = Z[1] - z0;
    const plat = mesh(new THREE.BoxGeometry(16, y, depth), tierMat, [0, y / 2, z0 + depth / 2]);
    plat.receiveShadow = true;
    scene.add(plat);
    // (the sets of the pinned films, ctx.pinnedSet, have the edge across the aisles too, and steps 27 cm deep that end 5 cm in front of it)
    for (const [x0, x1] of ctx.pinnedSet ? [[-8, 8]] : CONTROL_EDGES) scene.add(bbox(x1 - x0, 0.04, 0.06, edgeMat, [(x0 + x1) / 2, y, z0 + 0.03], 0.004));
    scene.add(mesh(new THREE.BoxGeometry(16, 0.015, 0.01), stripMat, [0, y - 0.06, z0 - 0.002]));
    // steps at both aisles
    for (const f of controlSteps(i)) stairs(ctx, edgeMat, ctx.pinnedSet ? { ...f, pinned: true } : f);
    railing(
      ctx,
      M.plain('ctlRailing', { color: '#2b2f33', roughness: 0.35, metalness: 0.7 }),
      [
        [-6.6, y, z0 + 0.08],
        [6.6, y, z0 + 0.08],
      ],
      0.95,
    );
  }

  // ------------------------------------------------------------------ monitor wall (north)
  const monitors: MonitorHandle[] = [];
  const wallKinds = ['telemetry', 'radar', 'spectrum', 'map', 'telemetry', 'scope', 'starcam', 'terminal', 'radar'] as const;
  for (const side of [-1, 1]) {
    const mw = monitorWall(ctx, 3, 3, 1.2, 0.7, [...wallKinds].slice(side < 0 ? 0 : 3).concat(wallKinds.slice(0, 3)) as never, text, 0.5);
    mw.group.position.set(side * 4.9, 0.9, Z[0] + 0.35);
    mw.group.rotation.y = -side * 0.22;
    scene.add(mw.group);
    monitors.push(...mw.monitors);
  }
  // main display: large map in a frame
  const main = createScreen('map', [1024, 576], text);
  const mainW = 5.4;
  const mainH = 3.04;
  scene.add(ctx.shadows(bbox(mainW + 0.2, mainH + 0.2, 0.12, M.plain('mainBezel', { color: '#0e1012', roughness: 0.5 }), [0, 0.9 + mainH / 2, Z[0] + 0.12], 0.02)));
  scene.add(mesh(new THREE.PlaneGeometry(mainW, mainH), main.material, [0, 0.9 + mainH / 2, Z[0] + 0.185]));
  const wallWash = new THREE.SpotLight('#9fb6d6', 0, 22, 1.1, 1, 1.4);
  wallWash.position.set(0, 2.4, Z[0] + 0.6);
  wallWash.target.position.set(0, 0.6, 2);
  scene.add(wallWash, wallWash.target);
  const centreSign = sign(ctx, [centre.toUpperCase()], 3.2, 0.28, 'room');
  centreSign.position.set(0, 4.25, Z[0] + 0.02);
  scene.add(centreSign);

  // ------------------------------------------------------------------ operator desks
  const deskKinds: Array<Array<'telemetry' | 'radar' | 'terminal' | 'map' | 'spectrum' | 'scope'>> = [
    ['telemetry', 'radar', 'terminal'],
    ['map', 'telemetry', 'spectrum'],
    ['terminal', 'scope', 'telemetry'],
  ];
  const taskLights: THREE.SpotLight[] = [];
  const stools = ctx.objects.flatMap(({ name, shape }) => (name === 'stool' && 'disc' in shape ? [shape.disc] : [])); // two of each desk, in this order
  CONTROL_TIERS.forEach(({ z, y }, row) => {
    CONTROL_DESKS[row].forEach((cx, i) => {
      const d = controlDesk(ctx, 3.2, deskKinds[(row + i) % 3], text, { rand });
      // desk front (local +Z, operator side) faces south: operators sit south of the desk looking north
      place(ctx, d.group, [cx, y, z], 0);
      monitors.push(...d.monitors);
      for (const [sx, sz] of stools.splice(0, 2)) place(ctx, stool(ctx), [sx, y, sz], Math.PI + (rand() - 0.5) * 0.6);
      if (cx === 0 || row === 1) {
        const l = new THREE.SpotLight('#ffd7a3', 0, 4, 0.8, 0.9, 2);
        l.position.set(cx, y + 2.3, z + 0.3);
        l.target.position.set(cx, y + 0.8, z - 0.1);
        scene.add(l, l.target);
        taskLights.push(l);
      }
    });
  });

  // racks along the west wall, a supervisor phone bank on the east wall
  const rackLeds: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i++) {
    const r = serverRack(ctx, i);
    place(ctx, r.group, [X[0] + 0.45, 0, -8.6 + i * 0.65], Math.PI / 2);
    rackLeds.push(...toWorld(r.group, r.leds));
  }
  const leds = ledField(ctx, rackLeds, [palette.phosphorGreen, '#7d9bc4', palette.sodiumAmber], ctx.payload.seed + 41);
  const eastMon = monitor(ctx, 'radar', 0.9, 0.9, text, { depth: 0.08 });
  place(ctx, eastMon.group, [X[1] - 0.06, 1.3, -6.5], -Math.PI / 2);
  monitors.push(eastMon.handle);
  const clockMon = monitor(ctx, 'terminal', 1.4, 0.4, { ...text, lines: [...clockLines(params.clock), `${centre.toUpperCase()}`] }, { depth: 0.06 });
  place(ctx, clockMon.group, [0, 4.0 - 0.4, Z[0] + 0.25]);
  monitors.push(clockMon.handle);

  // ------------------------------------------------------------------ lighting
  const fixtures: Array<[number, number]> = [];
  for (const x of [-5, -1.7, 1.7, 5]) for (const z of [-6, -2.5, 1, 4.5]) fixtures.push([x, z]);
  const down = ceilingRig(ctx, fixtures, H, { color: '#e8e4da', panel: [0.35, 0.35], lightEvery: 2, shadows: 1, intensity: 48, angle: 0.95 });
  const emergency = [
    practicalLamp(ctx, [X[0] + 0.12, 3.2, 3], palette.sodiumAmber, { range: 9 }),
    practicalLamp(ctx, [X[1] - 0.12, 3.2, -2], palette.sodiumAmber, { range: 9 }),
    practicalLamp(ctx, [DOOR.x, 3.1, Z[1] - 0.12], palette.sodiumAmber, { range: 7 }),
  ];
  const alertLights = [-6, 6].map((x) => {
    const l = new THREE.PointLight(palette.alarmRed, 0, 14, 1.5);
    l.position.set(x, 3.8, -4);
    scene.add(l);
    const dome = mesh(new THREE.SphereGeometry(0.1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.emissive(`ctlAlert${x}`, palette.alarmRed, 0, '#300'), [x, H - 0.02, -4], [Math.PI, 0, 0]);
    scene.add(dome);
    return { l, dome };
  });
  const hemi = new THREE.HemisphereLight('#8193a8', '#121314', 0.06);
  scene.add(hemi);

  const q = ctx.payload.quality.particles;
  const haze = particleField({
    count: Math.floor(1000 * q),
    box: new THREE.Box3(new THREE.Vector3(X[0], 0, Z[0]), new THREE.Vector3(X[1], H, Z[1])),
    mode: 'dust',
    color: '#c8d6ea',
    size: 16,
    seed: ctx.payload.seed + 6,
    opacity: 0.32,
  });
  (haze.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(haze.points);

  // ------------------------------------------------------------------ update
  const c = ctx.controls;
  ctx.onUpdate((t) => {
    const power = c.get('ctl.power');
    down.update(t, power, 0);
    const screensOn = c.get('ctl.screens');
    const wallOn = c.get('ctl.wall');
    const signal = c.get('ctl.signal');
    const glitch = c.get('post.glitch');
    drawMonitors(monitors, t, screensOn, signal, glitch, c.get('ctl.countdown', -1));
    main.draw({ t, activity: wallOn, signal, countdown: -1, glitch });
    wallWash.intensity = wallOn * 14;
    taskLights.forEach((l) => (l.intensity = (0.25 + power * 0.75) * screensOn * 3));
    leds(t, screensOn, signal);
    const em = c.get('ctl.emergency');
    emergency.forEach((set, i) => set(em * (1 + fbm1(t * 2 + i, i + 3) * 0.06)));
    const alarm = c.get('ctl.alarm');
    const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 0.7);
    alertLights.forEach(({ l, dome }) => {
      l.intensity = alarm * (1 + pulse * 5);
      (dome.material as THREE.MeshStandardMaterial).emissiveIntensity = alarm * (2 + pulse * 6);
    });
    stripMat.emissiveIntensity = 0.15 + power * 0.6;
    hemi.intensity = 0.06 + power * 0.4;
    haze.update(t, c.get('ctl.haze'), 0);
  });
}
