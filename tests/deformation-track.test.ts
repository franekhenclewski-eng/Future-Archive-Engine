/**
 * The correction of a moving body (temporal-blend.ts; docs/deformation/TEMPORAL.md §12): the path envelope over the
 * corrections of whole frames. The fixture brings a forearm against the trunk, slides it along itself and takes it away
 * again: deep sliding contact, on which a correction solved for every pose changes much faster than the skin moves (the
 * cause of H1 on the motion tracks, §9.1). The numbers beside the limits were measured on this fixture.
 */
import { describe, expect, it } from 'vitest';
import {
  PATH_ENVELOPE,
  contactDepth,
  deformPose,
  deformTrack,
  deformationConfig,
  h1Step,
  prepareBody,
  selfIntersectingPairs,
  trackCorrectionAt,
  trackDeformer,
  type DeformationConfig,
  type PoseTrack,
  type TrackReport,
} from '../src/engines/deformation/index.js';
import { prng } from '../src/core/math.js';
import { motionNear } from '../src/engines/deformation/near-motion.js';
import { meshTopology } from '../src/engines/deformation/topology.js';
import { bendStackParts, forearmAt, forearmIn, headForearmBody, neckForearmBody, withStackParts } from './deformation-head-fixture.js';

const body = prepareBody(withStackParts(neckForearmBody('torso')));
/** the default stack, solved for every pose on its own, and as it is by default */
const own = deformationConfig({ temporal: 'per-pose' }),
  envelope = deformationConfig({});

const LAST = 24,
  APART = -8,
  PRESSED = 8;
const smooth = (x: number): number => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};
/** in contact from about frame 6 to 18, sliding 6.7 mm a frame all the time */
const press: PoseTrack = {
  first: 0,
  last: LAST,
  bonesAt: (t) => forearmAt(APART + (PRESSED - APART) * smooth((t - 3) / 8) * (1 - smooth((t - 13) / 8)), 160 * (t / LAST - 0.5)),
};
const run = (c: DeformationConfig, track: PoseTrack = press): TrackReport =>
  deformTrack(
    body,
    c,
    Array.from({ length: track.last + 1 }, (_, f) => ({ name: `f${f}`, t: f, boneMatrices: track.bonesAt(f) })),
    { track, outputPairs: true, outputContact: true },
  );
const same = (a: Float64Array, b: Float64Array): boolean => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

const h1At = (c: DeformationConfig, track: PoseTrack, f: number) => {
  const d = trackDeformer(body, c, track);
  return h1Step((t) => trackCorrectionAt(d, f - 1 + t)).verdict;
};
const largest = (a: ArrayLike<number>, b?: ArrayLike<number>): number => {
  let most = 0;
  for (let i = 0; i < a.length; i += 3) most = Math.max(most, Math.hypot(a[i] - (b?.[i] ?? 0), a[i + 1] - (b?.[i + 1] ?? 0), a[i + 2] - (b?.[i + 2] ?? 0)));
  return most;
};

