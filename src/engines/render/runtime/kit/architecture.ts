/**
 * Modular architecture kit (browser runtime). Every new location is assembled from these pieces so the
 * series keeps one construction language: bevelled edges, world-scale textures, motivated light sources.
 *
 *   room()          shell with openings (doors/windows) per wall, skirting and optional two-tone split
 *   beams/ducts/pipes/cableTray/railing/stairs/grating/pillar
 *   doorway()       frame + leaf (hinged or sliding), controllable opening
 *   windowPane()    frame + glass + mullions
 *   ceilingRig()    fixtures with emissive panels, real spotlights, haze cones and a flicker model
 *   practicalLamp() caged/bulkhead lamp with a point light
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { clamp, fbm1 } from '../../../../core/math.js';
import { bbox, levelFloor, mesh, tube, worldPlane, type FloorPatch } from '../geometry.js';
import { lightCone, setConeOpacity } from '../atmosphere.js';

export type Wall = 'n' | 's' | 'e' | 'w';
export interface Opening {
  wall: Wall;
  /** Centre along the wall, metres from the wall's left end as seen from inside. */
  at: number;
  width: number;
  height: number;
  sill?: number;
}

export interface RoomSpec {
  /** x extent [x0, x1], z extent [z0, z1] (z0 = north / back wall), height. */
  x: [number, number];
  z: [number, number];
  height: number;
  floor: THREE.Material;
  ceiling?: THREE.Material | null;
  wall: THREE.Material;
  /** Optional lower wall material with a split height (two-tone institutional paint). */
  lower?: { material: THREE.Material; height: number; rail?: THREE.Material };
  openings?: Opening[];
  /** Walls to omit (open side, e.g. glass partition built separately). */
  omit?: Wall[];
  skirting?: THREE.Material;
  floorTile?: number;
  /** paint and openings flush in the floor (geometry.ts levelFloor) */
  floorPatches?: FloorPatch[];
  wallTile?: number;
}

/** Wall segment geometry: the wall seen from inside, with rectangular openings cut as separate quads. */
function wallWithOpenings(len: number, h: number, openings: Opening[]): Array<[number, number, number, number]> {
  // returns rects [x0, x1, y0, y1] in wall-local coordinates (x along the wall from its left end)
  const ops = [...openings].sort((a, b) => a.at - b.at);
  const rects: Array<[number, number, number, number]> = [];
  let cursor = 0;
  for (const o of ops) {
    const x0 = o.at - o.width / 2;
    const x1 = o.at + o.width / 2;
    const sill = o.sill ?? 0;
    if (x0 > cursor) rects.push([cursor, x0, 0, h]);
    if (sill > 0) rects.push([x0, x1, 0, sill]);
    if (sill + o.height < h) rects.push([x0, x1, sill + o.height, h]);
    cursor = x1;
  }
  if (cursor < len) rects.push([cursor, len, 0, h]);
  return rects;
}

