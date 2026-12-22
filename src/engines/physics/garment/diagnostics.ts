/**
 * Visual diagnostics of the garment engine: a small depth-buffered picture of a dressed pose (the body, each garment
 * and each rigid part in its own colour, measured defects marked), cross-sections through the layers, and the same
 * picture before and after a solve with one framing. Pure functions that return pixels or SVG text; the command line
 * writes the files. Colours are Visual Bible palette colours (src/core/style.ts): sodium amber is skin, cold moon,
 * paper white and concrete the garments from the inside out, phosphor green a rigid part, alarm red a measured defect.
 */
import { palette } from '../../../core/style.js';
import type { DressedPoses } from './dressed.js';
import type { PoseContact } from './measure.js';

export interface DiagImage {
  width: number;
  height: number;
  /** rgb24, row-major */
  data: Uint8Array;
}

export type DiagView = 'front' | 'back' | 'right' | 'left';

export interface DiagLayer {
  id: string;
  positions: ArrayLike<number>;
  tris: ArrayLike<number>;
  colour: string;
}

export interface DiagMarker {
  point: [number, number, number];
  colour: string;
}

/** a box in the rig's space (metres, +Z up, the character faces −Y) */
export interface DiagFrame {
  min: [number, number, number];
  max: [number, number, number];
}

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

export const DIAG_COLOURS = {
  background: palette.graphite,
  body: palette.sodiumAmber,
  garments: [palette.coldMoon, palette.paperWhite, palette.concreteLight, palette.steel],
  shoes: palette.basalt,
  equipment: palette.phosphorGreen,
  defect: palette.alarmRed,
  layerDefect: palette.anomalyViolet,
} as const;

/** The box around a set of layers, padded. */
export function frameOf(layers: DiagLayer[], pad = 0.03): DiagFrame {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const l of layers)
    for (let i = 0; i < l.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        if (l.positions[i + k] < min[k]) min[k] = l.positions[i + k];
        if (l.positions[i + k] > max[k]) max[k] = l.positions[i + k];
      }
  return { min: [min[0] - pad, min[1] - pad, min[2] - pad], max: [max[0] + pad, max[1] + pad, max[2] + pad] };
}

// screen axes per view: u (to the right), depth d (larger = nearer the camera); v is always +Z
const VIEWS: Record<DiagView, { u: [number, number]; d: [number, number] }> = {
  front: { u: [1, 0], d: [0, -1] },
  back: { u: [-1, 0], d: [0, 1] },
  right: { u: [0, 1], d: [1, 0] },
  left: { u: [0, -1], d: [-1, 0] },
};

/**
 * Orthographic picture of the layers from one side: flat shading, nearest surface wins. `height` pixels cover the
 * frame's height; the width follows from the frame, so two pictures with one frame have one scale.
 */
