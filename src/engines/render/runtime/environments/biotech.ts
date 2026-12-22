/**
 * Environment: biotech-lab — containment laboratory.
 *
 * Layout (metres): x ∈ [-6,6], z ∈ [-9,5], ceiling 3.2.
 *  - z ∈ [-9,-3]  containment zone behind a glass partition: three specimen tanks, biosafety cabinet,
 *                 incubators, centrifuge bench
 *  - z = -3       glass partition with a sliding airlock door (x ∈ [-0.7,0.7])
 *  - z ∈ [-3,5]   anteroom: analysis benches, microscope station, monitoring desk, gowning lockers
 * Light: cool clean ceiling panels; teal tank light; red containment alarm; amber airlock strobe.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, mesh, patchOutline } from '../geometry.js';
import { particleField } from '../atmosphere.js';
import { ceilingRig, doorway, duct, practicalLamp, room, windowPane } from '../kit/architecture.js';
import {
  biosafetyCabinet,
  centrifuge,
  controlDesk,
  drawMonitors,
  incubator,
  labBench,
  ledField,
  microscope,
  monitor,
  place,
  serverRack,
  sign,
  specimenTank,
  stool,
  toWorld,
} from '../kit/equipment.js';

const X: [number, number] = [-6, 6];
const Z: [number, number] = [-9, 5];
const H = 3.2;
const PZ = -3; // partition plane

const PRESETS: Record<string, Record<string, number>> = {
  clean: { power: 1, flicker: 0, emergency: 0, alarm: 0, tanks: 0.7, specimen: 0, screens: 1, signal: 0.2, airlock: 0, haze: 0.2 },
  night: { power: 0.15, flicker: 0, emergency: 0.3, alarm: 0, tanks: 0.9, specimen: 0, screens: 0.7, signal: 0.15, airlock: 0, haze: 0.35 },
  breach: { power: 0.45, flicker: 0.5, emergency: 0.8, alarm: 1, tanks: 1, specimen: 0.8, screens: 1, signal: 0.9, airlock: 0.6, haze: 0.8 },
  sealed: { power: 0, flicker: 0, emergency: 0.6, alarm: 0, tanks: 0.35, specimen: 0.2, screens: 0.25, signal: 0, airlock: 0, haze: 0.5 },
};

export function buildBiotech(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.clean;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`bio.${k}`, v);
  const rand = prng(ctx.payload.seed + 303);
  const params = ctx.shot.environment.params;
  const facility = String(params.facility ?? 'Halden Biosciences');
  const sample = String(params.sample ?? 'SAMPLE 04-B');
  const text = {
    station: facility,
    originYear: '',
    title: `${sample}  x400`,
    lines: [`${facility.toUpperCase()} — CONTAINMENT`, `${sample}: DIVISION LOG`, 'TANK 2  O2 18.2%  T 36.9', 'TANK 3  O2 18.0%  T 37.1', 'AIRLOCK  SEALED', 'NO PERSONNEL IN ZONE B'],
  };

  scene.background = new THREE.Color('#05070a');
  scene.fog = new THREE.FogExp2('#0c1214', 0.012);

  // ------------------------------------------------------------------ shell
  const wall = M.surface('cleanPanel', { key: 'bioWall' });
  // floor safety line around the partition
  const lineMat = () => M.plain('floorLine', { color: '#b38a2e', roughness: 0.5 });
  room(ctx, {
    x: X,
    z: Z,
    height: H,
    floor: M.surface('epoxyFloor'),
    ceiling: M.surface('cleanPanel', { key: 'bioCeil', color: '#c9cbc6' }),
    wall,
    skirting: M.plain('coving', { color: '#8d918c', roughness: 0.4 }),
    openings: [{ wall: 's', at: 9, width: 1.2, height: 2.2 }],
    floorTile: 3,
    ...(ctx.pinnedSet ? {} : { floorPatches: [{ material: lineMat(), outline: patchOutline(0, PZ + 0.35, 12, 0.08) }] }),
  });
  if (ctx.pinnedSet) scene.add(mesh(new THREE.PlaneGeometry(12, 0.08), lineMat(), [0, 0.002, PZ + 0.35], [-Math.PI / 2, 0, 0]));

  // glass partition with mullions, airlock frame and a sliding glass door
  const frameMat = M.surface('brushedSteel');
  for (const [x0, x1] of [
    [-6, -0.75],
    [0.75, 6],
  ] as const) {
    const w = x1 - x0;
    const n = Math.round(w / 1.3);
    for (let i = 0; i < n; i++) {
      const cx = x0 + ((i + 0.5) * w) / n;
      windowPane(ctx, frameMat, new THREE.Vector3(cx, 1.55, PZ + 0.05), 0, w / n - 0.02, 2.5, 0);
    }
    scene.add(bbox(w, 0.6, 0.12, wall, [(x0 + x1) / 2, H - 0.3, PZ], 0.01));
    scene.add(bbox(w, 0.28, 0.14, wall, [(x0 + x1) / 2, 0.14, PZ], 0.01));
  }
  scene.add(bbox(1.5, 0.6, 0.3, wall, [0, H - 0.3, PZ], 0.01));
  const airGlass = M.plain('airlockGlass', { color: '#9fb8bb', roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.22, depthWrite: false });
  const airlock = doorway(ctx, frameMat, airGlass, new THREE.Vector3(0, 0, PZ), 0, 1.4, 2.4, { sliding: true });
  const airSign = sign(ctx, ['AIRLOCK B', 'PPE LEVEL 3 BEYOND THIS POINT'], 1.2, 0.24, 'hazard');
  airSign.position.set(0, 2.72, PZ + 0.16);
  scene.add(airSign);
  const zoneSign = sign(ctx, ['CONTAINMENT ZONE B', facility.toUpperCase()], 1.6, 0.36, 'room');
  zoneSign.position.set(0, 2.6, Z[0] + 0.02);
  scene.add(zoneSign);
  // amber strobe above the airlock
  const strobe = mesh(new THREE.SphereGeometry(0.06, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.emissive('bioStrobe', palette.sodiumAmber, 0, '#3a2400'), [0.95, 2.62, PZ + 0.18], [Math.PI / 2, 0, 0]);
  scene.add(strobe);
  const strobeLight = new THREE.PointLight(palette.sodiumAmber, 0, 6, 1.8);
  strobeLight.position.set(0.95, 2.5, PZ + 0.5);
  scene.add(strobeLight);

  // ------------------------------------------------------------------ containment zone (z < PZ)
  const tanks = [-3.2, 0, 3.2].map((x, i) => {
    const tk = specimenTank(ctx, 0.42, 1.75, i + 1 + (ctx.payload.seed % 7));
    place(ctx, tk.group, [x, 0, -6.8]);
    return tk;
  });
  // tank plinth and service pipes along the back wall
  scene.add(ctx.shadows(bbox(10, 0.12, 1.6, M.surface('brushedSteel', { key: 'plinth' }), [0, 0.06, -6.8], 0.01)));
  const pipeMat = M.plain('pipeWhite', { color: '#c8cbc5', roughness: 0.35, metalness: 0.4 });
  for (const x of [-3.2, 0, 3.2]) {
    scene.add(ctx.shadows(bbox(0.08, H - 2.1, 0.08, pipeMat, [x, 2.1 + (H - 2.1) / 2, -6.8], 0.01)));
    scene.add(ctx.shadows(bbox(0.08, 0.08, 1.8, pipeMat, [x + 0.25, 0.5, -7.9], 0.01)));
  }
  duct(ctx, M.surface('brushedSteel', { key: 'duct' }), [-5.6, H - 0.3, -8.6], [5.6, H - 0.3, -8.6], 0.5, 0.3);
  const bsc = biosafetyCabinet(ctx);
  place(ctx, bsc.group, [-5.5, 0, -4.6], Math.PI / 2);
  place(ctx, incubator(ctx), [5.5, 0, -4.2], -Math.PI / 2);
  place(ctx, incubator(ctx), [5.5, 0, -5.0], -Math.PI / 2);
  const zbBench = labBench(ctx, 2.0, rand);
  place(ctx, zbBench, [5.45, 0, -7.6], -Math.PI / 2);
  place(ctx, centrifuge(ctx), [5.35, 0.94, -7.3], -Math.PI / 2);
  const tankMon = monitor(ctx, 'specimen', 0.62, 0.42, text, { depth: 0.05 });
  place(ctx, tankMon.group, [-1.6, 1.4, -5.85]);
  scene.add(ctx.shadows(bbox(0.06, 1.4, 0.06, frameMat, [-1.6, 0.7, -5.95], 0.005)));
  scene.add(ctx.shadows(bbox(0.4, 0.03, 0.3, frameMat, [-1.6, 0.13, -5.95], 0.005)));
  const monitors = [tankMon.handle];
  // hazard sign at the tanks
  const bioSign = sign(ctx, ['BIOHAZARD', 'DO NOT OPEN WITHOUT CLEARANCE'], 0.9, 0.3, 'hazard');
  bioSign.position.set(1.6, 1.6, -8.98);
  scene.add(bioSign);

  // ------------------------------------------------------------------ anteroom (z > PZ)
  const benchW = labBench(ctx, 3.0, rand);
  place(ctx, benchW, [-5.55, 0, 0.6], Math.PI / 2);
  place(ctx, microscope(ctx), [-5.3, 0.94, -0.2], Math.PI / 2);
  place(ctx, stool(ctx), [-4.5, 0, -0.2], -Math.PI / 2);
  const benchMid = labBench(ctx, 2.6, rand);
  place(ctx, benchMid, [-0.2, 0, 1.3]);
  place(ctx, benchMid.clone(), [-0.2, 0, 2.15], Math.PI);
  place(ctx, microscope(ctx), [0.6, 0.94, 1.55]);
  place(ctx, centrifuge(ctx), [-1.0, 0.94, 1.5]);
  place(ctx, stool(ctx), [0.6, 0, 2.6], Math.PI);
  // monitoring desk on the east wall: telemetry + specimen + terminal
  const desk = controlDesk(ctx, 2.6, ['telemetry', 'specimen', 'terminal'], text, { rand });
  place(ctx, desk.group, [5.4, 0, -0.6], -Math.PI / 2);
  monitors.push(...desk.monitors);
  place(ctx, stool(ctx), [4.4, 0, -1.45], -Math.PI / 2); // beside the middle of the desk, where an operator stands (story/worlds.ts)
  // server racks beside the desk
  const rackLeds: THREE.Vector3[] = [];
  for (const z of [1.5, 2.15]) {
    const r = serverRack(ctx, Math.round(z * 3));
    place(ctx, r.group, [5.55, 0, z], -Math.PI / 2);
    rackLeds.push(...toWorld(r.group, r.leds));
  }
  const leds = ledField(ctx, rackLeds, [palette.phosphorGreen, palette.sodiumAmber, '#7d9bc4'], ctx.payload.seed + 31);
  // gowning lockers + suits on hooks (south-west)
  const lockerMat = M.surface('cleanPanel', { key: 'locker', color: '#9aa4a6' });
  for (let i = 0; i < 4; i++) {
    const l = new THREE.Group();
    l.add(bbox(0.55, 1.95, 0.5, lockerMat, [0, 0.975, 0], 0.01));
    l.add(bbox(0.02, 0.2, 0.03, frameMat, [0.2, 1.1, 0.26], 0.004));
    for (let v = 0; v < 3; v++) l.add(bbox(0.3, 0.01, 0.005, M.plain('vent', { color: '#333' }), [0, 1.7 + v * 0.04, 0.252], 0.001));
    place(ctx, ctx.shadows(l), [-5.7, 0, 3.0 + i * 0.58 - 0.6], Math.PI / 2);
  }
  // hanging biosuits: simple draped shells (coveralls on hooks) by the airlock
  const suitMat = M.plain('hangingSuit', { color: '#b3b7af', roughness: 0.8 });
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 1.25, 14, 3), suitMat);
    body.position.y = 1.3;
    body.scale.z = 0.5;
    s.add(body);
    s.add(mesh(new THREE.SphereGeometry(0.16, 14, 10), M.plain('hood', { color: '#a9ada5', roughness: 0.6 }), [0, 2.0, 0]));
    s.add(mesh(new THREE.PlaneGeometry(0.2, 0.14), M.plain('suitVisor', { color: '#1a2228', roughness: 0.1, metalness: 0.5 }), [0, 2.0, 0.155]));
    for (const sx of [-1, 1]) s.add(mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.7, 8), suitMat, [sx * 0.24, 1.45, 0]));
    place(ctx, ctx.shadows(s), [-2.2 - i * 0.55, 0, PZ + 0.35]);
  }
  scene.add(bbox(1.9, 0.04, 0.06, frameMat, [-2.75, 2.22, PZ + 0.3], 0.004));

  // ------------------------------------------------------------------ lighting
  const anteFixtures: Array<[number, number]> = [];
  for (const x of [-3.5, 0, 3.5]) for (const z of [-1.4, 2.6]) anteFixtures.push([x, z]);
  const ante = ceilingRig(ctx, anteFixtures, H, { color: '#e9f2f6', panel: [0.6, 0.6], lightEvery: 1, shadows: 1, intensity: 22, haze: 0.006 });
  const zone = ceilingRig(
    ctx,
    [
      [-3.2, -5.2],
      [0, -5.2],
      [3.2, -5.2],
      [0, -7.8],
    ],
    H,
    { color: '#dbeef0', panel: [0.6, 0.6], lightEvery: 1, shadows: 1, intensity: 18 },
  );
  const emergency = [
    practicalLamp(ctx, [-5.85, 2.75, -1.0], palette.sodiumAmber, { range: 7 }),
    practicalLamp(ctx, [5.85, 2.75, -7.0], palette.sodiumAmber, { range: 7 }),
    practicalLamp(ctx, [5.85, 2.75, 3.6], palette.sodiumAmber, { range: 6 }),
  ];
  // containment alarm: rotating red beacons in the zone + red wash
  const beaconPos = new THREE.Vector3(-4.8, 2.9, -8.85);
  const beacon = mesh(
    new THREE.SphereGeometry(0.09, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    M.emissive('bioBeacon', palette.alarmRed, 0, '#300'),
    [beaconPos.x, beaconPos.y, beaconPos.z],
    [Math.PI / 2, 0, 0],
  );
  scene.add(beacon);
  const alarmSpot = new THREE.SpotLight(palette.alarmRed, 0, 16, 0.55, 0.6, 1.4);
  alarmSpot.position.copy(beaconPos).add(new THREE.Vector3(0, 0, 0.2));
  scene.add(alarmSpot, alarmSpot.target);
  const alarmFill = new THREE.PointLight(palette.alarmRed, 0, 12, 1.6);
  alarmFill.position.set(0, 2.6, -5.5);
  scene.add(alarmFill);
  const breachSign = new THREE.Group();
  const bsTex = sign(ctx, ['CONTAINMENT', 'BREACH'], 1.0, 0.36, 'emergency');
  const bsMat = bsTex.material as THREE.MeshStandardMaterial;
  bsMat.emissive = new THREE.Color('#ff4a3a');
  bsMat.emissiveMap = bsMat.map;
  bsMat.emissiveIntensity = 0;
  breachSign.add(bsTex);
  breachSign.position.set(3.2, 2.62, PZ + 0.16);
  scene.add(breachSign);
  const hemi = new THREE.HemisphereLight('#a8bcc4', '#1b1c1c', 0.1);
  scene.add(hemi);

  // ------------------------------------------------------------------ atmosphere
  const q = ctx.payload.quality.particles;
  const haze = particleField({
    count: Math.floor(900 * q),
    box: new THREE.Box3(new THREE.Vector3(X[0], 0, Z[0]), new THREE.Vector3(X[1], H, Z[1])),
    mode: 'dust',
    color: '#cfe8ea',
    size: 16,
    seed: ctx.payload.seed + 5,
    opacity: 0.35,
  });
  (haze.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(haze.points);

  // ------------------------------------------------------------------ update
  const c = ctx.controls;
  ctx.onUpdate((t) => {
    const power = c.get('bio.power');
    const flick = c.get('bio.flicker');
    const lvl = ante.update(t, power, flick);
    hemi.intensity = 0.08 + lvl * 0.55;
    zone.update(t + 3.1, power, flick);
    const em = c.get('bio.emergency');
    emergency.forEach((set, i) => set(em * (1 + fbm1(t * 2 + i, i + 9) * 0.08)));
    const tanksOn = c.get('bio.tanks');
    const spec = c.get('bio.specimen');
    tanks.forEach((tk, i) => tk.set(tanksOn, t, i === 1 ? spec : spec * 0.3));
    const screensOn = c.get('bio.screens');
    const signal = c.get('bio.signal');
    drawMonitors(monitors, t, screensOn, Math.max(signal, spec), c.get('post.glitch'));
    leds(t, screensOn, signal);
    bsc.set(0.3 + power * 0.7);
    airlock.set(c.get('bio.airlock'));
    const alarm = c.get('bio.alarm');
    const rot = t * Math.PI * 2 * 0.8;
    alarmSpot.intensity = alarm * 60;
    alarmSpot.target.position.set(beaconPos.x + 3 + Math.sin(rot) * 4, 0.8, beaconPos.z + 3 + Math.cos(rot) * 2.5);
    alarmFill.intensity = alarm * (1.5 + Math.max(0, Math.sin(rot)) * 3);
    (beacon.material as THREE.MeshStandardMaterial).emissiveIntensity = alarm * (3 + Math.max(0, Math.sin(rot)) * 6);
    bsMat.emissiveIntensity = alarm * (Math.sin(t * Math.PI * 2 * 1.2) > 0 ? 1.6 : 0.25);
    const airOpen = c.get('bio.airlock');
    const strobeOn = (airOpen > 0.02 || alarm > 0.1) && Math.sin(t * Math.PI * 2 * 1.5) > 0.6 ? 1 : 0;
    strobeLight.intensity = strobeOn * 4;
    (strobe.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.3 + strobeOn * 7;
    haze.update(t, c.get('bio.haze'), 0);
  });
}