export function room(ctx: BuildContext, r: RoomSpec) {
  const g = new THREE.Group();
  const [x0, x1] = r.x;
  const [z0, z1] = r.z;
  const W = x1 - x0;
  const D = z1 - z0;
  if (r.floorPatches?.length) g.add(levelFloor({ x: r.x, z: r.z, tile: r.floorTile ?? 2.4, material: r.floor, patches: r.floorPatches }));
  else {
    const floor = mesh(worldPlane(W, D, r.floorTile ?? 2.4), r.floor, [(x0 + x1) / 2, 0, (z0 + z1) / 2], [-Math.PI / 2, 0, 0]);
    floor.receiveShadow = true;
    g.add(floor);
  }
  if (r.ceiling) {
    const c = mesh(worldPlane(W, D, 2.4), r.ceiling, [(x0 + x1) / 2, r.height, (z0 + z1) / 2], [Math.PI / 2, 0, 0]);
    c.receiveShadow = true;
    g.add(c);
  }
  // wall frames: origin at the wall's left end seen from inside, x along the wall, facing into the room
  const frames: Record<Wall, { len: number; origin: [number, number]; rotY: number }> = {
    n: { len: W, origin: [x0, z0], rotY: 0 },
    s: { len: W, origin: [x1, z1], rotY: Math.PI },
    w: { len: D, origin: [x0, z1], rotY: Math.PI / 2 },
    e: { len: D, origin: [x1, z0], rotY: -Math.PI / 2 },
  };
  for (const wall of ['n', 's', 'e', 'w'] as Wall[]) {
    if (r.omit?.includes(wall)) continue;
    const f = frames[wall];
    const wg = new THREE.Group();
    wg.position.set(f.origin[0], 0, f.origin[1]);
    wg.rotation.y = f.rotY;
    const rects = wallWithOpenings(
      f.len,
      r.height,
      (r.openings ?? []).filter((o) => o.wall === wall),
    );
    for (const [a, b, y0, y1] of rects) {
      const split = r.lower?.height ?? 0;
      const parts: Array<[number, number, THREE.Material]> =
        split > 0
          ? [
              [y0, Math.min(y1, split), r.lower!.material],
              [Math.max(y0, split), y1, r.wall],
            ]
          : [[y0, y1, r.wall]];
      for (const [p0, p1, mat] of parts) {
        if (p1 - p0 < 1e-3) continue;
        const m = mesh(worldPlane(b - a, p1 - p0, r.wallTile ?? 2), mat, [(a + b) / 2, (p0 + p1) / 2, 0]);
        m.receiveShadow = true;
        wg.add(m);
      }
      if (r.lower?.rail && split > y0 && split < y1) wg.add(bbox(b - a, 0.05, 0.025, r.lower.rail, [(a + b) / 2, split, 0.012], 0.004));
      if (r.skirting && y0 === 0) wg.add(bbox(b - a, 0.1, 0.02, r.skirting, [(a + b) / 2, 0.05, 0.01], 0.004));
    }
    // reveal (wall thickness) around openings
    for (const o of (r.openings ?? []).filter((op) => op.wall === wall)) {
      const sill = o.sill ?? 0;
      const reveal = r.wall;
      for (const s of [-1, 1]) wg.add(mesh(worldPlane(0.2, o.height, 2), reveal, [o.at + (s * o.width) / 2, sill + o.height / 2, -0.1], [0, (-s * Math.PI) / 2, 0]));
      wg.add(mesh(worldPlane(o.width, 0.2, 2), reveal, [o.at, sill + o.height, -0.1], [Math.PI / 2, 0, 0]));
    }
    g.add(wg);
  }
  ctx.scene.add(g);
  return g;
}

/** World position of a point on a wall (same frame convention as room()). */
export function wallPoint(r: Pick<RoomSpec, 'x' | 'z'>, wall: Wall, along: number, y: number, inset = 0): THREE.Vector3 {
  const [x0, x1] = r.x;
  const [z0, z1] = r.z;
  switch (wall) {
    case 'n':
      return new THREE.Vector3(x0 + along, y, z0 + inset);
    case 's':
      return new THREE.Vector3(x1 - along, y, z1 - inset);
    case 'w':
      return new THREE.Vector3(x0 + inset, y, z1 - along);
    case 'e':
      return new THREE.Vector3(x1 - inset, y, z0 + along);
  }
}
export const wallRotY: Record<Wall, number> = { n: 0, s: Math.PI, w: Math.PI / 2, e: -Math.PI / 2 };

export function pillar(ctx: BuildContext, mat: THREE.Material, pos: [number, number], h: number, size = 0.4) {
  const m = bbox(size, h, size, mat, [pos[0], h / 2, pos[1]], 0.02);
  ctx.shadows(m);
  ctx.scene.add(m);
  return m;
}

