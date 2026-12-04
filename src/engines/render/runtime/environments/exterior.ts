/**
 * Environment: station-exterior — Meridian Station on the ice plateau, night.
 * Scale cues matter: marker flags, stilts, railings and a 22 m mast give the
 * viewer an immediate sense of size and isolation.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { prng } from '../../../../core/math.js';
import { bbox, cylinder, lathe, mergeStatic, mesh, worldBox } from '../geometry.js';
import { glowSprite, lightCone, particleField, setConeOpacity } from '../atmosphere.js';
import { noiseField } from '../textures.js';

const PRESETS: Record<string, Record<string, number>> = {
  night: { snow: 0.55, wind: 0.35, beacon: 1, windowLight: 1, aurora: 0 },
  storm: { snow: 1, wind: 0.9, beacon: 1, windowLight: 0.8, aurora: 0 },
};

function skyDome(ctx: BuildContext) {
  const uniforms = {
    uTop: { value: new THREE.Color(palette.skyTop) },
    uHorizon: { value: new THREE.Color(palette.skyHorizon) },
    uAurora: { value: 0 },
    uTime: { value: 0 },
    uAuroraColor: { value: new THREE.Color(palette.anomalyViolet) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop, uHorizon, uAuroraColor; uniform float uAurora, uTime; varying vec3 vDir;
      float hash(vec3 p){ p = fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      void main(){
        float h = clamp(vDir.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uTop, pow(h, 0.45));
        // stars: hashed cells on the sphere
        vec3 cell = floor(vDir*420.0);
        float s = hash(cell);
        float star = step(0.9965, s) * smoothstep(0.02, 0.25, h) * (0.4 + 0.6*hash(cell+3.1));
        col += vec3(star) * 0.9;
        // faint aurora band
        float band = exp(-pow((vDir.y-0.32-0.06*sin(vDir.x*5.0+uTime*0.2))*9.0, 2.0));
        float curtain = 0.6+0.4*sin(atan(vDir.z, vDir.x)*7.0 + uTime*0.3);
        col += uAuroraColor * band * curtain * uAurora * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(400, 48, 24), mat);
  dome.renderOrder = -10;
  dome.frustumCulled = false;
  dome.userData.exportNote = 'sky dome (procedural shader; other backends use the world colour from the scene contract)';
  ctx.scene.add(dome);
  return uniforms;
}

function terrain(ctx: BuildContext) {
  const size = 360;
  const seg = 180;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const nf = noiseField(128, ctx.payload.seed + 5, 4, 4, 0.5);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const u = Math.floor(((x / size + 0.5) * 127 + 128) % 128);
    const v = Math.floor(((z / size + 0.5) * 127 + 128) % 128);
    const dist = Math.hypot(x, z + 20);
    // flatten the station pad, raise dunes and distant ridges
    const flat = Math.min(1, Math.max(0, (dist - 18) / 30));
    const dune = (nf[v * 128 + u] - 0.5) * 2.2 + Math.sin(x * 0.08 + z * 0.03) * 0.35;
    const ridge = Math.max(0, dist - 90) * 0.06;
    pos.setY(i, dune * flat + ridge * (0.5 + nf[(u * 7) % 128] * 0.8));
  }
  geo.computeVertexNormals();
  const mat = ctx.materials.surface('snow', { repeat: [60, 60] });
  const m = new THREE.Mesh(geo, mat);
  m.receiveShadow = true;
  ctx.scene.add(m);
}

/** One station module on stilts. */
function module(ctx: BuildContext, w: number, h: number, d: number, pos: THREE.Vector3, rotY: number, lit: boolean[]) {
  const M = ctx.materials;
  const g = new THREE.Group();
  g.position.copy(pos);
  g.rotation.y = rotY;
  const lift = 1.6;
  const panel = M.surface('stationPanel');
  const grey = M.surface('stationGrey');
  g.add(mesh(worldBox(w, h, d, 3, 0.08), panel, [0, lift + h / 2, 0]));
  g.add(mesh(worldBox(w + 0.2, 0.18, d + 0.2, 3, 0.04), grey, [0, lift + h + 0.09, 0])); // roof cap
  g.add(mesh(worldBox(w + 0.1, 0.22, d + 0.1, 3, 0.03), grey, [0, lift - 0.05, 0])); // underframe
  const stiltMat = M.plain('stilt', { color: '#3c3f41', metalness: 0.5, roughness: 0.6 });
  const stilts: THREE.Mesh[] = [];
  for (const sx of [-w / 2 + 0.4, 0, w / 2 - 0.4]) for (const sz of [-d / 2 + 0.4, d / 2 - 0.4]) stilts.push(cylinder(0.12, lift, stiltMat, [sx, lift / 2, sz], 10));
  g.add(mergeStatic(stilts, stiltMat));
  // windows along +z face
  const n = lit.length;
  const winDark = M.plain('winDark', { color: '#0b1016', roughness: 0.08, metalness: 0.4 });
  const windowLights: THREE.Mesh[] = [];
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + ((i + 0.5) * w) / n;
    const frame = bbox(0.95, 0.75, 0.08, grey, [x, lift + h * 0.58, d / 2 + 0.02], 0.02);
    g.add(frame);
    const glassMat = lit[i] ? M.emissive(`win${i}${pos.x}`, palette.sodiumAmber, 0, '#2a1a08') : winDark;
    const glass = mesh(new THREE.PlaneGeometry(0.8, 0.6), glassMat, [x, lift + h * 0.58, d / 2 + 0.065]);
    g.add(glass);
    if (lit[i]) windowLights.push(glass);
  }
  // railing walkway in front
  const rail = M.plain('rail', { color: '#9a9c98', metalness: 0.6, roughness: 0.5 });
  g.add(bbox(w, 0.06, 1.1, grey, [0, lift - 0.03, d / 2 + 0.6], 0.01));
  const posts: THREE.Mesh[] = [];
  for (let x = -w / 2; x <= w / 2 + 0.01; x += w / 6) posts.push(cylinder(0.025, 1.0, rail, [x, lift + 0.5, d / 2 + 1.12], 6));
  g.add(mergeStatic(posts, rail));
  const top = mesh(new THREE.CylinderGeometry(0.03, 0.03, w, 6), rail, [0, lift + 1.0, d / 2 + 1.12], [0, 0, Math.PI / 2]);
  g.add(top);
  ctx.shadows(g);
  ctx.scene.add(g);
  return { group: g, windowLights };
}

