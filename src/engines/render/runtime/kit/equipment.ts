/**
 * Equipment kit (browser runtime): reusable furniture, instruments and technical props for every location.
 *
 * Convention: each builder returns a Group whose origin is on the floor at the object's footprint centre,
 * front facing +Z. The caller positions/rotates it and adds it to the scene. Builders that own animated
 * parts return them as handles (screens, lights, setters) so the environment's updater can drive them from
 * its controls — equipment never defines controls itself.
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';
import { prng } from '../../../../core/math.js';
import { bbox, cylinder, lathe, mergeStatic, mesh, tube } from '../geometry.js';
import { createScreen, type Screen, type ScreenKind, type ScreenText } from '../screens.js';
import { labelTexture } from '../textures.js';

export interface MonitorHandle {
  screen: Screen;
  light: THREE.PointLight;
  kind: ScreenKind;
}

const mats = (ctx: BuildContext) => {
  const M = ctx.materials;
  return {
    dark: M.surface('anodizedDark', { key: 'kit' }),
    painted: M.surface('paintedMetal', { key: 'kit' }),
    steel: M.surface('brushedSteel'),
    clean: M.surface('cleanPanel'),
    bezel: M.plain('kitBezel', { color: '#16181a', roughness: 0.55 }),
    rubber: M.plain('cable', { color: palette.rubber, roughness: 0.55 }),
    glass: M.plain('kitGlass', { color: '#a9c4c8', roughness: 0.16, metalness: 0.1, transparent: true, opacity: 0.16, depthWrite: false }),
    knob: M.plain('knob', { color: '#151515', roughness: 0.35 }),
    top: M.plain('kitDeskTop', { color: '#34363a', roughness: 0.5, metalness: 0.15 }),
  };
};

/** Flat or CRT display in a bezel with a weak screen light (lights whoever works at it). Faces +Z. */
export function monitor(
  ctx: BuildContext,
  kind: ScreenKind,
  w: number,
  h: number,
  text: ScreenText,
  opts: { depth?: number; stand?: boolean; res?: [number, number] } = {},
): { group: THREE.Group; handle: MonitorHandle } {
  const K = mats(ctx);
  const g = new THREE.Group();
  const depth = opts.depth ?? 0.06;
  g.add(bbox(w + 0.04, h + 0.04, depth, K.bezel, [0, h / 2 + 0.02, -depth / 2], 0.01));
  const aspect = w / h;
  const res: [number, number] = opts.res ?? (aspect > 1.2 ? [512, Math.round(512 / aspect)] : [384, Math.round(384 / aspect)]);
  const screen = createScreen(kind, res, text);
  const s = mesh(new THREE.PlaneGeometry(w, h), screen.material, [0, h / 2 + 0.02, 0.002]);
  g.add(s);
  if (opts.stand) {
    g.add(bbox(0.05, 0.14, 0.04, K.bezel, [0, -0.06, -depth / 2], 0.005));
    g.add(bbox(0.22, 0.015, 0.16, K.bezel, [0, -0.13, -depth / 2], 0.004));
    g.position.y = 0.13;
  }
  const flat = ['map', 'telemetry', 'specimen', 'starcam', 'radar'].includes(kind);
  const light = new THREE.PointLight(flat ? '#b9cff0' : palette.phosphorGreen, 0, 2.2, 2);
  light.position.set(0, h / 2, 0.55);
  g.add(light);
  ctx.shadows(g, true, true);
  s.castShadow = false;
  return { group: g, handle: { screen, light, kind } };
}

