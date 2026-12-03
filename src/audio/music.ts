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
import { clamp, lerp, prng } from '../core/math.js';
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

export const MUSIC_CUES: Record<string, (plan: MusicPlan) => StereoBuffer> = {
  'archive-tension': renderArchiveTension,
};
