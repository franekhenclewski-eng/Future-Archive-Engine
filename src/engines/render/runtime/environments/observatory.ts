/**
 * Environment: observatory — astronomical dome interior at night.
 *
 * Layout (metres): circular floor radius 7 centred on the origin; cylindrical wall to 3.2 m, hemispherical
 * dome above (radius 7) with an observing slit and a shutter. Telescope on a pier at the centre.
 * Control desk against the wall at the south-west (≈ x -4.3, z 4.3) facing the telescope; door east.
 * The dome (and slit) rotates with obs.domeAz; the telescope aims with obs.telAz / obs.telAlt.
 * Night vision rule: red LED floor strips; white work light only when obs.work > 0.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, mesh } from '../geometry.js';
import { glowSprite, lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { doorway, practicalLamp, railing } from '../kit/architecture.js';
import { controlDesk, drawMonitors, gasCylinders, place, serverRack, sign, stool, telescope, toolCart, toWorld, ledField } from '../kit/equipment.js';
import { skyDome } from '../kit/sky.js';
import { OBSERVATORY_STEPS, OBSERVATORY_STEP_WIDTH } from '../../library/floors.js';

const R = 7;
const WALL = 3.2;
const SLIT = 1.6; // slit width

const PRESETS: Record<string, Record<string, number>> = {
  observing: { shutter: 1, domeAz: 0, telAz: 0, telAlt: 0.85, red: 1, work: 0, screens: 1, signal: 0.15, anomaly: 0, alarm: 0, dust: 0.25 },
  closed: { shutter: 0, domeAz: 0.6, telAz: 0.6, telAlt: 1.45, red: 0.6, work: 1, screens: 0.6, signal: 0.05, anomaly: 0, alarm: 0, dust: 0.4 },
  sighting: { shutter: 1, domeAz: 0, telAz: 0, telAlt: 0.85, red: 0.8, work: 0, screens: 1, signal: 0.85, anomaly: 1, alarm: 0, dust: 0.3 },
  dawn: { shutter: 0.6, domeAz: 0, telAz: 0, telAlt: 1.45, red: 0.2, work: 0.4, screens: 0.3, signal: 0, anomaly: 0, alarm: 0, dust: 0.6 },
};

/** Dome shell with the slit triangles removed; the removed strip becomes the shutter. */
function domeGeometry() {
  const geo = new THREE.SphereGeometry(R, 96, 40, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const keep: number[] = [];
  const cut: number[] = [];
  const keepUv: number[] = [];
  const cutUv: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < 3; k++) {
      cx += pos.getX(i + k) / 3;
      cy += pos.getY(i + k) / 3;
      cz += pos.getZ(i + k) / 3;
    }
    // slit: runs from the horizon (−Z side) over the top to slightly past the zenith
    const inSlit = Math.abs(cx) < SLIT / 2 && cz < R * 0.18 && cy > 0.15;
    const dst = inSlit ? cut : keep;
    const dstUv = inSlit ? cutUv : keepUv;
    for (let k = 0; k < 3; k++) {
      dst.push(pos.getX(i + k), pos.getY(i + k) + WALL, pos.getZ(i + k));
      dstUv.push(uv.getX(i + k), uv.getY(i + k));
    }
  }
  const mk = (p: number[], u: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    g.computeVertexNormals();
    return g;
  };
  return { shell: mk(keep, keepUv), shutter: mk(cut, cutUv) };
}