export function rasterLayers(layers: DiagLayer[], view: DiagView, frame: DiagFrame, height = 640, markers: DiagMarker[] = []): DiagImage {
  const V = VIEWS[view];
  const corners = [frame.min, frame.max].flatMap((a) => [frame.min, frame.max].map((b) => a[0] * V.u[0] + b[1] * V.u[1]));
  const u0 = Math.min(...corners),
    u1 = Math.max(...corners);
  const scale = height / (frame.max[2] - frame.min[2]);
  const width = Math.max(1, Math.round((u1 - u0) * scale));
  const data = new Uint8Array(width * height * 3);
  const bg = rgb(DIAG_COLOURS.background);
  for (let i = 0; i < width * height; i++) data.set(bg, i * 3);
  const depth = new Float32Array(width * height).fill(-Infinity);
  const sx = (x: number, y: number) => (x * V.u[0] + y * V.u[1] - u0) * scale;
  const sy = (z: number) => (frame.max[2] - z) * scale;
  const sd = (x: number, y: number) => x * V.d[0] + y * V.d[1];
  // light from the camera, slightly above and to the left
  const L = [-0.35, 0.3, 0.89];
  for (const layer of layers) {
    const c = rgb(layer.colour);
    const P = layer.positions,
      T = layer.tris;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] * 3,
        b = T[t + 1] * 3,
        cc = T[t + 2] * 3;
      const ax = sx(P[a], P[a + 1]),
        ay = sy(P[a + 2]),
        az = sd(P[a], P[a + 1]);
      const bx = sx(P[b], P[b + 1]),
        by = sy(P[b + 2]),
        bz = sd(P[b], P[b + 1]);
      const cx = sx(P[cc], P[cc + 1]),
        cy = sy(P[cc + 2]),
        cz = sd(P[cc], P[cc + 1]);
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
        x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))),
        y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
      if (x1 < x0 || y1 < y0) continue;
      // screen-space normal (u right, v up = −y on screen, d towards the camera)
      const e1 = [bx - ax, -(by - ay), (bz - az) * scale],
        e2 = [cx - ax, -(cy - ay), (cz - az) * scale];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      const shade = 0.35 + 0.65 * Math.abs((n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / nl);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5,
            py = y + 0.5;
          const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
          const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * az + w1 * bz + w2 * cz;
          const k = y * width + x;
          if (z <= depth[k]) continue;
          depth[k] = z;
          data[k * 3] = c[0] * shade;
          data[k * 3 + 1] = c[1] * shade;
          data[k * 3 + 2] = c[2] * shade;
        }
    }
  }
  // measured defects are drawn over everything: a hidden one is still a defect
  for (const m of markers) {
    const c = rgb(m.colour);
    const mx = Math.round(sx(m.point[0], m.point[1])),
      my = Math.round(sy(m.point[2]));
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        if (dx * dx + dy * dy > 5) continue;
        const x = mx + dx,
          y = my + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        data.set(c, (y * width + x) * 3);
      }
  }
  return { width, height, data };
}

/** Pictures next to each other (same height), with a gap. */
export function sideBySide(images: DiagImage[], gap = 6): DiagImage {
  const height = Math.max(...images.map((i) => i.height));
  const width = images.reduce((s, i) => s + i.width, 0) + gap * (images.length - 1);
  const data = new Uint8Array(width * height * 3);
  const bg = rgb(palette.rubber);
  for (let i = 0; i < width * height; i++) data.set(bg, i * 3);
  let x0 = 0;
  for (const im of images) {
    for (let y = 0; y < im.height; y++) data.set(im.data.subarray(y * im.width * 3, (y + 1) * im.width * 3), (y * width + x0) * 3);
    x0 += im.width + gap;
  }
  return { width, height, data };
}

/**
 * The layers of a dressed pose, from the inside out, with the positions given for garments and parts if any.
 * `skin: 'rendered'` (default) draws the skin the renderers draw (triangles whose three vertices are visible: the
 * skin under clothes is masked there); `skin: 'all'` draws all of it, so skin less than the tolerance through a
 * coarse cloth face shows too.
 */
export function dressedLayers(
  d: DressedPoses,
  pose: string,
  o: { items?: Record<string, ArrayLike<number>>; equipment?: Record<string, ArrayLike<number>>; order?: string[]; skin?: 'rendered' | 'all' } = {},
): DiagLayer[] {
  const skin = o.skin === 'all' ? d.body.tris : d.body.tris.filter((t) => d.body.visible[t[0]] && d.body.visible[t[1]] && d.body.visible[t[2]]);
  const out: DiagLayer[] = [{ id: 'body', positions: d.body.positions[pose], tris: skin.flat(), colour: DIAG_COLOURS.body }];
  const ids = o.order?.length ? o.order.filter((id) => d.items[id]) : Object.keys(d.items);
  let k = 0;
  for (const id of ids) {
    const it = d.items[id];
    const colour = it.kind === 'shoes' ? DIAG_COLOURS.shoes : DIAG_COLOURS.garments[k++ % DIAG_COLOURS.garments.length];
    out.push({ id, positions: o.items?.[id] ?? it.positions[pose], tris: it.tris.flat(), colour });
  }
  for (const [id, e] of Object.entries(d.equipment)) out.push({ id, positions: o.equipment?.[id] ?? e.positions[pose], tris: e.tris.flat(), colour: DIAG_COLOURS.equipment });
  return out;
}