describe('H1: the correction of a moving body inside a budget of the motion of the skin (path envelope)', () => {
  /** the same motion, held for six frames in the middle of the contact */
  const HELD = [9, 15] as const;
  const holding: PoseTrack = { first: 0, last: LAST + HELD[1] - HELD[0], bonesAt: (t) => press.bonesAt(t <= HELD[0] ? t : Math.max(HELD[0], t - (HELD[1] - HELD[0]))) };

  it('is the default on a track, and solving every pose on its own changes nothing but time', () => {
    expect(envelope.temporal).toBe('path-envelope');
    expect(own.correctives).toEqual(envelope.correctives);
    expect(() => deformationConfig({ temporal: 'key-blend' as never })).toThrow('temporal');
  });

  it('passes the H1 criterion where the same corrections, solved for every pose, fail it', () => {
    for (const f of [10, 11]) {
      expect(h1At(own, press, f).failed, `per pose, step ${f}`).toEqual(expect.arrayContaining(['subStepRatio', 'relativeGain']));
      expect(h1At(envelope, press, f), `envelope, step ${f}`).toMatchObject({ pass: true, failed: [] });
    }
    // the step on which the envelope changes most
    expect(h1At(envelope, press, 16)).toMatchObject({ pass: true, failed: [] });
  }, 120_000);

  it('never changes a correction by more than its share of the skin’s motion or the cap, and lets no contact in', () => {
    const before = run(own),
      now = run(envelope);
    const over = (r: TrackReport): number => r.steps.filter((s) => s.changeMm > Math.min(PATH_ENVELOPE.share * s.skinMotionMm, PATH_ENVELOPE.capM * 1000) + 1e-3).length;
    expect([over(before), over(now)]).toEqual([7, 0]);
    // 8.09 → 5.71 mm; 17.44 → 16.88 pairs, 0.261 mm deep in both
    expect(now.summary.changeMm.max).toBeLessThan(0.75 * before.summary.changeMm.max);
    expect(now.outputPairsMean!.all).toBeLessThanOrEqual(before.outputPairsMean!.all);
    expect(now.outputContactSummary!.maxMm).toBeLessThanOrEqual(before.outputContactSummary!.maxMm);
    expect(before.outputContactSummary!.maxMm).toBeGreaterThan(0.2);
  }, 120_000);

  it('stands still with the skin: no bit of the correction changes in a hold, and a held pose has its own solve at any time', () => {
    const d = trackDeformer(body, envelope, holding);
    const held = Array.from({ length: HELD[1] - HELD[0] + 1 }, (_, i) => d.at(HELD[0] + i).correction);
    expect(largest(held[0])).toBeGreaterThan(0.002);
    for (const c of held) expect(same(c, held[0])).toBe(true);
    // into the hold, out of it, and the steps beside those
    for (const f of [9, 10, 15, 16]) expect(h1At(envelope, holding, f), `step ${f}`).toMatchObject({ pass: true });
    const pose = forearmAt(PRESSED, 0),
      alone = deformPose(body, envelope, { name: 'held', boneMatrices: pose }),
      still = trackDeformer(body, envelope, { first: 0, last: 9, bonesAt: () => pose });
    for (const t of [0, 4, 4.3, 9]) expect(same(still.at(t).positions, alone.positions), `t ${t}`).toBe(true);
  }, 120_000);

  /** The forearm comes to 4.5 mm into the trunk, backs to 3 mm and stays; from frame 8 on hip, shoulder and thumb bend, and it does not. */
  const elsewhere: PoseTrack = { first: 0, last: 26, bonesAt: (t) => bendStackParts(forearmAt([0, 2, 4, 4.5, 3][Math.min(t, 4)], 0), 4 * Math.min(5, Math.max(0, t - 7))) };
  const inContact = (v: number): boolean => /^(spine01|neck01|lowerarm01)/.test(body.body.labels[v]);
  /** the largest change over the vertices of the contact, from one set of positions to the next (mm) */
  const contactChange = (a: Float64Array, b: Float64Array): number => {
    let most = 0;
    for (let v = 0; v < body.body.labels.length; v++) if (inContact(v)) most = Math.max(most, 1000 * largest(a.subarray(3 * v, 3 * v + 3), b.subarray(3 * v, 3 * v + 3)));
    return most;
  };

  it('does not let go of skin that stands still when another part of the body starts to move', () => {
    const d = trackDeformer(body, envelope, elsewhere),
      solved = trackDeformer(body, own, elsewhere);
    const frames = Array.from({ length: 20 }, (_, i) => d.at(7 + i));
    const off = frames.map((x) => contactChange(x.correction, solved.at(x.t).correction));
    // the fixture asks for it: at frame 7 the contact has a correction that is not its own any more, 5 mm from it
    expect(off[0]).toBeGreaterThan(4);
    // neither the skin of the contact nor its own solve moves, the body does
    for (const f of [8, 9, 10]) {
      expect(contactChange(frames[f - 7].skinned, frames[f - 8].skinned)).toBeLessThan(1e-9);
      expect(contactChange(solved.at(f).correction, solved.at(f - 1).correction)).toBe(0);
      expect(1000 * largest(frames[f - 7].skinned, frames[f - 8].skinned)).toBeGreaterThan(5);
    }
    const steps = frames.slice(1).map((x, i) => contactChange(x.correction, frames[i].correction));
    // engine 0.7.0 before the budget was one of the vertex: 5.0 mm in the step into frame 8
    expect(Math.max(...steps)).toBeLessThan(1000 * PATH_ENVELOPE.stillM + 1e-6);
    // it is let go, slowly, while the body moves (5 steps), and not at all when all of it stands still again
    expect(off.at(-1)!).toBeCloseTo(off[0] - 5 * 0.25, 3);
    expect(Math.max(...steps.slice(5))).toBe(0);
  }, 60_000);

  it('gives every vertex a budget of the motion near it, never above that of the body or the cap', () => {
    const { share, capM, nearM, stillM } = PATH_ENVELOPE;
    let over = -Infinity,
      smallest = Infinity;
    for (const track of [press, elsewhere]) {
      const d = trackDeformer(body, envelope, track);
      let last = d.at(track.first);
      for (let f = track.first + 1; f <= track.last; f++) {
        const now = d.at(f),
          near = motionNear(last.skinned, now.skinned, nearM),
          whole = largest(now.skinned, last.skinned);
        near.forEach((x, v) => {
          const budget = Math.min(capM, share * whole, Math.max(share * x, stillM));
          smallest = Math.min(smallest, budget);
          over = Math.max(over, largest(now.correction.subarray(3 * v, 3 * v + 3), last.correction.subarray(3 * v, 3 * v + 3)) - budget);
        });
        last = now;
      }
    }
    expect(smallest).toBe(0);
    expect(over).toBeLessThan(1e-12);
  }, 60_000);

  it('hands out arrays of its own: what a caller writes into a result does not show in a later one', () => {
    const d = trackDeformer(body, envelope, press),
      want = new Map([9.5, 10, 10.5].map((t) => [t, d.at(t).positions]));
    for (const array of ['correction', 'skinned', 'positions'] as const) d.at(10)[array].fill(1);
    const [key] = d.at(10).keys,
      report = structuredClone(key);
    key.correctives[0].ms += 1;
    key.correctives.pop();
    key.outOfRange.push('written by the caller');
    for (const [t, positions] of want) expect(same(d.at(t).positions, positions), `t ${t}`).toBe(true);
    expect(d.at(10).keys).toEqual([report]);
  }, 60_000);

  it('gives the same bits in any order, from a cold start and for a frame alone, and the straight line between two frames', () => {
    const inOrder = trackDeformer(body, envelope, press);
    const frames = [7, 8, 9, 9.5, 10, 11, 12];
    const wanted = new Map(frames.map((t) => [t, inOrder.at(t)]));
    const backwards = trackDeformer(body, envelope, press);
    for (const t of [...frames].reverse()) expect(same(backwards.at(t).positions, wanted.get(t)!.positions), `backwards, t ${t}`).toBe(true);
    for (const t of [8, 9.5]) expect(same(trackDeformer(body, envelope, press).at(t).positions, wanted.get(t)!.positions), `alone, t ${t}`).toBe(true);
    const [a, m, b] = [9, 9.5, 10].map((t) => wanted.get(t)!);
    expect(largest(a.correction, b.correction)).toBeGreaterThan(0.001);
    expect(
      largest(
        m.correction,
        a.correction.map((x, i) => (x + b.correction[i]) / 2),
      ),
    ).toBeLessThan(1e-15);
    expect(m.keys.map((k) => [k.frame, k.weight])).toEqual([
      [9, 0.5],
      [10, 0.5],
    ]);
    // it was worth looking: at these frames some vertices do not have the correction of the frame's own solve
    expect(m.keys.some((k) => k.envelope!.raised > 0 && k.envelope!.mostMm > 1)).toBe(true);
  }, 60_000);

  it('holds the correction of the first and the last frame outside the track, and is the solve itself on a track of one frame', () => {
    const d = trackDeformer(body, envelope, { ...press, first: 8, last: 12 });
    expect(same(d.at(7.4).correction, d.at(8).correction)).toBe(true);
    expect(same(d.at(13).correction, d.at(12).correction)).toBe(true);
    expect(() => d.at(NaN)).toThrow('finite');
    const one = trackDeformer(body, envelope, { first: 3, last: 3, bonesAt: () => press.bonesAt(10) });
    expect(same(one.at(3).positions, deformPose(body, envelope, { name: 'one', boneMatrices: press.bonesAt(10) }).positions)).toBe(true);
    expect(one.at(3).keys).toMatchObject([{ frame: 3, weight: 1, outOfRange: [], envelope: { raised: 0, mostMm: 0 } }]);
  }, 60_000);

  it('has a fingerprint of every pose of the track, because which of them shape a frame depends on the solves', () => {
    const at = (c: DeformationConfig, t: number, track: PoseTrack = press) => trackDeformer(body, c, track).fingerprintAt(t);
    const changed = (frame: number): PoseTrack => ({ ...press, bonesAt: (t) => (t === frame ? forearmAt(3, 3) : press.bonesAt(t)) });
    const mine = at(envelope, 10);
    expect(at(envelope, 10)).toBe(mine);
    for (const f of [0, 9, 10, 11, LAST]) expect(at(envelope, 10, changed(f)), `frame ${f}`).not.toBe(mine);
    expect(at(envelope, 10, { ...press, last: LAST - 1 })).not.toBe(mine);
    expect(at(envelope, 10.5)).not.toBe(mine);
    expect(at(own, 10)).not.toBe(mine);
    expect(at(own, 10, changed(11))).toBe(at(own, 10));
  });
});

