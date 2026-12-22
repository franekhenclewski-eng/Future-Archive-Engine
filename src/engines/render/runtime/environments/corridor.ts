/**
 * Environment: service-corridor — technical corridor with a side plant room.
 *
 * Layout (metres): corridor x ∈ [-1.6,1.6], z ∈ [-22,4], ceiling 3.0; pipes and trays on both upper walls,
 * bulkhead lamps every 3 m, a grating section with under-floor light (z ∈ [-11,-8.6]).
 * Side plant room (east): x ∈ [1.6,7], z ∈ [-11,-5], reached through a hinged door at z=-6.4: pumps,
 * valve manifold, electrical cabinets, gauges. Far end (z=-22): heavy pressure door.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, cylinder, mesh, patchOutline } from '../geometry.js';
import { lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { cableTray, ceilingRig, doorway, duct, grating, pipeRun, practicalLamp, room } from '../kit/architecture.js';
import { crate, drawMonitors, gasCylinders, monitor, place, sign, toolCart, workbench } from '../kit/equipment.js';
import { labelTexture } from '../textures.js';

const CX: [number, number] = [-1.6, 1.6];
const CZ: [number, number] = [-22, 4];
const H = 3.0;
const RX: [number, number] = [1.6, 7];
const RZ: [number, number] = [-11, -5];
/** The floor grating over its lit pit: centre z, and the outside of its frame (m). */
const GRATING = { z: -9.8, width: 3.06, depth: 2.26 };

const PRESETS: Record<string, Record<string, number>> = {
  normal: { power: 1, flicker: 0.05, emergency: 0.1, alarm: 0, steam: 0.15, door: 0.75, endDoor: 0, screens: 1, signal: 0.2, underfloor: 0.6 },
  failing: { power: 0.55, flicker: 0.7, emergency: 0.5, alarm: 0, steam: 0.6, door: 0.75, endDoor: 0, screens: 0.6, signal: 0.5, underfloor: 0.3 },
  emergency: { power: 0, flicker: 0, emergency: 1, alarm: 1, steam: 0.8, door: 1, endDoor: 0.15, screens: 0.3, signal: 0.8, underfloor: 0 },
  dark: { power: 0, flicker: 0, emergency: 0.25, alarm: 0, steam: 0.3, door: 0.4, endDoor: 0, screens: 0, signal: 0, underfloor: 0 },
};