/** Operator control desk: angled console top with keyboard, buttons and N monitors on a riser. */
export function controlDesk(ctx: BuildContext, len: number, kinds: ScreenKind[], text: ScreenText, opts: { rand?: () => number } = {}) {
  const K = mats(ctx);
  const rand = opts.rand ?? prng(len * 100);
  const g = new THREE.Group();
  const depth = 0.85;
  // pedestal body and knee space
  g.add(bbox(len, 0.06, depth, K.top, [0, 0.76, 0], 0.012));
  g.add(bbox(len, 0.72, 0.06, K.painted, [0, 0.38, -depth / 2 + 0.05], 0.01));
  for (const s of [-1, 1]) g.add(bbox(0.06, 0.74, depth, K.painted, [(s * (len - 0.06)) / 2, 0.37, 0], 0.01));
  // sloped control surface
  const slope = bbox(len - 0.1, 0.03, 0.32, K.dark, [0, 0.83, -0.2], 0.008);
  slope.rotation.x = 0.35;
  g.add(slope);
  // button matrix on the slope (instanced, lit)
  const n = Math.floor((len - 0.4) / 0.05);
  const btnGeo = new THREE.BoxGeometry(0.022, 0.01, 0.022);
  const btnMat = new THREE.MeshStandardMaterial({ color: '#0d0d0d', emissive: '#ffffff', emissiveIntensity: 0.3, roughness: 0.4 });
  const btn = new THREE.InstancedMesh(btnGeo, btnMat, n * 3);
  const d = new THREE.Object3D();
  const cols = [palette.phosphorGreen, palette.sodiumAmber, '#7d9bc4', '#3a3a3a', palette.alarmRed];
  for (let r = 0; r < 3; r++)
    for (let i = 0; i < n; i++) {
      d.position.set(-len / 2 + 0.2 + i * 0.05, 0.86 + r * 0.03, -0.12 - r * 0.075);
      d.rotation.x = 0.35;
      d.updateMatrix();
      btn.setMatrixAt(r * n + i, d.matrix);
      btn.setColorAt(r * n + i, new THREE.Color(cols[Math.floor(rand() * cols.length)]).multiplyScalar(rand() > 0.6 ? 0.9 : 0.04));
    }
  g.add(btn);
  // keyboards
  const keyMat = ctx.materials.plain('kitKeys', { color: '#2b2d30', roughness: 0.6 });
  const perKb = Math.max(1, Math.floor(len / 1.4));
  for (let k = 0; k < perKb; k++) g.add(bbox(0.44, 0.025, 0.15, keyMat, [-len / 2 + (len / perKb) * (k + 0.5), 0.8, 0.12], 0.006));
  // monitor riser + monitors
  g.add(bbox(len - 0.1, 0.05, 0.3, K.painted, [0, 1.06, -0.3], 0.008));
  for (const s of [-1, 1]) g.add(bbox(0.05, 0.24, 0.05, K.painted, [(s * (len - 0.3)) / 2, 0.92, -0.32], 0.005));
  const handles: MonitorHandle[] = [];
  const mw = Math.min(0.62, (len - 0.2) / kinds.length - 0.06);
  kinds.forEach((kind, i) => {
    const m = monitor(ctx, kind, mw, mw * 0.62, text, { depth: 0.05 });
    m.group.position.set(-len / 2 + 0.1 + (i + 0.5) * ((len - 0.2) / kinds.length), 1.09, -0.3);
    m.group.rotation.x = -0.08;
    g.add(m.group);
    handles.push(m.handle);
  });
  ctx.shadows(g);
  return { group: g, monitors: handles, buttons: btnMat };
}

/** 19-inch server/instrument rack, modern (flat LEDs) or analog (knobs, meters). LED positions are local. */
export function serverRack(ctx: BuildContext, variant: number) {
  const K = mats(ctx);
  const g = new THREE.Group();
  g.add(bbox(0.6, 2.0, 0.8, K.dark, [0, 1.0, 0], 0.012));
  const leds: THREE.Vector3[] = [];
  let y = 0.15;
  const face = ctx.materials.plain('rackFace', { color: '#1d2023', roughness: 0.45, metalness: 0.5 });
  const vent = ctx.materials.plain('rackVent', { color: '#0b0c0d', roughness: 0.85 });
  while (y < 1.85) {
    const u = [0.045, 0.09, 0.18][Math.floor((((variant * 7 + y * 31) % 3) + 3) % 3)];
    g.add(bbox(0.5, u - 0.006, 0.02, face, [0, y + u / 2, 0.41], 0.003));
    g.add(bbox(0.3, u * 0.5, 0.004, vent, [-0.05, y + u / 2, 0.422], 0.001));
    for (let i = 0; i < (u > 0.1 ? 4 : 2); i++) leds.push(new THREE.Vector3(0.17 + (i % 2) * 0.03, y + u / 2 + (i > 1 ? 0.03 : 0), 0.425));
    y += u + 0.004;
  }
  // perforated door frame (open)
  g.add(bbox(0.6, 0.04, 0.03, K.painted, [0, 1.98, 0.42], 0.004));
  ctx.shadows(g);
  return { group: g, leds };
}