describe('the thumb stage of the default stack', () => {
  it('evens out stretched skin only: squeezed skin in a grip stays where the skinning puts it (GRIP-PAIRS)', () => {
    const stage = deformationConfig({}).correctives[1];
    expect(stage.options).toMatchObject({ bones: ['finger1-1', 'finger1-2', 'metacarpal1'], iterations: 3, strain: 'stretch' });
    const { topo } = body,
      { bind } = body.body;
    const M = bendStackParts(forearmAt(APART, 0), 20);
    /** vertices with an edge squeezed more than any of their edges is stretched, that the stage moves */
    const squeezedMoved = (strain: string): number => {
      const c = deformationConfig({ correctives: [{ ...stage, options: { ...stage.options, strain } }] });
      const d = trackDeformer(body, c, { first: 0, last: 0, bonesAt: () => M }).at(0);
      const edge = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[3 * v] - P[3 * u], P[3 * v + 1] - P[3 * u + 1], P[3 * v + 2] - P[3 * u + 2]);
      let n = 0;
      for (let v = 0; v < topo.vertexCount; v++) {
        if (![0, 1, 2].some((k) => d.correction[3 * v + k] !== 0)) continue;
        const strains = Array.from({ length: topo.adjStart[v + 1] - topo.adjStart[v] }, (_, k) => topo.adj[topo.adjStart[v] + k]).map((u) => Math.log(edge(d.skinned, v, u) / edge(bind, v, u)));
        if (-Math.min(...strains) > Math.max(...strains)) n++;
      }
      return n;
    };
    // not none: the mask grows by rings beyond the stretched skin
    expect([squeezedMoved('both'), squeezedMoved('stretch')]).toEqual([32, 22]);
  });
});