/** Markers at the vertices a contact measurement counted: skin through cloth, and an inner layer through an outer. */
export function contactMarkers(d: DressedPoses, pose: string, contact: PoseContact, items?: Record<string, ArrayLike<number>>): DiagMarker[] {
  const out: DiagMarker[] = [];
  const B = d.body.positions[pose];
  for (const c of Object.values(contact.items)) {
    for (const v of c.pokeThrough.which) out.push({ point: [B[v * 3], B[v * 3 + 1], B[v * 3 + 2]], colour: DIAG_COLOURS.defect });
    for (const [inner, lp] of Object.entries(c.layerPoke)) {
      const P = items?.[inner] ?? d.items[inner]?.positions[pose];
      if (!P) continue;
      for (const v of lp.which) out.push({ point: [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], colour: DIAG_COLOURS.layerDefect });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- cross-sections */

/** The segments where a mesh meets the horizontal plane z = `at`. */
export function sliceZ(positions: ArrayLike<number>, tris: ArrayLike<number>, at: number): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let t = 0; t < tris.length; t += 3) {
    const pts: number[] = [];
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e] * 3,
        b = tris[t + ((e + 1) % 3)] * 3;
      const za = positions[a + 2] - at,
        zb = positions[b + 2] - at;
      if (za > 0 === zb > 0) continue;
      const s = za / (za - zb);
      pts.push(positions[a] + (positions[b] - positions[a]) * s, positions[a + 1] + (positions[b + 1] - positions[a + 1]) * s);
    }
    if (pts.length === 4) out.push([pts[0], pts[1], pts[2], pts[3]]);
  }
  return out;
}

const text = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * Cross-sections of the layers at one height, as SVG: `panels` side by side (before, after) drawn in one frame.
 * Seen from above; the character's front (−Y) is at the bottom.
 */
export function sliceSvg(title: string, panels: Array<{ label: string; layers: DiagLayer[] }>, at: number, box?: { min: [number, number]; max: [number, number] }, size = 360): string {
  const segs = panels.map((p) => p.layers.map((l) => ({ l, s: sliceZ(l.positions, l.tris, at) })));
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  if (box) [x0, y0, x1, y1] = [box.min[0], box.min[1], box.max[0], box.max[1]];
  else
    for (const p of segs)
      for (const { s } of p)
        for (const g of s) {
          x0 = Math.min(x0, g[0], g[2]);
          x1 = Math.max(x1, g[0], g[2]);
          y0 = Math.min(y0, g[1], g[3]);
          y1 = Math.max(y1, g[1], g[3]);
        }
  if (!Number.isFinite(x0)) [x0, x1, y0, y1] = [-0.1, 0.1, -0.1, 0.1];
  const pad = 0.01;
  x0 -= pad;
  x1 += pad;
  y0 -= pad;
  y1 += pad;
  const scale = size / Math.max(x1 - x0, y1 - y0);
  const pw = (x1 - x0) * scale,
    ph = (y1 - y0) * scale;
  const W = Math.round(pw * panels.length + 12 * (panels.length - 1)),
    H = Math.round(ph + 44);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="monospace" font-size="11">`);
  out.push(`<rect width="${W}" height="${H}" fill="${palette.graphite}"/>`);
  out.push(`<text x="6" y="14" fill="${palette.paperWhite}">${text(title)} — z = ${at.toFixed(3)} m, ${((x1 - x0) * 100).toFixed(1)} cm wide</text>`);
  segs.forEach((p, k) => {
    const ox = k * (pw + 12);
    out.push(`<text x="${(ox + 6).toFixed(0)}" y="30" fill="${palette.concreteLight}">${text(panels[k].label)}</text>`);
    for (const { l, s } of p) {
      if (!s.length) continue;
      const px = (x: number, y: number) => `${(ox + (x - x0) * scale).toFixed(1)} ${(36 + (y1 - y) * scale).toFixed(1)}`;
      const dpath = s.map((g) => `M${px(g[0], g[1])}L${px(g[2], g[3])}`).join('');
      out.push(`<path d="${dpath}" fill="none" stroke="${l.colour}" stroke-width="1.2"><title>${text(l.id)}</title></path>`);
    }
  });
  out.push('</svg>');
  return out.join('\n') + '\n';
}