/** Grid of flat monitors on a frame (control-room wall). Returns monitor handles left-to-right, top-down. */
export function monitorWall(ctx: BuildContext, cols: number, rows: number, cellW: number, cellH: number, kinds: ScreenKind[], text: ScreenText, curve = 0) {
  const K = mats(ctx);
  const g = new THREE.Group();
  const handles: MonitorHandle[] = [];
  const W = cols * (cellW + 0.03);
  for (let c = 0; c < cols; c++) {
    const u = (c + 0.5) / cols - 0.5;
    const col = new THREE.Group();
    const ang = u * curve;
    if (curve > 0) col.position.set(Math.sin(ang) * (W / curve), 0, (1 - Math.cos(ang)) * (W / curve));
    else col.position.set(u * W, 0, 0);
    col.rotation.y = -ang;
    for (let r = 0; r < rows; r++) {
      const kind = kinds[(c * rows + r) % kinds.length];
      const m = monitor(ctx, kind, cellW, cellH, text, { depth: 0.07, res: [448, Math.round(448 * (cellH / cellW))] });
      m.group.position.y = r * (cellH + 0.05);
      col.add(m.group);
      handles.push(m.handle);
    }
    col.add(bbox(0.05, rows * (cellH + 0.05) + 0.1, 0.05, K.painted, [cellW / 2 + 0.03, (rows * (cellH + 0.05)) / 2, -0.09], 0.005));
    g.add(col);
  }
  ctx.shadows(g);
  return { group: g, monitors: handles };
}

/** Steel workbench with pegboard, vise, tools and a task lamp. */
export function workbench(ctx: BuildContext, len = 1.8, rand: () => number = prng(7)) {
  const K = mats(ctx);
  const M = ctx.materials;
  const g = new THREE.Group();
  const wood = M.plain('benchTop', { color: '#5c4a36', roughness: 0.8 });
  g.add(bbox(len, 0.05, 0.75, wood, [0, 0.9, 0], 0.01));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(bbox(0.05, 0.88, 0.05, K.painted, [(sx * (len - 0.1)) / 2, 0.44, (sz * 0.6) / 2], 0.005));
  g.add(bbox(len - 0.1, 0.03, 0.6, K.painted, [0, 0.18, 0], 0.005));
  const peg = M.plain('pegboard', { color: '#6f6a5e', roughness: 0.85 });
  g.add(bbox(len, 0.9, 0.02, peg, [0, 1.42, -0.36], 0.004));
  const toolMat = M.plain('tools', { color: '#2d3033', metalness: 0.7, roughness: 0.35 });
  const red = M.plain('toolRed', { color: '#7a2a22', roughness: 0.5 });
  for (let i = 0; i < Math.floor(len * 5); i++) {
    const x = -len / 2 + 0.12 + i * 0.19;
    const kind = Math.floor(rand() * 3);
    if (kind === 0) g.add(bbox(0.03, 0.22, 0.015, toolMat, [x, 1.4 + rand() * 0.2, -0.34], 0.004));
    else if (kind === 1) {
      g.add(bbox(0.025, 0.1, 0.02, red, [x, 1.5, -0.34], 0.006));
      g.add(cylinder(0.005, 0.12, toolMat, [x, 1.39, -0.34], 6));
    } else g.add(mesh(new THREE.TorusGeometry(0.04, 0.006, 6, 16), toolMat, [x, 1.6, -0.34]));
  }
  // vise
  g.add(bbox(0.12, 0.08, 0.18, toolMat, [len / 2 - 0.2, 0.965, 0.25], 0.008));
  g.add(cylinder(0.008, 0.2, toolMat, [len / 2 - 0.2, 0.97, 0.38], 8).rotateX(Math.PI / 2));
  // parts and a meter on the bench
  g.add(bbox(0.25, 0.12, 0.18, K.dark, [-len / 4, 0.985, 0.05], 0.01));
  for (let i = 0; i < 6; i++) g.add(cylinder(0.012, 0.03, toolMat, [-0.1 + rand() * 0.4, 0.94, -0.1 + rand() * 0.3], 8));
  ctx.shadows(g);
  return g;
}

