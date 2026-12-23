/**
 * Environment: research-platform — offshore research platform deck, night, rain.
 *
 * Layout (metres): main deck y = 0, x ∈ [-12,12], z ∈ [-14,10]; open sea 16 m below.
 *  - lab module (two storeys) at the back: x ∈ [-11,-1], z ∈ [-14,-8], door at x -6, stairs along its east end up to the walkway of the upper level
 *  - deck crane on a pedestal at (8, 0, -9), boom over the sea to the east
 *  - deployment A-frame at the south edge (x 0, z 9.2) holding an instrument probe on a winch cable
 *  - comms mast with dish at (-9, 0, 6); railings on all open edges
 * Light: sodium floodlights on poles, red obstruction lights, cold diffuse moonlight through overcast,
 * lit module windows; optional lightning flashes (rig.lightning).
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, cylinder, levelFloor, mesh, patchOutline, tube, worldBox, worldPlane } from '../geometry.js';
import { glowSprite, lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { doorway, pipeRun, railing, stairs } from '../kit/architecture.js';
import { crate, gasCylinders, place, sign, toolCart } from '../kit/equipment.js';
import { skyDome } from '../kit/sky.js';
import { labelTexture } from '../textures.js';
import { RIG_STAIRS, RIG_WALKWAY } from '../../library/floors.js';

const DX: [number, number] = [-12, 12];
const DZ: [number, number] = [-14, 10];
const SEA = -16;

/** Yellow paint on the deck: centre x, z, width and depth. The walkway, then the box of the deployment zone at the A-frame. */
const WALKWAY_LINES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, -6.5, 22, 0.12],
  [0, 7.6, 22, 0.12],
  [-0.5, 0.5, 0.12, 14],
];
const ZONE_LINES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 6.6, 4, 0.15],
  [0, 9.8, 4, 0.15],
  [-2, 8.2, 0.15, 3.2],
  [2, 8.2, 0.15, 3.2],
];

const PRESETS: Record<string, Record<string, number>> = {
  night: { rain: 0.6, wind: 0.5, sea: 0.5, floods: 1, beacon: 1, windowLight: 1, probe: 0, alarm: 0, lightning: 0, signal: 0 },
  storm: { rain: 1, wind: 1, sea: 1, floods: 0.85, beacon: 1, windowLight: 0.8, probe: 0, alarm: 0, lightning: 0, signal: 0 },
  calm: { rain: 0, wind: 0.15, sea: 0.25, floods: 1, beacon: 1, windowLight: 1, probe: 0, alarm: 0, lightning: 0, signal: 0 },
  blackout: { rain: 0.7, wind: 0.6, sea: 0.7, floods: 0, beacon: 0.4, windowLight: 0, probe: 0, alarm: 1, lightning: 0, signal: 0 },
};

