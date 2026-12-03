/**
 * Procedural score. A cue is a function of the film's intensity curve, so the
 * music always fits the edit exactly — no stretching, no licensing.
 *
 * Cue "archive-tension" (D minor, the anomaly is a tritone G#):
 *   pad      detuned saw chord D–A–F (+E shimmer), filter opens with intensity
 *   tension  G# sine pair fades in above intensity 0.5 ("wrong" interval)
 *   pulse    sub heartbeat; tempo 62→110 bpm with intensity, ticks above 0.6
 *   riser    noise + rising tone over the 3 s before the music cut
 *   motif    FM bell D5–A4–G#4 at the hook and in the coda
 *   cut      hard stop at the climax, coda resumes after a breath of silence
 */
import { clamp, lerp, prng } from '../../core/math.js';
import { SR, StereoBuffer } from './buffer.js';
import { TAU, biquad, midiToHz, noise, reverb, saw } from './dsp.js';

export interface MusicPlan {
  duration: number;
  /** Intensity keyframes [time, 0..1] (absolute seconds). */
  intensity: Array<[number, number]>;
  cutAt?: number;
  motifAt: number[];
  seed: number;
}

function intensityAt(plan: MusicPlan, t: number): number {
  const k = plan.intensity;
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) {
    if (t <= k[i][0]) {
      const u = (t - k[i - 1][0]) / Math.max(1e-6, k[i][0] - k[i - 1][0]);
      return lerp(k[i - 1][1], k[i][1], u);
    }
  }
  return k[k.length - 1][1];
}

function bell(buf: StereoBuffer, at: number, midi: number, gain: number, pan: number) {
  const f = midiToHz(midi);
  const len = Math.round(SR * 3.5);
  const s = new StereoBuffer(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const mod = Math.sin(TAU * f * 3.5 * t) * 2.2 * Math.exp(-t * 3);
    const v = Math.sin(TAU * f * t + mod) * Math.exp(-t * 1.1) + Math.sin(TAU * f * 2.01 * t) * 0.2 * Math.exp(-t * 2.5);
    s.L[i] = v;
    s.R[i] = v;
  }
  buf.mix(s, at, gain, pan);
}

