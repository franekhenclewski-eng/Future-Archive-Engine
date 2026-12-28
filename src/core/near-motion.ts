/**
 * How much moves near a point in one step (Stage III Part VI, global stage 4): what the step of something that lies on a
 * surface is measured against.
 *
 * Only what moves against the rest of the surroundings counts. Skin that turns or travels as one piece carries the cloth on
 * it along, whether the whole figure moves or one limb: seen from the skin, the cloth is at rest. So the surroundings of a
 * point are looked at from the point itself, turned the way they turn, and what moves is what has another place there
 * after the step. The other side of a contact counts, because it is near; a limb that moves on the far side of the body
 * does not.
 */

export interface NearMotion {
  /** for every point, how far anything near it moves as seen from the point, at most (m) */
  moves: Float64Array;
  /** for every point, the turn of what is near it: a rotation matrix of 9 numbers, row by row */
  turns: Float64Array;
}

/** scratch of `turnOf`: a symmetric 4 × 4 matrix and the vectors it is turned into */
const M = new Float64Array(16),
  V = new Float64Array(16);

/**
 * The turn that brings centred points closest to where they go, from the sums H = Σ a bᵀ (row by row): the unit quaternion
 * of the largest eigenvalue of a symmetric 4 × 4 matrix (Horn 1987), found with Jacobi rotations. Points that keep their
 * places give the identity, to the bit.
 */
function turnOf(H: Float64Array, out: Float64Array, at: number): void {
  M[0] = H[0] + H[4] + H[8];
  M[5] = H[0] - H[4] - H[8];
  M[10] = H[4] - H[0] - H[8];
  M[15] = H[8] - H[0] - H[4];
  M[1] = M[4] = H[5] - H[7];
  M[2] = M[8] = H[6] - H[2];
  M[3] = M[12] = H[1] - H[3];
  M[6] = M[9] = H[1] + H[3];
  M[7] = M[13] = H[6] + H[2];
  M[11] = M[14] = H[5] + H[7];
  V.fill(0);
  let scale = 0;
  for (let k = 0; k < 4; k++) {
    V[k * 5] = 1;
    scale = Math.max(scale, Math.abs(M[k * 5]));
  }
  for (let sweep = 0, left = 1; left && sweep < 30; sweep++) {
    left = 0;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 4; q++) {
        const off = M[p * 4 + q];
        if (Math.abs(off) <= 1e-17 * scale) continue;
        left++;
        const theta = (M[q * 5] - M[p * 5]) / (2 * off);
        const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1),
          s = t * c;
        for (let k = 0; k < 4; k++) {
          const a = M[k * 4 + p],
            b = M[k * 4 + q];
          M[k * 4 + p] = c * a - s * b;
          M[k * 4 + q] = s * a + c * b;
        }
        for (let k = 0; k < 4; k++) {
          const a = M[p * 4 + k],
            b = M[q * 4 + k];
          M[p * 4 + k] = c * a - s * b;
          M[q * 4 + k] = s * a + c * b;
          const u = V[k * 4 + p],
            v = V[k * 4 + q];
          V[k * 4 + p] = c * u - s * v;
          V[k * 4 + q] = s * u + c * v;
        }
        M[p * 4 + q] = M[q * 4 + p] = 0;
      }
  }
  let best = 0;
  for (let k = 1; k < 4; k++) if (M[k * 5] > M[best * 5]) best = k;
  const l = Math.sqrt(V[best] ** 2 + V[4 + best] ** 2 + V[8 + best] ** 2 + V[12 + best] ** 2);
  const w = V[best] / l,
    x = V[4 + best] / l,
    y = V[8 + best] / l,
    z = V[12 + best] / l;
  out[at] = 1 - 2 * (y * y + z * z);
  out[at + 1] = 2 * (x * y - w * z);
  out[at + 2] = 2 * (x * z + w * y);
  out[at + 3] = 2 * (x * y + w * z);
  out[at + 4] = 1 - 2 * (x * x + z * z);
  out[at + 5] = 2 * (y * z - w * x);
  out[at + 6] = 2 * (x * z - w * y);
  out[at + 7] = 2 * (y * z + w * x);
  out[at + 8] = 1 - 2 * (x * x + y * y);
}