describe('motionNear', () => {
  it('is the largest motion within the distance in either pose, as a search over all pairs finds it', () => {
    const next = prng(7),
      n = 400,
      near = 0.05;
    const a = Float64Array.from({ length: 3 * n }, () => 0.4 * (next() - 0.5));
    // most stand still; the rest move by up to 60 mm, so that some have their neighbours in one pose only
    const moves = Array.from({ length: n }, () => (next() < 0.7 ? 0 : 0.03 * next()));
    const b = a.map((x, i) => x + moves[Math.floor(i / 3)] * 2 * (next() - 0.5));
    const at = (X: Float64Array, v: number): Float64Array => X.subarray(3 * v, 3 * v + 3);
    const motion = Array.from({ length: n }, (_, v) => largest(at(a, v), at(b, v)));
    const want = motion.map((_, v) => Math.max(...motion.filter((_, w) => [a, b].some((X) => largest(at(X, v), at(X, w)) <= near))));
    const got = motionNear(a, b, near);
    expect(Math.max(...got.map((x, v) => Math.abs(x - want[v])))).toBeLessThan(1e-15);
    expect(want.filter((x, v) => x > motion[v]).length).toBeGreaterThan(200);
    // with `enough` a vertex may stop at any motion that is at least that
    const enough = 0.01;
    motionNear(a, b, near, enough).forEach((x, v) => expect(Math.min(x, enough), `vertex ${v}`).toBe(Math.min(got[v], enough)));
  });
});

