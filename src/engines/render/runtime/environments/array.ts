/**
 * Environment: array-exterior — a near-future radio telescope array on a salt flat at dusk.
 *
 * Layout (metres): flat salt pan y = 0. Facility building centred at (0, 0, -30): low long block with a
 * glass atrium, lit ribbon windows and a roof edge LED line. Eight 12 m dishes on a line receding to the
 * north-east from (8, 0, -14) to (60, 0, -95). Access road from the camera side (z > 0) to the facility.
 * Distant mountains on a ring. Dishes aim with arr.dishAz / arr.dishAlt (all together, the array tracks).
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { fbm1, prng } from '../../../../core/math.js';
import { bbox, cylinder, lathe, levelFloor, mesh, patchOutline, tube, worldBox } from '../geometry.js';
import { glowSprite, lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { crate, place, sign } from '../kit/equipment.js';
import { ridgeRing, skyDome } from '../kit/sky.js';

const PRESETS: Record<string, Record<string, number>> = {
  dusk: { dusk: 1, windowLight: 0.8, dishAz: 0.4, dishAlt: 0.9, beacon: 1, dust: 0.3, wind: 0.4, anomaly: 0, roadLights: 0.6 },
  night: { dusk: 0.15, windowLight: 1, dishAz: 0.4, dishAlt: 1.1, beacon: 1, dust: 0.2, wind: 0.3, anomaly: 0, roadLights: 1 },
  anomaly: { dusk: 0.35, windowLight: 1, dishAz: 0, dishAlt: 0.6, beacon: 1, dust: 0.45, wind: 0.5, anomaly: 1, roadLights: 1 },
  dawn: { dusk: 0.7, windowLight: 0.3, dishAz: -0.6, dishAlt: 1.3, beacon: 0.5, dust: 0.5, wind: 0.6, anomaly: 0, roadLights: 0 },
};

/** One antenna: pedestal, yoke, paraboloid reflector with backing struts, feed on a tripod. */
function dish(ctx: BuildContext, diameter: number) {
  const M = ctx.materials;
  const white = M.plain('dishWhite', { color: '#d2d3ce', roughness: 0.45, metalness: 0.15 });
  const struct = M.plain('dishStruct', { color: '#9ea19c', roughness: 0.5, metalness: 0.5 });
  const R = diameter / 2;
  const g = new THREE.Group();
  g.add(cylinder(R * 0.22, R * 0.9, white, [0, R * 0.45, 0], 24, R * 0.16)); // pedestal
  g.add(cylinder(R * 0.3, 0.3, struct, [0, 0.15, 0], 24));
  const az = new THREE.Group();
  az.position.y = R * 0.9;
  g.add(az);
  az.add(cylinder(R * 0.18, 0.4, struct, [0, 0.2, 0], 20));
  for (const s of [-1, 1]) az.add(bbox(0.25, R * 0.5, 0.5, white, [s * R * 0.3, R * 0.25 + 0.3, 0], 0.03));
  const el = new THREE.Group();
  el.position.y = R * 0.55;
  az.add(el);
  // reflector: paraboloid surface of revolution, opening along +Y in el space
  const prof: Array<[number, number]> = [];
  for (let i = 0; i <= 16; i++) {
    const r = (i / 16) * R;
    prof.push([r, (r * r) / (4 * R * 0.42)]);
  }
  const refl = lathe(prof, M.plain('reflector', { color: '#e2e3de', roughness: 0.35, metalness: 0.2, side: THREE.DoubleSide }), 48);
  refl.position.y = R * 0.25;
  el.add(refl);
  const rim = mesh(new THREE.TorusGeometry(R, 0.05, 6, 48), struct, [0, R * 0.25 + (R * R) / (4 * R * 0.42), 0], [Math.PI / 2, 0, 0]);
  el.add(rim);
  // backing structure and quadripod feed
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    el.add(tube([new THREE.Vector3(0, 0, 0), new THREE.Vector3(Math.sin(a) * R * 0.7, R * 0.25 + 0.4, Math.cos(a) * R * 0.7)], 0.04, struct, 2));
  }
  const focal = R * 0.25 + R * 0.42 * 2.1;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    el.add(tube([new THREE.Vector3(Math.sin(a) * R * 0.85, R * 0.25 + R * 0.45, Math.cos(a) * R * 0.85), new THREE.Vector3(0, focal, 0)], 0.035, struct, 2));
  }
  el.add(cylinder(0.25, 0.6, white, [0, focal, 0], 16));
  const beacon = mesh(new THREE.SphereGeometry(0.1, 8, 6), M.emissive('dishBeacon', palette.alarmRed, 0), [0, focal + 0.35, 0]);
  el.add(beacon);
  ctx.shadows(g);
  return {
    group: g,
    beacon,
    aim(azimuth: number, altitude: number) {
      az.rotation.y = azimuth;
      el.rotation.x = -(Math.PI / 2 - altitude);
    },
  };
}