export function buildCorridor(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.normal;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`cor.${k}`, v);
  const rand = prng(ctx.payload.seed + 505);
  const params = ctx.shot.environment.params;
  const level = String(params.level ?? 'LEVEL -2');
  const facility = String(params.facility ?? 'Meridian');

  scene.background = new THREE.Color('#020304');
  scene.fog = new THREE.FogExp2('#0a0c0d', 0.028);

  // ------------------------------------------------------------------ shells
  const lowerPaint = M.surface('paintLower');
  const upperPaint = M.surface('concreteWall', { key: 'corUpper', color: '#b0ad9f' });
  const floorMat = M.surface('darkConcrete', { key: 'corFloor', color: '#8a8c86' });
  const lineMat = () => M.plain('corLine', { color: '#b38a2e', roughness: 0.6 });
  const pinned = ctx.pinnedSet;
  room(ctx, {
    x: CX,
    z: CZ,
    height: H,
    floor: floorMat,
    ceiling: M.surface('darkConcrete', { key: 'corCeil' }),
    wall: upperPaint,
    lower: { material: lowerPaint, height: 1.2, rail: M.plain('rail', { color: '#2a2d2b', roughness: 0.5, metalness: 0.3 }) },
    openings: [
      { wall: 'e', at: -6.4 - CZ[0], width: 1.1, height: 2.15 },
      { wall: 'n', at: 1.6, width: 1.6, height: 2.3 },
      { wall: 'w', at: CZ[1] - -14, width: 1.0, height: 2.1 },
    ],
    floorTile: 3,
    // the painted lines along both walls, and the opening that the grating lies in, level with the floor
    ...(pinned
      ? {}
      : {
          floorPatches: [
            ...[-1.25, 1.25].map((x) => ({ material: lineMat(), outline: patchOutline(x, -9, 0.07, 26 - 2.6) })),
            { material: null, outline: patchOutline(0, GRATING.z, GRATING.width, GRATING.depth) },
          ],
        }),
  });
  room(ctx, {
    x: RX,
    z: RZ,
    height: 3.4,
    floor: M.surface('darkConcrete', { key: 'plantFloor', color: '#6f726d' }),
    ceiling: M.surface('darkConcrete', { key: 'corCeil' }),
    wall: M.surface('concreteWall', { key: 'plantWall', color: '#8d8b82' }),
    openings: [{ wall: 'w', at: RZ[1] - -6.4, width: 1.1, height: 2.15 }],
  });
  if (pinned) {
    const paint = lineMat();
    for (const x of [-1.25, 1.25]) scene.add(mesh(new THREE.PlaneGeometry(0.07, 26 - 2.6), paint, [x, 0.002, -9], [-Math.PI / 2, 0, 0]));
  }
  // grating section with under-floor light; the pinned film has it lying on the floor, 31 mm high
  const sunk = pinned ? 0 : 0.031;
  const gratingMat = M.plain('grating', { color: '#3c3f3e', roughness: 0.5, metalness: 0.7 });
  scene.add(mesh(new THREE.PlaneGeometry(3.1, 2.3), M.plain('pit', { color: '#050606', roughness: 1 }), [0, 0.004 - sunk, GRATING.z], [-Math.PI / 2, 0, 0]));
  grating(ctx, gratingMat, [0, 0.016 - sunk, GRATING.z], [3.0, 2.2], 0.045, { sides: !pinned });
  const underLight = new THREE.PointLight('#bfe0ff', 0, 4, 2);
  underLight.position.set(0, -0.1 - sunk, GRATING.z);
  scene.add(underLight);
  const underGlow = mesh(new THREE.PlaneGeometry(2.8, 2.0), M.emissive('underGlow', '#9fc4e8', 0), [0, 0.003 - sunk, GRATING.z], [-Math.PI / 2, 0, 0]);
  scene.add(underGlow);

  // doors
  const steel = M.surface('paintedMetal', { key: 'corDoor', color: '#5f6a64' });
  const frame = M.surface('paintedMetal', { key: 'corFrame', color: '#3b403d' });
  const plantLabel = labelTexture(512, 128, (g, w, h) => {
    g.fillStyle = '#d9d2c3';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#1a1d21';
    g.font = 'bold 56px "JetBrains Mono", monospace';
    g.fillText('PLANT 2B', 40, 84);
  });
  const sideDoor = doorway(ctx, frame, steel, new THREE.Vector3(CX[1], 0, -6.4), -Math.PI / 2, 1.1, 2.15, { window: true, label: plantLabel });
  const endDoor = doorway(ctx, frame, M.surface('hazardYellow'), new THREE.Vector3(1.6 + CX[0], 0, CZ[0]), 0, 1.6, 2.3, { sliding: true });
  // pressure door detail: wheel + bars, hazard frame
  const wheel = mesh(new THREE.TorusGeometry(0.22, 0.025, 8, 28), M.plain('wheel', { color: '#2d2f2e', metalness: 0.7, roughness: 0.35 }), [0, 1.2, 0.06]);
  endDoor.group.children[3]?.add(wheel);
  doorway(ctx, frame, steel, new THREE.Vector3(CX[0], 0, -14), Math.PI / 2, 1.0, 2.1, {}).set(0);
  const endSign = sign(ctx, ['PRESSURE DOOR 4', 'KEEP CLEAR · SEALS AUTOMATICALLY'], 1.5, 0.3, 'hazard');
  endSign.position.set(0, 2.62, CZ[0] + 0.02);
  scene.add(endSign);
  const levelSign = sign(ctx, [level, `${facility.toUpperCase()} · SERVICE CORRIDOR C`], 1.4, 0.3, 'room');
  levelSign.position.set(CX[0] + 0.01, 2.2, 0.5);
  levelSign.rotation.y = Math.PI / 2;
  scene.add(levelSign);
  const exitSign = sign(ctx, ['EXIT  →'], 0.5, 0.16, 'emergency');
  (exitSign.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#9ff0b8');
  (exitSign.material as THREE.MeshStandardMaterial).emissiveMap = (exitSign.material as THREE.MeshStandardMaterial).map;
  (exitSign.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.8;
  exitSign.position.set(CX[0] + 0.02, 2.55, -14);
  exitSign.rotation.y = Math.PI / 2;
  scene.add(exitSign);

  // ------------------------------------------------------------------ services along the corridor
  const pipeGrey = M.plain('pipeGrey', { color: '#6d726f', roughness: 0.45, metalness: 0.6 });
  const pipeGreen = M.plain('pipeGreen', { color: '#3c5a46', roughness: 0.5, metalness: 0.4 });
  const pipeRed = M.plain('pipeRed', { color: '#6c2a24', roughness: 0.5, metalness: 0.4 });
  const pipeInsul = M.plain('pipeInsul', { color: '#b7b2a4', roughness: 0.9 });
  pipeRun(ctx, [pipeGrey, pipeGreen, pipeInsul], [CX[0] + 0.2, 2.45, CZ[1] - 0.1], [CX[0] + 0.2, 2.45, CZ[0] + 0.1], { count: 3, spacing: 0.15, radius: 0.05, valves: 3 });
  pipeRun(ctx, [pipeRed, pipeGrey], [CX[1] - 0.18, 2.6, CZ[1] - 0.1], [CX[1] - 0.18, 2.6, CZ[0] + 0.1], { count: 2, spacing: 0.16, radius: 0.06, valves: 2 });
  cableTray(
    ctx,
    M.plain('tray', { color: '#7a7f80', metalness: 0.7, roughness: 0.4 }),
    M.plain('cable', { color: palette.rubber, roughness: 0.55 }),
    [0.4, H - 0.15, CZ[1] - 0.1],
    [0.4, H - 0.15, CZ[0] + 0.1],
    0.4,
  );
  duct(ctx, M.surface('brushedSteel', { key: 'corDuct' }), [-0.55, H - 0.22, CZ[1]], [-0.55, H - 0.22, CZ[0]], 0.5, 0.3);
  // wall equipment: electrical boxes, fire hose reel, gauges
  const boxMat = M.surface('paintedMetal', { key: 'ebox', color: '#7b807a' });
  for (let z = 1; z > CZ[0] + 2; z -= 3.7 + rand() * 1.2) {
    const side = rand() > 0.5 ? 1 : -1;
    const g = new THREE.Group();
    g.add(bbox(0.5, 0.65, 0.18, boxMat, [0, 0, 0], 0.01));
    g.add(bbox(0.02, 0.12, 0.03, M.plain('handle', { color: '#9a9a92', metalness: 0.9, roughness: 0.3 }), [0.18, 0, 0.1], 0.004));
    g.position.set(side * (1.6 - 0.09), 1.5, z);
    g.rotation.y = (-side * Math.PI) / 2;
    scene.add(ctx.shadows(g));
  }
  const hose = new THREE.Group();
  hose.add(cylinder(0.32, 0.12, M.plain('hoseRed', { color: '#8a2a20', roughness: 0.5 }), [0, 0, 0], 24).rotateX(Math.PI / 2));
  hose.add(mesh(new THREE.TorusGeometry(0.24, 0.04, 8, 24), M.plain('hose', { color: '#a99c78', roughness: 0.8 }), [0, 0, 0.07]));
  hose.position.set(CX[0] + 0.1, 1.5, -11.5);
  hose.rotation.y = Math.PI / 2;
  scene.add(ctx.shadows(hose));
  place(ctx, crate(ctx, [1.0, 0.6, 0.6], 'MERIDIAN'), [CX[0] + 0.4, 0, -17], 0.08);
  place(ctx, crate(ctx, [0.7, 0.5, 0.5], undefined, '#4f4a3e'), [CX[0] + 0.4, 0.6, -17.1], -0.1);
  place(ctx, toolCart(ctx, rand), [CX[1] - 0.45, 0, -3.2], -Math.PI / 2 + 0.2);

  // ------------------------------------------------------------------ plant room
  const pumpMat = M.plain('pumpBlue', { color: '#2f4a5e', roughness: 0.4, metalness: 0.5 });
  for (const [x, z] of [
    [4.0, -9.6],
    [5.6, -9.6],
  ] as const) {
    const pump = new THREE.Group();
    pump.add(bbox(1.1, 0.12, 0.6, M.surface('rustSteel'), [0, 0.06, 0], 0.01));
    pump.add(cylinder(0.24, 0.55, pumpMat, [-0.15, 0.4, 0], 24).rotateZ(Math.PI / 2));
    pump.add(cylinder(0.2, 0.42, pumpMat, [0.32, 0.42, 0], 24));
    pump.add(cylinder(0.08, 1.8, pipeGrey, [0.32, 1.4, 0], 12));
    pump.add(mesh(new THREE.TorusGeometry(0.14, 0.014, 6, 20), pipeRed, [0.32, 0.95, 0.12]));
    place(ctx, ctx.shadows(pump), [x, 0, z]);
  }
  pipeRun(ctx, [pipeGrey, pipeGreen, pipeRed, pipeInsul], [RX[0] + 0.3, 2.7, RZ[0] + 0.25], [RX[1] - 0.1, 2.7, RZ[0] + 0.25], { count: 4, spacing: 0.16, radius: 0.055, valves: 2 });
  // valve manifold on the east wall with gauges
  const gaugeTex = labelTexture(128, 128, (g, w) => {
    g.fillStyle = '#e8e2d0';
    g.beginPath();
    g.arc(w / 2, w / 2, w / 2 - 4, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#222';
    g.lineWidth = 4;
    g.stroke();
    g.fillStyle = '#a0302a';
    g.fillRect(w * 0.62, w * 0.25, 18, 6);
  });
  const needles: THREE.Object3D[] = [];
  for (let i = 0; i < 5; i++) {
    const z = -9.6 + i * 0.8;
    scene.add(ctx.shadows(cylinder(0.05, 1.4, pipeGrey, [RX[1] - 0.25, 1.4, z], 12)));
    const wheel2 = mesh(new THREE.TorusGeometry(0.12, 0.014, 6, 20), pipeRed, [RX[1] - 0.42, 1.15, z], [0, Math.PI / 2, 0]);
    scene.add(wheel2);
    scene.add(mesh(new THREE.CircleGeometry(0.08, 28), new THREE.MeshStandardMaterial({ map: gaugeTex, roughness: 0.3 }), [RX[1] - 0.33, 1.7, z], [0, -Math.PI / 2, 0]));
    const pivot = new THREE.Group();
    pivot.position.set(RX[1] - 0.325, 1.7, z);
    pivot.rotation.y = -Math.PI / 2;
    pivot.add(mesh(new THREE.BoxGeometry(0.004, 0.06, 0.002), M.plain('needle', { color: '#111' }), [0, 0.03, 0]));
    scene.add(pivot);
    needles.push(pivot);
  }
  // electrical cabinets on the south wall + control panel monitor
  for (let i = 0; i < 4; i++) {
    const cab = new THREE.Group();
    cab.add(bbox(0.8, 2.0, 0.45, M.surface('paintedMetal', { key: 'elec', color: '#8a8e86' }), [0, 1.0, 0], 0.012));
    cab.add(bbox(0.03, 0.2, 0.04, M.plain('handle', { color: '#9a9a92', metalness: 0.9, roughness: 0.3 }), [0.3, 1.1, 0.24], 0.005));
    const warn = sign(ctx, ['400 V'], 0.25, 0.1, 'hazard');
    warn.position.set(0, 1.6, 0.226);
    cab.add(warn);
    place(ctx, ctx.shadows(cab), [2.6 + i * 0.85, 0, RZ[1] - 0.28], Math.PI);
  }
  const panel = monitor(ctx, 'telemetry', 0.6, 0.4, { station: facility, originYear: '', title: 'PUMP HALL 2B' }, { depth: 0.08 });
  place(ctx, panel.group, [RX[1] - 0.06, 1.35, -6.2], -Math.PI / 2);
  place(ctx, workbench(ctx, 1.8, rand), [4.6, 0, RZ[0] + 0.45]);
  place(ctx, gasCylinders(ctx, 3), [RX[0] + 0.5, 0, -10.6], 0);

  // ------------------------------------------------------------------ lighting
  const strips: Array<[number, number]> = [];
  for (let z = 2.5; z > CZ[0]; z -= 3.2) strips.push([0.2, z]);
  const fluo = ceilingRig(ctx, strips, H, { color: '#e6efe9', panel: [0.14, 1.2], lightEvery: 1, shadows: 1, intensity: 26, angle: 1.25, haze: 0.012 });
  const plantRig = ceilingRig(
    ctx,
    [
      [3.4, -8],
      [5.4, -8],
    ],
    3.4,
    { color: '#e9e4d6', panel: [0.14, 1.2], lightEvery: 1, shadows: 1, intensity: 26, angle: 1.3 },
  );
  const emLamps: Array<(l: number) => void> = [];
  for (let z = 0.5; z > CZ[0]; z -= 5.4) emLamps.push(practicalLamp(ctx, [CX[1] - 0.12, 2.25, z], palette.sodiumAmber, { range: 6, key: `corEm${z}` }));
  emLamps.push(practicalLamp(ctx, [RX[1] - 0.15, 2.6, -5.6], palette.sodiumAmber, { range: 6 }));
  // rotating alarm beacons above the end door and in the plant room
  const beacons = [new THREE.Vector3(-0.9, 2.72, CZ[0] + 0.14), new THREE.Vector3(RX[0] + 0.2, 2.9, -8.2)].map((p, i) => {
    const dome = mesh(new THREE.SphereGeometry(0.08, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.emissive(`corBeacon${i}`, palette.alarmRed, 0, '#300'), [p.x, p.y, p.z], [Math.PI / 2, 0, 0]);
    scene.add(dome);
    const spot = new THREE.SpotLight(palette.alarmRed, 0, 18, 0.5, 0.6, 1.3);
    spot.position.copy(p);
    scene.add(spot, spot.target);
    const fill = new THREE.PointLight(palette.alarmRed, 0, 8, 1.6);
    fill.position.copy(p).add(new THREE.Vector3(0, -0.3, 0.5));
    scene.add(fill);
    return { p, dome, spot, fill };
  });
  // light spill from the plant room into the corridor through the door
  const spill = lightCone(3.2, 1.0, '#e9e4d6', 0);
  spill.position.set(CX[1] + 0.6, 2.2, -6.4);
  spill.rotation.z = 1.0;
  scene.add(spill);
  const hemi = new THREE.HemisphereLight('#8a96a0', '#151413', 0.05);
  scene.add(hemi);

  // ------------------------------------------------------------------ steam + dust
  const q = ctx.payload.quality.particles;
  const steam = particleField({
    count: Math.floor(700 * q),
    box: new THREE.Box3(new THREE.Vector3(-1.5, 1.4, -13.5), new THREE.Vector3(0.2, 2.9, -11)),
    mode: 'dust',
    color: '#e6ecef',
    size: 60,
    seed: ctx.payload.seed + 8,
    opacity: 0.22,
  });
  const dust = particleField({
    count: Math.floor(900 * q),
    box: new THREE.Box3(new THREE.Vector3(CX[0], 0, CZ[0]), new THREE.Vector3(RX[1], H, CZ[1])),
    mode: 'dust',
    color: '#ffe8c8',
    size: 16,
    seed: ctx.payload.seed + 9,
    opacity: 0.4,
  });
  for (const f of [steam, dust]) {
    (f.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
    scene.add(f.points);
  }

  const c = ctx.controls;
  ctx.onUpdate((t) => {
    const power = c.get('cor.power');
    const flick = c.get('cor.flicker');
    const lvl = fluo.update(t, power, flick);
    plantRig.update(t + 2, power, flick * 0.5);
    setConeOpacity(spill, lvl * c.get('cor.door') * 0.05);
    hemi.intensity = 0.05 + lvl * 0.45;
    const em = c.get('cor.emergency');
    emLamps.forEach((set, i) => set(em * (1 + fbm1(t * 2 + i, i + 21) * 0.08)));
    sideDoor.set(c.get('cor.door'));
    endDoor.set(c.get('cor.endDoor'));
    const under = c.get('cor.underfloor');
    underLight.intensity = under * 3;
    (underGlow.material as THREE.MeshStandardMaterial).emissiveIntensity = under * 1.2;
    const alarm = c.get('cor.alarm');
    beacons.forEach((b, i) => {
      const rot = t * Math.PI * 2 * 0.85 + i;
      b.spot.intensity = alarm * 60;
      b.spot.target.position.set(b.p.x + Math.sin(rot) * 3, 0.5, b.p.z + Math.cos(rot) * 3 + (i === 0 ? 3 : 0));
      b.fill.intensity = alarm * (1.5 + Math.max(0, Math.sin(rot)) * 3);
      (b.dome.material as THREE.MeshStandardMaterial).emissiveIntensity = alarm * (3 + Math.max(0, Math.sin(rot)) * 6);
    });
    const signal = c.get('cor.signal');
    drawMonitors([panel.handle], t, c.get('cor.screens'), signal, c.get('post.glitch'));
    needles.forEach((n, i) => (n.rotation.x = -0.7 + (0.3 + signal * 0.8) * (0.7 + 0.3 * fbm1(t * 3 + i * 4, i))));
    steam.update(t * 1.8, c.get('cor.steam'), 0);
    dust.update(t, 0.5 + em * 0.3, 0);
  });
}
