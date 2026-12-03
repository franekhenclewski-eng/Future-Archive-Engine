/**
 * Audio library v2 — location ambiences, surface footsteps and event effects for the sets added in the
 * production upgrade. Same contract as sfx.ts: synthesized from code (original, licence-free, repeatable),
 * generators take (duration, seed) and return 48 kHz stereo. Merged into SFX by sfx.ts.
 */
import { prng } from '../../core/math.js';
import { SR, StereoBuffer } from './buffer.js';
import { TAU, biquad, noise, reverb, sine, toStereo } from './dsp.js';
import type { SfxDef } from './types.js';

const n = (sec: number) => Math.max(1, Math.round(sec * SR));

/** Sparse random events (Poisson-ish) over a duration: times in seconds. */
function events(dur: number, ratePerSec: number, seed: number): number[] {
  const r = prng(seed);
  const out: number[] = [];
  let t = -Math.log(1 - r()) / ratePerSec;
  while (t < dur) {
    out.push(t);
    t += -Math.log(1 - r() * 0.999) / ratePerSec;
  }
  return out;
}

function addTone(x: Float32Array, at: number, freq: number, len: number, gain: number, decay: number) {
  const s = Math.round(at * SR);
  const N = Math.min(x.length - s, Math.round(len * SR));
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    x[s + i] += Math.sin(TAU * freq * t) * gain * Math.exp(-t * decay) * Math.min(1, t / 0.004);
  }
}

function addNoiseBurst(x: Float32Array, at: number, len: number, gain: number, seed: number, decay: number, filter?: [type: 'lowpass' | 'highpass' | 'bandpass', f: number, q?: number]) {
  const s = Math.round(at * SR);
  const N = Math.min(x.length - s, Math.round(len * SR));
  if (N <= 0) return;
  const b = noise(N, seed);
  if (filter) biquad(b, filter[0], filter[1], filter[2] ?? 0.707);
  for (let i = 0; i < N; i++) x[s + i] += b[i] * gain * Math.exp((-i / SR) * decay) * Math.min(1, i / (SR * 0.002));
}

function stereoDecorrelate(x: Float32Array, seed: number, amount = 0.35): StereoBuffer {
  const y = biquad(noise(x.length, seed, 'pink'), 'lowpass', 400);
  const s = new StereoBuffer(x.length);
  for (let i = 0; i < x.length; i++) {
    s.L[i] = x[i] + y[i] * 0.02 * amount;
    s.R[i] = x[i] * (1 - amount * 0.3) - y[i] * 0.02 * amount;
  }
  return s;
}