/** I-beam along x or z at height y. */
export function beam(ctx: BuildContext, mat: THREE.Material, from: [number, number], to: [number, number], y: number, depth = 0.3) {
  const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const g = new THREE.Group();
  g.position.set((from[0] + to[0]) / 2, y, (from[1] + to[1]) / 2);
  g.rotation.y = Math.atan2(to[0] - from[0], to[1] - from[1]);
  g.add(bbox(0.16, 0.025, len, mat, [0, depth / 2, 0], 0.004));
  g.add(bbox(0.16, 0.025, len, mat, [0, -depth / 2, 0], 0.004));
  g.add(bbox(0.022, depth, len, mat, [0, 0, 0], 0.004));
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/** Rectangular ventilation duct with flange rings every ~1.5 m. */
export function duct(ctx: BuildContext, mat: THREE.Material, from: [number, number, number], to: [number, number, number], w = 0.5, h = 0.35) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const len = a.distanceTo(b);
  const g = new THREE.Group();
  g.position.copy(a).lerp(b, 0.5);
  g.lookAt(b);
  g.add(bbox(w, h, len, mat, [0, 0, 0], 0.01));
  const n = Math.max(1, Math.floor(len / 1.5));
  for (let i = 0; i <= n; i++) g.add(bbox(w + 0.04, h + 0.04, 0.035, mat, [0, 0, -len / 2 + (i * len) / n], 0.005));
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/** Bundle of parallel pipes with brackets and valve wheels. */
export function pipeRun(
  ctx: BuildContext,
  mats: THREE.Material[],
  from: [number, number, number],
  to: [number, number, number],
  opts: { count?: number; spacing?: number; radius?: number; valves?: number; bracketMat?: THREE.Material } = {},
) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const dir = b.clone().sub(a).normalize();
  const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
  if (side.lengthSq() < 0.1) side.set(1, 0, 0);
  const count = opts.count ?? 3;
  const spacing = opts.spacing ?? 0.14;
  const g = new THREE.Group();
  for (let i = 0; i < count; i++) {
    const off = side.clone().multiplyScalar((i - (count - 1) / 2) * spacing);
    const r = (opts.radius ?? 0.045) * (1 - (i % 2) * 0.3);
    g.add(tube([a.clone().add(off), b.clone().add(off)], r, mats[i % mats.length], 2));
  }
  const len = a.distanceTo(b);
  const bm = opts.bracketMat ?? mats[0];
  for (let k = 0; k <= Math.floor(len / 1.6); k++) {
    const p = a.clone().addScaledVector(dir, Math.min(len, k * 1.6 + 0.3));
    const br = bbox(0.04, 0.04, (count + 0.5) * spacing, bm, [0, 0, 0], 0.005);
    br.position.copy(p).addScaledVector(new THREE.Vector3(0, 1, 0), -0.07);
    br.lookAt(p.clone().add(side));
    g.add(br);
  }
  for (let v = 0; v < (opts.valves ?? 0); v++) {
    const p = a.clone().lerp(b, (v + 1) / ((opts.valves ?? 0) + 1));
    const wheel = mesh(new THREE.TorusGeometry(0.11, 0.012, 6, 20), mats[0], [p.x, p.y + 0.16, p.z]);
    wheel.lookAt(
      p
        .clone()
        .add(new THREE.Vector3(0, 1, 0))
        .add(side),
    );
    g.add(wheel);
    g.add(mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.16, 8), mats[0], [p.x, p.y + 0.08, p.z]));
  }
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/** Ladder-style cable tray with a few cables lying in it. */
export function cableTray(ctx: BuildContext, mat: THREE.Material, cableMat: THREE.Material, from: [number, number, number], to: [number, number, number], width = 0.35) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const len = a.distanceTo(b);
  const g = new THREE.Group();
  g.position.copy(a).lerp(b, 0.5);
  g.lookAt(b);
  for (const s of [-1, 1]) g.add(bbox(0.02, 0.07, len, mat, [(s * width) / 2, 0, 0], 0.003));
  for (let k = 0; k < Math.floor(len / 0.3); k++) g.add(bbox(width, 0.012, 0.025, mat, [0, -0.03, -len / 2 + 0.15 + k * 0.3], 0.002));
  for (let c = 0; c < 4; c++) {
    const x = -width / 2 + 0.06 + c * ((width - 0.12) / 3);
    g.add(tube([new THREE.Vector3(x, -0.01, -len / 2), new THREE.Vector3(x + 0.01, -0.005, 0), new THREE.Vector3(x, -0.01, len / 2)], 0.012 + (c % 2) * 0.006, cableMat, 8));
  }
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/** Railing: posts, top and mid rails, toe board. Points in order along the edge. */
export function railing(ctx: BuildContext, mat: THREE.Material, points: Array<[number, number, number]>, h = 1.05) {
  const g = new THREE.Group();
  for (let i = 0; i < points.length - 1; i++) {
    const a = new THREE.Vector3(...points[i]);
    const b = new THREE.Vector3(...points[i + 1]);
    const len = a.distanceTo(b);
    const n = Math.max(1, Math.round(len / 1.5));
    for (let k = 0; k <= n; k++) {
      const p = a.clone().lerp(b, k / n);
      g.add(mesh(new THREE.CylinderGeometry(0.025, 0.025, h, 8), mat, [p.x, p.y + h / 2, p.z]));
    }
    for (const [y, r] of [
      [h, 0.025],
      [h * 0.5, 0.018],
    ] as const)
      g.add(tube([a.clone().setY(a.y + y), b.clone().setY(b.y + y)], r, mat, 2));
    const toe = bbox(0.01, 0.12, len, mat, [0, 0, 0], 0.002);
    toe.position
      .copy(a)
      .lerp(b, 0.5)
      .setY(a.y + 0.06);
    toe.lookAt(b.clone().setY(a.y + 0.06));
    g.add(toe);
  }
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/** Straight stair flight (steps + stringers) from a base point along a heading. */
export function stairs(ctx: BuildContext, mat: THREE.Material, base: [number, number, number], heading: number, rise: number, width = 1.0) {
  const steps = Math.round(rise / 0.18);
  const g = new THREE.Group();
  g.position.set(...base);
  g.rotation.y = heading;
  const run = 0.27;
  for (let i = 0; i < steps; i++) g.add(bbox(width, 0.04, run + 0.02, mat, [0, (i + 1) * (rise / steps) - 0.02, (i + 0.5) * run], 0.005));
  const len = Math.hypot(steps * run, rise);
  for (const s of [-1, 1]) {
    const str = bbox(0.03, 0.22, len, mat, [(s * width) / 2, rise / 2, (steps * run) / 2], 0.004);
    str.rotation.x = -Math.atan2(rise, steps * run);
    g.add(str);
  }
  ctx.shadows(g);
  ctx.scene.add(g);
  return g;
}

/**
 * Open steel floor grating panel (instanced bars), lit from below shows through. The bars' tops are 15 mm over `center`.
 * `sides`: the frame has its left and right sides too, 3 cm outside `size`, for a grating that lies in an opening.
 */
export function grating(ctx: BuildContext, mat: THREE.Material, center: [number, number, number], size: [number, number], pitch = 0.05, opts: { sides?: boolean } = {}) {
  const g = new THREE.Group();
  const nx = Math.floor(size[0] / pitch);
  const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.006, 0.03, size[1]), mat, nx);
  const m = new THREE.Matrix4();
  for (let i = 0; i < nx; i++) bars.setMatrixAt(i, m.makeTranslation(-size[0] / 2 + i * pitch, 0, 0));
  g.add(bars);
  const nz = Math.floor(size[1] / 0.1);
  const cross = new THREE.InstancedMesh(new THREE.BoxGeometry(size[0], 0.008, 0.006), mat, nz);
  for (let i = 0; i < nz; i++) cross.setMatrixAt(i, m.makeTranslation(0, 0.011, -size[1] / 2 + i * 0.1));
  g.add(cross);
  g.add(bbox(size[0], 0.05, 0.06, mat, [0, -0.01, -size[1] / 2], 0.004), bbox(size[0], 0.05, 0.06, mat, [0, -0.01, size[1] / 2], 0.004));
  if (opts.sides)
    // the right side reaches in to where the next bar would be
    for (const [x0, x1] of [
      [-size[0] / 2 - 0.03, -size[0] / 2],
      [-size[0] / 2 + nx * pitch, size[0] / 2 + 0.03],
    ])
      g.add(bbox(x1 - x0, 0.05, size[1] + 0.06, mat, [(x0 + x1) / 2, -0.01, 0], 0.004));
  g.position.set(...center);
  ctx.shadows(g, true, true);
  ctx.scene.add(g);
  return g;
}