/** Laboratory bench with reagent shelf, glassware and a sink. */
export function labBench(ctx: BuildContext, len = 2.4, rand: () => number = prng(11)) {
  const K = mats(ctx);
  const M = ctx.materials;
  const g = new THREE.Group();
  const resin = M.plain('benchResin', { color: '#22272a', roughness: 0.3, metalness: 0.05 });
  g.add(bbox(len, 0.04, 0.8, resin, [0, 0.92, 0], 0.008));
  g.add(bbox(len, 0.86, 0.72, K.clean, [0, 0.45, -0.02], 0.012));
  for (let i = 0; i < Math.floor(len / 0.6); i++) {
    g.add(bbox(0.56, 0.003, 0.003, K.bezel, [-len / 2 + 0.3 + i * 0.6, 0.6, 0.343], 0.001));
    g.add(bbox(0.12, 0.015, 0.02, K.steel, [-len / 2 + 0.3 + i * 0.6, 0.8, 0.35], 0.004));
  }
  g.add(bbox(len, 0.02, 0.3, K.clean, [0, 1.55, -0.25], 0.004));
  for (const s of [-1, 1]) g.add(cylinder(0.015, 0.62, K.steel, [(s * (len - 0.1)) / 2, 1.24, -0.3], 8));
  const amber = M.plain('reagentAmber', { color: '#6a3a12', roughness: 0.15, transparent: true, opacity: 0.85 });
  const clear = M.plain('glassware', { color: '#cfe4e6', roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false });
  const liquid = M.plain('liquidTeal', { color: '#2f6f6a', roughness: 0.2, transparent: true, opacity: 0.7 });
  for (let i = 0; i < Math.floor(len * 6); i++) {
    const x = -len / 2 + 0.1 + i * 0.16 + rand() * 0.04;
    const h = 0.12 + rand() * 0.12;
    g.add(cylinder(0.035, h, rand() > 0.5 ? amber : clear, [x, 1.56 + h / 2, -0.25], 12));
  }
  // flasks and racks on the bench
  const flask = lathe(
    [
      [0, 0],
      [0.07, 0],
      [0.075, 0.02],
      [0.03, 0.14],
      [0.02, 0.2],
      [0.022, 0.22],
    ],
    clear,
    20,
  );
  for (let i = 0; i < 3; i++) {
    const f = flask.clone();
    f.position.set(-len / 2 + 0.4 + i * 0.22, 0.94, 0.05);
    g.add(f);
    g.add(cylinder(0.055, 0.05, liquid, [f.position.x, 0.97, 0.05], 16, 0.04));
  }
  const rack = new THREE.Group();
  rack.add(bbox(0.3, 0.05, 0.1, K.clean, [0, 0.05, 0], 0.004));
  for (let i = 0; i < 6; i++) rack.add(cylinder(0.009, 0.12, i % 2 ? liquid : clear, [-0.12 + i * 0.048, 0.1, 0], 8));
  rack.position.set(len / 2 - 0.5, 0.94, 0.1);
  g.add(rack);
  // sink
  g.add(bbox(0.45, 0.02, 0.38, K.steel, [len / 2 - 0.35, 0.935, -0.1], 0.006));
  g.add(tube([new THREE.Vector3(len / 2 - 0.35, 0.94, -0.33), new THREE.Vector3(len / 2 - 0.35, 1.25, -0.33), new THREE.Vector3(len / 2 - 0.35, 1.25, -0.18)], 0.012, K.steel, 12));
  ctx.shadows(g);
  return g;
}

/** Class II biosafety cabinet: steel body, sloped glass sash, interior light (returned for animation). */
export function biosafetyCabinet(ctx: BuildContext) {
  const K = mats(ctx);
  const g = new THREE.Group();
  g.add(bbox(1.5, 0.85, 0.8, K.clean, [0, 0.43, 0], 0.012)); // stand
  g.add(bbox(1.5, 0.08, 0.8, K.steel, [0, 0.89, 0], 0.01));
  g.add(bbox(1.5, 0.95, 0.06, K.clean, [0, 1.4, -0.37], 0.01));
  for (const s of [-1, 1]) g.add(bbox(0.06, 0.95, 0.78, K.clean, [s * 0.72, 1.4, 0], 0.01));
  g.add(bbox(1.5, 0.35, 0.8, K.clean, [0, 2.05, 0], 0.012)); // filter housing
  const sash = mesh(new THREE.PlaneGeometry(1.38, 0.62), K.glass, [0, 1.55, 0.32]);
  sash.rotation.x = -0.18;
  g.add(sash);
  g.add(bbox(1.42, 0.04, 0.05, K.steel, [0, 1.25, 0.37], 0.005));
  const panel = mesh(new THREE.PlaneGeometry(0.3, 0.08), ctx.materials.emissive('bscPanel', palette.phosphorGreen, 0.8), [0.45, 2.05, 0.405]);
  g.add(panel);
  const lamp = new THREE.PointLight('#e8f2ff', 0, 2.5, 2);
  lamp.position.set(0, 1.75, 0);
  g.add(lamp);
  const tube1 = mesh(new THREE.BoxGeometry(1.3, 0.02, 0.04), ctx.materials.emissive('bscTube', '#e8f2ff', 0), [0, 1.84, 0.1]);
  g.add(tube1);
  ctx.shadows(g);
  sash.castShadow = false;
  return {
    group: g,
    set(level: number) {
      lamp.intensity = level * 3;
      (tube1.material as THREE.MeshStandardMaterial).emissiveIntensity = level * 5;
    },
  };
}

