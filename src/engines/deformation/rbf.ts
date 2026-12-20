/**
 * Radial basis function interpolation (Stage III Part III, global stage 4), written for this engine: Gaussian kernel
 * φ(r) = exp(−(r / radius)²), weights from (Φ + λI) W = V solved by Cholesky in float64. Deterministic for the same
 * centres, values and options. With the Gaussian kernel the interpolant falls to zero away from every centre, so a
 * pose-space corrective fades out instead of extrapolating outside the poses it was trained on.
 */

export interface RbfOptions {
  /** kernel radius, in feature units (radians for pose features) */
  radius: number;
  /** ridge regularisation λ added to the kernel matrix diagonal */
  regularization: number;
}

export interface RbfModel {
  dim: number;
  outDim: number;
  /** n × dim, row-major */
  centers: Float64Array;
  /** n × outDim, row-major */
  weights: Float64Array;
  radius: number;
  regularization: number;
}

const kernel = (d2: number, radius: number): number => Math.exp(-d2 / (radius * radius));

function dist2(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, dim: number): number {
  let s = 0;
  for (let k = 0; k < dim; k++) {
    const d = a[ao + k] - b[bo + k];
    s += d * d;
  }
  return s;
}

/** Cholesky factor L (lower, row-major n × n) of a symmetric positive definite matrix A. */
export function cholesky(A: Float64Array, n: number): Float64Array {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(s > 0)) throw new Error(`cholesky: matrix is not positive definite (pivot ${i}: ${s})`);
        L[i * n + i] = Math.sqrt(s);
      } else L[i * n + j] = s / L[j * n + j];
    }
  return L;
}

/** Solve L Lᵀ x = b in place for one column. */
function choleskySolve(L: Float64Array, n: number, b: Float64Array): void {
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * n + k] * b[k];
    b[i] = s / L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * b[k];
    b[i] = s / L[i * n + i];
  }
}

/** Fit an interpolant through `centers` (n × dim) with `values` (n × outDim). */
export function fitRbf(centers: Float64Array, dim: number, values: Float64Array, outDim: number, options: RbfOptions): RbfModel {
  const n = centers.length / dim;
  if (!Number.isInteger(n) || values.length !== n * outDim) throw new Error(`fitRbf: ${centers.length} centre values and ${values.length} values for dim ${dim}, outDim ${outDim}`);
  if (!(options.radius > 0)) throw new Error('fitRbf: radius must be positive');
  const A = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) A[i * n + j] = kernel(dist2(centers, i * dim, centers, j * dim, dim), options.radius) + (i === j ? options.regularization : 0);
  const L = cholesky(A, n);
  const weights = new Float64Array(n * outDim);
  const col = new Float64Array(n);
  for (let c = 0; c < outDim; c++) {
    for (let i = 0; i < n; i++) col[i] = values[i * outDim + c];
    choleskySolve(L, n, col);
    for (let i = 0; i < n; i++) weights[i * outDim + c] = col[i];
  }
  return { dim, outDim, centers: Float64Array.from(centers), weights, radius: options.radius, regularization: options.regularization };
}

/** Kernel activations of every centre at x (the per-sample contribution diagnostic). */
export function rbfActivations(model: RbfModel, x: ArrayLike<number>): Float64Array {
  const n = model.centers.length / model.dim;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = kernel(dist2(model.centers, i * model.dim, x, 0, model.dim), model.radius);
  return out;
}

export function evalRbf(model: RbfModel, x: ArrayLike<number>, out: Float64Array = new Float64Array(model.outDim)): Float64Array {
  const phi = rbfActivations(model, x);
  out.fill(0);
  for (let i = 0; i < phi.length; i++) {
    const p = phi[i];
    if (p === 0) continue;
    const o = i * model.outDim;
    for (let c = 0; c < model.outDim; c++) out[c] += p * model.weights[o + c];
  }
  return out;
}

/** Distance from x to the nearest centre, in feature units. */
export function nearestCenterDistance(model: RbfModel, x: ArrayLike<number>): number {
  const n = model.centers.length / model.dim;
  let best = Infinity;
  for (let i = 0; i < n; i++) best = Math.min(best, dist2(model.centers, i * model.dim, x, 0, model.dim));
  return Math.sqrt(best);
}
