/**
 * Blend in time of values that are worked out at whole film frames only (Stage III Part VI, global stage 4).
 *
 * A solver that treats every frame alone (the garment fit, the contact correction of the skin) can give two close poses
 * two results that are far apart: the change shows as a pop. Here its results are the keys of a uniform cubic B-spline.
 * At a whole frame f the blend is 1/6 · key(f − 1) + 2/3 · key(f) + 1/6 · key(f + 1); between frames it is the spline
 * through the same keys, so it is smooth in time (continuous up to its second derivative) for motion blur and sub-steps:
 *
 *   t = f + u, 0 ≤ u < 1:  key(f − 1) · (1 − u)³/6 + key(f) · (3u³ − 6u² + 4)/6
 *                        + key(f + 1) · (−3u³ + 3u² + 3u + 1)/6 + key(f + 2) · u³/6
 *
 * `spacing` stretches the same kernel over that many frames per knot (default 1): a jump between two keys then takes at
 * most 2/3 of itself per frame with 1, 1/3 with 2, 2/9 with 3, and the blend at a whole frame reads 3, 7 or 11 keys. It is the
 * mean of the splines whose knots are every `spacing`-th key, one per phase, so all that follows holds for it too.
 *
 * What a caller can rely on:
 *  - no state and no lag: the result is a function of the keys and of t alone (the kernel is symmetric), so the order in
 *    which frames are asked for and a cold start do not change a bit of it;
 *  - a component that is equal in all keys used comes back bit for bit, so a still pose keeps its own result;
 *  - every value stays between the smallest and the largest key value used (to rounding): no overshoot. The price is
 *    that the blend does not pass through the keys: it rounds a peak off, and what the keys guarantee (a clearance, a
 *    contact) has to be measured again on the blend;
 *  - the ends hold: before `first` the track has the value of `first`, after `last` that of `last`. So the blend at the
 *    first frame is 5/6 · key(first) + 1/6 · key(first + 1), and t outside the track is allowed (a shutter that opens
 *    before the first frame).
 *
 * `first` and `last` belong to the track (the shot, the whole motion), not to the frames that happen to be rendered:
 * otherwise a frame rendered alone would differ from the same frame of the film.
 */

export type KeyArray = Float64Array | Float32Array;

/** The frames of a track that have a key; both ends are included. */
export interface KeyRange {
  first: number;
  last: number;
}

/**
 * The keys of a track. `at` is asked only for the frames that `keySupport` names, once each per blend, so a key can be
 * solved when it is first needed. It gives the same values whenever it is asked, in an array of that frame's own (not a
 * buffer that the next call fills again). `blendKeys` never writes to it.
 */
export interface KeyTrack<K extends KeyArray = Float64Array> extends KeyRange {
  at(frame: number): K;
}

/** One key of a blend. */
export interface KeyWeight {
  frame: number;
  weight: number;
}

/**
 * The keys that decide the blend at time t (in frames), in the order of their frames, each frame once; the weights are
 * above 0 and sum to 1. With the default spacing three keys at a whole frame, four between frames, fewer at the ends of
 * the track.
 */
export function keySupport(range: KeyRange, t: number, spacing = 1): KeyWeight[] {
  const { first, last } = range;
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) throw new Error(`key blend: the track needs whole frames first ≤ last, got ${first}..${last}`);
  if (!Number.isFinite(t)) throw new Error(`key blend: the time must be a finite number of frames, got ${t}`);
  if (!Number.isInteger(spacing) || spacing < 1) throw new Error(`key blend: the spacing must be a whole number of frames from 1, got ${spacing}`);
  const used: KeyWeight[] = [];
  for (let phase = 0; phase < spacing; phase++) {
    const f = Math.floor((t - phase) / spacing),
      u = (t - phase) / spacing - f,
      r = 1 - u;
    const weights = [(r * r * r) / 6, (3 * u * u * u - 6 * u * u + 4) / 6, (-3 * u * u * u + 3 * u * u + 3 * u + 1) / 6, (u * u * u) / 6];
    weights.forEach((weight, i) => weight > 0 && used.push({ frame: phase + spacing * (f - 1 + i), weight: weight / spacing }));
  }
  const out: KeyWeight[] = [];
  for (const k of used.sort((a, b) => a.frame - b.frame)) {
    const frame = Math.min(last, Math.max(first, k.frame));
    const before = out.at(-1);
    if (before?.frame === frame) before.weight += k.weight;
    else out.push({ frame, weight: k.weight });
  }
  return out;
}

/** The blend at time t (in frames, whole or not), in a new array of the kind of the keys. */
export function blendKeys<K extends KeyArray>(track: KeyTrack<K>, t: number, spacing = 1): K {
  const support = keySupport(track, t, spacing);
  // Worked out as differences from the key of the frame that t lies in: equal keys then give exactly that key, which a
  // weighted sum would only give to rounding.
  const own = Math.min(track.last, Math.max(track.first, Math.floor(t)));
  const base = track.at(own);
  const others = support.filter((s) => s.frame !== own).map((s) => ({ weight: s.weight, key: track.at(s.frame), frame: s.frame }));
  for (const o of others) assertAlike(base, own, o.key, o.frame);
  const out = base.slice() as K;
  for (let i = 0; i < out.length; i++) {
    const b = base[i];
    let d = 0;
    for (const o of others) if (o.key[i] !== b) d += o.weight * (o.key[i] - b);
    if (d !== 0) out[i] = b + d;
  }
  return out;
}

/** A track of keys that are all there already: `keys[i]` is the value at frame `first + i`. */
export function keyTrack<K extends KeyArray>(keys: readonly K[], first = 0): KeyTrack<K> {
  if (!keys.length) throw new Error('key blend: a track needs at least one key');
  keys.forEach((k, i) => assertAlike(keys[0], first, k, first + i));
  return { first, last: first + keys.length - 1, at: (frame) => keys[frame - first] };
}

function assertAlike(a: KeyArray, frameA: number, b: KeyArray, frameB: number): void {
  if (a.length !== b.length) throw new Error(`key blend: the keys of frames ${frameA} and ${frameB} have ${a.length} and ${b.length} values`);
  if (a.constructor !== b.constructor) throw new Error(`key blend: the keys of frames ${frameA} and ${frameB} are ${a.constructor.name} and ${b.constructor.name}`);
}