export interface DoorRig {
  group: THREE.Group;
  set(open: number): void;
}

/** Door frame + leaf in an opening. sliding = leaf slides into the wall; else hinged. */
export function doorway(
  ctx: BuildContext,
  frameMat: THREE.Material,
  leafMat: THREE.Material,
  pos: THREE.Vector3,
  rotY: number,
  w: number,
  h: number,
  opts: { sliding?: boolean; window?: boolean; label?: THREE.Texture } = {},
): DoorRig {
  const g = new THREE.Group();
  g.position.copy(pos);
  g.rotation.y = rotY;
  g.add(bbox(0.08, h + 0.08, 0.2, frameMat, [-w / 2 - 0.04, h / 2, 0], 0.01));
  g.add(bbox(0.08, h + 0.08, 0.2, frameMat, [w / 2 + 0.04, h / 2, 0], 0.01));
  g.add(bbox(w + 0.16, 0.08, 0.2, frameMat, [0, h + 0.04, 0], 0.01));
  // hinged leaves pivot on their left edge: the leaf group sits at the hinge, content is offset by w/2
  const leaf = new THREE.Group();
  const ox = opts.sliding ? 0 : w / 2;
  if (!opts.sliding) leaf.position.x = -w / 2;
  g.add(leaf);
  leaf.add(bbox(w - 0.03, h - 0.02, 0.06, leafMat, [ox, h / 2, 0], 0.012));
  if (opts.window) leaf.add(mesh(new THREE.PlaneGeometry(w * 0.35, 0.45), ctx.materials.plain('doorGlass', { color: '#0d1418', roughness: 0.08, metalness: 0.3 }), [ox, h * 0.72, 0.032]));
  if (opts.label) leaf.add(mesh(new THREE.PlaneGeometry(w * 0.5, w * 0.125), new THREE.MeshStandardMaterial({ map: opts.label, roughness: 0.5 }), [ox, h * 0.55, 0.032]));
  if (!opts.sliding) leaf.add(bbox(0.04, 0.22, 0.05, ctx.materials.plain('handle', { color: '#9a9a92', metalness: 0.9, roughness: 0.3 }), [ox + w / 2 - 0.12, 1.05, 0.06], 0.008));
  ctx.shadows(g);
  ctx.scene.add(g);
  return {
    group: g,
    set(open: number) {
      const o = clamp(open);
      if (opts.sliding) leaf.position.x = -o * (w - 0.05);
      else leaf.rotation.y = o * 1.6; // swings away from the room side
    },
  };
}

