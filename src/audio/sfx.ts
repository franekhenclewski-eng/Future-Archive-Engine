/**
 * Procedural sound-effect library. Every effect is synthesized from code,
 * which guarantees originality, license safety and exact repeatability.
 * To add an effect: register a generator here and describe it in docs/AUDIO.md.
 *
 * Generators receive (duration, seed) and return a stereo buffer at 48 kHz.
 */
import { prng } from '../core/math.js';
import { SR, StereoBuffer } from './buffer.js';
import { TAU, adEnv, biquad, noise, reverb, saturate, saw, sine, toStereo } from './dsp.js';
import { SFX_V2 } from './sfx-v2.js';

export interface SfxDef {
  category: 'ambience' | 'foley' | 'device' | 'signal' | 'impact' | 'transition';
  description: string;
  defaultDuration: number;
  gainDb: number; // library default level (relative to sfx bus)
  loop?: boolean;
  gen: (dur: number, seed: number) => StereoBuffer;
}

const n = (sec: number) => Math.max(1, Math.round(sec * SR));

function withRoom(dry: StereoBuffer, wet: number, room = 0.75, damp = 0.4): StereoBuffer {
  const r = reverb(dry, room, damp);
  const out = new StereoBuffer(dry.length + Math.round(SR * 0.8));
  out.mix(dry, 0, 1);
  out.mix(r, 0, wet);
  return out;
}

function click(seed: number, freq: number, decay = 0.012, len = 0.06) {
  const N = n(len);
  const x = noise(N, seed);
  const tone = sine(N, freq);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    x[i] = (x[i] * 0.6 + tone[i] * 0.4) * adEnv(t, 0.0005, decay);
  }
  biquad(x, 'bandpass', freq, 1.2);
  return x;
}