export function renderArchiveTension(plan: MusicPlan): StereoBuffer {
  const N = Math.round(plan.duration * SR) + SR * 2;
  const out = new StereoBuffer(N);
  const rand = prng(plan.seed);
  const cut = plan.cutAt ?? Infinity;
  const CODA_GAP = 0.9;
  // gain envelope applied to every sustained layer: silence after the cut until the coda
  const gateAt = (t: number) => (t < cut ? 1 : t < cut + CODA_GAP ? 0 : clamp((t - cut - CODA_GAP) / 1.5) * 0.7);
  const I = (t: number) => intensityAt(plan, t);

  // ---------------------------------------------------------------- pad
  const chord = [38, 45, 53, 64]; // D2 A2 F3 E4
  for (let v = 0; v < chord.length; v++) {
    for (const det of [-0.07, 0.07]) {
      const f = midiToHz(chord[v] + det);
      const x = saw(N, f, rand());
      biquad(x, 'lowpass', (i) => 220 + 1600 * Math.pow(I(i / SR), 1.4) * (t2(i) < cut ? 1 : 0.25), 0.9);
      const level = v === 3 ? 0.035 : 0.09;
      const pan = det < 0 ? -0.45 : 0.45;
      const a = ((pan + 1) * Math.PI) / 4;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const g = level * (0.45 + 0.55 * I(t)) * gateAt(t) * Math.min(1, t / 1.2);
        out.L[i] += x[i] * g * Math.cos(a);
        out.R[i] += x[i] * g * Math.sin(a);
      }
    }
  }
  function t2(i: number) {
    return i / SR;
  }

  // ---------------------------------------------------------------- tension interval (tritone)
  {
    const f1 = midiToHz(56);
    const f2 = midiToHz(56.15);
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      const amt = clamp((I(t) - 0.5) * 2) * (t < cut ? 1 : 0);
      const v = (Math.sin(TAU * f1 * t) + Math.sin(TAU * f2 * t)) * 0.03 * amt;
      out.L[i] += v * (0.8 + 0.2 * Math.sin(t * 0.7));
      out.R[i] += v * (0.8 + 0.2 * Math.cos(t * 0.6));
    }
  }

  // ---------------------------------------------------------------- pulse
  {
    let beatPhase = 0;
    let lastBeat = -1;
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      const intensity = I(t);
      const bpm = 62 + 48 * intensity;
      beatPhase += bpm / 60 / SR;
      const beat = Math.floor(beatPhase);
      if (beat !== lastBeat) {
        lastBeat = beat;
        const level = clamp((intensity - 0.3) / 0.4) * (t < cut - 0.05 ? 1 : 0);
        if (level > 0.01) {
          const len = Math.round(SR * 0.5);
          const s = new StereoBuffer(len);
          for (let k = 0; k < len; k++) {
            const tt = k / SR;
            const v = Math.sin(TAU * (48 + 40 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 9);
            s.L[k] = v;
            s.R[k] = v;
          }
          out.mix(s, t, 0.35 * level);
          if (intensity > 0.6) {
            const tick = new StereoBuffer(Math.round(SR * 0.05));
            const nz = noise(tick.length, plan.seed + beat);
            biquad(nz, 'highpass', 6000);
            for (let k = 0; k < tick.length; k++) tick.L[k] = tick.R[k] = nz[k] * Math.exp((-k / SR) * 80);
            out.mix(tick, t + 30 / bpm, 0.12 * clamp((intensity - 0.6) / 0.3), beat % 2 ? 0.3 : -0.3);
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- riser into the cut
  if (Number.isFinite(cut)) {
    const len = 3.0;
    const start = Math.max(0, cut - len);
    const M = Math.round(len * SR);
    const nz = noise(M, plan.seed + 77, 'pink');
    biquad(nz, 'bandpass', (i) => 300 + 5000 * Math.pow(i / M, 2), 1.4);
    const s = new StereoBuffer(M);
    let ph = 0;
    for (let i = 0; i < M; i++) {
      const u = i / M;
      ph += (TAU * (110 * Math.pow(4, u))) / SR;
      const v = nz[i] * 0.6 * u * u + Math.sin(ph) * 0.15 * u * u;
      s.L[i] = v;
      s.R[i] = v;
    }
    out.mix(s, start, 0.9);
  }

  // ---------------------------------------------------------------- motif bells
  const motif = [74, 69, 68];
  for (const at of plan.motifAt) motif.forEach((m, k) => bell(out, at + k * 0.42, m, 0.08, (k - 1) * 0.4));

  // ---------------------------------------------------------------- space
  const wet = reverb(out, 0.86, 0.45);
  out.mix(wet, 0, 0.45);
  return out.slice(0, plan.duration + 1.5).fade(0.05, 1.2);
}

// ====================================================================== cues v2
// Shared helpers for the newer cues.

/** Noise + rising tone over the 3 s before the music cut. */
function riserInto(out: StereoBuffer, cut: number, seed: number, gain = 0.9) {
  if (!Number.isFinite(cut)) return;
  const len = 3.0;
  const start = Math.max(0, cut - len);
  const M = Math.round(len * SR);
  const nz = noise(M, seed + 77, 'pink');
  biquad(nz, 'bandpass', (i) => 300 + 5000 * Math.pow(i / M, 2), 1.4);
  const s = new StereoBuffer(M);
  let ph = 0;
  for (let i = 0; i < M; i++) {
    const u = i / M;
    ph += (TAU * (110 * Math.pow(4, u))) / SR;
    const v = nz[i] * 0.6 * u * u + Math.sin(ph) * 0.15 * u * u;
    s.L[i] = v;
    s.R[i] = v;
  }
  out.mix(s, start, gain);
}

/** A soft sine "ping" with a long tail (sonar / glass). */
function ping(buf: StereoBuffer, at: number, freq: number, gain: number, pan: number, decay = 1.6, fm = 0) {
  const len = Math.round(SR * Math.min(6, 4 / decay + 0.5));
  const s = new StereoBuffer(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const mod = fm ? Math.sin(TAU * freq * 2.76 * t) * fm * Math.exp(-t * 4) : 0;
    const v = Math.sin(TAU * freq * t + mod) * Math.exp(-t * decay) * Math.min(1, t / 0.003);
    s.L[i] = v;
    s.R[i] = v;
  }
  buf.mix(s, at, gain, pan);
}

function makePlanTools(plan: MusicPlan) {
  const cut = plan.cutAt ?? Infinity;
  const CODA_GAP = 0.9;
  return {
    cut,
    I: (t: number) => intensityAt(plan, t),
    gate: (t: number) => (t < cut ? 1 : t < cut + CODA_GAP ? 0 : clamp((t - cut - CODA_GAP) / 1.5) * 0.7),
  };
}

/**
 * "deep-pulse" (A minor, signal/sky stories): sub drone with slow beating, sonar pings whose rate follows the
 * intensity, a minor-second cluster above 0.55, riser into the cut, descending ping motif E5–C5–B4.
 */
export function renderDeepPulse(plan: MusicPlan): StereoBuffer {
  const N = Math.round(plan.duration * SR) + SR * 2;
  const out = new StereoBuffer(N);
  const { cut, I, gate } = makePlanTools(plan);
  const rand = prng(plan.seed);
  // drone: A1 + E2 with a slow 0.3 Hz beat, filtered breath noise
  const breath = biquad(noise(N, plan.seed, 'pink'), 'lowpass', (i) => 300 + 900 * I(i / SR), 0.8);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const g = gate(t) * Math.min(1, t / 1.5) * (0.5 + 0.5 * I(t));
    const v = (Math.sin(TAU * 55 * t) + Math.sin(TAU * 55.3 * t) * 0.8 + Math.sin(TAU * 82.4 * t) * 0.5) * 0.06 * g + breath[i] * 0.05 * g;
    out.L[i] += v;
    out.R[i] += v * 0.96;
  }
  // sonar pings: every 4 s at rest, every 0.9 s at full intensity
  let t = 0.6;
  let k = 0;
  while (t < Math.min(plan.duration, cut - 0.1)) {
    const lvl = 0.03 + 0.05 * I(t);
    ping(out, t, k % 4 === 3 ? 1318.5 : 880, lvl, (rand() - 0.5) * 0.8, 1.2);
    t += 4 - 3.1 * I(t);
    k++;
  }
  // minor-second cluster above intensity 0.55
  for (let i = 0; i < N; i++) {
    const tt = i / SR;
    const amt = clamp((I(tt) - 0.55) * 2.2) * (tt < cut ? 1 : 0);
    if (amt <= 0) continue;
    const v = (Math.sin(TAU * 440 * tt) + Math.sin(TAU * 466.2 * tt)) * 0.022 * amt;
    out.L[i] += v;
    out.R[i] += v * 0.9;
  }
  riserInto(out, cut, plan.seed);
  for (const at of plan.motifAt) [76, 72, 71].forEach((m, j) => ping(out, at + j * 0.5, midiToHz(m), 0.07, (j - 1) * 0.4, 0.9, 0.6));
  out.mix(reverb(out, 0.9, 0.4), 0, 0.5);
  return out.slice(0, plan.duration + 1.5).fade(0.05, 1.2);
}

/**
 * "cold-glass" (E Phrygian, lab/experiment stories): low bowed drone, glassy FM arpeggio whose rate and register
 * follow the intensity, high harmonic shimmer, riser into the cut, motif E5–F5–B4.
 */
export function renderColdGlass(plan: MusicPlan): StereoBuffer {
  const N = Math.round(plan.duration * SR) + SR * 2;
  const out = new StereoBuffer(N);
  const { cut, I, gate } = makePlanTools(plan);
  const rand = prng(plan.seed + 5);
  // bowed drone E1/E2: filtered saws with slow bow-pressure swell
  for (const [m, lvl] of [
    [28, 0.07],
    [40, 0.05],
  ] as const) {
    const x = saw(N, midiToHz(m), rand());
    biquad(x, 'lowpass', (i) => 160 + 700 * I(i / SR), 1.2);
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      const g = lvl * gate(t) * Math.min(1, t / 2) * (0.55 + 0.45 * Math.sin(t * 0.5) * 0.5 + 0.45 * I(t));
      out.L[i] += x[i] * g;
      out.R[i] += x[i] * g * 0.92;
    }
  }
  // glass arpeggio over E Phrygian
  const scale = [64, 65, 67, 69, 71, 72, 74, 76];
  let t = 0.8;
  while (t < Math.min(plan.duration, cut - 0.2)) {
    const lvl = 0.025 + 0.04 * I(t);
    const m = scale[Math.floor(rand() * scale.length)] + (I(t) > 0.7 ? 12 : 0);
    ping(out, t, midiToHz(m), lvl, (rand() - 0.5) * 1.2, 2.2, 1.4);
    t += 1.4 - 1.0 * I(t) + rand() * 0.3;
  }
  // shimmer
  const sh = biquad(noise(N, plan.seed + 9), 'bandpass', 7000, 6);
  for (let i = 0; i < N; i++) {
    const tt = i / SR;
    const amt = clamp((I(tt) - 0.4) * 1.5) * (tt < cut ? 1 : 0);
    out.L[i] += sh[i] * 0.03 * amt;
    out.R[i] -= sh[i] * 0.03 * amt;
  }
  riserInto(out, cut, plan.seed, 0.8);
  for (const at of plan.motifAt) [76, 77, 71].forEach((m, j) => ping(out, at + j * 0.45, midiToHz(m), 0.07, (j - 1) * 0.4, 1.0, 1.2));
  out.mix(reverb(out, 0.88, 0.25), 0, 0.5);
  return out.slice(0, plan.duration + 1.5).fade(0.05, 1.2);
}

/**
 * "quiet-hours" (C major 7 → A minor 9, the ordinary-night stories): soft electric-piano chords, almost calm.
 * Tension is one detuned high B that creeps in above 0.4. No riser: the cut is a dead stop (blackout).
 */
export function renderQuietHours(plan: MusicPlan): StereoBuffer {
  const N = Math.round(plan.duration * SR) + SR * 2;
  const out = new StereoBuffer(N);
  const { cut, I, gate } = makePlanTools(plan);
  const chords = [
    [48, 55, 59, 64],
    [45, 52, 59, 60, 64],
  ];
  let t = 0.3;
  let c = 0;
  while (t < Math.min(plan.duration, cut)) {
    for (const m of chords[c % 2]) ping(out, t + (m % 3) * 0.03, midiToHz(m), 0.035 * gate(t), m % 2 ? 0.25 : -0.25, 0.7, 0.35);
    t += 4.2;
    c++;
  }
  for (let i = 0; i < N; i++) {
    const tt = i / SR;
    const amt = clamp((I(tt) - 0.4) * 2) * (tt < cut ? 1 : 0);
    if (amt <= 0) continue;
    const v = Math.sin(TAU * 987.8 * tt + Math.sin(TAU * 0.4 * tt) * 0.8) * 0.018 * amt;
    out.L[i] += v;
    out.R[i] += v;
  }
  for (const at of plan.motifAt) [72, 71].forEach((m, j) => ping(out, at + j * 0.6, midiToHz(m), 0.05, (j - 0.5) * 0.5, 0.8, 0.3));
  out.mix(reverb(out, 0.84, 0.45), 0, 0.45);
  return out.slice(0, plan.duration + 1.5).fade(0.05, 1.2);
}

export const MUSIC_CUES: Record<string, (plan: MusicPlan) => StereoBuffer> = {
  'archive-tension': renderArchiveTension,
  'deep-pulse': renderDeepPulse,
  'cold-glass': renderColdGlass,
  'quiet-hours': renderQuietHours,
};