/** Window: frame, mullions and a glass pane (dark, reflective) in an opening. */
export function windowPane(ctx: BuildContext, frameMat: THREE.Material, pos: THREE.Vector3, rotY: number, w: number, h: number, mullions = 2, glass?: THREE.Material) {
  const g = new THREE.Group();
  g.position.copy(pos);
  g.rotation.y = rotY;
  const gm = glass ?? ctx.materials.plain('windowGlass', { color: '#0b1216', roughness: 0.04, metalness: 0.6, transparent: true, opacity: 0.55 });
  g.add(mesh(new THREE.PlaneGeometry(w, h), gm, [0, 0, -0.05]));
  g.add(bbox(w + 0.1, 0.06, 0.12, frameMat, [0, h / 2, -0.05], 0.008), bbox(w + 0.1, 0.06, 0.12, frameMat, [0, -h / 2, -0.05], 0.008));
  g.add(bbox(0.06, h, 0.12, frameMat, [-w / 2, 0, -0.05], 0.008), bbox(0.06, h, 0.12, frameMat, [w / 2, 0, -0.05], 0.008));
  for (let i = 1; i <= mullions; i++) g.add(bbox(0.04, h, 0.08, frameMat, [-w / 2 + (i * w) / (mullions + 1), 0, -0.05], 0.006));
  ctx.scene.add(g);
  return g;
}

export interface LightRig {
  /** Set the power level (0..1) and flicker amount; call every frame. Returns the average level. */
  update(t: number, power: number, flicker: number): number;
  lights: THREE.SpotLight[];
}

/**
 * Ceiling fixtures: emissive panels on all positions, a real (shadow-casting where asked) spotlight on a
 * subset, haze cones. Flicker is deterministic noise per fixture.
 */