export const SFX: Record<string, SfxDef> = {
  // ------------------------------------------------------------------ ambience (looped per shot)
  'lab-room-tone': {
    category: 'ambience',
    description: 'Empty concrete room: ventilation rumble, 50 Hz mains hum, faint high air.',
    defaultDuration: 10,
    gainDb: 0,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const rumble = biquad(noise(N, seed, 'brown'), 'lowpass', 180, 0.7);
      const air = biquad(noise(N, seed + 1, 'pink'), 'highpass', 2500, 0.7);
      const hum = sine(N, 50);
      const hum2 = sine(N, 100);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = rumble[i] * 0.5 + air[i] * 0.04 + hum[i] * 0.03 + hum2[i] * 0.015;
      const b = toStereo(x);
      const y = biquad(noise(N, seed + 2, 'brown'), 'lowpass', 200, 0.7);
      for (let i = 0; i < N; i++) b.R[i] = b.R[i] * 0.7 + y[i] * 0.15;
      return b;
    },
  },
  'instrument-hum': {
    category: 'ambience',
    description: 'Transformer whine and fan whir of powered instruments.',
    defaultDuration: 10,
    gainDb: -6,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const whine = sine(N, (t) => 3150 + Math.sin(t * 0.7) * 6);
      const fan = biquad(noise(N, seed, 'pink'), 'bandpass', 420, 2.5);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = whine[i] * 0.012 + fan[i] * 0.25 * (1 + 0.15 * Math.sin((i / SR) * TAU * 23));
      return toStereo(x, -0.2);
    },
  },
  'device-drone': {
    category: 'ambience',
    description: 'Unit 7 presence: low beating sine pair with a slow phasing shimmer — "wrong" but quiet.',
    defaultDuration: 10,
    gainDb: -2,
    loop: true,
    gen: (dur) => {
      const N = n(dur);
      const a = sine(N, 55);
      const b = sine(N, 55.7);
      const c = sine(N, (t) => 1244.5 + Math.sin(t * 0.9) * 3);
      const L = new Float32Array(N);
      const R = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        L[i] = (a[i] + b[i]) * 0.22 + c[i] * 0.012 * (0.5 + 0.5 * Math.sin(t * 1.3));
        R[i] = (a[i] + b[i]) * 0.22 + c[i] * 0.012 * (0.5 + 0.5 * Math.cos(t * 1.1));
      }
      const s = new StereoBuffer(N);
      s.L.set(L);
      s.R.set(R);
      return s;
    },
  },
  'exterior-wind': {
    category: 'ambience',
    description: 'Polar wind: filtered noise with slow gusting and a whistling resonance.',
    defaultDuration: 10,
    gainDb: 0,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const r = prng(seed);
      const ph = r() * 10;
      const L = biquad(noise(N, seed, 'pink'), 'bandpass', (i) => 500 + 380 * Math.sin((i / SR) * 0.35 + ph), 0.9);
      const R = biquad(noise(N, seed + 3, 'pink'), 'bandpass', (i) => 520 + 360 * Math.sin((i / SR) * 0.31 + ph + 1), 0.9);
      const whistle = biquad(noise(N, seed + 5), 'bandpass', (i) => 1400 + 300 * Math.sin((i / SR) * 0.5), 18);
      const s = new StereoBuffer(N);
      for (let i = 0; i < N; i++) {
        const g = 0.55 + 0.45 * Math.sin((i / SR) * 0.6 + ph);
        s.L[i] = (L[i] * 0.9 + whistle[i] * 0.15) * g;
        s.R[i] = (R[i] * 0.9 + whistle[i] * 0.12) * g;
      }
      return s;
    },
  },
  // ------------------------------------------------------------------ signal / instruments
  static: {
    category: 'signal',
    description: 'Radio static crackle, band-limited.',
    defaultDuration: 1,
    gainDb: -6,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = biquad(noise(N, seed), 'bandpass', 2200, 0.6);
      const r = prng(seed + 1);
      let gate = 1;
      for (let i = 0; i < N; i++) {
        if (i % 480 === 0) gate = r() > 0.35 ? 0.4 + r() * 0.6 : 0.05;
        x[i] *= gate * 0.8;
      }
      return toStereo(x).fade(0.01, 0.08);
    },
  },
  'signal-burst': {
    category: 'signal',
    description: 'The anomaly signal: structured FM chirp bursts with static — reads as a message.',
    defaultDuration: 1.6,
    gainDb: -2,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const burst = Math.pow(Math.max(0, Math.sin(t * TAU * 3.2)), 4);
        const f = 880 + 640 * Math.sin(t * TAU * 37) + (burst > 0.5 ? 220 : 0);
        ph += (TAU * f) / SR;
        x[i] = Math.sin(ph) * burst * adEnv(t, 0.01, dur * 0.6);
      }
      const st = biquad(noise(N, seed), 'bandpass', 2600, 0.8);
      for (let i = 0; i < N; i++) x[i] = x[i] * 0.5 + st[i] * 0.25 * adEnv(i / SR, 0.005, 0.25);
      saturate(x, 1.6);
      return withRoom(toStereo(x), 0.25, 0.6);
    },
  },
  'signal-blip': {
    category: 'signal',
    description: 'One clean receiver blip — the station is still listening.',
    defaultDuration: 0.6,
    gainDb: -4,
    gen: (dur) => {
      const N = n(dur);
      const s = sine(N, 1760);
      for (let i = 0; i < N; i++) s[i] *= adEnv(i / SR, 0.003, 0.09) * 0.6;
      return withRoom(toStereo(s), 0.5, 0.85, 0.2);
    },
  },
  'relay-click': {
    category: 'device',
    description: 'Heavy relay / switch clack.',
    defaultDuration: 0.2,
    gainDb: -4,
    gen: (_d, seed) => withRoom(toStereo(click(seed, 1800, 0.01, 0.12)), 0.2),
  },
  'flashlight-click': {
    category: 'foley',
    description: 'Flashlight thumb switch.',
    defaultDuration: 0.15,
    gainDb: -8,
    gen: (_d, seed) => toStereo(click(seed, 3200, 0.006, 0.08)),
  },
  typing: {
    category: 'foley',
    description: '1980s mechanical keyboard typing, irregular rhythm.',
    defaultDuration: 3,
    gainDb: -8,
    gen: (dur, seed) => {
      const b = StereoBuffer.seconds(dur + 0.1);
      const r = prng(seed);
      let t = 0.02;
      let k = 0;
      while (t < dur) {
        const c = toStereo(click(seed + k, 2200 + r() * 1400, 0.008 + r() * 0.006, 0.05), (r() - 0.5) * 0.3);
        b.mix(c, t, 0.5 + r() * 0.5);
        t += 0.07 + r() * 0.12 + (r() > 0.9 ? 0.3 : 0);
        k++;
      }
      return withRoom(b, 0.15);
    },
  },
  teleprinter: {
    category: 'device',
    description: 'Teleprinter print-head chatter.',
    defaultDuration: 1.5,
    gainDb: -6,
    gen: (dur, seed) => {
      const b = StereoBuffer.seconds(dur + 0.1);
      for (let t = 0, k = 0; t < dur; t += 0.045, k++) b.mix(toStereo(click(seed + k, 1500 + (k % 3) * 300, 0.005, 0.03)), t, k % 11 === 0 ? 0.3 : 0.8);
      const motor = biquad(noise(n(dur), seed + 99, 'pink'), 'bandpass', 160, 3);
      b.mix(toStereo(motor), 0, 0.3);
      return withRoom(b, 0.2);
    },
  },
  'fluorescent-buzz': {
    category: 'device',
    description: 'Failing fluorescent tube buzz with stutters.',
    defaultDuration: 3,
    gainDb: -8,
    gen: (dur, seed) => {
      const N = n(dur);
      const s = saw(N, 100);
      const r = prng(seed);
      let g = 1;
      for (let i = 0; i < N; i++) {
        if (i % 2400 === 0) g = r() > 0.75 ? 0.1 : 1;
        s[i] *= g * 0.15;
      }
      biquad(s, 'highpass', 300);
      return toStereo(s, 0.1).fade(0.05, 0.2);
    },
  },
  alarm: {
    category: 'device',
    description: 'Two-tone facility alarm klaxon in a concrete room.',
    defaultDuration: 3,
    gainDb: -4,
    gen: (dur) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const f = Math.floor(t / 0.45) % 2 === 0 ? 622 : 466;
        ph += (TAU * f) / SR;
        x[i] = (Math.sin(ph) + 0.3 * Math.sin(ph * 3)) * 0.35;
      }
      biquad(x, 'bandpass', 700, 0.8);
      return withRoom(toStereo(x), 0.45, 0.85).fade(0.02, 0.3);
    },
  },
  'device-charge': {
    category: 'device',
    description: 'Unit 7 charging: rising whine, ring vibration, building sub pressure.',
    defaultDuration: 2,
    gainDb: -1,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0,
        ph2 = 0;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const u = t / dur;
        ph += (TAU * (200 + 1800 * u * u)) / SR;
        ph2 += (TAU * (40 + 30 * u)) / SR;
        x[i] = Math.sin(ph) * 0.25 * u + Math.sin(ph2) * 0.6 * u + Math.sin(ph * 1.5 + Math.sin(t * 90)) * 0.1 * u;
      }
      const hiss = biquad(noise(N, seed, 'pink'), 'highpass', (i) => 800 + 6000 * (i / N), 0.8);
      for (let i = 0; i < N; i++) x[i] += hiss[i] * 0.3 * Math.pow(i / N, 2);
      saturate(x, 1.4);
      return toStereo(x);
    },
  },
  // ------------------------------------------------------------------ impacts / transitions
  'impact-boom': {
    category: 'impact',
    description: 'Climax detonation of light: sub drop, broadband crack, long concrete tail.',
    defaultDuration: 3,
    gainDb: 2,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        ph += (TAU * (30 + 80 * Math.exp(-t * 8))) / SR;
        x[i] = Math.sin(ph) * adEnv(t, 0.002, 0.9) * 0.9;
      }
      const crack = biquad(noise(N, seed), 'lowpass', 5000);
      for (let i = 0; i < N; i++) x[i] += crack[i] * adEnv(i / SR, 0.001, 0.12) * 0.7;
      saturate(x, 2.2);
      return withRoom(toStereo(x), 0.6, 0.9, 0.3);
    },
  },
  'whiteout-ring': {
    category: 'impact',
    description: 'Tinnitus-like ring after the flash, slowly fading.',
    defaultDuration: 3,
    gainDb: -6,
    gen: (dur) => {
      const N = n(dur);
      const s = sine(N, 3520);
      const s2 = sine(N, 3527);
      for (let i = 0; i < N; i++) s[i] = (s[i] + s2[i]) * 0.08 * adEnv(i / SR, 0.3, dur * 0.5);
      return toStereo(s);
    },
  },
  sting: {
    category: 'transition',
    description: 'Revelation sting: low piano-like strike + dissonant bell, long tail.',
    defaultDuration: 3,
    gainDb: -2,
    gen: (dur) => {
      const N = n(dur);
      const x = new Float32Array(N);
      const partials: Array<[number, number, number]> = [
        [36.7, 0.7, 1.6],
        [73.4, 0.5, 1.2],
        [554.4, 0.12, 0.9],
        [783.99, 0.1, 0.7],
        [1108.7, 0.05, 0.5],
      ];
      for (const [f, a, d] of partials) {
        const s = sine(N, f);
        for (let i = 0; i < N; i++) x[i] += s[i] * a * adEnv(i / SR, 0.004, d);
      }
      return withRoom(toStereo(x), 0.5, 0.88, 0.3);
    },
  },
  'sub-drop': {
    category: 'transition',
    description: 'Low sub-bass drop under the final reveal.',
    defaultDuration: 2.5,
    gainDb: -2,
    gen: (dur) => {
      const N = n(dur);
      const s = sine(N, (t) => 60 * Math.exp(-t * 0.8) + 28);
      for (let i = 0; i < N; i++) s[i] *= adEnv(i / SR, 0.02, 0.9) * 0.9;
      return toStereo(s);
    },
  },
  'whoosh-low': {
    category: 'transition',
    description: 'Low air movement for camera reveals.',
    defaultDuration: 1.5,
    gainDb: -6,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = biquad(noise(N, seed, 'pink'), 'bandpass', (i) => 200 + 900 * Math.sin((Math.PI * i) / N), 1.2);
      for (let i = 0; i < N; i++) x[i] *= Math.sin((Math.PI * i) / N) * 0.8;
      return toStereo(x);
    },
  },
  'wind-gust': {
    category: 'ambience',
    description: 'Single strong gust swelling and passing.',
    defaultDuration: 3,
    gainDb: -2,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = biquad(noise(N, seed, 'pink'), 'bandpass', (i) => 400 + 700 * Math.sin((Math.PI * i) / N), 0.9);
      const s = new StereoBuffer(N);
      for (let i = 0; i < N; i++) {
        const env = Math.pow(Math.sin((Math.PI * i) / N), 1.5);
        const pan = i / N;
        s.L[i] = x[i] * env * (1 - pan * 0.6);
        s.R[i] = x[i] * env * (0.4 + pan * 0.6);
      }
      return s;
    },
  },
  paper: {
    category: 'foley',
    description: 'Paper rustle.',
    defaultDuration: 0.6,
    gainDb: -6,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = biquad(noise(N, seed), 'highpass', 1800);
      const r = prng(seed);
      let g = 0;
      for (let i = 0; i < N; i++) {
        if (i % 300 === 0) g = r() * r();
        x[i] *= g * Math.sin((Math.PI * i) / N) * 0.6;
      }
      return toStereo(x);
    },
  },
  // ------------------------------------------------------------------ footsteps (auto-placed)
  'footstep-concrete': {
    category: 'foley',
    description: 'Boot heel on concrete: low thump + grit.',
    defaultDuration: 0.25,
    gainDb: -10,
    gen: (_d, seed) => {
      const N = n(0.25);
      const r = prng(seed);
      const thump = sine(N, 70 + r() * 20);
      const grit = biquad(noise(N, seed), 'bandpass', 1800 + r() * 800, 0.9);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        x[i] = thump[i] * adEnv(t, 0.002, 0.03) * 0.7 + grit[i] * adEnv(t, 0.001, 0.025) * 0.5;
      }
      return withRoom(toStereo(x, (r() - 0.5) * 0.3), 0.25);
    },
  },
  'footstep-snow': {
    category: 'foley',
    description: 'Boot compressing dry snow: crunchy band-passed noise.',
    defaultDuration: 0.3,
    gainDb: -10,
    gen: (_d, seed) => {
      const N = n(0.3);
      const x = biquad(noise(N, seed), 'bandpass', 900, 0.7);
      for (let i = 0; i < N; i++) x[i] *= adEnv(i / SR, 0.02, 0.07) * 0.8 * (0.7 + 0.3 * Math.sin(i * 0.37));
      return toStereo(x);
    },
  },
};

// v2 library: location ambiences, metal/tile/gravel footsteps, event effects (sfx-v2.ts)
Object.assign(SFX, SFX_V2);

/** Render a library effect to a buffer of the requested duration (looping ambience is generated at length). */
export function renderSfx(id: string, duration: number | undefined, seed: number): StereoBuffer {
  const def = SFX[id];
  if (!def) throw new Error(`Unknown SFX "${id}"`);
  const buf = def.gen(duration ?? def.defaultDuration, seed);
  // library contract: every sound is delivered with peak ≤ -0.2 dBFS so gainDb means the same thing for all entries
  const peak = buf.peak();
  if (peak > 0.977) buf.scale(0.977 / peak);
  return buf;
}