/** The points of a pose by cell of `size`, and those of the 27 cells round a point. */
function cellsOf(X: ArrayLike<number>, size: number): (p: number) => Int32Array {
  // two cells that share a number only make the search look at points that are too far away
  const cell = (k: number): number => Math.floor(X[k] / size);
  const number = (x: number, y: number, z: number): number => (x * 4096 + y) * 4096 + z;
  const lists = new Map<number, number[]>();
  for (let v = 0; v < X.length / 3; v++) {
    const k = number(cell(3 * v), cell(3 * v + 1), cell(3 * v + 2));
    const list = lists.get(k);
    if (list) list.push(v);
    else lists.set(k, [v]);
  }
  const round = new Map<number, Int32Array>();
  return (p) => {
    const [x, y, z] = [cell(3 * p), cell(3 * p + 1), cell(3 * p + 2)];
    const k = number(x, y, z);
    let all = round.get(k);
    if (!all) {
      const found: number[][] = [];
      for (let c = 0; c < 27; c++) found.push(lists.get(number(x + (c % 3) - 1, y + (Math.floor(c / 3) % 3) - 1, z + Math.floor(c / 9) - 1)) ?? []);
      round.set(k, (all = Int32Array.from(found.flat())));
    }
    return all;
  };
}

/**
 * The motion near each point from number `first` on, from pose `a` to pose `b`. A point is near another one when it is
 * within `near` (m) of it in one of the two poses.
 */
export function nearMotion(a: Float64Array, b: Float64Array, near: number, first = 0): NearMotion {
  const n = a.length / 3;
  const moves = new Float64Array(n - first),
    turns = new Float64Array(9 * (n - first));
  const poses = [a, b].map((X) => ({ X, around: cellsOf(X, near) }));
  const seen = new Int32Array(n).fill(-1),
    who = new Int32Array(n),
    H = new Float64Array(9);
  for (let p = first; p < n; p++) {
    const p3 = 3 * p,
      at = 9 * (p - first);
    let count = 0,
      still = true;
    for (const { X, around } of poses) {
      const px = X[p3],
        py = X[p3 + 1],
        pz = X[p3 + 2];
      const list = around(p);
      for (let k = 0; k < list.length; k++) {
        const v = list[k],
          q = 3 * v;
        const dx = X[q] - px,
          dy = X[q + 1] - py,
          dz = X[q + 2] - pz;
        if (dx * dx + dy * dy + dz * dz > near * near || seen[v] === p) continue;
        seen[v] = p;
        who[count++] = q;
        if (a[q] !== b[q] || a[q + 1] !== b[q + 1] || a[q + 2] !== b[q + 2]) still = false;
      }
    }
    if (still) {
      turns[at] = turns[at + 4] = turns[at + 8] = 1;
      continue;
    }
    // the middle of the surroundings before and after, seen from the point: small numbers keep their last bits
    let ax = 0,
      ay = 0,
      az = 0,
      bx = 0,
      by = 0,
      bz = 0;
    for (let k = 0; k < count; k++) {
      const q = who[k];
      ax += a[q] - a[p3];
      ay += a[q + 1] - a[p3 + 1];
      az += a[q + 2] - a[p3 + 2];
      bx += b[q] - b[p3];
      by += b[q + 1] - b[p3 + 1];
      bz += b[q + 2] - b[p3 + 2];
    }
    ax = a[p3] + ax / count;
    ay = a[p3 + 1] + ay / count;
    az = a[p3 + 2] + az / count;
    bx = b[p3] + bx / count;
    by = b[p3 + 1] + by / count;
    bz = b[p3 + 2] + bz / count;
    H.fill(0);
    for (let k = 0; k < count; k++) {
      const q = who[k];
      const ux = a[q] - ax,
        uy = a[q + 1] - ay,
        uz = a[q + 2] - az,
        vx = b[q] - bx,
        vy = b[q + 1] - by,
        vz = b[q + 2] - bz;
      H[0] += ux * vx;
      H[1] += ux * vy;
      H[2] += ux * vz;
      H[3] += uy * vx;
      H[4] += uy * vy;
      H[5] += uy * vz;
      H[6] += uz * vx;
      H[7] += uz * vy;
      H[8] += uz * vz;
    }
    turnOf(H, turns, at);
    let most = 0;
    for (let k = 0; k < count; k++) {
      const q = who[k];
      const ux = a[q] - a[p3],
        uy = a[q + 1] - a[p3 + 1],
        uz = a[q + 2] - a[p3 + 2];
      const dx = turns[at] * ux + turns[at + 1] * uy + turns[at + 2] * uz - (b[q] - b[p3]),
        dy = turns[at + 3] * ux + turns[at + 4] * uy + turns[at + 5] * uz - (b[q + 1] - b[p3 + 1]),
        dz = turns[at + 6] * ux + turns[at + 7] * uy + turns[at + 8] * uz - (b[q + 2] - b[p3 + 2]);
      const d = dx * dx + dy * dy + dz * dz;
      if (d > most) most = d;
    }
    moves[p - first] = Math.sqrt(most);
  }
  return { moves, turns };
}
