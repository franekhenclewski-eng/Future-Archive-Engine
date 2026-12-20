/**
 * Reduced head exports for tests (Stage III Part V, §4–§6; global stage 4).
 *
 * A full head export is 3–7 MB; a test fixture must stay under ~300 KB of plain JSON. `selectHeadSubset` picks what the
 * face, eye and mouth checks look at — the skin around the mouth, both eye windows and a midline strip, the skin and
 * teeth triangles that intersect in any kept state (so contact counts survive the cut), the four most anterior crowns
 * of each arch, the whole tongue, the front half of each eye shell and the eyebrows — and `reduceHeadExport` writes
 * a valid export of exactly that: the same schema, faces whose every vertex is kept, geometry rounded to 1 µm in the mouth preset (0.01 mm
 * moved the pairwise distances of the rigid lower teeth by 0.02 mm, above the 0.01 mm rigidity limit) and 10 µm in the
 * face preset,
 * the head's bone subtree, and a `reduced` block that records the source, its content key, the counts kept and the
 * rule. The visibility block is copied from the full export (it was measured on the full meshes) and says so.
 *
 * Generate a fixture (exact command in tests/fixtures/character-detail/README-face.md):
 *   npm run detail -- fixture output/_detail/head/e2e-03.json tests/fixtures/character-detail/head-e2e-03.json mouth
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  HEAD_COMPONENTS,
  connectedComponents,
  PER_STATE_FACES,
  crossIntersections,
  getState,
  headExportKey,
  parseHeadExport,
  polygons,
  positions,
  readHeadExport,
  triangles,
  type HeadComponent,
  type HeadExport,
  type HeadExportDoc,
} from './head-export.js';
import { teethParts } from './oral.js';

/**
 * Two presets, so that each fixture stays under ~300 KB with the states its checks need:
 * - mouth: the jaw states (neutral, jaw8, jaw15, jaw30), skin around the mouth and the midline, the front crowns, the
 *   whole tongue and every teeth/tongue × skin contact; no eyes.
 * - face: neutral, the most open jaw state (the lip seam needs it) and lookUp; skin around the mouth, both eye windows
 *   and the midline, the front of both eyes and the eyebrows; no teeth or tongue.
 */
export const FIXTURE_PRESETS = {
  mouth: { states: ['neutral', 'jaw8', 'jaw15', 'jaw30'], digits: 6, mouth: true, mouthBelow: 0.02, mouthAbove: 0.012, eyes: false, teeth: true, tongue: true, brows: false },
  face: { states: ['neutral', 'jaw30', 'lookUp'], digits: 5, mouth: true, mouthBelow: 0.012, mouthAbove: 0.008, eyes: true, teeth: false, tongue: false, brows: true },
} as const;
export type FixturePreset = keyof typeof FIXTURE_PRESETS;

/** eye pieces smaller than this (vertices, after the cut) are dropped */
const MIN_FRAGMENT = 20;
/** eye vertices kept: within this angle of the forward axis (the sclera-band fit uses 40° and more off the gaze) */
const EYE_CAP_DEG = 75;
/**
 * skin eye window half-sizes (m): cover the kept eye cap (15 mm × sin 75° ≈ 14.5 mm) with a margin of more than one
 * face: a face crossing the window edge is dropped, and 18.5 mm left holes where the eye showed through (4 aperture blobs)
 */
const EYE_WINDOW = [0.0215, 0.0195] as const;

/** What to keep: vertex indices per component (into the full export), states, bones and the gum vertices. */
export interface Reduction {
  states: string[];
  keep: Partial<Record<HeadComponent, number[]>>;
  bones: string[];
  /** teeth vertices (full-export indices) that belong to the gums */
  teethGums: number[];
  /** decimals of the positions (m): 6 = 1 µm (the rigidity checks need it), 5 = 10 µm */
  digits: number;
  rule: string;
}

export const REDUCTION_RULE =
  'skin: |x| ≤ 28 mm, from 20 mm below to 12 mm above the upper incisal edge, ≤ 8 mm behind the most anterior incisor (mouth); |x| ≤ 3 mm from 50 mm below the incisal edge to 12 mm above the eye bones, in front of them (midline); with eyes: |x − eye| ≤ 21.5 mm, |z − eye| ≤ 19.5 mm, up to 6 mm behind the eye bone head (the kept eye cap reaches 4 mm behind it), and every eyelid vertex (label orbicularis*, the lid lining included) (eye windows); every skin triangle that intersects a kept teeth or tongue component in a kept state. teeth: the 3 most anterior crowns of each arch and every teeth triangle that intersects the skin in a kept state. tongue, eyebrows: all when kept. eyes: vertices in front of their eye bone head within |x − eye| ≤ 12.5 mm and |z − eye| ≤ 11 mm (inside the skin window with a margin of about one face, so no eye shows through the cut), without pieces under 20 vertices. lashes, hair, helmet, visor: dropped. bones: the head subtree and its ancestors. Faces: those whose every vertex is kept.';