export function buildExterior(ctx: BuildContext) {
  const { scene, materials: M } = ctx;
  const preset = PRESETS[ctx.shot.lighting.preset] ?? PRESETS.night;
  for (const [k, v] of Object.entries(preset)) ctx.controls.define(`ext.${k}`, v);
  const rand = prng(ctx.payload.seed + 202);
  scene.fog = new THREE.FogExp2('#16212d', 0.022);
  const sky = skyDome(ctx);
  terrain(ctx);

  // station cluster
  const st = ctx.anchor('station');
  const lab = module(ctx, 9, 3.0, 4.2, new THREE.Vector3(st.x + 2, 0, st.z + 2.6), 0, [false, true, false, false]);
  const mod2 = module(ctx, 7, 3.0, 4.2, new THREE.Vector3(st.x - 7.5, 0, st.z + 1.2), 0.18, [false, false, false]);
  const mod3 = module(ctx, 6, 2.6, 4.0, new THREE.Vector3(st.x + 11.5, 0, st.z - 2), -0.25, [false, false]);
  void mod2;
  void mod3;
  // connecting tunnel
  scene.add(ctx.shadows(mesh(worldBox(4.0, 2.2, 2.2, 3, 0.05), M.surface('stationGrey'), [st.x - 3.4, 2.7, st.z + 2.0])));
  // the lit lab window spill onto snow
  const win = ctx.anchor('labWindow');
  const spill = new THREE.SpotLight(palette.sodiumAmber, 0, 26, 0.85, 0.8, 1.5);
  spill.position.set(win.x, win.y, win.z + 0.3);
  spill.target.position.set(win.x, 0, win.z + 9);
  scene.add(spill, spill.target);
  const winGlow = glowSprite(palette.sodiumAmber, 1.6, 0.25);
  winGlow.position.set(win.x, win.y, win.z + 0.25);
  scene.add(winGlow);

  // lattice radio mast with beacon
  const mastPos = ctx.anchor('mast');
  const mastMat = M.plain('mast', { color: '#9b3a2c', metalness: 0.4, roughness: 0.6 });
  const members: THREE.Mesh[] = [];
  const legs = 3;
  const height = 22;
  const baseR = 1.3;
  const topR = 0.35;
  const legPt = (i: number, y: number) => {
    const a = (i / legs) * Math.PI * 2;
    const r = baseR + (topR - baseR) * (y / height);
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
  };
  const strut = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const len = a.distanceTo(b);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 5), mastMat);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    members.push(m);
  };
  for (let i = 0; i < legs; i++) strut(legPt(i, 0), legPt(i, height), 0.06);
  for (let y = 0; y < height; y += 1.6) {
    for (let i = 0; i < legs; i++) {
      strut(legPt(i, y), legPt((i + 1) % legs, y + 1.6), 0.022);
      strut(legPt(i, y + 1.6), legPt((i + 1) % legs, y + 1.6), 0.022);
    }
  }
  const mast = mergeStatic(members, mastMat);
  mast.position.copy(mastPos);
  mast.castShadow = true;
  scene.add(mast);
  // guy wires
  const wireMat = M.plain('wire', { color: '#222' });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const top = mastPos.clone().add(new THREE.Vector3(0, height * 0.8, 0));
    const ground = mastPos.clone().add(new THREE.Vector3(Math.cos(a) * 12, 0, Math.sin(a) * 12));
    const len = top.distanceTo(ground);
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, len, 3), wireMat);
    w.position.copy(top).add(ground).multiplyScalar(0.5);
    w.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), ground.clone().sub(top).normalize());
    scene.add(w);
  }
  const beaconMat = M.emissive('mastBeacon', palette.alarmRed, 0, '#300');
  const beacon = mesh(new THREE.SphereGeometry(0.22, 16, 10), beaconMat, [mastPos.x, mastPos.y + height + 0.25, mastPos.z]);
  scene.add(beacon);
  const beaconGlow = glowSprite(palette.alarmRed, 4, 0);
  beaconGlow.position.copy(beacon.position);
  scene.add(beaconGlow);
  const beaconLight = new THREE.PointLight(palette.alarmRed, 0, 40, 1.5);
  beaconLight.position.copy(beacon.position);
  scene.add(beaconLight);

  // parabolic dish
  const dishPos = ctx.anchor('dish');
  const dish = new THREE.Group();
  dish.position.copy(dishPos);
  const dishMat = M.plain('dish', { color: '#c9c9c2', roughness: 0.5, metalness: 0.2, side: THREE.DoubleSide });
  dish.add(cylinder(0.35, 3.2, M.surface('stationGrey'), [0, 1.6, 0], 12));
  const bowl = lathe(
    Array.from({ length: 12 }, (_, i) => {
      const r = (i / 11) * 2.6;
      return [r, (r * r) / 7] as [number, number];
    }),
    dishMat,
    40,
  );
  bowl.position.set(0, 3.6, 0);
  bowl.rotation.set(-0.9, 0.6, 0);
  dish.add(bowl);
  ctx.shadows(dish);
  scene.add(dish);

  // marker flag line leading to the station + fuel drums
  const poleMat = M.plain('pole', { color: '#6b5a3a', roughness: 0.8 });
  const flagMat = M.plain('flag', { color: '#7a1f18', roughness: 0.9, side: THREE.DoubleSide });
  const flags: THREE.Mesh[] = [];
  for (let i = 0; i < 9; i++) {
    const z = 10 - i * 4;
    const x = -1.6 + Math.sin(i * 0.7) * 0.8;
    scene.add(ctx.shadows(cylinder(0.02, 1.6, poleMat, [x, 0.8, z], 5)));
    const f = mesh(new THREE.PlaneGeometry(0.35, 0.25, 4, 1), flagMat, [x + 0.18, 1.45, z]);
    f.castShadow = true;
    scene.add(f);
    flags.push(f);
  }
  const drumMat = M.plain('drum', { color: '#3f4f5a', roughness: 0.6, metalness: 0.4 });
  for (let i = 0; i < 6; i++) {
    const d = cylinder(0.3, 0.88, drumMat, [st.x + 7 + (i % 3) * 0.65, 0.44, st.z + 7 + Math.floor(i / 3) * 0.65], 18);
    scene.add(ctx.shadows(d));
  }
  // snow caps on drums/edges hint: simple white discs
  const capMat = M.plain('snowcap', { color: palette.snow, roughness: 0.9 });
  for (let i = 0; i < 6; i++) scene.add(cylinder(0.29, 0.04, capMat, [st.x + 7 + (i % 3) * 0.65, 0.9, st.z + 7 + Math.floor(i / 3) * 0.65], 18));

  // moonlight + sky fill
  const moon = new THREE.DirectionalLight(palette.coldMoon, 2.4);
  moon.position.set(-30, 40, 25);
  moon.target.position.set(0, 0, -20);
  moon.castShadow = true;
  moon.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize);
  const sc = moon.shadow.camera as THREE.OrthographicCamera;
  sc.left = -40;
  sc.right = 40;
  sc.top = 40;
  sc.bottom = -40;
  sc.near = 1;
  sc.far = 140;
  moon.shadow.bias = -0.0005;
  moon.shadow.normalBias = 0.05;
  scene.add(moon, moon.target);
  scene.add(new THREE.HemisphereLight('#4a6488', '#c0cad6', 0.75));

  const snow = particleField({
    count: Math.floor(6000 * ctx.payload.quality.particles),
    box: new THREE.Box3(new THREE.Vector3(-30, 0, -45), new THREE.Vector3(30, 18, 25)),
    mode: 'snow',
    color: '#e8eef5',
    size: 22,
    seed: ctx.payload.seed + 11,
    opacity: 0.9,
  });
  (snow.points.material as THREE.ShaderMaterial).uniforms.uPixel.value = ctx.payload.quality.height / 1920;
  scene.add(snow.points);
  const windowShaft = lightCone(8, 2.4, palette.sodiumAmber, 0);
  windowShaft.position.set(win.x, win.y, win.z + 0.3);
  windowShaft.rotation.x = -1.2;
  scene.add(windowShaft);
  void rand;

  const c = ctx.controls;
  ctx.onUpdate((t) => {
    const blink = c.get('ext.beacon') * (Math.sin(t * Math.PI * 2 * 0.75) > 0.55 ? 1 : 0.04);
    beaconMat.emissiveIntensity = blink * 14;
    beaconLight.intensity = blink * 120;
    (beaconGlow.material as THREE.SpriteMaterial).opacity = blink * 0.8;
    const wl = c.get('ext.windowLight');
    lab.windowLights.forEach((w) => ((w.material as THREE.MeshStandardMaterial).emissiveIntensity = wl * 2.2));
    spill.intensity = wl * 40;
    (winGlow.material as THREE.SpriteMaterial).opacity = wl * 0.22;
    setConeOpacity(windowShaft, wl * 0.03);
    sky.uTime.value = t;
    sky.uAurora.value = c.get('ext.aurora');
    const wind = c.get('ext.wind');
    snow.update(t, c.get('ext.snow'), wind);
    flags.forEach((f, i) => {
      const pos = f.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let k = 0; k < pos.count; k++) {
        const x = (k % 5) / 4;
        pos.setZ(k, Math.sin(t * 9 + i + x * 4) * 0.05 * x * (0.4 + wind));
      }
      pos.needsUpdate = true;
    });
  });
}