export function centrifuge(ctx: BuildContext) {
  const K = mats(ctx);
  const g = new THREE.Group();
  g.add(bbox(0.55, 0.32, 0.6, K.clean, [0, 0.16, 0], 0.04));
  g.add(cylinder(0.2, 0.03, K.dark, [0, 0.33, -0.04], 32));
  g.add(bbox(0.2, 0.08, 0.02, K.bezel, [0, 0.2, 0.3], 0.006));
  g.add(mesh(new THREE.PlaneGeometry(0.1, 0.035), ctx.materials.emissive('centDisp', palette.phosphorGreen, 1.2), [-0.03, 0.2, 0.311]));
  ctx.shadows(g);
  return g;
}

export function microscope(ctx: BuildContext) {
  const K = mats(ctx);
  const g = new THREE.Group();
  const white = ctx.materials.plain('scopeWhite', { color: '#d6d4cc', roughness: 0.4 });
  g.add(bbox(0.22, 0.04, 0.28, white, [0, 0.02, 0], 0.01));
  const arm = bbox(0.07, 0.36, 0.08, white, [0, 0.2, -0.1], 0.02);
  arm.rotation.x = 0.15;
  g.add(arm);
  g.add(bbox(0.16, 0.02, 0.14, K.dark, [0, 0.14, 0.02], 0.004));
  const head = bbox(0.09, 0.07, 0.14, white, [0, 0.36, -0.03], 0.015);
  g.add(head);
  for (const s of [-1, 1]) {
    const ep = cylinder(0.014, 0.09, K.dark, [s * 0.025, 0.42, 0.06], 12);
    ep.rotation.x = -0.7;
    g.add(ep);
  }
  g.add(cylinder(0.016, 0.07, K.steel, [0, 0.27, 0.03], 12));
  g.add(cylinder(0.035, 0.03, K.dark, [0.1, 0.1, -0.05], 16).rotateZ(Math.PI / 2));
  ctx.shadows(g);
  return g;
}

export function incubator(ctx: BuildContext) {
  const K = mats(ctx);
  const g = new THREE.Group();
  g.add(bbox(0.7, 0.85, 0.7, K.clean, [0, 0.425, 0], 0.02));
  const door = mesh(new THREE.PlaneGeometry(0.5, 0.55), K.glass, [0, 0.45, 0.352]);
  g.add(door);
  for (let s = 0; s < 3; s++) g.add(bbox(0.56, 0.01, 0.55, K.steel, [0, 0.25 + s * 0.17, 0], 0.002));
  const warm = ctx.materials.plain('dishes', { color: '#c9b78a', roughness: 0.3, transparent: true, opacity: 0.7 });
  for (let s = 0; s < 3; s++) for (let i = 0; i < 4; i++) g.add(cylinder(0.045, 0.015, warm, [-0.18 + i * 0.12, 0.265 + s * 0.17, 0.05], 16));
  g.add(mesh(new THREE.PlaneGeometry(0.14, 0.04), ctx.materials.emissive('incDisp', palette.sodiumAmber, 1.0), [0.2, 0.79, 0.352]));
  ctx.shadows(g);
  door.castShadow = false;
  return g;
}

/**
 * Cylindrical specimen tank: steel base and cap, glass wall, lit fluid with a suspended organic shape.
 * set(glow, t, anomaly) animates the fluid light and the slow drift of the specimen.
 */
