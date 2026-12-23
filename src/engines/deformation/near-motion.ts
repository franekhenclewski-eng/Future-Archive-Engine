/**
 * How much the skin moves near each of its vertices in one step (Stage III Part VI, global stage 4; ADR-052): what a
 * change of the correction at a place is measured against. The motion of a contact's other side counts, because it lies
 * within the length of a correction; an arm that moves on the far side of the body does not.
 */

/**
 * For every vertex the largest motion, from pose `a` to pose `b`, of any vertex that is within `near` of it in one of the
 * two (m). A motion of `enough` or more needs no larger one: the answer may then be any motion near the vertex that is at
 * least `enough`.
 */
export function motionNear(a: ArrayLike<number>, b: ArrayLike<number>, near: number, enough = Infinity): Float64Array {
  const n = a.length / 3;
  const motion = new Float64Array(n);
  for (let v = 0, i = 0; v < n; v++, i += 3) motion[v] = Math.sqrt((a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2);
  const out = motion.slice();
  const fastest = Array.from(motion.keys()).sort((v, w) => motion[w] - motion[v] || v - w);
  // two cells that share a number only make the search look at vertices that are too far away
  const cell = (x: number): number => Math.floor(x / near);
  const number = (x: number, y: number, z: number): number => (x * 4096 + y) * 4096 + z;
  for (const X of [a, b]) {
    const cells = new Map<number, number[]>();
    for (const v of fastest) {
      const k = number(cell(X[3 * v]), cell(X[3 * v + 1]), cell(X[3 * v + 2]));
      const list = cells.get(k);
      if (list) list.push(v);
      else cells.set(k, [v]);
    }
    for (let v = 0; v < n; v++) {
      const px = X[3 * v],
        py = X[3 * v + 1],
        pz = X[3 * v + 2];
      for (let c = 0; c < 27 && out[v] < enough; c++) {
        const list = cells.get(number(cell(px) + (c % 3) - 1, cell(py) + (Math.floor(c / 3) % 3) - 1, cell(pz) + Math.floor(c / 9) - 1));
        if (!list) continue;
        // fastest first: the first one near enough is the cell's answer
        for (const w of list) {
          if (motion[w] <= out[v]) break;
          if ((X[3 * w] - px) ** 2 + (X[3 * w + 1] - py) ** 2 + (X[3 * w + 2] - pz) ** 2 > near * near) continue;
          out[v] = motion[w];
          break;
        }
      }
    }
  }
  return out;
}
