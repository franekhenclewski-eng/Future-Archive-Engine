/**
 * Prop library. Each builder returns an Object3D placed by the shot spec and
 * registers its animated controls as "<placementId>.<control>".
 */
import * as THREE from 'three';
import type { PropPlacement } from '../../../core/schema.js';
import type { BuildContext } from './context.js';
import { palette } from '../../../core/style.js';
import { clamp, fbm1, prng } from '../../../core/math.js';
import { bbox, cylinder, lathe, mesh } from './geometry.js';
import { glowSprite, lightCone, setConeOpacity } from './atmosphere.js';
import { labelTexture, radialTexture } from './textures.js';
import * as K from './kit/equipment.js';
import type { ScreenKind } from './screens.js';
import { materialSwatches } from './pbr.js';

type PropBuilder = (ctx: BuildContext, p: PropPlacement) => THREE.Object3D;

// ------------------------------------------------------------------ Unit 7
const unit7: PropBuilder = (ctx, p) => {
  const id = p.id;
  const c = ctx.controls;
  c.define(`${id}.intensity`, 0.3);
  c.define(`${id}.spin`, 1);
  c.define(`${id}.present`, 1);
  c.define(`${id}.scorch`, 0);
  const M = ctx.materials;
  const root = new THREE.Group();
  const device = new THREE.Group();
  root.add(device);
  const body = M.surface('anodizedDark', { key: 'unit7' });
  const steel = M.surface('brushedSteel');

  // Machined, stepped pedestal — octagonal, precise: it must look *manufactured later than its surroundings*.
  const ped = lathe(
    [
      [0.0, 0],
      [0.62, 0],
      [0.62, 0.06],
      [0.56, 0.08],
      [0.5, 0.32],
      [0.44, 0.36],
      [0.3, 0.42],
      [0.26, 0.72],
      [0.34, 0.76],
      [0.34, 0.8],
      [0.0, 0.8],
    ],
    body,
    8,
  );
  ped.rotation.y = Math.PI / 8;
  device.add(ped);
  const collar = mesh(new THREE.TorusGeometry(0.3, 0.025, 8, 48), steel, [0, 0.79, 0], [Math.PI / 2, 0, 0]);
  device.add(collar);
  // seam light lines on the pedestal (anomaly color, very thin)
  const seamMat = new THREE.MeshStandardMaterial({ color: '#000', emissive: palette.anomalyViolet, emissiveIntensity: 0 });
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) / 8) * Math.PI * 2;
    const s = mesh(new THREE.BoxGeometry(0.008, 0.2, 0.008), seamMat, [Math.sin(a) * 0.49, 0.2, Math.cos(a) * 0.49]);
    s.rotation.y = a;
    s.rotation.x = 0.23 * Math.cos(0);
    device.add(s);
  }
  // serial plate (front, +z)
  const plateTex = labelTexture(512, 256, (g, w, h) => {
    g.fillStyle = '#b9bcbc';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#4a4d50';
    g.lineWidth = 6;
    g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = '#1b1d20';
    g.font = 'bold 40px "JetBrains Mono", monospace';
    g.fillText('HALDEN INSTRUMENTS', 30, 62);
    g.font = '30px "JetBrains Mono", monospace';
    g.fillText('MODEL  U-7  RECEIVER', 30, 112);
    g.fillText('SERIAL 0007', 30, 156);
    g.font = 'bold 34px "JetBrains Mono", monospace';
    g.fillText(`ASSEMBLED  ${String(p.params.assembled ?? '11 / 2031')}`, 30, 214);
    for (const [x, y] of [
      [22, 22],
      [w - 22, 22],
      [22, h - 22],
      [w - 22, h - 22],
    ])
      (g.beginPath(), g.arc(x, y, 7, 0, Math.PI * 2), g.fill());
  });
  const plate = mesh(new THREE.PlaneGeometry(0.34, 0.17), new THREE.MeshStandardMaterial({ map: plateTex, metalness: 0.6, roughness: 0.35 }), [0, 0.22, 0.5], [-0.24, 0, 0]);
  device.add(plate);
  ctx.targets.set(`${id}.plate`, () => plate.getWorldPosition(new THREE.Vector3()));

  // Gyroscopic ring assembly
  const ringsGroup = new THREE.Group();
  ringsGroup.position.y = 1.38;
  device.add(ringsGroup);
  const ringMat = M.plain(`ring-${id}`, { color: '#8e949b', metalness: 0.8, roughness: 0.5 });
  const rings: THREE.Object3D[] = [];
  const radii = [0.62, 0.5, 0.39];
  radii.forEach((r, i) => {
    const holder = new THREE.Group();
    const ring = mesh(new THREE.TorusGeometry(r, 0.028 - i * 0.004, 6, 160), ringMat);
    holder.add(ring);
    // emitter nodes along ring
    for (let k = 0; k < 6 + i * 2; k++) {
      const a = (k / (6 + i * 2)) * Math.PI * 2;
      holder.add(mesh(new THREE.BoxGeometry(0.035, 0.05, 0.07), steel, [Math.cos(a) * r, Math.sin(a) * r, 0], [0, 0, a]));
    }
    const nodeGlow = new THREE.Mesh(new THREE.TorusGeometry(r, 0.006, 4, 160), seamMat);
    nodeGlow.position.z = 0.03;
    holder.add(nodeGlow);
    holder.rotation.set(i === 0 ? Math.PI / 2 : 0.4 * i, i * 0.9, 0);
    ringsGroup.add(holder);
    rings.push(holder);
  });
  // support arms from pedestal to outer ring
  for (const s of [-1, 1]) {
    const arm = mesh(new THREE.BoxGeometry(0.05, 0.7, 0.06), body, [s * 0.47, 1.05, 0], [0, 0, s * 0.55]);
    device.add(arm);
  }
  // Core: violet-white, fresnel shell + inner lattice
  const coreUniforms = { uTime: { value: 0 }, uIntensity: { value: 0.3 }, uColor: { value: new THREE.Color(palette.anomalyViolet) } };
  const coreMat = new THREE.ShaderMaterial({
    uniforms: coreUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uIntensity; uniform vec3 uColor;
      varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){
        float f = pow(1.0 - abs(dot(vN, vV)), 2.0);
        float bands = 0.5 + 0.5*sin(vP.y*60.0 - uTime*9.0);
        vec3 hot = mix(uColor, vec3(1.0), 0.65);
        vec3 col = mix(hot, uColor, f) * (1.2 + bands*0.6*uIntensity);
        gl_FragColor = vec4(col * (0.35 + uIntensity*2.4), 1.0);
      }`,
  });
  const core = mesh(new THREE.SphereGeometry(0.17, 48, 32), coreMat);
  // glTF has no fresnel shader: other backends get an emissive sphere at the core's current intensity
  core.userData.exportNote = 'anomaly device core (fresnel shader → emissive substitute)';
  core.userData.exportMaterial = () => new THREE.MeshStandardMaterial({ color: '#000000', emissive: coreUniforms.uColor.value, emissiveIntensity: 0.35 + coreUniforms.uIntensity.value * 2.4 });
  ringsGroup.add(core);
  const lattice = mesh(new THREE.IcosahedronGeometry(0.24, 1), new THREE.MeshBasicMaterial({ color: palette.anomalyViolet, wireframe: true, transparent: true, opacity: 0.28 }));
  ringsGroup.add(lattice);
  const halo = glowSprite(palette.anomalyViolet, 0.9, 0.3);
  ringsGroup.add(halo);
  const coreLight = new THREE.PointLight(palette.anomalyViolet, 0, 16, 1.6);
  ringsGroup.add(coreLight);
  // upward beam (only at high intensity)
  const beam = lightCone(3.0, 0.5, palette.anomalyViolet, 0);
  beam.rotation.x = Math.PI;
  beam.position.y = 0.05;
  ringsGroup.add(beam);
  ctx.targets.set(`${id}`, () => root.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1.0, 0)));
  ctx.targets.set(`${id}.core`, () => core.getWorldPosition(new THREE.Vector3()));
  ctx.shadows(device);
  core.castShadow = false;
  lattice.castShadow = false;

  // scorch decal on the floor (aftermath)
  const scorchTex = radialTexture(256, [
    [0, 'rgba(20,16,14,0.0)'],
    [0.45, 'rgba(10,8,8,0.55)'],
    [0.62, 'rgba(6,5,5,0.95)'],
    [0.72, 'rgba(30,24,20,0.5)'],
    [1, 'rgba(0,0,0,0)'],
  ]);
  const scorch = mesh(
    new THREE.PlaneGeometry(2.4, 2.4),
    new THREE.MeshStandardMaterial({ map: scorchTex, transparent: true, depthWrite: false, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2 }),
    [0, 0.006, 0],
    [-Math.PI / 2, 0, 0],
  );
  scorch.receiveShadow = true;
  root.add(scorch);

  const jitterRand = prng(ctx.payload.setSeed + 77);
  void jitterRand;
  ctx.onUpdate((t) => {
    const I = c.get(`${id}.intensity`);
    const spin = c.get(`${id}.spin`);
    const present = c.get(`${id}.present`) > 0.5;
    device.visible = present;
    const sc = c.get(`${id}.scorch`);
    scorch.visible = sc > 0.01;
    (scorch.material as THREE.MeshStandardMaterial).opacity = sc;
    if (!present) {
      coreLight.intensity = 0;
      return;
    }
    const pulse = 0.85 + 0.15 * Math.sin(t * (3 + I * 9));
    coreUniforms.uTime.value = t;
    coreUniforms.uIntensity.value = I * pulse;
    coreLight.intensity = (0.4 + I * I * 26) * pulse;
    seamMat.emissiveIntensity = (0.2 + I * 2.2) * pulse;
    (halo.material as THREE.SpriteMaterial).opacity = clamp(0.08 + I * 0.45) * pulse;
    halo.scale.setScalar(0.7 + I * 1.3);
    setConeOpacity(beam, Math.max(0, I - 0.55) * 0.35);
    const vib = Math.max(0, I - 0.6) * 0.02;
    rings.forEach((r, i) => {
      const dir = i % 2 === 0 ? 1 : -1;
      const speed = (0.25 + i * 0.12) * spin * (0.6 + I * 1.6);
      r.rotation.y = i * 0.9 + dir * t * speed + fbm1(t * 30 + i, i) * vib;
      r.rotation.x = (i === 0 ? Math.PI / 2 : 0.4 * i) + dir * t * speed * 0.6;
    });
    lattice.rotation.set(t * 0.7, t * 0.5, 0);
    lattice.scale.setScalar(1 + Math.sin(t * 6) * 0.04 * I);
  });
  return root;
};

// ------------------------------------------------------------------ teleprinter note
const note: PropBuilder = (ctx, p) => {
  const text = String(p.params.text ?? 'DO NOT BUILD IT');
  ctx.controls.define(`${p.id}.reveal`, 1);
  const tex = labelTexture(512, 700, (g, w, h) => {
    g.fillStyle = '#e4dccb';
    g.fillRect(0, 0, w, h);
    // tractor-feed holes
    g.fillStyle = '#9b9384';
    for (let y = 20; y < h; y += 40) {
      g.beginPath();
      g.arc(18, y, 7, 0, Math.PI * 2);
      g.arc(w - 18, y, 7, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#26231f';
    g.font = '24px "JetBrains Mono", monospace';
    const header = [`${String(p.params.station ?? 'Meridian').toUpperCase()} STN  TTY-2`, `${String(p.params.date ?? '04.03.1987')}  ${String(p.params.time ?? '02:14')}`, '----------------------'];
    header.forEach((l, i) => g.fillText(l, 50, 60 + i * 34));
    g.font = 'bold 46px "JetBrains Mono", monospace';
    const words = text.split(' ');
    let line = '';
    let y = 250;
    for (const wd of words) {
      if ((line + ' ' + wd).trim().length > 12) {
        g.fillText(line.trim(), 50, y);
        y += 62;
        line = wd;
      } else line += ' ' + wd;
    }
    g.fillText(line.trim(), 50, y);
    // torn bottom edge
    g.fillStyle = 'rgba(0,0,0,1)';
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 16) g.lineTo(x, h - 10 - ((x * 7919) % 23));
    g.lineTo(w, h);
    g.fill();
  });
  const m = mesh(
    new THREE.PlaneGeometry(0.21, 0.29),
    new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, roughness: 0.92, side: THREE.DoubleSide }),
    [0, 0.002, 0],
    [-Math.PI / 2, 0, 0],
  );
  m.receiveShadow = true;
  const g = new THREE.Group();
  g.add(m);
  ctx.targets.set(p.id, () => g.getWorldPosition(new THREE.Vector3()));
  return g;
};

// ------------------------------------------------------------------ chair
const chair: PropBuilder = (ctx, p) => {
  const M = ctx.materials;
  const g = new THREE.Group();
  const seat = M.plain('chairSeat', { color: '#3a3f3c', roughness: 0.8 });
  const metal = M.plain('chairMetal', { color: '#2a2a2a', metalness: 0.7, roughness: 0.4 });
  g.add(bbox(0.46, 0.08, 0.46, seat, [0, 0.47, 0], 0.03));
  g.add(bbox(0.44, 0.45, 0.06, seat, [0, 0.8, -0.22], 0.03));
  g.add(cylinder(0.025, 0.4, metal, [0, 0.25, 0], 10));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = mesh(new THREE.BoxGeometry(0.04, 0.03, 0.3), metal, [Math.sin(a) * 0.14, 0.05, Math.cos(a) * 0.14]);
    leg.rotation.y = a;
    g.add(leg);
  }
  ctx.shadows(g);
  if (!p.params.tipped) return g;
  // on its side, on a foot and the edge of its back (3.7 degrees beyond lying straight); the group outside it is the prop, which placeProp
  // puts where the spec has it
  g.rotation.z = Math.PI / 2 + 0.0645;
  g.position.y = -new THREE.Box3().setFromObject(g, true).min.y;
  return new THREE.Group().add(g);
};

// ------------------------------------------------------------------ equipment case
const equipmentCase: PropBuilder = (ctx) => {
  const g = new THREE.Group();
  const alu = ctx.materials.surface('brushedSteel', { key: 'case' });
  g.add(bbox(0.7, 0.35, 0.45, alu, [0, 0.175, 0], 0.03));
  for (const x of [-0.25, 0, 0.25]) g.add(bbox(0.03, 0.36, 0.46, alu, [x, 0.175, 0], 0.01));
  g.add(bbox(0.16, 0.03, 0.03, ctx.materials.plain('caseHandle', { color: '#111' }), [0, 0.37, 0], 0.01));
  return ctx.shadows(g);
};

// ------------------------------------------------------------------ work lamp
const workLamp: PropBuilder = (ctx, p) => {
  ctx.controls.define(`${p.id}.on`, 1);
  const g = new THREE.Group();
  const M = ctx.materials;
  const metal = M.plain('tripod', { color: '#1c1c1c', metalness: 0.6, roughness: 0.4 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.0, 6), metal, [Math.sin(a) * 0.16, 0.48, Math.cos(a) * 0.16]);
    leg.rotation.set(Math.cos(a) * 0.33, 0, -Math.sin(a) * 0.33);
    g.add(leg);
  }
  const head = bbox(0.26, 0.2, 0.12, M.plain('lampHead', { color: palette.expeditionOrange, roughness: 0.6 }), [0, 1.05, 0], 0.02);
  g.add(head);
  const lens = mesh(new THREE.PlaneGeometry(0.22, 0.16), M.emissive(`lens-${p.id}`, palette.sodiumAmber, 0), [0, 1.05, 0.061]);
  g.add(lens);
  const light = new THREE.SpotLight(palette.sodiumAmber, 0, 12, 0.9, 0.7, 1.6);
  light.position.set(0, 1.05, 0.1);
  light.target.position.set(0, 0.2, 3);
  light.castShadow = true;
  light.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize / 2);
  light.shadow.bias = -0.0004;
  g.add(light, light.target);
  ctx.onUpdate(() => {
    const on = ctx.controls.get(`${p.id}.on`);
    light.intensity = on * 12;
    (lens.material as THREE.MeshStandardMaterial).emissiveIntensity = on * 2.5;
  });
  return ctx.shadows(g);
};

// ------------------------------------------------------------------ dropped flashlight
const droppedFlashlight: PropBuilder = (ctx, p) => {
  ctx.controls.define(`${p.id}.on`, 1);
  const g = new THREE.Group();
  const body = mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.26, 14), ctx.materials.plain('flBody', { color: '#1c1c1c', metalness: 0.6, roughness: 0.35 }), [0, 0.024, 0], [0, 0, Math.PI / 2]);
  g.add(body);
  const lens = mesh(new THREE.CircleGeometry(0.025, 16), ctx.materials.emissive(`flLens-${p.id}`, '#fff1d6', 6), [0.131, 0.024, 0], [0, Math.PI / 2, 0]);
  g.add(lens);
  const light = new THREE.SpotLight('#fff0d8', 0, 14, 0.4, 0.6, 1.4);
  light.position.set(0.14, 0.04, 0);
  light.target.position.set(3, -0.05, 0);
  light.castShadow = true;
  light.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize / 2);
  light.shadow.bias = -0.0005;
  g.add(light, light.target);
  const cone = lightCone(4, 0.9, '#fff0d8', 0.05);
  cone.position.set(0.14, 0.04, 0);
  cone.rotation.z = Math.PI / 2 - 0.02;
  g.add(cone);
  const glow = glowSprite('#fff0d8', 0.3, 0.6);
  glow.position.set(0.15, 0.03, 0);
  g.add(glow);
  ctx.onUpdate(() => {
    const on = ctx.controls.get(`${p.id}.on`);
    light.intensity = on * 40;
    setConeOpacity(cone, on * 0.05);
    (glow.material as THREE.SpriteMaterial).opacity = on * 0.6;
  });
  body.castShadow = true;
  return g;
};

// ------------------------------------------------------------------ kit props (asset library, src/engines/render/runtime/kit)
const kitProps: Record<string, PropBuilder> = {
  'lab-bench': (ctx, p) => K.labBench(ctx, Number(p.params.length ?? 2.4), prng(ctx.payload.setSeed + p.id.length)),
  workbench: (ctx, p) => K.workbench(ctx, Number(p.params.length ?? 1.8), prng(ctx.payload.setSeed + p.id.length)),
  'server-rack': (ctx, p) => K.serverRack(ctx, Number(p.params.variant ?? 0)).group,
  crate: (ctx, p) => K.crate(ctx, [Number(p.params.w ?? 1), Number(p.params.h ?? 0.7), Number(p.params.d ?? 0.7)], p.params.stencil ? String(p.params.stencil) : undefined),
  'gas-cylinders': (ctx, p) => K.gasCylinders(ctx, Number(p.params.count ?? 3)),
  'tool-cart': (ctx, p) => K.toolCart(ctx, prng(ctx.payload.setSeed + p.id.length)),
  stool: (ctx) => K.stool(ctx),
  microscope: (ctx) => K.microscope(ctx),
  centrifuge: (ctx) => K.centrifuge(ctx),
  incubator: (ctx) => K.incubator(ctx),
  'specimen-tank': (ctx, p) => {
    ctx.controls.define(`${p.id}.glow`, 0.8);
    ctx.controls.define(`${p.id}.anomaly`, 0);
    const tk = K.specimenTank(ctx, 0.42, 1.75, p.id.length + 3);
    ctx.onUpdate((t, c) => tk.set(c.controls.get(`${p.id}.glow`), t, c.controls.get(`${p.id}.anomaly`)));
    return tk.group;
  },
  monitor: (ctx, p) => {
    ctx.controls.define(`${p.id}.activity`, 1);
    ctx.controls.define(`${p.id}.signal`, 0.3);
    const kind = String(p.params.kind ?? 'telemetry') as ScreenKind;
    const m = K.monitor(
      ctx,
      kind,
      Number(p.params.w ?? 0.6),
      Number(p.params.h ?? 0.4),
      { station: String(p.params.station ?? 'Meridian'), originYear: '', title: p.params.title ? String(p.params.title) : undefined },
      { stand: true },
    );
    ctx.onUpdate((t, c) => K.drawMonitors([m.handle], t, c.controls.get(`${p.id}.activity`), c.controls.get(`${p.id}.signal`), c.controls.get('post.glitch')));
    return new THREE.Group().add(m.group); // (the monitor stands 13 cm up in its group, on its stand)
  },
  'wall-sign': (ctx, p) => {
    const g = new THREE.Group();
    const lines = String(p.params.text ?? 'NOTICE').split('|');
    g.add(K.sign(ctx, lines, Number(p.params.w ?? 1.2), Number(p.params.h ?? 0.3), String(p.params.style ?? 'room') as 'room' | 'hazard' | 'emergency'));
    return g;
  },
};

/** A builder returns its prop at the origin, upright and unturned: placeProp (context.ts) owns the group it returns. */
export const propBuilders: Record<string, PropBuilder> = {
  ...kitProps,
  unit7,
  'teleprinter-note': note,
  'office-chair': chair,
  'equipment-case': equipmentCase,
  'work-lamp': workLamp,
  'dropped-flashlight': droppedFlashlight,
  'material-swatches': (ctx, p) => materialSwatches(ctx, p.params),
};