export function specimenTank(ctx: BuildContext, radius = 0.35, height = 1.6, seed = 1) {
  const K = mats(ctx);
  const g = new THREE.Group();
  g.add(cylinder(radius + 0.06, 0.3, K.steel, [0, 0.15, 0], 32));
  g.add(cylinder(radius + 0.06, 0.18, K.steel, [0, 0.3 + height + 0.09, 0], 32));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    g.add(cylinder(0.012, height, K.steel, [Math.sin(a) * (radius + 0.02), 0.3 + height / 2, Math.cos(a) * (radius + 0.02)], 6));
  }
  const fluidMat = new THREE.MeshStandardMaterial({
    color: '#0d2a2a',
    emissive: '#3c8f86',
    emissiveIntensity: 0,
    roughness: 0.3,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const fluid = mesh(new THREE.CylinderGeometry(radius - 0.01, radius - 0.01, height * 0.92, 32, 1, true), fluidMat, [0, 0.3 + height * 0.46, 0]);
  g.add(fluid);
  const glass = mesh(new THREE.CylinderGeometry(radius, radius, height, 32, 1, true), K.glass, [0, 0.3 + height / 2, 0]);
  g.add(glass);
  // specimen: a lumpy ovoid (deformed sphere) with tendrils — organic, ambiguous, not a creature design
  const rand = prng(seed * 53 + 9);
  const geo = new THREE.SphereGeometry(radius * 0.45, 28, 20);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    const k = 1 + 0.18 * Math.sin(v.x * 21 + seed) * Math.cos(v.y * 17) + 0.1 * Math.sin(v.z * 31);
    v.multiplyScalar(k);
    v.y *= 1.35;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const tissue = new THREE.MeshPhysicalMaterial({
    color: '#6b5a4e',
    roughness: 0.42,
    clearcoat: 0.6,
    clearcoatRoughness: 0.3,
    sheen: 0.5,
    sheenColor: new THREE.Color('#9c7f6c'),
    emissive: '#2a1c16',
    emissiveIntensity: 0.2,
  });
  const spec = new THREE.Group();
  spec.add(new THREE.Mesh(geo, tissue));
  for (let i = 0; i < 5; i++) {
    const a = rand() * Math.PI * 2;
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k < 6; k++) pts.push(new THREE.Vector3(Math.sin(a + k * 0.2) * radius * (0.25 + k * 0.05), -radius * 0.4 - k * 0.09, Math.cos(a + k * 0.25) * radius * (0.25 + k * 0.04)));
    spec.add(tube(pts, 0.012 - (i % 2) * 0.004, tissue, 24));
  }
  spec.position.y = 0.3 + height * 0.55;
  g.add(spec);
  // light sits inside the cap shining down through the fluid (no hot specular on the glass)
  const light = new THREE.SpotLight('#5fd0c0', 0, 4, 0.9, 0.8, 1.6);
  light.position.set(0, 0.3 + height + 0.02, 0);
  light.target.position.set(0, 0, 0);
  g.add(light, light.target);
  const fill = new THREE.PointLight('#5fd0c0', 0, 2.5, 2);
  fill.position.set(0, 0.3 + height * 0.5, 0);
  g.add(fill);
  ctx.shadows(g);
  fluid.castShadow = glass.castShadow = false;
  return {
    group: g,
    specimen: spec,
    set(glow: number, t: number, anomaly = 0) {
      fluidMat.emissiveIntensity = glow * 0.45 * (0.9 + 0.1 * Math.sin(t * 1.3 + seed));
      light.intensity = glow * 6;
      fill.intensity = glow * 1.2;
      spec.position.y = 0.3 + height * 0.55 + Math.sin(t * 0.4 + seed) * 0.03;
      spec.rotation.y = t * 0.05 + seed;
      tissue.emissiveIntensity = 0.2 + anomaly * (0.35 + 0.25 * Math.sin(t * 2.2 + seed));
      tissue.emissive.set(anomaly > 0.01 ? palette.anomalyViolet : '#3a2a20');
    },
  };
}

/** Observatory telescope on a fork mount. setAim(azimuth, altitude) in radians. */
export function telescope(ctx: BuildContext, length = 3.2) {
  const K = mats(ctx);
  const g = new THREE.Group();
  const white = ctx.materials.plain('tubeWhite', { color: '#c9c8c2', roughness: 0.35, metalness: 0.2 });
  g.add(cylinder(0.55, 1.1, K.painted, [0, 0.55, 0], 24, 0.45)); // pier
  const az = new THREE.Group();
  az.position.y = 1.1;
  g.add(az);
  az.add(cylinder(0.5, 0.12, K.dark, [0, 0.06, 0], 32));
  for (const s of [-1, 1]) az.add(bbox(0.14, 1.0, 0.4, K.dark, [s * 0.55, 0.6, 0], 0.03));
  const alt = new THREE.Group();
  alt.position.y = 0.95;
  az.add(alt);
  alt.add(cylinder(0.08, 1.24, K.steel, [0, 0, 0], 16).rotateZ(Math.PI / 2));
  const tubeG = new THREE.Group();
  alt.add(tubeG);
  const ota = mesh(new THREE.CylinderGeometry(0.38, 0.38, length, 40, 1, true), white, [0, length * 0.18, 0]);
  tubeG.add(ota);
  const inner = mesh(new THREE.CylinderGeometry(0.37, 0.37, length, 40, 1, true), ctx.materials.plain('otaInner', { color: '#060606', side: THREE.BackSide, roughness: 0.9 }), [0, length * 0.18, 0]);
  tubeG.add(inner);
  for (const y of [-length * 0.3, length * 0.18, length * 0.66]) tubeG.add(mesh(new THREE.TorusGeometry(0.39, 0.03, 8, 40), K.dark, [0, y, 0], [Math.PI / 2, 0, 0]));
  tubeG.add(cylinder(0.4, 0.2, K.dark, [0, -length * 0.32 - 0.1, 0], 40));
  tubeG.add(cylinder(0.06, 0.5, K.dark, [0.42, length * 0.3, 0], 12)); // finder
  tubeG.add(bbox(0.16, 0.12, 0.2, K.bezel, [0, -length * 0.32 - 0.28, 0], 0.02)); // camera
  ctx.shadows(g);
  return {
    group: g,
    setAim(azimuth: number, altitude: number) {
      az.rotation.y = azimuth;
      alt.rotation.x = -(Math.PI / 2 - altitude);
    },
  };
}