export function buildObservatory(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.observing;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`obs.${k}`, v);
  const rand = prng(ctx.payload.seed + 606);
  const params = ctx.shot.environment.params;
  const name = String(params.observatory ?? 'Cerro Alto 2.1 m');
  const coords = String(params.coordinates ?? 'RA 17h42m  DEC -28°');
  const text = {
    station: name,
    originYear: '',
    title: `GUIDE CAM  ${coords}`,
    lines: [`${name.toUpperCase()}`, `TARGET  ${coords}`, 'SEEING 0.8"  HUMIDITY 14%', 'GUIDING  LOCKED', 'EXPOSURE 30 s  FRAME 01204'],
  };

  scene.background = new THREE.Color('#010203');
  scene.fog = new THREE.FogExp2('#05070a', 0.012);
  const sky = skyDome(ctx, { top: '#01030a', horizon: '#0b1424', stars: 1, milkyWay: 1 });

  // ------------------------------------------------------------------ floor, wall, dome
  const floor = mesh(new THREE.CircleGeometry(R, 72), M.surface('darkConcrete', { key: 'obsFloor', repeat: [5, 5], color: '#6c6f72' }), [0, 0, 0], [-Math.PI / 2, 0, 0]);
  floor.receiveShadow = true;
  scene.add(floor);
  const wallMat = M.surface('domePanel', { key: 'obsWall', repeat: [8, 1], color: '#8d918f' });
  const wall = mesh(new THREE.CylinderGeometry(R, R, WALL, 72, 1, true), wallMat, [0, WALL / 2, 0]);
  (wall.material as THREE.MeshStandardMaterial).side = THREE.BackSide;
  wall.receiveShadow = true;
  scene.add(wall);
  // dome ring girder + rails
  const steel = M.surface('brushedSteel', { key: 'obsSteel' });
  scene.add(ctx.shadows(mesh(new THREE.TorusGeometry(R - 0.12, 0.12, 10, 96), steel, [0, WALL, 0], [Math.PI / 2, 0, 0])));
  const domeGroup = new THREE.Group();
  scene.add(domeGroup);
  const { shell, shutter } = domeGeometry();
  const domeMat = M.surface('domePanel', { key: 'obsDome', repeat: [10, 4] });
  const domeMesh = new THREE.Mesh(shell, domeMat.clone());
  (domeMesh.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
  domeMesh.receiveShadow = true;
  domeGroup.add(domeMesh);
  // ribs inside the dome
  const ribMat = M.plain('domeRib', { color: '#5d615f', roughness: 0.5, metalness: 0.6 });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    if (Math.abs(Math.sin(a)) * R < SLIT && Math.cos(a) < 0) continue;
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 12; k++) {
      const th = (k / 12) * (Math.PI / 2) * 0.96;
      pts.push(new THREE.Vector3(Math.sin(a) * Math.cos(th) * (R - 0.08), WALL + Math.sin(th) * (R - 0.08), Math.cos(a) * Math.cos(th) * (R - 0.08)));
    }
    const rib = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.05, 6, false), ribMat);
    domeGroup.add(rib);
  }
  // slit edge rails
  for (const s of [-1, 1]) {
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 16; k++) {
      const th = 0.03 + (k / 16) * (Math.PI / 2 + 0.2);
      const z = -Math.cos(th) * R;
      const y = Math.sin(th) * R;
      const x = (s * SLIT) / 2;
      const scale = Math.sqrt(Math.max(0, R * R - x * x)) / R;
      pts.push(new THREE.Vector3(x, WALL + y * scale, z * scale));
    }
    domeGroup.add(ctx.shadows(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, 0.07, 8, false), steel)));
  }
  // shutter: rotates about the X axis over the top of the dome
  const shutterPivot = new THREE.Group();
  domeGroup.add(shutterPivot);
  const shutterMesh = new THREE.Mesh(shutter, domeMat.clone());
  (shutterMesh.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
  shutterMesh.position.y = -WALL;
  shutterMesh.scale.setScalar(1.012);
  const shutterHolder = new THREE.Group();
  shutterHolder.position.y = WALL;
  shutterHolder.add(shutterMesh);
  shutterPivot.add(shutterHolder);
  ctx.shadows(domeGroup, true, true);

  // ------------------------------------------------------------------ telescope and floor equipment
  const tel = telescope(ctx, 3.4);
  place(ctx, tel.group, [0, 0, 0]);
  // observing platform ring around the pier with railing
  const plat = new THREE.Group();
  plat.add(mesh(new THREE.RingGeometry(1.2, 2.2, 48), M.plain('platTop', { color: '#2c2f32', roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide }), [0, 0.6, 0], [-Math.PI / 2, 0, 0]));
  plat.add(mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.6, 48, 1, true), M.plain('platSide', { color: '#3a3e41', roughness: 0.5, metalness: 0.5 }), [0, 0.3, 0]));
  scene.add(ctx.shadows(plat));
  const railPts: Array<[number, number, number]> = [];
  for (let k = 0; k <= 20; k++) {
    const a = 0.5 + (k / 20) * (Math.PI * 2 - 1.0);
    railPts.push([Math.sin(a) * 2.1, 0.6, Math.cos(a) * 2.1]);
  }
  railing(ctx, M.plain('obsRailing', { color: '#3b3f42', roughness: 0.4, metalness: 0.6 }), railPts, 0.95);
  const stepsMat = M.plain('platTop', { color: '#2c2f32', roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide });
  OBSERVATORY_STEPS.forEach(({ y, z }, i) => {
    // (the set of the pinned films has them 5 cm further in, the middle tread under the edge of the platform)
    const mid = ctx.pinnedSet ? 2.6 - i * 0.3 : (z[0] + z[1]) / 2;
    scene.add(ctx.shadows(bbox(OBSERVATORY_STEP_WIDTH, 0.2, 0.3, stepsMat, [0, y - 0.1, mid], 0.01)));
  });

  const desk = controlDesk(ctx, 2.8, ['starcam', 'telemetry', 'terminal'], text, { rand });
  const deskPos: [number, number, number] = [-4.4, 0, 4.4];
  place(ctx, desk.group, deskPos, Math.atan2(-deskPos[0], -deskPos[2]) + Math.PI);
  place(ctx, stool(ctx), [-3.75, 0, 3.75], Math.PI / 4 + Math.PI);
  const rackLeds: THREE.Vector3[] = [];
  for (let i = 0; i < 3; i++) {
    const a = -2.3 - i * 0.12;
    const r = serverRack(ctx, i + 2);
    place(ctx, r.group, [Math.sin(a) * (R - 0.5), 0, Math.cos(a) * (R - 0.5)], a + Math.PI);
    rackLeds.push(...toWorld(r.group, r.leds));
  }
  const leds = ledField(ctx, rackLeds, [palette.alarmRed, '#7d9bc4', palette.sodiumAmber], ctx.payload.seed + 61);
  place(ctx, toolCart(ctx, rand), [4.6, 0, 3.6], -2.3);
  place(ctx, gasCylinders(ctx, 2, ['#4a5a6a', '#6b6e70']), [5.4, 0, -3.4], -1.0);
  const door = doorway(
    ctx,
    M.surface('paintedMetal', { key: 'obsFrame' }),
    M.surface('paintedMetal', { key: 'obsDoor', color: '#3d4446' }),
    new THREE.Vector3(R - 0.05, 0, 0.0),
    -Math.PI / 2,
    1.0,
    2.1,
    {},
  );
  door.set(0);
  const nameSign = sign(ctx, [name.toUpperCase(), 'RED LIGHT ONLY WHILE OBSERVING'], 1.5, 0.3, 'room');
  nameSign.position.set(R - 0.08, 2.5, 0);
  nameSign.rotation.y = -Math.PI / 2;
  scene.add(nameSign);

  // ------------------------------------------------------------------ light
  // red LED strip at the foot of the wall + under the desk
  const redStrip = mesh(new THREE.TorusGeometry(R - 0.05, 0.015, 6, 120), M.emissive('obsRedStrip', '#ff2a1a', 0), [0, 0.12, 0], [Math.PI / 2, 0, 0]);
  scene.add(redStrip);
  const redLights = [0, 1, 2, 3, 4, 5].map((i) => {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    const l = new THREE.PointLight('#ff2a1a', 0, 9, 1.4);
    l.position.set(Math.sin(a) * (R - 0.4), 0.4, Math.cos(a) * (R - 0.4));
    scene.add(l);
    return l;
  });
  // white work lights on the ring girder
  const work = [0.8, 2.4, 4.0, 5.6].map((a) => {
    const l = new THREE.SpotLight('#efe9de', 0, 16, 0.9, 0.9, 1.5);
    l.position.set(Math.sin(a) * (R - 0.3), WALL - 0.15, Math.cos(a) * (R - 0.3));
    l.target.position.set(0, 0.5, 0);
    scene.add(l, l.target);
    const lamp = mesh(new THREE.BoxGeometry(0.3, 0.12, 0.2), M.emissive(`obsWork${a}`, '#efe9de', 0), [l.position.x, l.position.y, l.position.z]);
    lamp.lookAt(0, 0.5, 0);
    scene.add(lamp);
    return { l, lamp };
  });
  const [workKey] = ctx.shadowCasters(
    work.map((w) => w.l),
    1,
  );
  workKey.castShadow = true;
  workKey.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize);
  workKey.shadow.bias = -0.0003;
  // starlight through the slit: very faint cold key from the slit direction
  const starKey = new THREE.DirectionalLight(palette.coldMoon, 0);
  starKey.position.set(0, 20, -12);
  scene.add(starKey);
  const slitShaft = lightCone(9, 1.6, palette.coldMoon, 0);
  slitShaft.position.set(0, WALL + R * 0.92, -R * 0.3);
  slitShaft.rotation.x = 0.35;
  domeGroup.add(slitShaft);
  const emergency = practicalLamp(ctx, [R - 0.15, 2.6, 1.0], palette.sodiumAmber, { range: 6 });
  // anomaly: a point of light in the slit sky (sky shader + glow sprite)
  const anomDir = new THREE.Vector3(0, Math.sin(0.85), -Math.cos(0.85));
  sky.uniforms.uAnomalyDir.value = anomDir.clone();
  const anomSprite = glowSprite(palette.anomalyViolet, 18, 0);
  anomSprite.position.copy(anomDir.clone().multiplyScalar(300));
  scene.add(anomSprite);
  const hemi = new THREE.HemisphereLight('#3a4766', '#140c0c', 0.05);
  scene.add(hemi);

  const q = ctx.payload.quality.particles;
  const dust = particleField({
    count: Math.floor(900 * q),
    box: new THREE.Box3(new THREE.Vector3(-R, 0, -R), new THREE.Vector3(R, WALL + R * 0.8, R)),
    mode: 'dust',
    color: '#d6dcff',
    size: 16,
    seed: ctx.payload.seed + 12,
    opacity: 0.35,
  });
  (dust.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(dust.points);

  const c = ctx.controls;
  ctx.targets.set('telescope.eyepiece', () => new THREE.Vector3(0, 1.4, 1.2));
  ctx.onUpdate((t) => {
    const shutterOpen = c.get('obs.shutter');
    shutterPivot.rotation.x = shutterOpen * 1.15;
    domeGroup.rotation.y = c.get('obs.domeAz');
    tel.setAim(c.get('obs.telAz'), c.get('obs.telAlt'));
    const red = c.get('obs.red');
    (redStrip.material as THREE.MeshStandardMaterial).emissiveIntensity = red * 3;
    redLights.forEach((l, i) => (l.intensity = red * 11 * (1 + fbm1(t + i, i) * 0.03)));
    const w = c.get('obs.work');
    work.forEach(({ l, lamp }) => {
      l.intensity = w * 30;
      (lamp.material as THREE.MeshStandardMaterial).emissiveIntensity = w * 4;
    });
    starKey.intensity = shutterOpen * 0.6;
    setConeOpacity(slitShaft, shutterOpen * 0.02 * (1 - w));
    hemi.intensity = 0.3 + shutterOpen * 0.15 + w * 0.3;
    const anomaly = c.get('obs.anomaly');
    sky.uniforms.uAnomaly.value = anomaly * (0.85 + 0.15 * Math.sin(t * 2.3));
    anomSprite.material.opacity = anomaly * 0.5 * shutterOpen;
    const screensOn = c.get('obs.screens');
    const signal = Math.max(c.get('obs.signal'), anomaly);
    drawMonitors(desk.monitors, t, screensOn, signal, c.get('post.glitch'));
    leds(t, screensOn * 0.6, signal);
    emergency(c.get('obs.alarm') * (Math.sin(t * 6) > 0 ? 1 : 0.2));
    dust.update(t, c.get('obs.dust'), 0);
  });
}