/** A closed box: 8 corners, 12 outward triangles. */
function box(at: readonly [number, number, number], half: number, offset: number): { X: number[]; faces: number[][] } {
  const X: number[] = [];
  for (let i = 0; i < 8; i++) X.push(at[0] + (i & 1 ? half : -half), at[1] + (i & 2 ? half : -half), at[2] + (i & 4 ? half : -half));
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return { X, faces: quads.map((q) => q.map((v) => v + offset)) };
}

describe('contactDepth', () => {
  const measure = (shift: readonly [number, number, number]) => {
    const a = box([0, 0, 0], 0.1, 0),
      b = box(shift, 0.05, 8);
    const topo = meshTopology(16, [...a.faces, ...b.faces]);
    const X = Float64Array.from([...a.X, ...b.X]);
    return contactDepth(topo, X, selfIntersectingPairs(X, topo.tris));
  };

  it('is the distance out of the skin a vertex has sunk into', () => {
    // the small box stands in the large one by 7 mm: its four lower corners are 7 mm from the top face
    const d = measure([0.013, 0.021, 0.143]);
    expect(d.inside).toBe(4);
    expect(d.max).toBeCloseTo(0.007, 12);
    expect(d.sum).toBeCloseTo(0.028, 12);
    expect(d.vertex).toBeGreaterThanOrEqual(8);
  });

  it('is the way back out: not the distance to a wall it has not come through', () => {
    // 60 mm in from the top; the nearest side, 29 mm away, is behind the skin that has sunk in
    const d = measure([0.013, 0.021, 0.09]);
    expect(d.inside).toBe(4);
    expect(d.max).toBeCloseTo(0.06, 12);
  });

  it('reaches the middle of a patch that has sunk in, where no triangle crosses another', () => {
    const p = prepareBody(headForearmBody());
    for (const mm of [5, 20]) {
      const X = trackDeformer(p, deformationConfig({ correctives: [] }), { first: 0, last: 0, bonesAt: () => forearmIn(mm) }).at(0).positions;
      const pairs = selfIntersectingPairs(X, p.topo.tris);
      const d = contactDepth(p.topo, X, pairs);
      // round tubes made of flat faces: up to about half a millimetre less than the circles overlap
      expect(d.max * 1000).toBeGreaterThan(mm - 0.6);
      expect(d.max * 1000).toBeLessThanOrEqual(mm);
      const rim = new Set(pairs.flat().flatMap((t) => [0, 1, 2].map((c) => p.topo.tris[3 * t + c])));
      if (mm === 20) expect(rim.has(d.vertex)).toBe(false);
    }
  });

  it('is zero where nothing crosses', () => {
    expect(measure([0.013, 0.021, 0.16])).toEqual({ inside: 0, max: 0, vertex: -1, sum: 0 });
  });
});
