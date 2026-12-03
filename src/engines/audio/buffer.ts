/**
 * Stereo float audio buffer + WAV I/O (PCM16 / float32 read, float32/PCM16 write).
 * Everything in the audio engine works on these buffers at 48 kHz.
 */
import fs from 'node:fs';

export const SR = 48000;

export class StereoBuffer {
  readonly L: Float32Array;
  readonly R: Float32Array;
  constructor(
    readonly length: number,
    readonly sampleRate = SR,
  ) {
    this.L = new Float32Array(length);
    this.R = new Float32Array(length);
  }

  static seconds(sec: number, sampleRate = SR) {
    return new StereoBuffer(Math.max(1, Math.round(sec * sampleRate)), sampleRate);
  }

  static mono(data: Float32Array, sampleRate = SR) {
    const b = new StereoBuffer(data.length, sampleRate);
    b.L.set(data);
    b.R.set(data);
    return b;
  }

  get duration() {
    return this.length / this.sampleRate;
  }

  /** Mix `src` into this buffer at time `at` (s) with linear gain and constant-power pan (-1..1). */
  mix(src: StereoBuffer, at: number, gain = 1, pan = 0) {
    const off = Math.round(at * this.sampleRate);
    const a = ((pan + 1) * Math.PI) / 4;
    const gl = gain * Math.cos(a) * Math.SQRT2;
    const gr = gain * Math.sin(a) * Math.SQRT2;
    const start = Math.max(0, -off);
    const end = Math.min(src.length, this.length - off);
    for (let i = start; i < end; i++) {
      this.L[off + i] += src.L[i] * gl;
      this.R[off + i] += src.R[i] * gr;
    }
    return this;
  }

  scale(g: number) {
    for (let i = 0; i < this.length; i++) {
      this.L[i] *= g;
      this.R[i] *= g;
    }
    return this;
  }

  /** Linear fades in/out (seconds). */
  fade(inSec: number, outSec: number) {
    const fi = Math.round(inSec * this.sampleRate);
    const fo = Math.round(outSec * this.sampleRate);
    for (let i = 0; i < fi && i < this.length; i++) {
      const g = i / fi;
      this.L[i] *= g;
      this.R[i] *= g;
    }
    for (let i = 0; i < fo && i < this.length; i++) {
      const g = i / fo;
      this.L[this.length - 1 - i] *= g;
      this.R[this.length - 1 - i] *= g;
    }
    return this;
  }

  slice(startSec: number, endSec: number) {
    const s = Math.max(0, Math.round(startSec * this.sampleRate));
    const e = Math.min(this.length, Math.round(endSec * this.sampleRate));
    const b = new StereoBuffer(Math.max(1, e - s), this.sampleRate);
    b.L.set(this.L.subarray(s, e));
    b.R.set(this.R.subarray(s, e));
    return b;
  }

  peak(): number {
    let p = 0;
    for (let i = 0; i < this.length; i++) p = Math.max(p, Math.abs(this.L[i]), Math.abs(this.R[i]));
    return p;
  }

  rms(startSec = 0, endSec = this.duration): number {
    const s = Math.round(startSec * this.sampleRate);
    const e = Math.min(this.length, Math.round(endSec * this.sampleRate));
    let acc = 0;
    for (let i = s; i < e; i++) acc += (this.L[i] * this.L[i] + this.R[i] * this.R[i]) / 2;
    return Math.sqrt(acc / Math.max(1, e - s));
  }
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));

export function writeWav(file: string, buf: StereoBuffer, format: 'f32' | 's16' = 'f32') {
  const ch = 2;
  const bps = format === 'f32' ? 4 : 2;
  const dataSize = buf.length * ch * bps;
  const out = Buffer.alloc(44 + dataSize);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataSize, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(format === 'f32' ? 3 : 1, 20);
  out.writeUInt16LE(ch, 22);
  out.writeUInt32LE(buf.sampleRate, 24);
  out.writeUInt32LE(buf.sampleRate * ch * bps, 28);
  out.writeUInt16LE(ch * bps, 32);
  out.writeUInt16LE(bps * 8, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataSize, 40);
  let o = 44;
  for (let i = 0; i < buf.length; i++) {
    for (const v of [buf.L[i], buf.R[i]]) {
      if (format === 'f32') out.writeFloatLE(v, o);
      else out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), o);
      o += bps;
    }
  }
  fs.writeFileSync(file, out);
}

export function readWav(file: string): StereoBuffer {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`Not a WAV file: ${file}`);
  let pos = 12;
  let fmt = 1;
  let ch = 1;
  let sr = SR;
  let bits = 16;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    let size = b.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = b.readUInt16LE(body);
      ch = b.readUInt16LE(body + 2);
      sr = b.readUInt32LE(body + 4);
      bits = b.readUInt16LE(body + 14);
      if (fmt === 0xfffe) fmt = b.readUInt16LE(body + 24);
    } else if (id === 'data') {
      if (size === 0xffffffff || body + size > b.length) size = b.length - body;
      const bps = bits / 8;
      const frames = Math.floor(size / (bps * ch));
      const out = new StereoBuffer(frames, sr);
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < Math.min(ch, 2); c++) {
          const o = body + (i * ch + c) * bps;
          const v =
            fmt === 3 ? (bits === 64 ? b.readDoubleLE(o) : b.readFloatLE(o)) : bits === 16 ? b.readInt16LE(o) / 32768 : bits === 24 ? b.readIntLE(o, 3) / 8388608 : b.readInt32LE(o) / 2147483648;
          if (c === 0) out.L[i] = v;
          else out.R[i] = v;
        }
        if (ch === 1) out.R[i] = out.L[i];
      }
      return out;
    }
    pos = body + size + (size % 2);
  }
  throw new Error(`WAV without data chunk: ${file}`);
}