export function toolCart(ctx: BuildContext, rand: () => number = prng(3)) {
  const K = mats(ctx);
  const red = ctx.materials.plain('cartRed', { color: '#6c2622', roughness: 0.45, metalness: 0.3 });
  const g = new THREE.Group();
  g.add(bbox(0.75, 0.75, 0.45, red, [0, 0.47, 0], 0.02));
  for (let d = 0; d < 5; d++) {
    g.add(bbox(0.7, 0.003, 0.003, K.bezel, [0, 0.2 + d * 0.13, 0.227], 0.001));
    g.add(bbox(0.3, 0.015, 0.02, K.steel, [0, 0.25 + d * 0.13, 0.235], 0.004));
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(cylinder(0.04, 0.03, K.bezel, [sx * 0.3, 0.05, sz * 0.17], 12).rotateZ(Math.PI / 2));
  const toolMat = ctx.materials.plain('tools', { color: '#2d3033', metalness: 0.7, roughness: 0.35 });
  for (let i = 0; i < 4; i++) g.add(bbox(0.2 * (0.5 + rand()), 0.02, 0.03, toolMat, [-0.2 + i * 0.13, 0.86, -0.05 + rand() * 0.15], 0.004));
  ctx.shadows(g);
  return g;
}

/** Ribbed transport crate; stencil text optional. */
export function crate(ctx: BuildContext, size: [number, number, number] = [1.0, 0.7, 0.7], stencil?: string, color = '#4b5142') {
  const g = new THREE.Group();
  const m = ctx.materials.surface('paintedMetal', { key: `crate${color}`, color });
  g.add(bbox(size[0], size[1], size[2], m, [0, size[1] / 2, 0], 0.03));
  for (const s of [-1, 1]) g.add(bbox(size[0] + 0.02, 0.05, size[2] + 0.02, m, [0, size[1] / 2 + (s * size[1]) / 3, 0], 0.01));
  if (stencil) {
    const tex = labelTexture(512, 160, (c, w, h) => {
      c.fillStyle = 'rgba(0,0,0,0)';
      c.clearRect(0, 0, w, h);
      c.fillStyle = 'rgba(214,206,186,0.85)';
      c.font = 'bold 84px "JetBrains Mono", monospace';
      c.fillText(stencil, 24, h * 0.7);
    });
    g.add(mesh(new THREE.PlaneGeometry(size[0] * 0.8, size[0] * 0.25), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.8 }), [0, size[1] / 2, size[2] / 2 + 0.002]));
  }
  ctx.shadows(g);
  return g;
}

/** Cluster of gas cylinders chained to a wall bracket. */
export function gasCylinders(ctx: BuildContext, n = 3, colors = ['#3c5a40', '#6b6e70', '#2d3f5a']) {
  const K = mats(ctx);
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const m = ctx.materials.plain(`gas${colors[i % colors.length]}`, { color: colors[i % colors.length], roughness: 0.4, metalness: 0.4 });
    const x = (i - (n - 1) / 2) * 0.26;
    g.add(
      lathe(
        [
          [0, 0],
          [0.11, 0],
          [0.115, 0.03],
          [0.115, 1.25],
          [0.09, 1.36],
          [0.03, 1.42],
          [0, 1.42],
        ],
        m,
        24,
      ).translateX(x),
    );
    g.add(cylinder(0.025, 0.12, K.steel, [x, 1.48, 0], 10));
    g.add(bbox(0.05, 0.03, 0.05, K.steel, [x + 0.04, 1.5, 0], 0.004));
  }
  g.add(bbox(n * 0.26 + 0.1, 0.04, 0.04, K.painted, [0, 1.0, -0.13], 0.005));
  g.add(tube([new THREE.Vector3(-n * 0.13, 1.0, -0.12), new THREE.Vector3(0, 0.98, 0.13), new THREE.Vector3(n * 0.13, 1.0, -0.12)], 0.006, K.steel, 16));
  ctx.shadows(g);
  return g;
}