export function buildArray(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.dusk;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`arr.${k}`, v);
  const rand = prng(ctx.payload.seed + 808);
  const params = ctx.shot.environment.params;
  const name = String(params.facility ?? 'Kessler Deep Array');

  const fog = new THREE.FogExp2('#43404a', 0.0045);
  scene.fog = fog;
  const sky = skyDome(ctx, { top: '#101b33', horizon: '#5d5a78', stars: 0.6, glow: { azimuth: -2.4, color: '#ff9a5a', strength: 1.2, width: 1.4 } });
  ridgeRing(ctx, 420, 38, '#2a2a33', ctx.payload.seed % 17);
  ridgeRing(ctx, 300, 18, '#3a3740', (ctx.payload.seed % 13) + 5);

  // ------------------------------------------------------------------ ground
  const salt = M.surface('saltFlat', { repeat: [120, 120] });
  const road = M.plain('road', { color: '#3a3a3a', roughness: 0.85 });
  const roadLine = M.plain('roadLine', { color: '#c8b98a', roughness: 0.7 });
  const track = () => M.plain('track', { color: '#7d776b', roughness: 0.95 });
  const dashes: number[] = [];
  for (let z = 28; z > -26; z -= 4) dashes.push(z);
  if (ctx.pinnedSet) {
    const ground = mesh(new THREE.PlaneGeometry(900, 900), salt, [0, 0, 0], [-Math.PI / 2, 0, 0]);
    ground.receiveShadow = true;
    scene.add(ground);
    scene.add(mesh(new THREE.PlaneGeometry(7, 60), road, [0, 0.01, 0], [-Math.PI / 2, 0, 0]));
    for (const z of dashes) scene.add(mesh(new THREE.PlaneGeometry(0.15, 2), roadLine, [0, 0.015, z], [-Math.PI / 2, 0, 0]));
  } else
    // the road, its centre line and the service track to the dishes, all level with the salt
    scene.add(
      levelFloor({
        x: [-450, 450],
        z: [-450, 450],
        tile: 900,
        material: salt,
        patches: [
          { material: track(), outline: patchOutline(36, -55, 2.2, 100, -0.58) },
          { material: road, outline: patchOutline(0, 0, 7, 60) },
          ...dashes.map((z) => ({ material: roadLine, outline: patchOutline(0, z, 0.15, 2) })),
        ],
      }),
    );

  // ------------------------------------------------------------------ facility building
  const facade = M.surface('facadePanel', { repeat: [6, 1] });
  const dark = M.surface('anodizedDark', { key: 'arrDark' });
  const bld = new THREE.Group();
  bld.position.set(0, 0, -34);
  bld.add(mesh(worldBox(46, 6, 14, 4, 0.08), facade, [0, 3, 0]));
  bld.add(mesh(worldBox(47, 0.5, 15, 4, 0.04), dark, [0, 6.25, 0]));
  // ribbon windows (lit) on the south face
  const ribbon = new THREE.MeshStandardMaterial({ color: '#1c140a', emissive: '#ffc884', emissiveIntensity: 0, roughness: 0.2, metalness: 0.4 });
  for (const y of [1.8, 4.4]) bld.add(mesh(new THREE.PlaneGeometry(40, 1.1), ribbon, [0, y, 7.03]));
  for (let i = 0; i < 21; i++) bld.add(bbox(0.12, 6, 0.12, dark, [-20 + i * 2, 3, 7.05], 0.01));
  // glass atrium at the entrance (lit volume)
  const atriumGlass = new THREE.MeshStandardMaterial({ color: '#2b2116', emissive: '#ffd49a', emissiveIntensity: 0, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.85 });
  bld.add(mesh(worldBox(8, 9, 6, 2, 0.05), atriumGlass, [0, 4.5, 9]));
  for (let i = 0; i <= 8; i++) bld.add(bbox(0.1, 9, 0.1, dark, [-4 + i, 4.5, 12.02], 0.01));
  for (const y of [3, 6, 9]) bld.add(bbox(8.1, 0.1, 0.1, dark, [0, y, 12.02], 0.01));
  const ledLine = M.emissive('arrLed', '#9fc4e8', 0);
  bld.add(mesh(new THREE.BoxGeometry(46.5, 0.06, 0.06), ledLine, [0, 6.52, 7.52]));
  ctx.shadows(bld);
  scene.add(bld);
  const nameSign = sign(ctx, [name.toUpperCase()], 7, 0.7, 'room');
  const nsMat = nameSign.material as THREE.MeshStandardMaterial;
  nsMat.emissive = new THREE.Color('#ffffff');
  nsMat.emissiveMap = nsMat.map;
  nsMat.emissiveIntensity = 0;
  nameSign.position.set(-13, 5.2, -26.9);
  scene.add(nameSign);
  // a side hangar / instrument shed
  const shed = mesh(worldBox(12, 5, 10, 3, 0.06), M.surface('stationGrey'), [30, 2.5, -40]);
  scene.add(ctx.shadows(shed));
  place(ctx, crate(ctx, [2, 1.2, 1.2], 'ARRAY SPARES', '#3f4a52'), [7, 0, -22], 0.3);
  place(ctx, crate(ctx, [1.2, 0.9, 0.9]), [8.6, 0, -21.6], -0.2);
  // vehicle silhouette near the entrance (box truck, headlights optional)
  const truck = new THREE.Group();
  truck.add(mesh(worldBox(2.3, 2.4, 5.2, 2, 0.08), M.plain('truck', { color: '#c9c6bc', roughness: 0.5, metalness: 0.2 }), [0, 1.6, 0]));
  truck.add(mesh(worldBox(2.3, 1.6, 1.6, 2, 0.12), M.plain('truckCab', { color: '#c9c6bc', roughness: 0.5, metalness: 0.2 }), [0, 1.2, 3.4]));
  truck.add(mesh(new THREE.PlaneGeometry(2.0, 0.7), M.plain('truckGlass', { color: '#0b1016', roughness: 0.05, metalness: 0.5 }), [0, 1.6, 4.21]));
  for (const sx of [-1, 1]) for (const sz of [-1.6, 1.2, 3.4]) truck.add(cylinder(0.42, 0.3, M.plain('tyre', { color: '#141414', roughness: 0.9 }), [sx * 1.05, 0.42, sz], 16).rotateZ(Math.PI / 2));
  const headMat = M.emissive('headlights', '#fff3dc', 0);
  for (const sx of [-0.8, 0.8]) truck.add(mesh(new THREE.CircleGeometry(0.12, 12), headMat, [sx, 0.9, 4.21]));
  place(ctx, ctx.shadows(truck), [5, 0, -18], 2.6);

  // ------------------------------------------------------------------ antenna line
  const dishes: Array<ReturnType<typeof dish>> = [];
  for (let i = 0; i < 8; i++) {
    const u = i / 7;
    const d = dish(ctx, 12);
    place(ctx, d.group, [10 + u * 55 + (rand() - 0.5) * 2, 0, -14 - u * 85]);
    dishes.push(d);
  }
  // the service track to the dishes as the pinned film shows it: rolled about its length, not turned towards them
  if (ctx.pinnedSet) scene.add(mesh(new THREE.PlaneGeometry(2.2, 100), track(), [36, 0.008, -55], [-Math.PI / 2, -0.58, 0]));

  // ------------------------------------------------------------------ road lights
  const poles: Array<{ l: THREE.SpotLight; lamp: THREE.Mesh; cone: THREE.Mesh }> = [];
  for (const z of [22, 8, -6, -20]) {
    const x = -4.8;
    scene.add(ctx.shadows(cylinder(0.08, 7, M.plain('pole', { color: '#5b5f62', metalness: 0.6, roughness: 0.5 }), [x, 3.5, z], 8)));
    const lamp = mesh(new THREE.BoxGeometry(0.8, 0.12, 0.3), M.emissive(`roadLamp${z}`, '#ffe2b8', 0), [x + 0.6, 7, z]);
    scene.add(lamp);
    const l = new THREE.SpotLight('#ffd7a3', 0, 20, 0.85, 0.8, 1.5);
    l.position.set(x + 0.8, 6.9, z);
    l.target.position.set(x + 2.5, 0, z);
    scene.add(l, l.target);
    const cone = lightCone(7, 2.6, '#ffd7a3', 0);
    cone.position.set(x + 0.8, 6.9, z);
    scene.add(cone);
    poles.push({ l, lamp, cone });
  }

  // ------------------------------------------------------------------ sun / sky light
  const sun = new THREE.DirectionalLight('#ff9e6a', 0);
  sun.position.set(-120, 18, 90);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize);
  sun.shadow.camera.left = -60;
  sun.shadow.camera.right = 60;
  sun.shadow.camera.top = 60;
  sun.shadow.camera.bottom = -60;
  sun.shadow.camera.far = 400;
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  sun.target.position.set(10, 0, -40);
  scene.add(sun.target);
  const hemi = new THREE.HemisphereLight('#5d6f9a', '#3b3530', 0.4);
  scene.add(hemi);
  // anomaly: a vertical column of light far behind the array
  const column = lightCone(260, 6, palette.anomalyViolet, 0);
  column.position.set(140, 260, -260);
  scene.add(column);
  const anomGlow = glowSprite(palette.anomalyViolet, 60, 0);
  anomGlow.position.set(140, 4, -260);
  scene.add(anomGlow);

  const q = ctx.payload.quality.particles;
  const dust = particleField({
    count: Math.floor(1600 * q),
    box: new THREE.Box3(new THREE.Vector3(-25, 0, -40), new THREE.Vector3(25, 6, 30)),
    mode: 'snow',
    color: '#efe3d0',
    size: 22,
    seed: ctx.payload.seed + 15,
    opacity: 0.25,
  });
  (dust.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(dust.points);

  const dusk1 = { top: new THREE.Color('#101b33'), horizon: new THREE.Color('#5d5a78'), fog: new THREE.Color('#4d4a5c') };
  const night = { top: new THREE.Color('#03060c'), horizon: new THREE.Color('#141c2a'), fog: new THREE.Color('#0d1118') };
  const c = ctx.controls;
  ctx.targets.set('array.dish', () => dishes[0].group.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 7, 0)));
  ctx.onUpdate((t) => {
    const k = c.get('arr.dusk');
    (sky.uniforms.uTop.value as THREE.Color).copy(night.top).lerp(dusk1.top, k);
    (sky.uniforms.uHorizon.value as THREE.Color).copy(night.horizon).lerp(dusk1.horizon, k);
    sky.uniforms.uGlow.value = k * 2.2;
    sky.uniforms.uStars.value = 1 - k * 0.8;
    fog.color.copy(night.fog).lerp(dusk1.fog, k);
    sun.intensity = k * 1.4;
    hemi.intensity = 0.12 + k * 0.45;
    const wl = c.get('arr.windowLight');
    ribbon.emissiveIntensity = wl * 1.0;
    atriumGlass.emissiveIntensity = wl * 0.55;
    (ledLine as THREE.MeshStandardMaterial).emissiveIntensity = wl * 3;
    nsMat.emissiveIntensity = wl * 0.6;
    const az = c.get('arr.dishAz');
    const alt = c.get('arr.dishAlt');
    const b = c.get('arr.beacon');
    dishes.forEach((d, i) => {
      d.aim(az + Math.sin(i * 1.7) * 0.01, alt);
      (d.beacon.material as THREE.MeshStandardMaterial).emissiveIntensity = b * (Math.sin(t * Math.PI + i * 0.4) > 0.4 ? 8 : 0.3);
    });
    const rl = c.get('arr.roadLights');
    poles.forEach((p, i) => {
      p.l.intensity = rl * 60 * (1 + fbm1(t + i, i) * 0.03);
      (p.lamp.material as THREE.MeshStandardMaterial).emissiveIntensity = rl * 5;
      setConeOpacity(p.cone, rl * 0.035);
    });
    headMat.emissiveIntensity = rl * 2;
    const an = c.get('arr.anomaly');
    setConeOpacity(column, an * (0.12 + 0.03 * Math.sin(t * 1.7)));
    anomGlow.material.opacity = an * 0.6;
    dust.update(t, c.get('arr.dust'), c.get('arr.wind'));
  });
}
