/**
 * Environment: lab-interior — Meridian Station, Signal Laboratory B.
 *
 * Layout (metres): x ∈ [-5,5], z ∈ [-8,6], ceiling 3.6.
 *  - back wall (z=-8): door (x=-2.4) + instrument racks
 *  - left wall (x=-5): operator console with oscilloscope, terminal, spectrum CRT
 *  - right wall (x=5): rack row + tape machine
 *  - centre: receiver platform (device sits here when placed by the shot)
 * Every visible light has a physical source in the room (Visual Bible §Lighting).
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { clamp, fbm1, prng } from '../../../../core/math.js';
import { parseClock } from '../../../../core/clock.js';
import { bbox, cylinder, mergeStatic, mesh, tube, worldPlane } from '../geometry.js';
import { createScreen, type Screen } from '../screens.js';
import { lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { labelTexture } from '../textures.js';
import { cableTray, duct, pipeRun } from '../kit/architecture.js';
import { LAB_CONSOLE } from '../../library/layouts/lab-interior.js';
import { LAB_DOOR } from '../../library/floors.js';

const W = 10;
const D = 14;
const H = 3.6;
const Z0 = -8; // back wall
const RAIL = 1.3; // two-tone paint split height

const PRESETS: Record<string, Record<string, number>> = {
  dormant: { power: 0, emergency: 0.75, flicker: 0, alarm: 0, screens: 0, signal: 0, dust: 0.6, corridor: 1, countdown: -1 },
  flashlights: { power: 0, emergency: 0.5, flicker: 0, alarm: 0, screens: 0.45, signal: 0.35, dust: 0.75, corridor: 0.8, countdown: -1 },
  work: { power: 1, emergency: 0.15, flicker: 0.05, alarm: 0, screens: 1, signal: 0.45, dust: 0.45, corridor: 0.5, countdown: -1 },
  anomaly: { power: 0.6, emergency: 0.35, flicker: 0.55, alarm: 0, screens: 1, signal: 1, dust: 0.7, corridor: 0.4, countdown: -1 },
  aftermath: { power: 0.22, emergency: 0.45, flicker: 0, alarm: 0, screens: 0.2, signal: 0, dust: 1, corridor: 1.6, countdown: -1 },
};

export function buildLab(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.work;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`lab.${k}`, v);
  const rand = prng(ctx.payload.setSeed + 101);
  // story text baked into the set (signage, terminal); see catalog params
  const envParams = ctx.shot.environment.params;
  const station = String(envParams.station ?? 'Meridian');
  const originYear = String(envParams.originYear ?? '2031');

  scene.background = new THREE.Color('#020304');
  scene.fog = new THREE.FogExp2('#0b0e10', 0.035);

  // ------------------------------------------------------------------ shell
  const floorMat = M.surface('floorTiles');
  const floor = mesh(worldPlane(W, D, 2.4), floorMat, [0, 0, Z0 + D / 2], [-Math.PI / 2, 0, 0]);
  floor.receiveShadow = true;
  scene.add(floor);
  const ceil = mesh(worldPlane(W, D, 2.4), M.surface('ceiling'), [0, H, Z0 + D / 2], [Math.PI / 2, 0, 0]);
  ceil.receiveShadow = true;
  scene.add(ceil);

  const lower = M.surface('paintLower');
  const upper = M.surface('paintUpper');
  const railMat = M.plain('rail', { color: '#2a2d2b', roughness: 0.5, metalness: 0.3 });
  const wallPieces: Array<{ w: number; cx: number; cz: number; rotY: number; skip?: [number, number] }> = [
    { w: D, cx: -W / 2, cz: Z0 + D / 2, rotY: Math.PI / 2 }, // left
    { w: D, cx: W / 2, cz: Z0 + D / 2, rotY: -Math.PI / 2 }, // right
    { w: W, cx: 0, cz: Z0 + D, rotY: Math.PI }, // front
  ];
  const addWall = (w: number, cx: number, cz: number, rotY: number, y0 = 0, y1 = H) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = rotY;
    const lowH = Math.max(0, Math.min(RAIL, y1) - y0);
    if (lowH > 0) {
      const m = mesh(worldPlane(w, lowH, 2), lower, [0, y0 + lowH / 2, 0]);
      m.receiveShadow = true;
      g.add(m);
    }
    const upH = y1 - Math.max(RAIL, y0);
    if (upH > 0) {
      const m = mesh(worldPlane(w, upH, 2), upper, [0, Math.max(RAIL, y0) + upH / 2, 0]);
      m.receiveShadow = true;
      g.add(m);
    }
    if (y0 <= RAIL && y1 >= RAIL) g.add(bbox(w, 0.06, 0.03, railMat, [0, RAIL, 0.015], 0.005));
    scene.add(g);
  };
  for (const p of wallPieces) addWall(p.w, p.cx, p.cz, p.rotY);
  // back wall with door opening at x=-2.4 (1.2 wide, 2.2 high)
  const doorX = -2.4;
  const doorW = 1.2;
  const doorH = 2.2;
  addWall(doorX - doorW / 2 + W / 2, (-W / 2 + doorX - doorW / 2) / 2, Z0, 0);
  addWall(W / 2 - (doorX + doorW / 2), (W / 2 + doorX + doorW / 2) / 2, Z0, 0);
  addWall(doorW, doorX, Z0, 0, doorH, H);

  // door frame + heavy steel door, open
  const steel = M.surface('paintedMetal');
  scene.add(bbox(0.08, doorH + 0.08, 0.18, steel, [doorX - doorW / 2 - 0.04, doorH / 2, Z0], 0.01));
  scene.add(bbox(0.08, doorH + 0.08, 0.18, steel, [doorX + doorW / 2 + 0.04, doorH / 2, Z0], 0.01));
  scene.add(bbox(doorW + 0.16, 0.08, 0.18, steel, [doorX, doorH + 0.04, Z0], 0.01));
  const door = new THREE.Group();
  door.position.set(doorX + doorW / 2, 0, Z0 - 0.05);
  door.rotation.y = LAB_DOOR; // swung outward into the corridor
  const leaf = bbox(doorW - 0.04, doorH - 0.02, 0.07, steel, [-(doorW - 0.04) / 2, doorH / 2, 0], 0.015);
  door.add(leaf);
  door.add(bbox(0.05, 0.3, 0.05, M.plain('handle', { color: '#9a9a92', metalness: 0.9, roughness: 0.3 }), [-doorW + 0.18, 1.05, 0.07], 0.01));
  door.add(mesh(new THREE.PlaneGeometry(0.3, 0.4), M.plain('doorwin', { color: '#0d1418', roughness: 0.1, metalness: 0.2 }), [-doorW / 2, 1.55, 0.037]));
  ctx.shadows(door);
  scene.add(door);

  // corridor beyond the door: cold, empty, the way back to the ice
  const corridor = new THREE.Group();
  const corrMat = M.surface('concreteWall');
  corridor.add(mesh(worldPlane(3, 5, 2), corrMat, [doorX, 0, Z0 - 2.5], [-Math.PI / 2, 0, 0]));
  corridor.add(mesh(worldPlane(5, 2.6, 2), corrMat, [doorX - 1.3, 1.3, Z0 - 2.5], [0, Math.PI / 2, 0]));
  corridor.add(mesh(worldPlane(5, 2.6, 2), corrMat, [doorX + 1.3, 1.3, Z0 - 2.5], [0, -Math.PI / 2, 0]));
  corridor.add(mesh(worldPlane(3, 2.6, 2), corrMat, [doorX, 1.3, Z0 - 5]));
  corridor.add(mesh(worldPlane(3, 5, 2), corrMat, [doorX, 2.6, Z0 - 2.5], [Math.PI / 2, 0, 0]));
  ctx.shadows(corridor, false, true);
  scene.add(corridor);
  const corrLight = new THREE.SpotLight(palette.coldMoon, 0, 16, 0.75, 0.9, 1.6);
  corrLight.position.set(doorX + 0.2, 2.3, Z0 - 3.6);
  corrLight.target.position.set(doorX - 0.6, 0, Z0 + 3.5);
  corrLight.castShadow = true;
  corrLight.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize / 2);
  corrLight.shadow.bias = -0.0004;
  scene.add(corrLight, corrLight.target);
  const corrLamp = mesh(new THREE.BoxGeometry(0.5, 0.06, 0.18), M.emissive('corrLamp', '#cfe0ff', 0), [doorX, 2.56, Z0 - 3.6]);
  scene.add(corrLamp);
  const doorShaft = lightCone(5.5, 1.5, palette.coldMoon, 0.05);
  doorShaft.position.set(doorX, 2.6, Z0 - 0.6);
  doorShaft.rotation.x = -1.05;
  scene.add(doorShaft);

  // signage above the door
  const sign = labelTexture(1024, 256, (g, w, h) => {
    g.fillStyle = '#d9d2c3';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#1a1d21';
    g.fillRect(14, 14, w - 28, h - 28);
    g.fillStyle = '#d9d2c3';
    g.font = 'bold 74px "JetBrains Mono", monospace';
    g.fillText('SIGNAL LAB B', 60, 120);
    g.font = '40px "JetBrains Mono", monospace';
    g.fillText(`${station.toUpperCase()} STATION · RESTRICTED`, 60, 196);
  });
  scene.add(mesh(new THREE.PlaneGeometry(1.4, 0.35), new THREE.MeshStandardMaterial({ map: sign, roughness: 0.6 }), [doorX, 2.62, Z0 + 0.01]));

  // ------------------------------------------------------------------ console (left wall)
  const deskMetal = M.surface('paintedMetal', { key: 'desk' });
  const consoleGroup = new THREE.Group();
  // desk geometry from the layout data (library/layouts/lab-interior.ts): the catalog publishes its surfaces
  const { desk, pedestal } = LAB_CONSOLE;
  const deskX0 = desk.x0;
  const deskX1 = desk.x1;
  const deskCx = (deskX0 + deskX1) / 2;
  const deskZ0 = desk.z0;
  const deskZ1 = desk.z1;
  const deskCz = (deskZ0 + deskZ1) / 2;
  const deskLen = deskZ1 - deskZ0;
  consoleGroup.add(bbox(deskX1 - deskX0, desk.topThickness, deskLen, M.plain('desktop', { color: '#3b3a35', roughness: 0.55, metalness: 0.1 }), [deskCx, desk.topCentreY, deskCz], 0.01));
  consoleGroup.add(bbox(pedestal.width, pedestal.height, pedestal.depth, deskMetal, [deskCx - 0.05, 0.42, deskZ0 + pedestal.inset], 0.01)); // drawer pedestal
  consoleGroup.add(bbox(pedestal.width, pedestal.height, pedestal.depth, deskMetal, [deskCx - 0.05, 0.42, deskZ1 - pedestal.inset], 0.01));
  consoleGroup.add(bbox(0.04, 0.6, deskLen - 1.1, deskMetal, [deskX0 + 0.05, 0.55, deskCz], 0.005)); // modesty panel
  // sloped instrument hutch against wall
  const hutch = M.surface('rackMetal', { key: 'hutch' });
  consoleGroup.add(bbox(0.5, 1.25, deskLen, hutch, [-4.72, 1.52, deskCz], 0.015));
  const knobMat = M.plain('knob', { color: '#151515', roughness: 0.35 });
  const knobs: THREE.Mesh[] = [];
  for (let i = 0; i < 22; i++) {
    const k = cylinder(0.02, 0.025, knobMat, [-4.46, 1.25 + (i % 2) * 0.12, deskZ0 + 0.15 + i * 0.155], 12);
    k.rotation.z = Math.PI / 2;
    knobs.push(k);
  }
  consoleGroup.add(mergeStatic(knobs, knobMat));
  // analog meters on the hutch
  const meterFace = labelTexture(256, 160, (g, w, h) => {
    g.fillStyle = '#e8e0c8';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#222';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(w / 2, h * 1.05, h * 0.8, Math.PI * 1.15, Math.PI * 1.85);
    g.stroke();
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * (1.15 + 0.07 * i);
      g.beginPath();
      g.moveTo(w / 2 + Math.cos(a) * h * 0.8, h * 1.05 + Math.sin(a) * h * 0.8);
      g.lineTo(w / 2 + Math.cos(a) * h * 0.7, h * 1.05 + Math.sin(a) * h * 0.7);
      g.stroke();
    }
    g.fillStyle = '#b0302a';
    g.fillRect(w * 0.7, h * 0.2, w * 0.18, 6);
    g.fillStyle = '#222';
    g.font = 'bold 22px "JetBrains Mono", monospace';
    g.fillText('dB', w / 2 - 12, h * 0.85);
  });
  const needles: THREE.Object3D[] = [];
  for (let i = 0; i < 4; i++) {
    const z = deskZ0 + 0.45 + i * 0.75;
    const face = mesh(
      new THREE.PlaneGeometry(0.22, 0.14),
      new THREE.MeshStandardMaterial({ map: meterFace, roughness: 0.4, emissive: '#ffd9a0', emissiveMap: meterFace, emissiveIntensity: 0.15 }),
      [-4.465, 1.85, z],
      [0, Math.PI / 2, 0],
    );
    consoleGroup.add(face);
    const pivot = new THREE.Group();
    pivot.position.set(-4.46, 1.79, z);
    pivot.rotation.y = Math.PI / 2;
    const needle = mesh(new THREE.BoxGeometry(0.003, 0.1, 0.002), M.plain('needle', { color: '#111' }), [0, 0.05, 0]);
    pivot.add(needle);
    consoleGroup.add(pivot);
    needles.push(pivot);
  }
  // indicator lamp strip (instanced, animated)
  const lampCount = 36;
  const lampGeo = new THREE.SphereGeometry(0.011, 8, 6);
  const lampMat = new THREE.MeshStandardMaterial({ color: '#111', emissive: '#ffffff', emissiveIntensity: 2.2, roughness: 0.4 });
  const lamps = new THREE.InstancedMesh(lampGeo, lampMat, lampCount);
  const dummy = new THREE.Object3D();
  const lampColors = [palette.phosphorGreen, palette.sodiumAmber, palette.alarmRed];
  for (let i = 0; i < lampCount; i++) {
    dummy.position.set(-4.462, 2.03 + (i % 3) * 0.05, deskZ0 + 0.2 + Math.floor(i / 3) * 0.27);
    dummy.updateMatrix();
    lamps.setMatrixAt(i, dummy.matrix);
    lamps.setColorAt(i, new THREE.Color(lampColors[i % 3]));
  }
  consoleGroup.add(lamps);
  ctx.shadows(consoleGroup);
  scene.add(consoleGroup);

  // CRT monitors / oscilloscope
  const screens: Array<{ screen: Screen; kind: string }> = [];
  const crtShell = M.plain('crtShell', { color: '#8d887a', roughness: 0.6, metalness: 0.05 });
  const darkShell = M.surface('anodizedDark', { key: 'scope' });
  const addInstrument = (kind: 'scope' | 'terminal' | 'spectrum', anchor: THREE.Vector3, w: number, h: number, depth: number, shell: THREE.Material) => {
    const g = new THREE.Group();
    const bodyCx = anchor.x - depth / 2;
    const baseY = 0.9;
    g.add(bbox(depth, h, w, shell, [bodyCx, baseY + h / 2, anchor.z], 0.02));
    const sw = w * 0.74;
    const sh = h * 0.62;
    const screen = createScreen(kind, undefined, { station, originYear });
    const sMesh = mesh(new THREE.PlaneGeometry(sw, sh), screen.material, [anchor.x + 0.004, anchor.y, anchor.z], [0, Math.PI / 2, 0]);
    g.add(sMesh);
    // glass: thin glossy pane for reflections
    const glass = mesh(
      new THREE.PlaneGeometry(sw, sh),
      M.plain('glass', { color: '#000000', roughness: 0.22, metalness: 0, transparent: true, opacity: 0.18 }),
      [anchor.x + 0.012, anchor.y, anchor.z],
      [0, Math.PI / 2, 0],
    );
    g.add(glass);
    // bezel
    const bz = M.plain('bezel', { color: '#1b1c1d', roughness: 0.6 });
    g.add(bbox(0.02, 0.03, sw + 0.06, bz, [anchor.x + 0.005, anchor.y + sh / 2 + 0.015, anchor.z], 0.004));
    g.add(bbox(0.02, 0.03, sw + 0.06, bz, [anchor.x + 0.005, anchor.y - sh / 2 - 0.015, anchor.z], 0.004));
    g.add(bbox(0.02, sh, 0.03, bz, [anchor.x + 0.005, anchor.y, anchor.z + sw / 2 + 0.015], 0.004));
    g.add(bbox(0.02, sh, 0.03, bz, [anchor.x + 0.005, anchor.y, anchor.z - sw / 2 - 0.015], 0.004));
    // a soft screen-light so instruments actually light the operator
    const sl = new THREE.PointLight(palette.phosphorGreen, 0, 2.2, 2);
    sl.position.set(anchor.x + 0.6, anchor.y + 0.25, anchor.z);
    g.add(sl);
    ctx.shadows(g, true, true);
    sMesh.castShadow = false;
    glass.castShadow = false;
    scene.add(g);
    screens.push({ screen, kind });
    return { screen, light: sl };
  };
  const scopePos = ctx.anchor('oscilloscope');
  const termPos = ctx.anchor('terminal');
  const scope = addInstrument('scope', scopePos, 0.5, 0.42, 0.52, darkShell);
  // scope knobs and labels
  for (let i = 0; i < 6; i++) {
    const k = cylinder(0.018, 0.02, knobMat, [scopePos.x + 0.01, 0.98 + (i % 2) * 0.05, scopePos.z + 0.12 + Math.floor(i / 2) * 0.045], 12);
    k.rotation.z = Math.PI / 2;
    scene.add(k);
  }
  const term = addInstrument('terminal', termPos, 0.5, 0.46, 0.48, crtShell);
  const spec = addInstrument('spectrum', new THREE.Vector3(-3.62, 1.14, 0.75), 0.44, 0.4, 0.45, crtShell);
  // keyboard
  const kb = LAB_CONSOLE.keyboard;
  scene.add(bbox(kb.size[0], kb.size[1], kb.size[2], M.plain('keyboard', { color: '#a9a291', roughness: 0.6 }), kb.centre, 0.008));
  const keys: THREE.Mesh[] = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 12; c++) keys.push(bbox(0.028, 0.012, 0.028, crtShell, [-3.77 + r * 0.035, 0.937, -0.44 + c * 0.034], 0.003));
  scene.add(mergeStatic(keys, M.plain('keycaps', { color: '#5a564d', roughness: 0.5 })));

  // desk clutter: binders, papers, mug, desk lamp (warm practical)
  const paper = M.plain('paper', { color: palette.paperWhite, roughness: 0.9 });
  for (let i = 0; i < 5; i++) {
    const p = mesh(new THREE.BoxGeometry(0.21, 0.003, 0.297), paper, [-3.95 + rand() * 0.15, 0.903 + i * 0.003, -1.85 + rand() * 0.2]);
    p.rotation.y = (rand() - 0.5) * 0.5;
    p.receiveShadow = true;
    scene.add(p);
  }
  const binderMats = ['#6b2a22', '#2e3a4a', '#4a4b3a'].map((c, i) => M.plain('binder' + i, { color: c, roughness: 0.7 }));
  for (let i = 0; i < 3; i++) scene.add(ctx.shadows(bbox(0.06, 0.32, 0.26, binderMats[i], [-4.38, 1.06, 1.0 - i * 0.07], 0.005)));
  const mug = cylinder(0.04, 0.1, M.plain('mug', { color: '#c8c2b4', roughness: 0.35 }), [-3.7, 0.95, -1.62], 20);
  scene.add(ctx.shadows(mug));
  const deskLamp = new THREE.Group();
  deskLamp.position.set(-4.1, 0.9, 1.0);
  deskLamp.add(cylinder(0.08, 0.02, darkShell, [0, 0.01, 0], 20));
  deskLamp.add(cylinder(0.012, 0.45, darkShell, [0, 0.23, 0], 8));
  const shade = mesh(new THREE.ConeGeometry(0.1, 0.14, 20, 1, true), M.plain('shade', { color: '#2c3a33', side: THREE.DoubleSide, roughness: 0.5 }), [0.12, 0.45, 0], [0, 0, 0.9]);
  deskLamp.add(shade);
  const bulb = mesh(new THREE.SphereGeometry(0.03, 12, 8), M.emissive('bulb', palette.sodiumAmber, 4), [0.15, 0.41, 0]);
  deskLamp.add(bulb);
  const deskLight = new THREE.SpotLight(palette.sodiumAmber, 0, 4, 1.0, 0.8, 2);
  deskLight.position.set(0.16, 0.4, 0);
  deskLight.target.position.set(0.6, -0.5, -0.5);
  deskLamp.add(deskLight, deskLight.target);
  ctx.shadows(deskLamp);
  scene.add(deskLamp);

  // ------------------------------------------------------------------ racks
  const rackMat = M.surface('rackMetal');
  const rackFaceMat = M.surface('anodizedDark', { key: 'rackface' });
  const rackLedPositions: THREE.Vector3[] = [];
  const reels: THREE.Object3D[] = [];
  const addRack = (x: number, z: number, rotY: number, kind: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    g.add(bbox(0.58, 2.1, 0.6, rackMat, [0, 1.05, 0], 0.012));
    // front panels
    let y = 0.25;
    const panelHeights = kind % 3 === 0 ? [0.35, 0.18, 0.5, 0.18, 0.35] : kind % 3 === 1 ? [0.18, 0.18, 0.7, 0.35, 0.18] : [0.5, 0.35, 0.18, 0.5];
    for (const ph of panelHeights) {
      g.add(bbox(0.52, ph - 0.02, 0.03, rackFaceMat, [0, y + ph / 2, 0.31], 0.006));
      if (ph <= 0.2) {
        for (let i = 0; i < 8; i++) rackLedPositions.push(new THREE.Vector3(-0.2 + i * 0.055, y + ph / 2, 0.33).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY).add(new THREE.Vector3(x, 0, z)));
      } else if (ph >= 0.7) {
        // tape reels pair
        for (const side of [-1, 1]) {
          const reel = new THREE.Group();
          reel.position.set(side * 0.13, y + ph / 2 + 0.08, 0.34);
          const disk = mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 32), M.plain('reel', { color: '#8d8f90', metalness: 0.8, roughness: 0.35 }));
          disk.rotation.x = Math.PI / 2;
          reel.add(disk);
          const tape = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.014, 32), M.plain('tape', { color: '#2a2018', roughness: 0.5 }));
          tape.rotation.x = Math.PI / 2;
          reel.add(tape);
          for (let s = 0; s < 3; s++) {
            const spoke = mesh(new THREE.BoxGeometry(0.02, 0.1, 0.016), M.plain('reelHole', { color: '#141414' }), [0, 0, 0.002]);
            spoke.rotation.z = (s * Math.PI * 2) / 3;
            spoke.position.set(Math.sin(spoke.rotation.z) * 0.05, Math.cos(spoke.rotation.z) * 0.05, 0.004);
            reel.add(spoke);
          }
          g.add(reel);
          reels.push(reel);
        }
      } else {
        // knob row
        for (let i = 0; i < 5; i++) {
          const k = cylinder(0.018, 0.03, knobMat, [-0.18 + i * 0.09, y + ph / 2, 0.335], 10);
          k.rotation.x = Math.PI / 2;
          g.add(k);
        }
      }
      y += ph;
    }
    // vent grille top
    g.add(bbox(0.5, 0.12, 0.02, M.plain('grille', { color: '#111315', roughness: 0.8 }), [0, 1.98, 0.31], 0.004));
    ctx.shadows(g);
    scene.add(g);
  };
  let kind = 0;
  for (let x = -0.9; x <= 4.4; x += 0.6) addRack(x, Z0 + 0.35, 0, kind++);
  for (let z = -6.6; z <= -0.4; z += 0.6) addRack(W / 2 - 0.35, z, -Math.PI / 2, kind++);
  // tape machine cabinet (right wall)
  const tm = ctx.anchor('tapeMachine');
  addRack(tm.x + 0.05, tm.z - 0.3, -Math.PI / 2, 1);
  addRack(tm.x + 0.05, tm.z + 0.3, -Math.PI / 2, 4);
  const leds = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.018, 0.012, 0.01),
    new THREE.MeshStandardMaterial({ color: '#0a0a0a', emissive: '#ffffff', emissiveIntensity: 2.5 }),
    rackLedPositions.length,
  );
  const ledRand = prng(ctx.payload.setSeed + 9);
  const ledPhase = rackLedPositions.map(() => [ledRand(), ledRand() * 3 + 0.5, Math.floor(ledRand() * 3)] as const);
  rackLedPositions.forEach((p, i) => {
    dummy.position.copy(p);
    dummy.rotation.set(0, p.x > 4 ? -Math.PI / 2 : 0, 0);
    dummy.updateMatrix();
    leds.setMatrixAt(i, dummy.matrix);
    leds.setColorAt(i, new THREE.Color(lampColors[ledPhase[i][2]]));
  });
  scene.add(leds);

  // filing cabinets back-left, shelving front-right
  const cabMat = M.surface('paintedMetal', { key: 'cab', color: '#a8ab9f' });
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Group();
    c.position.set(-4.65, 0, -6.6 + i * 0.55);
    c.add(bbox(0.6, 1.32, 0.5, cabMat, [0, 0.66, 0], 0.012));
    for (let d = 0; d < 4; d++) c.add(bbox(0.02, 0.02, 0.14, M.plain('pull', { color: '#777', metalness: 0.8, roughness: 0.3 }), [0.31, 0.2 + d * 0.32, 0], 0.005));
    c.rotation.y = Math.PI / 2;
    ctx.shadows(c);
    scene.add(c);
  }
  const shelf = new THREE.Group();
  shelf.position.set(3.4, 0, 5.6);
  for (let s = 0; s < 4; s++) shelf.add(bbox(1.6, 0.03, 0.45, steel, [0, 0.1 + s * 0.6, 0], 0.005));
  for (const sx of [-0.78, 0.78]) for (const sz of [-0.2, 0.2]) shelf.add(cylinder(0.015, 2.0, steel, [sx, 1.0, sz], 6));
  const boxMat = M.plain('cardboard', { color: '#7d6a50', roughness: 0.95 });
  for (let s = 0; s < 3; s++) for (let b = 0; b < 3; b++) if (rand() > 0.25) shelf.add(bbox(0.42, 0.3 + rand() * 0.1, 0.38, boxMat, [-0.5 + b * 0.5, 0.27 + s * 0.6, 0], 0.01));
  ctx.shadows(shelf);
  scene.add(shelf);

  // wall clock — stopped at the time of the event (param clock, default 02:14)
  const [clockH, clockM] = parseClock(ctx.shot.environment.params.clock, [2, 14]);
  const clockTex = labelTexture(256, 256, (g, w) => {
    g.fillStyle = '#e9e3d4';
    g.beginPath();
    g.arc(w / 2, w / 2, w / 2 - 4, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#1a1a1a';
    g.lineWidth = 8;
    g.stroke();
    g.lineWidth = 6;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(w / 2 + Math.sin(a) * 100, w / 2 - Math.cos(a) * 100);
      g.lineTo(w / 2 + Math.sin(a) * 116, w / 2 - Math.cos(a) * 116);
      g.stroke();
    }
    const hand = (a: number, len: number, lw: number) => {
      g.lineWidth = lw;
      g.beginPath();
      g.moveTo(w / 2, w / 2);
      g.lineTo(w / 2 + Math.sin(a) * len, w / 2 - Math.cos(a) * len);
      g.stroke();
    };
    hand((((clockH % 12) + clockM / 60) / 12) * Math.PI * 2, 62, 10);
    hand((clockM / 60) * Math.PI * 2, 96, 6);
  });
  scene.add(mesh(new THREE.CircleGeometry(0.17, 40), new THREE.MeshStandardMaterial({ map: clockTex, roughness: 0.4 }), [-4.98, 2.75, -3.4], [0, Math.PI / 2, 0]));

  // ------------------------------------------------------------------ platform + cable runs
  const plat = ctx.anchor('platform');
  const platMat = M.surface('anodizedDark', { key: 'platform' });
  const platform = new THREE.Group();
  platform.position.copy(plat);
  platform.add(mesh(new THREE.CylinderGeometry(1.45, 1.5, 0.12, 64), platMat, [0, 0.06, 0]));
  const stripe = labelTexture(1024, 32, (g, w, h) => {
    for (let x = -h; x < w; x += 48) {
      g.fillStyle = '#c99a32';
      g.beginPath();
      g.moveTo(x, h);
      g.lineTo(x + 24, h);
      g.lineTo(x + 24 + h, 0);
      g.lineTo(x + h, 0);
      g.fill();
    }
  });
  stripe.wrapS = THREE.RepeatWrapping;
  const ring = mesh(
    new THREE.CylinderGeometry(1.5, 1.5, 0.08, 96, 1, true),
    new THREE.MeshStandardMaterial({ map: stripe, roughness: 0.7, color: '#bbbbbb', transparent: true, alphaTest: 0.5 }),
    [0, 0.06, 0],
  );
  platform.add(ring);
  ctx.shadows(platform, false, true);
  scene.add(platform);

  const rubber = M.plain('cable', { color: palette.rubber, roughness: 0.55 });
  const cableSources: Array<[number, number, number]> = [
    [-0.6, 0.02, Z0 + 0.7],
    [0.6, 0.02, Z0 + 0.7],
    [1.8, 0.02, Z0 + 0.7],
    [3.0, 0.02, Z0 + 0.7],
    [4.3, 0.02, -5.4],
    [4.3, 0.02, -3.6],
    [4.3, 0.02, -1.8],
    [-3.6, 0.02, -2.0],
  ];
  const cables: THREE.Mesh[] = [];
  cableSources.forEach((s, i) => {
    const start = new THREE.Vector3(...s);
    const ang = Math.atan2(start.x - plat.x, start.z - plat.z);
    const end = new THREE.Vector3(plat.x + Math.sin(ang) * 1.42, 0.03, plat.z + Math.cos(ang) * 1.42);
    const pts: THREE.Vector3[] = [new THREE.Vector3(start.x, 0.4, start.z), start.clone()];
    for (let k = 1; k < 5; k++) {
      const u = k / 5;
      const p = start.clone().lerp(end, u);
      p.x += (rand() - 0.5) * 0.5;
      p.z += (rand() - 0.5) * 0.5;
      p.y = 0.03;
      pts.push(p);
    }
    pts.push(end, new THREE.Vector3(end.x - Math.sin(ang) * 0.1, 0.13, end.z - Math.cos(ang) * 0.1));
    const c = tube(pts, 0.022 + (i % 3) * 0.008, rubber, 80);
    cables.push(c);
  });
  const cableMesh = mergeStatic(cables, rubber);
  cableMesh.castShadow = true;
  cableMesh.receiveShadow = true;
  scene.add(cableMesh);

  // overhead services from the shared kit: supply duct, cable tray to the racks, a pipe pair on the right wall
  duct(ctx, M.surface('brushedSteel', { key: 'labDuct' }), [0.6, H - 0.25, 5.8], [0.6, H - 0.25, Z0 + 0.2], 0.55, 0.3);
  cableTray(ctx, M.plain('tray', { color: '#7a7f80', metalness: 0.7, roughness: 0.4 }), rubber, [-3.9, H - 0.2, -2.6], [-3.9, H - 0.2, Z0 + 0.2], 0.35);
  pipeRun(
    ctx,
    [M.plain('labPipe', { color: '#5d6a62', roughness: 0.5, metalness: 0.4 }), M.plain('labPipeIns', { color: '#b7b2a4', roughness: 0.9 })],
    [W / 2 - 0.15, 3.05, 5.8],
    [W / 2 - 0.15, 3.05, Z0 + 0.2],
    { count: 2, spacing: 0.15, radius: 0.045, valves: 1 },
  );

  // ------------------------------------------------------------------ lighting rig
  const fixtures: Array<{ panel: THREE.Mesh; seed: number }> = [];
  const fixtureMat = M.plain('fixture', { color: '#8e8f8a', roughness: 0.5, metalness: 0.4 });
  const fixturePositions: Array<[number, number]> = [];
  for (const fx of [-2.2, 2.2]) for (const fz of [-5.5, -2.2, 1.4, 4.4]) fixturePositions.push([fx, fz]);
  fixturePositions.forEach(([fx, fz], i) => {
    scene.add(bbox(0.32, 0.1, 1.3, fixtureMat, [fx, H - 0.05, fz], 0.01));
    const panel = mesh(new THREE.BoxGeometry(0.26, 0.012, 1.22), new THREE.MeshStandardMaterial({ color: '#222', emissive: '#e6f1ea', emissiveIntensity: 0 }), [fx, H - 0.104, fz]);
    scene.add(panel);
    fixtures.push({ panel, seed: i * 7 + 3 });
  });
  const mainLights: THREE.SpotLight[] = [];
  const sms = ctx.payload.quality.shadowMapSize;
  const mainPower = [26, 26, 16, 16];
  for (const [x, z] of [
    [-1.6, -2.4],
    [1.8, -4.0],
    [-1.0, 2.4],
    [2.0, 1.6],
  ]) {
    const l = new THREE.SpotLight('#e2efe6', 0, 14, 1.25, 0.95, 1.5);
    l.position.set(x, H - 0.15, z);
    l.target.position.set(x * 0.8, 0, z);
    scene.add(l, l.target);
    mainLights.push(l);
  }
  for (const l of ctx.shadowCasters(mainLights, 2, mainPower)) {
    l.castShadow = true;
    l.shadow.mapSize.setScalar(sms);
    l.shadow.bias = -0.0003;
    l.shadow.normalBias = 0.02;
    l.shadow.radius = 4;
  }
  const hazeCones = fixturePositions.slice(0, 6).map(([fx, fz]) => {
    const c = lightCone(H - 0.1, 1.1, '#dfe9ff', 0);
    c.position.set(fx, H - 0.1, fz);
    scene.add(c);
    return c;
  });

  // emergency practicals: caged amber lamps
  const emergencySpots: Array<{ light: THREE.PointLight; bulb: THREE.Mesh }> = [];
  for (const [x, y, z] of [
    [-4.9, 2.6, -4.6],
    [4.9, 2.6, 2.6],
    [-0.6, 2.75, Z0 + 0.1],
    [-4.9, 2.6, 3.2],
  ] as const) {
    const bulbMesh = mesh(new THREE.SphereGeometry(0.06, 16, 10), M.emissive(`em${x}${z}`, palette.sodiumAmber, 0), [x, y, z]);
    scene.add(bulbMesh);
    const cage = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.16, 8, 1, true), M.plain('cage', { color: '#222', wireframe: true }), [x, y, z]);
    scene.add(cage);
    const light = new THREE.PointLight(palette.sodiumAmber, 0, 7, 1.8);
    light.position.set(x + Math.sign(-x || 1) * 0.15, y, z + (z < -7 ? 0.2 : 0));
    scene.add(light);
    emergencySpots.push({ light, bulb: bulbMesh });
  }

  // alarm beacon above the door (rotating red)
  const beaconPos = new THREE.Vector3(doorX - 1.0, 2.75, Z0 + 0.12);
  const beaconDome = mesh(
    new THREE.SphereGeometry(0.08, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    M.emissive('beacon', palette.alarmRed, 0, '#400'),
    [beaconPos.x, beaconPos.y, beaconPos.z],
    [Math.PI / 2, 0, 0],
  );
  scene.add(beaconDome);
  const alarmLight = new THREE.SpotLight(palette.alarmRed, 0, 14, 0.5, 0.6, 1.4);
  alarmLight.position.copy(beaconPos).add(new THREE.Vector3(0, 0, 0.15));
  scene.add(alarmLight, alarmLight.target);
  const alarmFill = new THREE.PointLight(palette.alarmRed, 0, 9, 1.6);
  alarmFill.position.copy(beaconPos).add(new THREE.Vector3(0, -0.2, 0.6));
  scene.add(alarmFill);

  const hemi = new THREE.HemisphereLight('#8aa0b8', '#1a1816', ctx.shot.lighting.preset === 'aftermath' ? 0.45 : 0.12);
  scene.add(hemi);

  // ------------------------------------------------------------------ atmosphere
  const q = ctx.payload.quality.particles;
  const dust = particleField({
    count: Math.floor(1400 * q),
    box: new THREE.Box3(new THREE.Vector3(-W / 2, 0, Z0), new THREE.Vector3(W / 2, H, Z0 + D)),
    mode: 'dust',
    color: '#ffe8c8',
    size: 18,
    seed: ctx.payload.seed + 3,
    opacity: 0.5,
  });
  (dust.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(dust.points);

  // ------------------------------------------------------------------ per-frame update
  const c = ctx.controls;
  ctx.onUpdate((t) => {
    const power = c.get('lab.power');
    const flick = c.get('lab.flicker');
    const emergency = c.get('lab.emergency');
    const screensOn = c.get('lab.screens');
    const signal = c.get('lab.signal');
    const alarm = c.get('lab.alarm');
    const corridor = c.get('lab.corridor');
    let avgFix = 0;
    fixtures.forEach((f) => {
      const n = fbm1(t * 9 + f.seed * 3.1, f.seed);
      const drop = flick > 0 ? clamp(1 - flick * Math.max(0, n * 3.2 + 0.25 * flick) * 1.6, 0.05, 1) : 1;
      const level = power * drop;
      (f.panel.material as THREE.MeshStandardMaterial).emissiveIntensity = level * 3.2;
      avgFix += level;
    });
    avgFix /= fixtures.length;
    mainLights.forEach((l, i) => (l.intensity = avgFix * mainPower[i]));
    hazeCones.forEach((cone) => setConeOpacity(cone, avgFix * 0.035));
    emergencySpots.forEach((e, i) => {
      const hum = 1 + fbm1(t * 2 + i, i + 40) * 0.08;
      e.light.intensity = emergency * 2.6 * hum;
      (e.bulb.material as THREE.MeshStandardMaterial).emissiveIntensity = emergency * 6 * hum;
    });
    corrLight.intensity = corridor * 30;
    (corrLamp.material as THREE.MeshStandardMaterial).emissiveIntensity = corridor * 4;
    setConeOpacity(doorShaft, corridor * 0.045);
    deskLight.intensity = (0.3 + power * 0.7) * screensOn * 3.2;
    (bulb.material as THREE.MeshStandardMaterial).emissiveIntensity = screensOn * (0.3 + power * 0.7) * 5;
    // alarm: rotating beam
    const rot = t * Math.PI * 2 * 0.9;
    alarmLight.intensity = alarm * 70;
    alarmLight.target.position.set(beaconPos.x + Math.sin(rot) * 4, 0.6, beaconPos.z + 3 + Math.cos(rot) * 3);
    alarmFill.intensity = alarm * (2 + Math.max(0, Math.sin(rot)) * 4);
    (beaconDome.material as THREE.MeshStandardMaterial).emissiveIntensity = alarm * (3 + Math.max(0, Math.sin(rot)) * 6);
    // screens and instruments
    const countdown = c.get('lab.countdown', -1);
    const glitch = c.get('post.glitch');
    screens.forEach(({ screen, kind }) => {
      screen.draw({ t, activity: screensOn, signal, countdown: kind === 'terminal' ? countdown : -1, glitch });
    });
    for (const s of [scope, term, spec]) s.light.intensity = screensOn * 0.6;
    needles.forEach((n, i) => (n.rotation.x = -0.6 + (0.2 + signal * 0.9) * (0.7 + 0.3 * fbm1(t * 4 + i * 5, i))));
    lampMat.emissiveIntensity = 0.4 + screensOn * 2;
    for (let i = 0; i < ledPhase.length; i++) {
      const [ph, rate] = ledPhase[i];
      const on = Math.sin((t * rate + ph) * Math.PI * 2 * (0.4 + signal)) > 0.2 - signal * 0.5 ? 1 : 0.08;
      const col = new THREE.Color(lampColors[ledPhase[i][2]]).multiplyScalar(on * (0.15 + screensOn));
      leds.setColorAt(i, col);
    }
    if (leds.instanceColor) leds.instanceColor.needsUpdate = true;
    reels.forEach((r, i) => (r.rotation.z = -t * (1.2 + (i % 2) * 0.4) * screensOn));
    dust.update(t, c.get('lab.dust'), 0);
  });
}