/** Wall-mounted sign (warning, room name, directions). Faces +Z, centred at the origin. */
export function sign(_ctx: BuildContext, lines: string[], w: number, h: number, style: 'hazard' | 'room' | 'emergency' = 'room') {
  const tex = labelTexture(1024, Math.round((1024 * h) / w), (g, cw, ch) => {
    const bg = style === 'hazard' ? '#c49a3c' : style === 'emergency' ? '#1d5a3a' : '#d9d2c3';
    const fg = style === 'room' ? '#1a1d21' : style === 'hazard' ? '#151515' : '#e9e6dc';
    g.fillStyle = bg;
    g.fillRect(0, 0, cw, ch);
    if (style === 'hazard') {
      g.fillStyle = '#151515';
      for (let x = -ch; x < cw; x += 70) {
        g.beginPath();
        g.moveTo(x, ch);
        g.lineTo(x + 35, ch);
        g.lineTo(x + 35 + 40, ch - 40);
        g.lineTo(x + 40, ch - 40);
        g.fill();
      }
    }
    g.fillStyle = fg;
    const size = Math.min(110, (ch * 0.62) / Math.max(1, lines.length));
    lines.forEach((l, i) => {
      g.font = `${i === 0 ? 'bold ' : ''}${Math.round(size * (i === 0 ? 1 : 0.6))}px "JetBrains Mono", monospace`;
      g.fillText(l, 40, size * 1.1 + i * size * 1.05);
    });
  });
  return mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }), [0, 0, 0]);
}

/** Office/lab stool or operator chair (simple, many instances). */
export function stool(ctx: BuildContext) {
  const K = mats(ctx);
  const g = new THREE.Group();
  const seat = ctx.materials.plain('seatVinyl', { color: '#22262a', roughness: 0.55 });
  g.add(cylinder(0.2, 0.06, seat, [0, 0.62, 0], 20));
  g.add(cylinder(0.025, 0.55, K.steel, [0, 0.33, 0], 10));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = bbox(0.03, 0.025, 0.28, K.dark, [Math.sin(a) * 0.13, 0.05, Math.cos(a) * 0.13], 0.004);
    leg.rotation.y = a;
    g.add(leg);
  }
  g.add(bbox(0.36, 0.3, 0.05, seat, [0, 0.9, -0.17], 0.03));
  ctx.shadows(g);
  return g;
}

/** Instanced LED blinkers at given world positions; returns an updater. */
export function ledField(ctx: BuildContext, positions: THREE.Vector3[], colors: string[], seed: number) {
  const leds = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.012, 0.008, 0.006),
    new THREE.MeshStandardMaterial({ color: '#050505', emissive: '#ffffff', emissiveIntensity: 2.4 }),
    Math.max(1, positions.length),
  );
  const d = new THREE.Object3D();
  const rand = prng(seed);
  const phase = positions.map(() => [rand(), rand() * 3 + 0.4, Math.floor(rand() * colors.length)] as const);
  positions.forEach((p, i) => {
    d.position.copy(p);
    d.updateMatrix();
    leds.setMatrixAt(i, d.matrix);
    leds.setColorAt(i, new THREE.Color(colors[phase[i][2]]));
  });
  ctx.scene.add(leds);
  const col = new THREE.Color();
  return (t: number, activity: number, signal: number) => {
    for (let i = 0; i < positions.length; i++) {
      const [ph, rate, ci] = phase[i];
      const on = Math.sin((t * rate + ph) * Math.PI * 2 * (0.4 + signal)) > 0.2 - signal * 0.5 ? 1 : 0.08;
      leds.setColorAt(i, col.set(colors[ci]).multiplyScalar(on * (0.1 + activity)));
    }
    if (leds.instanceColor) leds.instanceColor.needsUpdate = true;
  };
}

/** Transform local points of a placed group into world space (after it has been positioned). */
export function toWorld(group: THREE.Object3D, local: THREE.Vector3[]) {
  group.updateMatrixWorld(true);
  return local.map((p) => p.clone().applyMatrix4(group.matrixWorld));
}

/** Draw all monitors for a frame. */
export function drawMonitors(handles: MonitorHandle[], t: number, activity: number, signal: number, glitch: number, countdown = -1) {
  for (const h of handles) {
    h.screen.draw({ t, activity, signal, countdown: h.kind === 'terminal' ? countdown : -1, glitch });
    h.light.intensity = activity * 0.3;
  }
}

/** Place a built group into the scene. */
export function place<T extends THREE.Object3D>(ctx: BuildContext, obj: T, pos: [number, number, number], rotY = 0, scale = 1): T {
  obj.position.set(...pos);
  obj.rotation.y = rotY;
  obj.scale.setScalar(scale);
  ctx.scene.add(obj);
  return obj;
}

export { mergeStatic };