function sea(ctx: BuildContext) {
  const size = 600;
  const seg = 110;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const base = Float32Array.from(pos.array as Float32Array);
  const mat = new THREE.MeshStandardMaterial({ color: '#0a1418', roughness: 0.26, metalness: 0.45 });
  const m = new THREE.Mesh(geo, mat);
  m.position.y = SEA;
  m.receiveShadow = false;
  ctx.scene.add(m);
  const waves: Array<[number, number, number, number, number]> = [
    // dirX, dirZ, wavelength, amplitude, speed
    [1, 0.3, 38, 1.0, 1.1],
    [0.6, 1, 21, 0.55, 1.4],
    [-0.4, 1, 11, 0.3, 1.9],
    [1, -0.7, 6.5, 0.14, 2.6],
  ];
  return (t: number, height: number) => {
    for (let i = 0; i < pos.count; i++) {
      const x = base[i * 3];
      const z = base[i * 3 + 2];
      let y = 0;
      for (const [dx, dz, L, A, s] of waves) {
        const k = (Math.PI * 2) / L;
        const n = Math.hypot(dx, dz);
        y += A * Math.sin(((dx * x + dz * z) / n) * k + t * s);
      }
      pos.setY(i, y * height * 1.6);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  };
}

/** Lattice column (four legs + bracing) between two heights. */
function lattice(ctx: BuildContext, mat: THREE.Material, base: [number, number, number], h: number, w: number) {
  const g = new THREE.Group();
  g.position.set(...base);
  const legs = [
    [-w / 2, -w / 2],
    [w / 2, -w / 2],
    [w / 2, w / 2],
    [-w / 2, w / 2],
  ];
  for (const [x, z] of legs) g.add(cylinder(0.05, h, mat, [x, h / 2, z], 6));
  const n = Math.max(2, Math.round(h / 1.2));
  for (let k = 0; k < n; k++) {
    for (let e = 0; e < 4; e++) {
      const [ax, az] = legs[e];
      const [bx, bz] = legs[(e + 1) % 4];
      const y0 = (k * h) / n;
      const y1 = ((k + 1) * h) / n;
      g.add(tube([new THREE.Vector3(ax, y0, az), new THREE.Vector3(bx, y1, bz)], 0.022, mat, 2));
    }
  }
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

export function buildPlatform(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.night;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`rig.${k}`, v);
  const rand = prng(ctx.payload.seed + 707);
  const params = ctx.shot.environment.params;
  const platform = String(params.platform ?? 'Halvard Deep');

  scene.fog = new THREE.FogExp2('#0d141b', 0.018);
  const sky = skyDome(ctx, { top: '#05080d', horizon: '#18222d', clouds: 1, cloudColor: '#141b23', stars: 0 });
  const updateSea = sea(ctx);

  // ------------------------------------------------------------------ deck + substructure
  const deckMat = M.surface('deckSteel', { repeat: [1, 1] });
  const yellow = () => M.plain('deckYellow', { color: '#b38a2e', roughness: 0.6 });
  if (ctx.pinnedSet) {
    const deck = mesh(worldPlane(DX[1] - DX[0], DZ[1] - DZ[0], 3), deckMat, [0, 0, (DZ[0] + DZ[1]) / 2], [-Math.PI / 2, 0, 0]);
    deck.receiveShadow = true;
    scene.add(deck);
  } else
    scene.add(
      levelFloor({
        x: DX,
        z: DZ,
        tile: 3,
        material: deckMat,
        patches: [...WALKWAY_LINES, ...ZONE_LINES].map(([x, z, w, d]) => ({ material: yellow(), outline: patchOutline(x, z, w, d) })),
      }),
    );
  // wet-deck sheen: a glossy coat over the deck (rain), modulated by rig.rain
  const wet = new THREE.MeshStandardMaterial({ color: '#000000', roughness: 0.08, metalness: 0.0, transparent: true, opacity: 0, depthWrite: false });
  scene.add(mesh(new THREE.PlaneGeometry(DX[1] - DX[0], DZ[1] - DZ[0]), wet, [0, 0.004, (DZ[0] + DZ[1]) / 2], [-Math.PI / 2, 0, 0]));
  const rust = M.surface('rustSteel');
  scene.add(ctx.shadows(mesh(worldBox(24.4, 1.2, 24.4, 3, 0.02), rust, [0, -0.62, -2])));
  // legs down to the sea
  for (const x of [-10, 10]) for (const z of [-12, 8]) scene.add(ctx.shadows(cylinder(0.9, 18, rust, [x, -9.6, z], 24)));
  if (ctx.pinnedSet) {
    const paint = yellow();
    const lines = (list: typeof WALKWAY_LINES) => list.map(([x, z, w, d]) => mesh(new THREE.PlaneGeometry(w, d), paint, [x, 0.003, z], [-Math.PI / 2, 0, 0]));
    scene.add(...lines(WALKWAY_LINES), new THREE.Group().add(...lines(ZONE_LINES)));
  }

  // railings on the open edges
  const railMat = M.plain('rigRail', { color: '#a89a52', roughness: 0.5, metalness: 0.5 });
  railing(ctx, railMat, [
    [DX[0] + 0.1, 0, DZ[0] + 6],
    [DX[0] + 0.1, 0, DZ[1] - 0.1],
    [-2.2, 0, DZ[1] - 0.1],
  ]);
  railing(ctx, railMat, [
    [2.2, 0, DZ[1] - 0.1],
    [DX[1] - 0.1, 0, DZ[1] - 0.1],
    [DX[1] - 0.1, 0, DZ[0] + 0.1],
    [-0.8, 0, DZ[0] + 0.1],
  ]);

  // ------------------------------------------------------------------ lab module (two storeys)
  const panel = M.surface('stationPanel', { key: 'rigModule', color: '#c9c6bc' });
  const grey = M.surface('stationGrey');
  const mod = new THREE.Group();
  mod.add(mesh(worldBox(10, 3, 6, 3, 0.06), panel, [-6, 1.5, -11]));
  mod.add(mesh(worldBox(10, 3, 6, 3, 0.06), panel, [-6, 4.6, -11]));
  mod.add(mesh(worldBox(10.3, 0.2, 6.3, 3, 0.03), grey, [-6, 3.05, -11]));
  mod.add(mesh(worldBox(10.3, 0.25, 6.3, 3, 0.03), grey, [-6, 6.2, -11]));
  ctx.shadows(mod);
  scene.add(mod);
  const winMats: THREE.MeshStandardMaterial[] = [];
  for (let level = 0; level < 2; level++)
    for (let i = 0; i < 5; i++) {
      if (level === 0 && i === 2) continue; // door position
      const x = -10 + i * 2;
      const y = 1.8 + level * 3.1;
      const lit = rand() > 0.35 || (level === 0 && i === 1);
      const gm = lit
        ? new THREE.MeshStandardMaterial({ color: '#2a1a08', emissive: palette.sodiumAmber, emissiveIntensity: 0, roughness: 0.3 })
        : M.plain('rigWinDark', { color: '#0b1016', roughness: 0.08, metalness: 0.4 });
      scene.add(bbox(1.2, 0.85, 0.1, grey, [x, y, -7.97], 0.02));
      scene.add(mesh(new THREE.PlaneGeometry(1.05, 0.7), gm, [x, y, -7.91]));
      if (lit) winMats.push(gm);
    }
  const modDoor = doorway(ctx, grey, M.surface('paintedMetal', { key: 'rigDoor', color: '#6b6f68' }), new THREE.Vector3(-6, 0, -7.95), 0, 1.0, 2.1, { window: true });
  const doorLight = new THREE.PointLight(palette.sodiumAmber, 0, 6, 1.8);
  doorLight.position.set(-6, 2.4, -7.4);
  scene.add(doorLight);
  scene.add(mesh(new THREE.BoxGeometry(0.4, 0.12, 0.15), M.emissive('rigDoorLamp', palette.sodiumAmber, 0), [-6, 2.45, -7.85]));
  const modSign = sign(ctx, [`${platform.toUpperCase()}`, 'LAB MODULE 2 · ACCESS'], 1.8, 0.36, 'room');
  modSign.position.set(-8.5, 2.6, -7.94);
  scene.add(modSign);
  // the walkway of the upper level and the stairs that arrive at its front edge, where its railing is open
  stairs(ctx, M.plain('stair', { color: '#5b5f5c', roughness: 0.6, metalness: 0.5 }), RIG_STAIRS);
  const { x: walkX, z: walkZ, y: walkY } = RIG_WALKWAY;
  scene.add(ctx.shadows(bbox(walkX[1] - walkX[0], 0.08, walkZ[1] - walkZ[0], grey, [(walkX[0] + walkX[1]) / 2, walkY - 0.04, (walkZ[0] + walkZ[1]) / 2], 0.01)));
  railing(ctx, railMat, [
    [walkX[0] + 0.05, walkY, walkZ[0] + 0.1],
    [walkX[0] + 0.05, walkY, walkZ[1] - 0.05],
    [RIG_STAIRS.base[0] - RIG_STAIRS.width / 2 - 0.03, walkY, walkZ[1] - 0.05],
  ]);
  railing(ctx, railMat, [
    [walkX[1] - 0.03, walkY, walkZ[1] - 0.05],
    [walkX[1] - 0.03, walkY, walkZ[0] + 0.1],
  ]);
  pipeRun(ctx, [M.plain('pipeYellow', { color: '#8a7432', roughness: 0.5, metalness: 0.4 }), rust], [-0.9, 0.4, -13.6], [11.5, 0.4, -13.6], { count: 3, spacing: 0.2, radius: 0.08, valves: 2 });

  // ------------------------------------------------------------------ crane
  const craneMat = M.surface('hazardYellow');
  const crane = new THREE.Group();
  crane.position.set(8, 0, -9);
  crane.add(cylinder(1.0, 4.5, craneMat, [0, 2.25, 0], 24));
  const slew = new THREE.Group();
  slew.position.y = 4.5;
  crane.add(slew);
  slew.add(mesh(worldBox(3.0, 2.2, 2.6, 2, 0.05), craneMat, [0, 1.1, -0.4]));
  slew.add(mesh(new THREE.PlaneGeometry(1.0, 0.8), M.plain('cabGlass', { color: '#0c1318', roughness: 0.05, metalness: 0.5 }), [0, 1.4, 0.91]));
  const boom = new THREE.Group();
  boom.position.set(0, 1.4, 0.6);
  boom.rotation.x = -0.95;
  slew.add(boom);
  const boomLen = 20;
  for (const s of [-1, 1]) for (const yy of [-0.35, 0.35]) boom.add(cylinder(0.08, boomLen, craneMat, [s * 0.5, boomLen / 2, yy], 8));
  for (let k = 0; k < 16; k++) {
    const y = (k / 16) * boomLen;
    boom.add(tube([new THREE.Vector3(-0.5, y, 0.35), new THREE.Vector3(0.5, y + boomLen / 32, -0.35)], 0.03, craneMat, 2));
    boom.add(tube([new THREE.Vector3(0.5, y, 0.35), new THREE.Vector3(-0.5, y + boomLen / 32, 0.35)], 0.03, craneMat, 2));
  }
  const tipLight = mesh(new THREE.SphereGeometry(0.12, 10, 8), M.emissive('craneTip', palette.alarmRed, 0), [0, boomLen + 0.1, 0]);
  boom.add(tipLight);
  slew.rotation.y = 0.9;
  ctx.shadows(crane);
  scene.add(crane);

  // ------------------------------------------------------------------ deployment A-frame + probe
  const aMat = M.surface('hazardYellow', { key: 'aframe' });
  const aFrame = new THREE.Group();
  aFrame.position.set(0, 0, 9.2);
  for (const s of [-1, 1]) {
    const leg = cylinder(0.12, 5.4, aMat, [s * 1.8, 2.6, 0.4], 12);
    leg.rotation.x = 0.28;
    aFrame.add(leg);
  }
  aFrame.add(cylinder(0.14, 3.9, aMat, [0, 5.2, 1.15], 12).rotateZ(Math.PI / 2));
  aFrame.add(cylinder(0.25, 0.3, M.plain('sheave', { color: '#2b2d2e', metalness: 0.7, roughness: 0.4 }), [0, 4.95, 1.15], 20).rotateX(Math.PI / 2));
  ctx.shadows(aFrame);
  scene.add(aFrame);
  const probe = new THREE.Group();
  const probeBody = M.surface('anodizedDark', { key: 'probe' });
  probe.add(cylinder(0.32, 1.6, probeBody, [0, 0.8, 0], 24));
  probe.add(mesh(new THREE.SphereGeometry(0.32, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), probeBody, [0, 1.6, 0]));
  probe.add(mesh(new THREE.ConeGeometry(0.32, 0.4, 24), probeBody, [0, -0.2, 0], [Math.PI, 0, 0]));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    probe.add(bbox(0.02, 0.6, 0.25, M.surface('brushedSteel'), [Math.sin(a) * 0.38, 0.4, Math.cos(a) * 0.38], 0.004).rotateY(a));
  }
  const probeLamp = mesh(new THREE.SphereGeometry(0.05, 10, 8), M.emissive('probeLamp', palette.phosphorGreen, 0), [0, 1.95, 0]);
  probe.add(probeLamp);
  const stripe = labelTexture(512, 64, (g, w, h) => {
    g.fillStyle = '#b38a2e';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#151515';
    g.font = 'bold 44px "JetBrains Mono", monospace';
    g.fillText(`${platform.toUpperCase()} · P-3`, 20, 48);
  });
  probe.add(mesh(new THREE.CylinderGeometry(0.325, 0.325, 0.18, 24, 1, true), new THREE.MeshStandardMaterial({ map: stripe, roughness: 0.6 }), [0, 1.1, 0]));
  ctx.shadows(probe);
  scene.add(probe);
  const cableMat = M.plain('winchCable', { color: '#1a1a1a', roughness: 0.5, metalness: 0.6 });
  const cable = mesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 6), cableMat);
  scene.add(cable);
  const cradle = new THREE.Group();
  cradle.add(bbox(1.2, 0.3, 1.2, M.surface('rustSteel', { key: 'cradle' }), [0, 0.15, 0], 0.02));
  for (const s of [-1, 1]) cradle.add(bbox(0.08, 0.6, 1.0, aMat, [s * 0.45, 0.45, 0], 0.01));
  place(ctx, ctx.shadows(cradle), [0, 0, 7.6]);

  // ------------------------------------------------------------------ mast + dish, deck clutter
  const mastMat = M.plain('rigMast', { color: '#9a9c98', metalness: 0.6, roughness: 0.5 });
  lattice(ctx, mastMat, [-9, 0, 6], 14, 0.9);
  const mastLight = mesh(new THREE.SphereGeometry(0.12, 10, 8), M.emissive('rigMastBeacon', palette.alarmRed, 0), [-9, 14.2, 6]);
  scene.add(mastLight);
  const dish = new THREE.Group();
  dish.position.set(-9, 9.5, 6.6);
  dish.add(mesh(new THREE.SphereGeometry(1.0, 28, 10, 0, Math.PI * 2, 0, 0.6), M.plain('dish', { color: '#cfd0cb', roughness: 0.4, side: THREE.DoubleSide }), [0, 0, 0], [-Math.PI / 2 - 0.5, 0, 0]));
  scene.add(ctx.shadows(dish));
  place(ctx, crate(ctx, [1.6, 1.0, 1.0], 'FRAGILE · SENSORS', '#3f4a52'), [6.5, 0, 2.2], 0.3);
  place(ctx, crate(ctx, [1.2, 0.8, 0.8], undefined, '#4b5142'), [7.6, 0, 3.6], -0.2);
  place(ctx, crate(ctx, [1.0, 0.7, 0.7], 'P-4'), [6.8, 1.0, 2.3], 0.25);
  place(ctx, gasCylinders(ctx, 4), [11.3, 0, -3], -Math.PI / 2);
  place(ctx, toolCart(ctx, rand), [2.6, 0, 6.2], 0.6);
  // cable reel
  const reel = new THREE.Group();
  reel.add(cylinder(0.9, 0.08, rust, [-0.6, 0.95, 0], 28).rotateZ(Math.PI / 2));
  reel.add(cylinder(0.9, 0.08, rust, [0.6, 0.95, 0], 28).rotateZ(Math.PI / 2));
  reel.add(cylinder(0.6, 1.15, M.plain('reelCable', { color: '#1d1f20', roughness: 0.5 }), [0, 0.95, 0], 28).rotateZ(Math.PI / 2));
  reel.add(bbox(1.6, 0.15, 1.4, rust, [0, 0.07, 0], 0.01));
  place(ctx, ctx.shadows(reel), [4.2, 0, 8.0], 0.1);

  // ------------------------------------------------------------------ lights
  const floods: Array<{ l: THREE.SpotLight; lamp: THREE.Mesh; cone: THREE.Mesh }> = [];
  const sms = ctx.payload.quality.shadowMapSize;
  for (const [x, z, tx, tz, shadow] of [
    [-11.5, 9.5, -2, 4, true],
    [11.5, 9.5, 2, 5, false],
    [11.5, -6, 4, 0, false],
    [-0.8, -7.8, -2, 2, false],
  ] as const) {
    const h = 6;
    scene.add(ctx.shadows(cylinder(0.08, h, mastMat, [x, h / 2, z], 8)));
    const l = new THREE.SpotLight(palette.sodiumAmber, 0, 32, 0.65, 0.7, 1.4);
    l.position.set(x, h, z);
    l.target.position.set(tx, 0, tz);
    if (shadow) {
      l.castShadow = true;
      l.shadow.mapSize.setScalar(sms);
      l.shadow.bias = -0.0004;
      l.shadow.normalBias = 0.03;
      l.shadow.camera.far = 40;
    }
    scene.add(l, l.target);
    const lamp = mesh(new THREE.BoxGeometry(0.5, 0.35, 0.25), M.emissive(`flood${x}${z}`, '#ffd59a', 0), [x, h, z]);
    lamp.lookAt(tx, 0, tz);
    scene.add(lamp);
    const cone = lightCone(9, 3.0, palette.sodiumAmber, 0);
    cone.position.set(x, h, z);
    cone.lookAt(tx, -20, tz);
    cone.rotateX(-Math.PI / 2);
    scene.add(cone);
    floods.push({ l, lamp, cone });
  }
  const moon = new THREE.DirectionalLight(palette.coldMoon, 0.6);
  moon.position.set(-30, 40, -20);
  scene.add(moon);
  const hemi = new THREE.HemisphereLight('#3a4a5e', '#0a0c0e', 0.18);
  scene.add(hemi);
  const lightning = new THREE.DirectionalLight('#dfe8ff', 0);
  lightning.position.set(40, 60, -60);
  scene.add(lightning);
  const alarmLight = new THREE.PointLight(palette.alarmRed, 0, 18, 1.4);
  alarmLight.position.set(-6, 3.4, -7.2);
  scene.add(alarmLight);
  const beaconGlows = [glowSprite(palette.alarmRed, 2.4, 0), glowSprite(palette.alarmRed, 2.4, 0)];
  beaconGlows[0].position.set(-9, 14.2, 6);
  scene.add(beaconGlows[0]);
  tipLight.add(beaconGlows[1]);

  // ------------------------------------------------------------------ rain + spray
  const q = ctx.payload.quality.particles;
  const rain = particleField({
    count: Math.floor(5000 * q),
    box: new THREE.Box3(new THREE.Vector3(-14, -2, -16), new THREE.Vector3(14, 12, 14)),
    mode: 'rain',
    color: '#b9c6d4',
    size: 220,
    seed: ctx.payload.seed + 14,
    opacity: 0.45,
  });
  (rain.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(rain.points);

  const c = ctx.controls;
  ctx.targets.set('probe', () => probe.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1, 0)));
  const sheaveTop = new THREE.Vector3(0, 5.0, 10.35);
  ctx.onUpdate((t) => {
    const seaH = c.get('rig.sea');
    updateSea(t, seaH);
    const wind = c.get('rig.wind');
    const r = c.get('rig.rain');
    rain.update(t, r, wind);
    wet.opacity = 0.35 * r;
    sky.uniforms.uClouds.value = 0.75 + r * 0.25;
    const fl = c.get('rig.floods');
    floods.forEach((f, i) => {
      const hum = 1 + fbm1(t * 3 + i * 5, i + 70) * 0.05;
      f.l.intensity = fl * 220 * hum;
      (f.lamp.material as THREE.MeshStandardMaterial).emissiveIntensity = fl * 6;
      setConeOpacity(f.cone, fl * (0.03 + r * 0.05));
    });
    const wl = c.get('rig.windowLight');
    winMats.forEach((m, i) => (m.emissiveIntensity = wl * (0.9 + fbm1(t * 0.5 + i, i) * 0.15)));
    doorLight.intensity = wl * 3;
    const b = c.get('rig.beacon');
    const blink = Math.sin(t * Math.PI * 2 * 0.5) > 0.3 ? 1 : 0;
    (mastLight.material as THREE.MeshStandardMaterial).emissiveIntensity = b * blink * 8;
    (tipLight.material as THREE.MeshStandardMaterial).emissiveIntensity = b * (1 - blink) * 8;
    beaconGlows[0].material.opacity = b * blink * 0.8;
    beaconGlows[1].material.opacity = b * (1 - blink) * 0.8;
    const alarm = c.get('rig.alarm');
    alarmLight.intensity = alarm * (Math.sin(t * Math.PI * 2 * 1.2) > 0 ? 12 : 1);
    const ln = c.get('rig.lightning');
    const flash = ln > 0 ? Math.max(0, Math.sin(t * 37) * Math.sin(t * 13)) * ln : 0;
    lightning.intensity = flash * 4;
    sky.uniforms.uCloudColor.value.set('#141b23').lerp(new THREE.Color('#8b97aa'), flash);
    // probe: 0 = seated in the cradle, 1 = lowered into the sea under the A-frame (swings with the wind)
    const p = c.get('rig.probe');
    const reach = Math.min(1, p * 3);
    const depth = Math.max(0, p - 0.33) / 0.67;
    const swing = Math.sin(t * 0.9) * 0.15 * wind * reach;
    probe.position.set(swing, reach < 1 ? 0.3 + reach * 2.0 : 2.3 - depth * 20, 7.6 + reach * 2.75);
    probe.rotation.z = swing * 0.3;
    const top = sheaveTop;
    const att = probe.position.clone().add(new THREE.Vector3(0, 1.95, 0));
    cable.position.copy(top).lerp(att, 0.5);
    cable.scale.y = Math.max(0.01, top.distanceTo(att));
    cable.lookAt(att);
    cable.rotateX(Math.PI / 2);
    (probeLamp.material as THREE.MeshStandardMaterial).emissiveIntensity = 1 + c.get('rig.signal') * 5 * (Math.sin(t * 8) > 0 ? 1 : 0.2);
    modDoor.set(0);
  });
}