function within(n: number, pick: (i: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (pick(i)) out.push(i);
  return out;
}

/** The subset of a head export a fixture preset keeps (REDUCTION_RULE). */
export function selectHeadSubset(ex: HeadExport, preset: FixturePreset = 'mouth'): Reduction {
  const P = FIXTURE_PRESETS[preset];
  const states: string[] = [...P.states];
  for (const s of states) getState(ex, s);
  const neutral = states.includes('neutral') ? 'neutral' : states[0];
  const st = getState(ex, neutral);
  const S = positions(ex, neutral, 'skin');
  const keep: Partial<Record<HeadComponent, Set<number>>> = {};
  const add = (c: HeadComponent, idx: Iterable<number>) => {
    const s = (keep[c] ??= new Set<number>());
    for (const i of idx) s.add(i);
  };
  const eyes = (['L', 'R'] as const).map((s) => st.bones[`eye.${s}`]?.head).filter((h): h is [number, number, number] => !!h);
  if (eyes.length !== 2) throw new Error('fixture: the export has no eye bone frames');
  const eyeY = (eyes[0][1] + eyes[1][1]) / 2,
    eyeZ = (eyes[0][2] + eyes[1][2]) / 2;
  const parts = hasTeeth(ex) ? teethParts(ex, neutral) : null;
  let front = eyeY - 0.05,
    mouthZ = eyeZ - 0.07;
  if (parts) {
    const T = positions(ex, neutral, 'teeth');
    front = Math.min(
      ...parts.upperCrowns
        .slice(0, 2)
        .flat()
        .map((i) => T[3 * i + 1]),
    );
    mouthZ = Math.min(
      ...parts.upperCrowns
        .slice(0, 2)
        .flat()
        .map((i) => T[3 * i + 2]),
    );
  }
  const ns = S.length / 3;
  const labels = ex.doc.static.skin.labels,
    lids = /^orbicularis/;
  add(
    'skin',
    within(ns, (i) => {
      const x = S[3 * i],
        y = S[3 * i + 1],
        z = S[3 * i + 2];
      const mouth = P.mouth && Math.abs(x) <= 0.028 && z >= mouthZ - P.mouthBelow && z <= mouthZ + P.mouthAbove && y <= front + 0.008;
      const eye = P.eyes && (lids.test(labels[i]) || eyes.some((e) => Math.abs(x - e[0]) <= EYE_WINDOW[0] && Math.abs(z - e[2]) <= EYE_WINDOW[1] && y <= e[1] + 0.006));
      const mid = Math.abs(x) <= 0.003 && z >= mouthZ - 0.05 && z <= eyeZ + 0.012 && y <= eyeY;
      return mouth || eye || mid;
    }),
  );
  // contacts in kept states survive the cut
  const skinTris = triangles(ex, 'skin');
  const skinPolys = polygons(ex, 'skin'),
    skinOf = triangleOwners(skinPolys);
  const teethPolys = P.teeth && ex.components.includes('teeth') ? polygons(ex, 'teeth') : [],
    teethOf = triangleOwners(teethPolys);
  for (const s of states) {
    const skin = { P: positions(ex, s, 'skin'), tris: skinTris };
    for (const c of ['teeth', 'tongue'] as const) {
      if (!ex.components.includes(c) || !P[c]) continue;
      const ct = triangles(ex, c);
      for (const [a, b] of crossIntersections({ P: positions(ex, s, c), tris: ct }, skin)) {
        // whole polygons: a fixture keeps a face only when every vertex of it is kept
        add('skin', skinPolys[skinOf[b]]);
        if (c === 'teeth') add('teeth', teethPolys[teethOf[a]]);
      }
    }
  }
  if (parts && P.teeth) add('teeth', [...parts.upperCrowns.slice(0, 3), ...parts.lowerCrowns.slice(0, 3)].flat());
  if (P.tongue && ex.components.includes('tongue'))
    add(
      'tongue',
      within(ex.vertexCount.tongue ?? 0, () => true),
    );
  if (P.brows && ex.components.includes('brows'))
    add(
      'brows',
      within(ex.vertexCount.brows ?? 0, () => true),
    );
  if (P.eyes && ex.components.includes('eyes')) {
    const E = positions(ex, neutral, 'eyes');
    const side = (ex.doc.static.eyes as { side?: Array<'L' | 'R'> }).side ?? [];
    const pick = new Uint8Array(side.length);
    for (let i = 0; i < side.length; i++) {
      const e = eyes[side[i] === 'L' ? 0 : 1];
      const d = [E[3 * i] - e[0], E[3 * i + 1] - e[1], E[3 * i + 2] - e[2]];
      // within EYE_CAP_DEG of the forward axis (−Y) around the eye bone head
      pick[i] = -d[1] >= Math.cos((EYE_CAP_DEG * Math.PI) / 180) * Math.hypot(d[0], d[1], d[2]) ? 1 : 0;
    }
    // drop fragments the cut leaves (a few vertices cannot be fitted as a shell)
    const kept = polygons(ex, 'eyes').filter((f) => f.every((v) => pick[v]));
    for (const c of connectedComponents(side.length, kept)) if (c.length < MIN_FRAGMENT) for (const i of c) pick[i] = 0;
    add(
      'eyes',
      within(side.length, (i) => pick[i] === 1),
    );
  }
  // bones: the head subtree and its ancestors
  const present = ex.doc.bones.present,
    parents = ex.doc.bones.parents;
  const bones = new Set<string>(['head']);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [i, p] of parents.entries())
      if (p && bones.has(p) && !bones.has(present[i])) {
        bones.add(present[i]);
        grew = true;
      }
  }
  for (let b = parents[present.indexOf('head')] ?? null; b; b = parents[present.indexOf(b)] ?? null) bones.add(b);
  const gumSet = new Set(parts?.gums ?? []);
  const kept: Partial<Record<HeadComponent, number[]>> = {};
  for (const [c, s] of Object.entries(keep) as Array<[HeadComponent, Set<number>]>) kept[c] = [...s].sort((a, b) => a - b);
  return {
    states,
    keep: kept,
    bones: present.filter((b) => bones.has(b)),
    teethGums: (kept.teeth ?? []).filter((i) => gumSet.has(i)),
    digits: P.digits,
    rule: `${preset} preset (${states.join(', ')}). ${REDUCTION_RULE}`,
  };
}