export const SFX_V2: Record<string, SfxDef> = {
  // ------------------------------------------------------------------ ambiences
  'sea-swell': {
    category: 'ambience',
    description: 'Open sea under a platform: slow swells breaking against steel legs, low wash and spray.',
    defaultDuration: 10,
    gainDb: 0,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const r = prng(seed);
      const wash = biquad(noise(N, seed, 'pink'), 'lowpass', 700, 0.6);
      const low = biquad(noise(N, seed + 1, 'brown'), 'lowpass', 110, 0.7);
      const L = new Float32Array(N);
      const R = new Float32Array(N);
      const ph = r() * 6;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const swell = Math.pow(0.5 + 0.5 * Math.sin(TAU * 0.11 * t + ph), 2.2);
        const swell2 = Math.pow(0.5 + 0.5 * Math.sin(TAU * 0.083 * t + ph + 2), 2.5);
        L[i] = wash[i] * (0.15 + 0.55 * swell) + low[i] * 0.6;
        R[i] = wash[i] * (0.15 + 0.55 * swell2) + low[i] * 0.55;
      }
      // spray hits on the crest of each swell
      for (const at of events(dur, 0.25, seed + 9)) {
        addNoiseBurst(L, at, 0.9, 0.18 * r(), seed + Math.round(at * 100), 4, ['highpass', 1500]);
        addNoiseBurst(R, at + 0.03, 0.9, 0.18 * r(), seed + Math.round(at * 100) + 1, 4, ['highpass', 1500]);
      }
      const s = new StereoBuffer(N);
      s.L.set(L);
      s.R.set(R);
      return s;
    },
  },
  'rain-deck': {
    category: 'ambience',
    description: 'Rain on a steel deck and railings: dense hiss, individual drops, metallic ticks.',
    defaultDuration: 10,
    gainDb: -2,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const hissL = biquad(noise(N, seed, 'pink'), 'highpass', 1800, 0.6);
      const hissR = biquad(noise(N, seed + 1, 'pink'), 'highpass', 1800, 0.6);
      const L = new Float32Array(N);
      const R = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const g = 0.8 + 0.2 * Math.sin((i / SR) * 0.4);
        L[i] = hissL[i] * 0.35 * g;
        R[i] = hissR[i] * 0.35 * g;
      }
      const r = prng(seed + 2);
      for (const at of events(dur, 40, seed + 3)) {
        const ch = r() < 0.5 ? L : R;
        addNoiseBurst(ch, at, 0.02, 0.25 * r(), seed + Math.round(at * 1000), 180, ['bandpass', 2500 + r() * 3000, 2]);
      }
      for (const at of events(dur, 3, seed + 4)) addTone(r() < 0.5 ? L : R, at, 2800 + r() * 2400, 0.12, 0.05, 40);
      const s = new StereoBuffer(N);
      s.L.set(L);
      s.R.set(R);
      return s;
    },
  },
  'control-room-hum': {
    category: 'ambience',
    description: 'Operations room: server fans, HVAC rumble, 60 Hz hum and sparse soft console beeps.',
    defaultDuration: 10,
    gainDb: -1,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const fans = biquad(noise(N, seed, 'pink'), 'bandpass', 320, 1.1);
      const fans2 = biquad(noise(N, seed + 1, 'pink'), 'bandpass', 1250, 1.6);
      const hvac = biquad(noise(N, seed + 2, 'brown'), 'lowpass', 140, 0.7);
      const hum = sine(N, 60);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = fans[i] * 0.35 + fans2[i] * 0.08 + hvac[i] * 0.45 + hum[i] * 0.02;
      const r = prng(seed + 3);
      for (const at of events(dur, 0.3, seed + 4)) {
        const f = [1760, 2093, 1568][Math.floor(r() * 3)];
        addTone(x, at, f, 0.09, 0.025, 30);
        if (r() < 0.4) addTone(x, at + 0.12, f, 0.09, 0.02, 30);
      }
      return stereoDecorrelate(x, seed + 5);
    },
  },
  'biolab-air': {
    category: 'ambience',
    description: 'Containment lab: laminar-flow hiss, circulation pump hum, bubbling in the specimen tanks.',
    defaultDuration: 10,
    gainDb: -1,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const flow = biquad(noise(N, seed, 'white'), 'highpass', 1400, 0.6);
      const pump = sine(N, (t) => 118 + Math.sin(t * 2.1) * 0.6);
      const pump2 = sine(N, 236);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = flow[i] * 0.06 + pump[i] * 0.05 * (0.85 + 0.15 * Math.sin((i / SR) * TAU * 1.3)) + pump2[i] * 0.012;
      const r = prng(seed + 1);
      // bubbles: short upward chirps
      for (const at of events(dur, 6, seed + 2)) {
        const f0 = 350 + r() * 500;
        const s = Math.round(at * SR);
        const L = Math.min(N - s, Math.round(0.05 * SR));
        let ph = 0;
        for (let i = 0; i < L; i++) {
          const t = i / SR;
          ph += (TAU * f0 * (1 + t * 14)) / SR;
          x[s + i] += Math.sin(ph) * 0.05 * Math.exp(-t * 70);
        }
      }
      return stereoDecorrelate(x, seed + 3, 0.6);
    },
  },
  'corridor-machinery': {
    category: 'ambience',
    description: 'Service tunnel: deep plant drone, pipe hiss, distant irregular thumps and ticks of expanding metal.',
    defaultDuration: 10,
    gainDb: -1,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const drone = sine(N, (t) => 46 + Math.sin(t * 0.3) * 0.8);
      const drone2 = sine(N, 92.5);
      const rumble = biquad(noise(N, seed, 'brown'), 'lowpass', 90, 0.8);
      const hiss = biquad(noise(N, seed + 1, 'pink'), 'highpass', 3000, 0.6);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = drone[i] * 0.07 + drone2[i] * 0.025 + rumble[i] * 0.5 + hiss[i] * 0.025 * (0.6 + 0.4 * Math.sin((i / SR) * 0.9));
      const r = prng(seed + 2);
      for (const at of events(dur, 0.35, seed + 3)) addNoiseBurst(x, at, 0.5, 0.25 + r() * 0.2, seed + Math.round(at * 77), 9, ['lowpass', 160]);
      for (const at of events(dur, 0.5, seed + 4)) addTone(x, at, 1800 + r() * 1500, 0.05, 0.02, 60);
      const dry = stereoDecorrelate(x, seed + 5);
      const wet = reverb(dry, 0.88, 0.3);
      const out = new StereoBuffer(N);
      out.mix(dry, 0, 1);
      out.mix(wet, 0, 0.35);
      return out;
    },
  },
  'dome-interior': {
    category: 'ambience',
    description: 'Observatory dome at night: hollow resonant air, wind over the slit, faint drive electronics.',
    defaultDuration: 10,
    gainDb: -1,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const base = noise(N, seed, 'brown');
      const res1 = biquad(Float32Array.from(base), 'bandpass', 88, 6);
      const res2 = biquad(Float32Array.from(base), 'bandpass', 176, 5);
      const slit = biquad(noise(N, seed + 1, 'pink'), 'bandpass', (i) => 900 + 250 * Math.sin((i / SR) * 0.45), 3);
      const elec = sine(N, 7800);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) x[i] = res1[i] * 0.9 + res2[i] * 0.5 + slit[i] * 0.06 * (0.5 + 0.5 * Math.sin((i / SR) * 0.5)) + elec[i] * 0.002;
      return stereoDecorrelate(x, seed + 2, 0.8);
    },
  },
  'desert-wind': {
    category: 'ambience',
    description: 'Dry wind over a salt flat: low broadband gusts, sand hiss, guy-wire hum from the dishes.',
    defaultDuration: 10,
    gainDb: 0,
    loop: true,
    gen: (dur, seed) => {
      const N = n(dur);
      const r = prng(seed);
      const ph = r() * 10;
      const body = biquad(noise(N, seed, 'pink'), 'lowpass', (i) => 380 + 200 * Math.sin((i / SR) * 0.27 + ph), 0.7);
      const sand = biquad(noise(N, seed + 1), 'highpass', 4500, 0.7);
      const wire = sine(N, (t) => 310 + Math.sin(t * 0.8) * 4);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const g = 0.5 + 0.5 * Math.sin(t * 0.42 + ph);
        x[i] = body[i] * (0.45 + 0.4 * g) + sand[i] * 0.05 * g * g + wire[i] * 0.008 * g;
      }
      return stereoDecorrelate(x, seed + 2, 0.9);
    },
  },
  // ------------------------------------------------------------------ footsteps
  'footstep-metal': {
    category: 'foley',
    description: 'Boot on steel grating/deck: dull thump plus short metallic ring.',
    defaultDuration: 0.4,
    gainDb: -11,
    gen: (_d, seed) => {
      const N = n(0.4);
      const r = prng(seed);
      const x = new Float32Array(N);
      addTone(x, 0, 80 + r() * 20, 0.2, 0.6, 35);
      for (const [f, g] of [
        [410, 0.12],
        [1130, 0.08],
        [2290, 0.05],
      ])
        addTone(x, 0.002, f * (0.97 + r() * 0.06), 0.4, g, 14 + r() * 6);
      addNoiseBurst(x, 0, 0.04, 0.25, seed, 120, ['bandpass', 2600, 1]);
      return toStereo(x, (r() - 0.5) * 0.3);
    },
  },
  'footstep-tile': {
    category: 'foley',
    description: 'Hard sole on lab tiles: sharp click with a short bright room.',
    defaultDuration: 0.3,
    gainDb: -12,
    gen: (_d, seed) => {
      const N = n(0.3);
      const r = prng(seed);
      const x = new Float32Array(N);
      addNoiseBurst(x, 0, 0.03, 0.6, seed, 220, ['bandpass', 3200 + r() * 600, 1.4]);
      addTone(x, 0, 95, 0.08, 0.35, 50);
      const dry = toStereo(x, (r() - 0.5) * 0.3);
      const out = new StereoBuffer(N + n(0.3));
      out.mix(dry, 0, 1);
      out.mix(reverb(dry, 0.55, 0.15), 0, 0.3);
      return out;
    },
  },
  'footstep-gravel': {
    category: 'foley',
    description: 'Boot on gravel/salt crust: cluster of small grain crunches.',
    defaultDuration: 0.35,
    gainDb: -10,
    gen: (_d, seed) => {
      const N = n(0.35);
      const r = prng(seed);
      const x = new Float32Array(N);
      for (let k = 0; k < 14; k++) addNoiseBurst(x, 0.01 + r() * 0.12, 0.02, 0.12 + r() * 0.2, seed + k, 160, ['bandpass', 1200 + r() * 2500, 1.5]);
      addTone(x, 0, 70, 0.1, 0.3, 40);
      return toStereo(x, (r() - 0.5) * 0.3);
    },
  },
  // ------------------------------------------------------------------ events
  thunder: {
    category: 'impact',
    description: 'Thunder: close crack followed by a long rolling rumble.',
    defaultDuration: 5,
    gainDb: -3,
    gen: (dur, seed) => {
      const N = n(dur);
      const r = prng(seed);
      const roll = biquad(noise(N, seed, 'brown'), 'lowpass', 240, 0.7);
      const x = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        x[i] = roll[i] * Math.min(1, t / 0.15) * Math.exp(-t * 0.7) * (0.7 + 0.3 * Math.sin(t * 5 + r() * 0.1));
      }
      addNoiseBurst(x, 0.05, 0.4, 0.8, seed + 1, 10, ['highpass', 800]);
      const s = toStereo(x);
      s.mix(reverb(s, 0.9, 0.5), 0, 0.4);
      return s.fade(0.005, 0.8);
    },
  },
  servo: {
    category: 'device',
    description: 'Heavy drive motor slewing (dish, dome or telescope): rising whine with gear grind.',
    defaultDuration: 2,
    gainDb: -6,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0;
      const grind = biquad(noise(N, seed), 'bandpass', 900, 3);
      for (let i = 0; i < N; i++) {
        const u = i / N;
        const env = Math.min(1, u / 0.15) * Math.min(1, (1 - u) / 0.2);
        ph += (TAU * (160 + 140 * Math.sin(Math.min(1, u * 1.4) * Math.PI * 0.5))) / SR;
        x[i] = (Math.sin(ph) * 0.3 + Math.sin(ph * 2.01) * 0.12 + grind[i] * 0.2) * env;
      }
      return toStereo(x, 0.1);
    },
  },
  'door-hiss': {
    category: 'foley',
    description: 'Pneumatic airlock door: seal release clunk, air hiss, end-stop thud.',
    defaultDuration: 1.6,
    gainDb: -4,
    gen: (dur, seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      addTone(x, 0, 120, 0.15, 0.5, 40);
      addNoiseBurst(x, 0.05, Math.max(0.2, dur - 0.4), 0.3, seed, 1.8, ['highpass', 2200]);
      addTone(x, Math.max(0.3, dur - 0.3), 70, 0.2, 0.6, 30);
      return toStereo(x).fade(0.002, 0.1);
    },
  },
  'steam-burst': {
    category: 'impact',
    description: 'Steam valve venting: sudden hiss burst that settles into a leak.',
    defaultDuration: 2.5,
    gainDb: -4,
    gen: (dur, seed) => {
      const N = n(dur);
      const b = biquad(noise(N, seed, 'white'), 'highpass', 1600, 0.7);
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        b[i] *= (Math.exp(-t * 2.5) * 0.8 + 0.2) * Math.min(1, t / 0.01) * 0.6;
      }
      return toStereo(b, -0.15).fade(0.002, 0.4);
    },
  },
  klaxon: {
    category: 'signal',
    description: 'Two-tone facility klaxon (alert), harsher than the station alarm.',
    defaultDuration: 3,
    gainDb: -7,
    gen: (dur, _seed) => {
      const N = n(dur);
      const x = new Float32Array(N);
      let ph = 0;
      for (let i = 0; i < N; i++) {
        const t = i / SR;
        const f = Math.floor(t / 0.45) % 2 ? 450 : 600;
        ph += (TAU * f) / SR;
        x[i] = Math.tanh(Math.sin(ph) * 3) * 0.35;
      }
      biquad(x, 'bandpass', 900, 0.8);
      const s = toStereo(x);
      s.mix(reverb(s, 0.8, 0.4), 0, 0.3);
      return s.fade(0.01, 0.15);
    },
  },
  'console-beep': {
    category: 'signal',
    description: 'Two short confirmation beeps from an operator console.',
    defaultDuration: 0.4,
    gainDb: -8,
    gen: (_d, seed) => {
      const x = new Float32Array(n(0.4));
      const f = 1900 + (seed % 3) * 200;
      addTone(x, 0, f, 0.08, 0.4, 25);
      addTone(x, 0.13, f, 0.08, 0.4, 25);
      return toStereo(x, 0.1);
    },
  },
};

/** Room acoustics per environment for the shot SFX/foley bus (Freeverb room/damp, wet level). */
export const ACOUSTICS: Record<string, { wet: number; room: number; damp: number }> = {
  'lab-interior': { wet: 0.22, room: 0.75, damp: 0.4 },
  'station-exterior': { wet: 0.04, room: 0.3, damp: 0.7 },
  'biotech-lab': { wet: 0.2, room: 0.62, damp: 0.2 },
  'control-center': { wet: 0.12, room: 0.55, damp: 0.6 },
  'service-corridor': { wet: 0.3, room: 0.88, damp: 0.35 },
  observatory: { wet: 0.34, room: 0.92, damp: 0.3 },
  'research-platform': { wet: 0.05, room: 0.3, damp: 0.7 },
  'array-exterior': { wet: 0.03, room: 0.25, damp: 0.8 },
};
