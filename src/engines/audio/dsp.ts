/**
 * Minimal deterministic DSP toolkit for procedural music and sound design.
 * Sample-accurate, seeded, no external dependencies.
 */
import { prng } from '../../core/math.js';
import { SR, StereoBuffer } from './buffer.js';

export const TAU = Math.PI * 2;
export const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export function noise(n: number, seed: number, color: 'white' | 'pink' | 'brown' = 'white'): Float32Array {
  const r = prng(seed);
  const out = new Float32Array(n);
  let b0 = 0,
    b1 = 0,
    b2 = 0,
    b3 = 0,
    b4 = 0,
    b5 = 0,
    b6 = 0,
    last = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    if (color === 'white') out[i] = w;
    else if (color === 'pink') {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      out[i] = last * 3.5;
    }
  }
  return out;
}

/** RBJ biquad, processed in place. Frequency may be a per-sample function. */
export function biquad(x: Float32Array, type: 'lowpass' | 'highpass' | 'bandpass' | 'peak' | 'lowshelf' | 'highshelf', freq: number | ((i: number) => number), q = 0.707, gainDb = 0, sr = SR) {
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  let b0 = 0,
    b1 = 0,
    b2 = 0,
    a1 = 0,
    a2 = 0;
  let lastF = -1;
  const A = Math.pow(10, gainDb / 40);
  const coeffs = (f: number) => {
    const w0 = (TAU * Math.min(f, sr * 0.45)) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    let a0 = 1;
    switch (type) {
      case 'lowpass':
        b0 = (1 - cos) / 2;
        b1 = 1 - cos;
        b2 = (1 - cos) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'highpass':
        b0 = (1 + cos) / 2;
        b1 = -(1 + cos);
        b2 = (1 + cos) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'bandpass':
        b0 = alpha;
        b1 = 0;
        b2 = -alpha;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'peak':
        b0 = 1 + alpha * A;
        b1 = -2 * cos;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cos;
        a2 = 1 - alpha / A;
        break;
      case 'lowshelf':
      case 'highshelf': {
        const s = type === 'lowshelf' ? 1 : -1;
        const sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - s * (A - 1) * cos + sq);
        b1 = 2 * s * A * (A - 1 - s * (A + 1) * cos);
        b2 = A * (A + 1 - s * (A - 1) * cos - sq);
        a0 = A + 1 + s * (A - 1) * cos + sq;
        a1 = -2 * s * (A - 1 + s * (A + 1) * cos);
        a2 = A + 1 + s * (A - 1) * cos - sq;
        break;
      }
    }
    b0 /= a0;
    b1 /= a0;
    b2 /= a0;
    a1 /= a0;
    a2 /= a0;
  };
  for (let i = 0; i < x.length; i++) {
    const f = typeof freq === 'number' ? freq : freq(i);
    if (f !== lastF && (typeof freq === 'number' || i % 32 === 0 || lastF < 0)) {
      coeffs(f);
      lastF = f;
    }
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  return x;
}

/** Exponential attack/decay envelope evaluated at time t (s). */
export function adEnv(t: number, attack: number, decay: number): number {
  if (t < 0) return 0;
  if (t < attack) return t / attack;
  return Math.exp(-(t - attack) / decay);
}

export function sine(n: number, freq: number | ((t: number) => number), phase = 0, sr = SR): Float32Array {
  const out = new Float32Array(n);
  let ph = phase;
  for (let i = 0; i < n; i++) {
    const f = typeof freq === 'number' ? freq : freq(i / sr);
    ph += (TAU * f) / sr;
    out[i] = Math.sin(ph);
  }
  return out;
}

/** Band-limited-ish saw via polyBLEP. */
export function saw(n: number, freq: number | ((t: number) => number), phase = 0, sr = SR): Float32Array {
  const out = new Float32Array(n);
  let p = phase;
  for (let i = 0; i < n; i++) {
    const f = typeof freq === 'number' ? freq : freq(i / sr);
    const dt = f / sr;
    p += dt;
    if (p >= 1) p -= 1;
    let v = 2 * p - 1;
    if (p < dt) {
      const x = p / dt;
      v -= x + x - x * x - 1;
    } else if (p > 1 - dt) {
      const x = (p - 1) / dt;
      v -= x * x + x + x + 1;
    }
    out[i] = v;
  }
  return out;
}

/** Freeverb-style stereo reverb (returns wet only). */
export function reverb(input: StereoBuffer, room = 0.82, damp = 0.35, width = 1): StereoBuffer {
  const combT = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((t) => Math.round((t * SR) / 44100));
  const apT = [556, 441, 341, 225].map((t) => Math.round((t * SR) / 44100));
  const spread = Math.round((23 * SR) / 44100);
  const out = new StereoBuffer(input.length + SR * 2, input.sampleRate);
  const run = (src: Float32Array, dst: Float32Array, off: number) => {
    const combs = combT.map((t) => ({ buf: new Float32Array(t + off), i: 0, store: 0 }));
    const aps = apT.map((t) => ({ buf: new Float32Array(t + off), i: 0 }));
    for (let n = 0; n < dst.length; n++) {
      const x = (n < src.length ? src[n] : 0) * 0.015;
      let acc = 0;
      for (const c of combs) {
        const y = c.buf[c.i];
        c.store = y * (1 - damp) + c.store * damp;
        c.buf[c.i] = x + c.store * room;
        c.i = (c.i + 1) % c.buf.length;
        acc += y;
      }
      for (const a of aps) {
        const b = a.buf[a.i];
        a.buf[a.i] = acc + b * 0.5;
        acc = b - acc;
        a.i = (a.i + 1) % a.buf.length;
      }
      dst[n] = acc;
    }
  };
  const mono = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) mono[i] = (input.L[i] + input.R[i]) * 0.5;
  run(mono, out.L, 0);
  run(mono, out.R, spread);
  if (width < 1) {
    for (let i = 0; i < out.length; i++) {
      const m = (out.L[i] + out.R[i]) / 2;
      out.L[i] = m + (out.L[i] - m) * width;
      out.R[i] = m + (out.R[i] - m) * width;
    }
  }
  return out;
}

/** tanh soft clip / saturation. */
export function saturate(x: Float32Array, drive = 1) {
  const norm = Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) / norm;
  return x;
}

/** Look-ahead-free peak limiter with smooth release (master bus safety). */
export function limit(buf: StereoBuffer, ceiling = 0.89, releaseSec = 0.12) {
  const rel = Math.exp(-1 / (releaseSec * buf.sampleRate));
  let g = 1;
  for (let i = 0; i < buf.length; i++) {
    const p = Math.max(Math.abs(buf.L[i]), Math.abs(buf.R[i]));
    const target = p > ceiling ? ceiling / p : 1;
    g = target < g ? target : target + (g - target) * rel;
    buf.L[i] *= g;
    buf.R[i] *= g;
  }
  return buf;
}

export function toStereo(x: Float32Array, pan = 0): StereoBuffer {
  return new StereoBuffer(x.length).mix(StereoBuffer.mono(x), 0, 1, pan);
}