/** Polygon index of every fan triangle (the order of `triangulate`). */
export function triangleOwners(polys: readonly (readonly number[])[]): Int32Array {
  let n = 0;
  for (const p of polys) n += Math.max(0, p.length - 2);
  const out = new Int32Array(n);
  let k = 0;
  for (const [f, p] of polys.entries()) for (let i = 1; i < p.length - 1; i++) out[k++] = f;
  return out;
}

function hasTeeth(ex: HeadExport): boolean {
  return ex.components.includes('teeth') && !!(ex.doc.static.teeth as { jaw?: number[] }).jaw;
}

const r = (v: number, d: number): number => {
  const f = 10 ** d;
  const x = Math.round(v * f) / f;
  return x === 0 ? 0 : x;
};

/** A valid head export holding exactly the subset `red` of `ex` (positions rounded to `red.digits` decimals of a metre). */
export function reduceHeadExport(ex: HeadExport, red: Reduction): HeadExportDoc {
  const doc = ex.doc;
  const comps = HEAD_COMPONENTS.filter((c) => ex.components.includes(c) && red.keep[c]?.length && !PER_STATE_FACES.includes(c));
  if (!comps.includes('skin')) throw new Error('fixture: the reduction keeps no skin');
  const remap: Partial<Record<HeadComponent, Map<number, number>>> = {};
  for (const c of comps) remap[c] = new Map(red.keep[c]!.map((i, k) => [i, k]));
  const faces = (c: HeadComponent): number[][] =>
    polygons(ex, c)
      .filter((f) => f.every((v) => remap[c]!.has(v)))
      .map((f) => f.map((v) => remap[c]!.get(v)!));
  const pick = <T>(a: readonly T[] | undefined, c: HeadComponent, map: (x: T) => T = (x) => x): T[] | undefined => a && red.keep[c]!.map((i) => map(a[i]));
  const drivers = (d: Record<string, number[]> | undefined, c: HeadComponent) => (d ? Object.fromEntries(Object.entries(d).map(([k, w]) => [k, pick(w, c, (x) => r(x, 4))!])) : undefined);
  const stat: Record<string, unknown> = {};
  for (const c of comps) {
    if (c === 'skin') {
      const s = doc.static.skin;
      stat.skin = { indices: pick(s.indices, c), faces: faces(c), labels: pick(s.labels, c), jaw: pick(s.jaw, c, (x) => r(x, 4)), ...(s.drivers ? { drivers: drivers(s.drivers, c) } : {}) };
    } else {
      const p = doc.static[c] as { object: string; jaw?: number[]; side?: Array<'L' | 'R'>; material?: string | null; drivers?: Record<string, number[]> };
      stat[c] = {
        object: p.object,
        faces: faces(c),
        ...(p.jaw ? { jaw: pick(p.jaw, c, (x) => r(x, 4)) } : {}),
        ...(p.side ? { side: pick(p.side, c) } : {}),
        ...(p.material !== undefined ? { material: p.material } : {}),
        ...(p.drivers ? { drivers: drivers(p.drivers, c) } : {}),
      };
    }
  }
  const boneSet = new Set(red.bones);
  const bi = red.bones.map((b) => doc.bones.present.indexOf(b));
  const states = red.states.map((name) => {
    const st = getState(ex, name);
    const geometry: Record<string, number[]> = {};
    for (const c of comps) {
      const g = st.geometry[c] as number[];
      geometry[c] = red.keep[c]!.flatMap((i) => [r(g[3 * i], red.digits), r(g[3 * i + 1], red.digits), r(g[3 * i + 2], red.digits)]);
    }
    const bones = Object.fromEntries(
      Object.entries(st.bones)
        .filter(([b]) => boneSet.has(b))
        .map(([b, f]) => [b, { head: f.head.map((x) => r(x, 6)), tail: f.tail.map((x) => r(x, 6)), matrix: f.matrix.map((x) => r(x, 6)) }]),
    );
    const visibility = Object.fromEntries(
      Object.entries(st.visibility).map(([v, vis]) => [v, { ...vis, components: Object.fromEntries(Object.entries(vis.components).filter(([c]) => comps.includes(c as HeadComponent))) }]),
    );
    return { name: st.name, jaw: st.jaw, eyeYaw: st.eyeYaw, eyePitch: st.eyePitch, geometry, bones, visibility };
  });
  const rel = (p: string) => (p.includes('/output/') ? p.slice(p.indexOf('/output/') + 1) : path.basename(p));
  const out = {
    schema: doc.schema,
    exporter: doc.exporter,
    blender: doc.blender,
    source: rel(doc.source),
    objects: Object.fromEntries(Object.entries(doc.objects).filter(([c]) => comps.includes(c as HeadComponent))),
    axes: doc.axes,
    ...(doc.axisSearch ? { axisSearch: doc.axisSearch } : {}),
    bones: {
      present: red.bones,
      parents: bi.map((i) => {
        const p = doc.bones.parents[i];
        return p && boneSet.has(p) ? p : null;
      }),
      ...(doc.bones.rest ? { rest: bi.flatMap((i) => doc.bones.rest!.slice(16 * i, 16 * i + 16).map((x) => r(x, 6))) } : {}),
    },
    static: stat,
    states,
    views: doc.views,
    reduced: {
      fromKey: headExportKey(ex),
      states: red.states,
      kept: Object.fromEntries(comps.map((c) => [c, [red.keep[c]!.length, ex.vertexCount[c] ?? 0]])),
      teethGums: red.teethGums.filter((i) => remap.teeth?.has(i)).map((i) => remap.teeth!.get(i)!),
      rule: red.rule,
      precision: `positions 1e-${red.digits} m, bone frames and rest matrices 1e-6, weights 1e-4`,
      visibility: 'copied from the full export: measured on the full meshes, not on this subset',
    },
  };
  // the result must be a valid export
  return parseHeadExport(JSON.parse(JSON.stringify(out))).doc;
}

/** Reduce a full export file and write the fixture; returns its size in bytes. */
export function writeHeadFixture(from: string, to: string, preset: FixturePreset): number {
  const ex = readHeadExport(from);
  const doc = reduceHeadExport(ex, selectHeadSubset(ex, preset));
  const text = `${JSON.stringify(doc)}\n`;
  writeFileSync(to, text);
  return Buffer.byteLength(text);
}