export function ceilingRig(
  ctx: BuildContext,
  positions: Array<[number, number]>,
  height: number,
  opts: { color?: string; panel?: [number, number]; lightEvery?: number; shadows?: number; intensity?: number; angle?: number; haze?: number; housing?: THREE.Material } = {},
): LightRig {
  const color = opts.color ?? '#e2efe6';
  const [pw, pl] = opts.panel ?? [0.3, 1.25];
  const housing = opts.housing ?? ctx.materials.plain('fixture', { color: '#8e8f8a', roughness: 0.5, metalness: 0.4 });
  const panels: Array<{ m: THREE.MeshStandardMaterial; seed: number }> = [];
  const lights: THREE.SpotLight[] = [];
  const cones: THREE.Mesh[] = [];
  const sms = ctx.payload.quality.shadowMapSize;
  let shadowed = 0;
  positions.forEach(([x, z], i) => {
    ctx.scene.add(bbox(pw + 0.06, 0.08, pl + 0.06, housing, [x, height - 0.04, z], 0.01));
    const m = new THREE.MeshStandardMaterial({ color: '#222', emissive: color, emissiveIntensity: 0 });
    ctx.scene.add(mesh(new THREE.BoxGeometry(pw, 0.012, pl), m, [x, height - 0.085, z]));
    panels.push({ m, seed: i * 7 + 3 });
    if (i % (opts.lightEvery ?? 2) === 0) {
      const l = new THREE.SpotLight(color, 0, 14, opts.angle ?? 1.2, 0.95, 1.5);
      l.position.set(x, height - 0.15, z);
      l.target.position.set(x * 0.9, 0, z);
      if (shadowed < (opts.shadows ?? 1)) {
        shadowed++;
        l.castShadow = true;
        l.shadow.mapSize.setScalar(sms);
        l.shadow.bias = -0.0003;
        l.shadow.normalBias = 0.02;
        l.shadow.radius = 4;
      }
      ctx.scene.add(l, l.target);
      lights.push(l);
    }
    if ((opts.haze ?? 0) > 0 && i % 2 === 0) {
      const c = lightCone(height - 0.1, 1.0, color, 0);
      c.position.set(x, height - 0.1, z);
      ctx.scene.add(c);
      cones.push(c);
    }
  });
  return {
    lights,
    update(t, power, flicker) {
      let avg = 0;
      for (const p of panels) {
        const n = fbm1(t * 9 + p.seed * 3.1, p.seed);
        const drop = flicker > 0 ? clamp(1 - flicker * Math.max(0, n * 3.2 + 0.25 * flicker) * 1.6, 0.05, 1) : 1;
        const level = power * drop;
        p.m.emissiveIntensity = level * 3.2;
        avg += level;
      }
      avg /= Math.max(1, panels.length);
      lights.forEach((l) => (l.intensity = avg * (opts.intensity ?? 22)));
      cones.forEach((c) => setConeOpacity(c, avg * (opts.haze ?? 0)));
      return avg;
    },
  };
}

/** Bulkhead / caged practical lamp with a point light. Returns a level setter. */
export function practicalLamp(ctx: BuildContext, pos: [number, number, number], color: string, opts: { range?: number; caged?: boolean; key?: string; intensity?: number } = {}) {
  const key = opts.key ?? `lamp${pos.join('_')}`;
  const bulb = mesh(new THREE.SphereGeometry(0.06, 16, 10), ctx.materials.emissive(key, color, 0), pos);
  ctx.scene.add(bulb);
  if (opts.caged !== false) ctx.scene.add(mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.16, 8, 1, true), ctx.materials.plain('cage', { color: '#222', wireframe: true }), pos));
  const light = new THREE.PointLight(color, 0, opts.range ?? 7, 1.8);
  light.position.set(pos[0], pos[1] - 0.1, pos[2]);
  ctx.scene.add(light);
  return (level: number) => {
    light.intensity = level * (opts.intensity ?? 2.6);
    (bulb.material as THREE.MeshStandardMaterial).emissiveIntensity = level * 6;
  };
}
