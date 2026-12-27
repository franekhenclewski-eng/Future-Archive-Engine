/**
 * Contact measurements of a dressed character in a pose (Stage III Part II, global stage 4), on the arrays exported
 * from the character engine. They reproduce the internal Stage 2 (global stage 3) measurements of appearance_gen step 4
 * and 5a', with the same tolerances, and add one more precise definition beside them (never in place of them):
 *
 * - `pokeThrough` — C5 as defined in internal Stage 2 (unchanged, authoritative): a covered, visible skin vertex whose
 *   signed distance to the *nearest* garment surface is above the poke tolerance (2 mm);
 * - `ownCover` — the bound-point measure proposed in internal Stage 2 Part V (C5_SLEEVE_CONTACT.md): the same vertex
 *   against the posed garment point it lay under in bind (same triangle, same barycentric coordinates), along that
 *   point's normal. It is stricter where the skin has left its own patch of cloth and does not count a vertex only
 *   because another sheet of the same garment came nearer. Reported beside C5, never instead of it;
 * - `layerPoke` — an inner garment's vertices outside the garment over it by more than the tolerance;
 * - `skinCrossing` — visible skin that crosses the garment: pairs of a skin triangle and a cloth triangle that pass
 *   through each other. Every triangle of visible skin counts that is not covered at all three corners, so the skin
 *   under a hem is in it as well as the skin beyond (`openSkin`). Skin that goes through an opening of the garment (a
 *   hand out of a cuff) crosses nothing, so any such pair is a defect. A triangle covered at all three corners is C5's,
 *   vertex by vertex: skin that comes through by less than the poke tolerance, or a cloth edge that dips between the
 *   vertices, passes there. Those pairs are counted beside the others (`covered`), for information;
 * - `contactInside` — visible skin this garment does not cover on the inner side of its nearest face, more than the
 *   tolerance and less than 4 cm from it, over the garment surface. Information, not a defect: skin behind an opening
 *   (the wrist in a cuff) has that sign too, however far it is from the cloth;
 * - equipment `penetrating` — vertices of a rigid part inside the skin or a garment by more than the tolerance.
 */
import { MeshBvh, crossingTriangles, triNormal, type TriMesh } from './mesh.js';
import { bodyMesh, toMesh, type DressedPoses } from './dressed.js';

const REACH = 0.04;

/**
 * The skin triangles that may not cross a garment (`skinCrossing`): seen, and not covered at all three corners. The
 * measurement and the last step of the fit (project.ts) both ask here, so that one corrects what the other counts.
 */
export function openSkin(tris: ArrayLike<number>, visible: ArrayLike<boolean | number>, cover: Iterable<number>): (tri: number) => boolean {
  const under = new Set(cover);
  return (t) => {
    const at = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
    return at.every((v) => visible[v]) && !at.every((v) => under.has(v));
  };
}

export interface PokeResult {
  vertices: number;
  maxMm: number;
  regions: Record<string, number>;
  /** the vertex indices counted */
  which: number[];
}

export interface ItemContact {
  covered: number;
  pokeThrough: PokeResult;
  ownCover: PokeResult;
  layerPoke: Record<string, { vertices: number; covered: number; maxMm: number; which: number[] }>;
  contactInside: PokeResult & { p90Mm: number };
  /**
   * `pairs` counts the crossings of open skin, `regions` them by the bone of the skin, `which` names them: [body triangle,
   * garment triangle]; `covered` counts those of visible skin that the garment covers at all three corners (information)
   */
  skinCrossing: { pairs: number; covered: number; regions: Record<string, number>; which: Array<[number, number]> };
}

export interface PoseContact {
  pose: string;
  items: Record<string, ItemContact>;
  equipment: Record<string, Record<string, { vertices: number; maxMm: number }>>;
}

/** Positions to measure instead of the exported ones (a corrected garment, a moved part). */
export interface PoseOverride {
  items?: Record<string, Float64Array>;
  equipment?: Record<string, Float64Array>;
  /**
   * per part: the garments stated to pass over it (attachment contract `coveredBy`). For those pairs the test is the
   * other way round — a part vertex outside the cloth by more than the tolerance — because a part under a garment is
   * inside it by design. Without this the internal Stage 2 measurement is used unchanged.
   */
  covering?: Record<string, string[]>;
}

const mm = (m: number) => Math.round(m * 1e5) / 100;

function regionsOf(d: DressedPoses, idx: number[]): Record<string, number> {
  const r: Record<string, number> = {};
  for (const v of idx) r[d.body.dom[v]] = (r[d.body.dom[v]] ?? 0) + 1;
  return Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Bind correspondences of covered skin: the garment triangle and barycentric coordinates each lay under. */
interface Binding {
  tri: Int32Array;
  bary: Float64Array;
  flip: Uint8Array;
}

const bindings = new WeakMap<DressedPoses, Map<string, Binding>>();

function binding(d: DressedPoses, id: string): Binding {
  let m = bindings.get(d);
  if (!m) bindings.set(d, (m = new Map()));
  const hit = m.get(id);
  if (hit) return hit;
  const it = d.items[id];
  const g0 = toMesh(it.tris, it.positions.bind);
  const bvh = new MeshBvh(g0);
  const P0 = d.body.positions.bind;
  const n = it.cover.length;
  const b: Binding = { tri: new Int32Array(n), bary: new Float64Array(n * 3), flip: new Uint8Array(n) };
  it.cover.forEach((v, j) => {
    const q = bvh.nearest(P0[v * 3], P0[v * 3 + 1], P0[v * 3 + 2])!;
    b.tri[j] = q.tri;
    b.bary.set(q.bary, j * 3);
    // skin on the positive side of the face in bind: the face is wound inwards there; flip so skin is negative
    b.flip[j] = q.signed > 0 ? 1 : 0;
  });
  m.set(id, b);
  return b;
}

export function measurePose(d: DressedPoses, pose: string, o: PoseOverride = {}): PoseContact {
  const tol = d.pokeTolerance;
  const latTol = d.coverLateral;
  const PB = d.body.positions[pose];
  const nb = d.body.dom.length;
  const itemPos = (id: string) => o.items?.[id] ?? Float64Array.from(d.items[id].positions[pose]);
  const meshes: Record<string, TriMesh> = {};
  const bvhs: Record<string, MeshBvh> = {};
  for (const id of Object.keys(d.items)) {
    meshes[id] = { positions: itemPos(id), tris: Uint32Array.from(d.items[id].tris.flat()) };
    bvhs[id] = new MeshBvh(meshes[id]);
  }
  const skin = new MeshBvh(bodyMesh(d, pose));
  const out: PoseContact = { pose, items: {}, equipment: {} };
  for (const [id, it] of Object.entries(d.items)) {
    const bvh = bvhs[id];
    const G = meshes[id].positions;
    const coverSet = new Set(it.cover);
    const cov = it.cover.filter((v) => d.body.visible[v]);
    // C5 (internal Stage 2 definition): nearest garment surface
    const poke: number[] = [];
    let pokeMax = 0;
    for (const v of cov) {
      const q = bvh.nearest(PB[v * 3], PB[v * 3 + 1], PB[v * 3 + 2]);
      if (q && q.signed > tol) {
        poke.push(v);
        pokeMax = Math.max(pokeMax, q.signed);
      }
    }
    // bound-point measure
    const bd = binding(d, id);
    const own: number[] = [];
    let ownMax = 0;
    it.cover.forEach((v, j) => {
      if (!d.body.visible[v]) return;
      const t = bd.tri[j];
      const a = it.tris[t][0],
        b = it.tris[t][1],
        c = it.tris[t][2];
      const u = bd.bary[j * 3],
        w1 = bd.bary[j * 3 + 1],
        w2 = bd.bary[j * 3 + 2];
      const n = triNormal(G, a, b, c);
      const s = bd.flip[j] ? -1 : 1;
      let dist = 0;
      for (let k = 0; k < 3; k++) dist += (PB[v * 3 + k] - (u * G[a * 3 + k] + w1 * G[b * 3 + k] + w2 * G[c * 3 + k])) * n[k] * s;
      if (dist > tol) {
        own.push(v);
        ownMax = Math.max(ownMax, dist);
      }
    });
    // inner layers through this one
    const layerPoke: ItemContact['layerPoke'] = {};
    for (const [inner, idx] of Object.entries(it.coverItems)) {
      const IP = itemPos(inner);
      const w: number[] = [];
      let mx = 0;
      for (const v of idx) {
        const q = bvh.nearest(IP[v * 3], IP[v * 3 + 1], IP[v * 3 + 2]);
        if (q && q.signed > tol) {
          w.push(v);
          mx = Math.max(mx, q.signed);
        }
      }
      layerPoke[inner] = { vertices: w.length, covered: idx.length, maxMm: mm(mx), which: w };
    }
    // visible skin this garment does not cover, inside it
    const ins: number[] = [];
    const depths: number[] = [];
    for (let v = 0; v < nb; v++) {
      if (!d.body.visible[v] || coverSet.has(v)) continue;
      const q = bvh.nearest(PB[v * 3], PB[v * 3 + 1], PB[v * 3 + 2], REACH);
      if (q && q.signed < -tol && q.signed > -REACH && q.lateral <= latTol) {
        ins.push(v);
        depths.push(-q.signed);
      }
    }
    depths.sort((a, b) => a - b);
    // visible skin through the garment
    const open = openSkin(skin.mesh.tris, d.body.visible, cov);
    const seen = crossingTriangles(skin, bvh, openSkin(skin.mesh.tris, d.body.visible, []));
    const cross = seen.filter(([t]) => open(t));
    out.items[id] = {
      covered: cov.length,
      pokeThrough: { vertices: poke.length, maxMm: mm(pokeMax), regions: regionsOf(d, poke), which: poke },
      ownCover: { vertices: own.length, maxMm: mm(ownMax), regions: regionsOf(d, own), which: own },
      layerPoke,
      contactInside: {
        vertices: ins.length,
        maxMm: mm(depths.length ? depths[depths.length - 1] : 0),
        p90Mm: mm(depths.length ? depths[Math.min(depths.length - 1, Math.floor(0.9 * (depths.length - 1) + 0.5))] : 0),
        regions: regionsOf(d, ins),
        which: ins,
      },
      skinCrossing: {
        pairs: cross.length,
        covered: seen.length - cross.length,
        regions: regionsOf(
          d,
          cross.map(([t]) => d.body.tris[t][0]),
        ),
        which: cross,
      },
    };
  }
  // equipment against the skin and every garment
  if (Object.keys(d.equipment).length) {
    const layers: [string, MeshBvh][] = [['body', skin], ...Object.keys(d.items).map((id) => [id, bvhs[id]] as [string, MeshBvh])];
    for (const [eid, e] of Object.entries(d.equipment)) {
      const EV = o.equipment?.[eid] ?? Float64Array.from(e.positions[pose]);
      const row: Record<string, { vertices: number; maxMm: number }> = {};
      for (const [nm, tr] of layers) {
        let k = 0;
        let mx = 0;
        for (let i = 0; i < EV.length; i += 3) {
          const q = tr.nearest(EV[i], EV[i + 1], EV[i + 2], REACH);
          if (!q || q.lateral > latTol) continue;
          const depth = o.covering?.[eid]?.includes(nm) ? q.signed : -q.signed;
          if (depth > tol && depth < REACH) {
            k++;
            mx = Math.max(mx, depth);
          }
        }
        if (k) row[nm] = { vertices: k, maxMm: mm(mx) };
      }
      out.equipment[eid] = row;
    }
  }
  return out;
}

/** The C5 checks of internal Stage 2 (APPEARANCE_TOLERANCE, unchanged): per item and pose, poke-through and layer poke as a fraction of the covered vertices, at most 0.02. */
export const C5_FRACTION_LIMIT = 0.02;

export interface C5Check {
  id: string;
  measured: number;
  limit: number;
  pass: boolean;
}

export function c5Checks(m: PoseContact): C5Check[] {
  const out: C5Check[] = [];
  for (const [id, it] of Object.entries(m.items)) {
    if (it.covered) {
      const f = it.pokeThrough.vertices / it.covered;
      out.push({ id: `${id}.${m.pose}.pokeThrough`, measured: Math.round(f * 1e4) / 1e4, limit: C5_FRACTION_LIMIT, pass: f <= C5_FRACTION_LIMIT });
    }
    for (const [inner, lp] of Object.entries(it.layerPoke)) {
      if (!lp.covered) continue;
      const f = lp.vertices / lp.covered;
      out.push({ id: `${inner}.under.${id}.${m.pose}`, measured: Math.round(f * 1e4) / 1e4, limit: C5_FRACTION_LIMIT, pass: f <= C5_FRACTION_LIMIT });
    }
  }
  return out;
}
