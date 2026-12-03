/**
 * Narration: synthesize (or import) every line, apply the voice treatment,
 * measure real durations and fit each line into its window on the timeline.
 *
 * Window of a line = [its start, next line's start − gap] (or film end − tail).
 * Lines that overrun are time-compressed with FFmpeg atempo (pitch preserved)
 * up to MAX_TEMPO; beyond that the stage fails rather than silently overlapping.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ProductionSpec } from '../core/schema.js';
import type { Timeline } from '../core/timeline.js';
import type { Logger } from '../core/logger.js';
import { ffmpeg } from '../rendering/ffmpeg.js';
import { readWav, writeWav, StereoBuffer } from './buffer.js';
import { getProvider } from './tts/provider.js';

export const MAX_TEMPO = 1.3;
const GAP = 0.12;
const TAIL = 0.35;

const TREATMENTS: Record<string, string> = {
  none: 'anull',
  // warm, close documentary read: clean lows, presence lift, gentle compression, tiny room
  documentary: 'highpass=f=85,lowpass=f=10500,equalizer=f=180:t=q:w=1:g=2,equalizer=f=3200:t=q:w=1.4:g=3,acompressor=threshold=-21dB:ratio=3:attack=6:release=90:makeup=2,aecho=0.85:0.4:32:0.08',
  // archival radio transmission
  transmission: 'highpass=f=300,lowpass=f=3400,acompressor=threshold=-24dB:ratio=6:makeup=4,aecho=0.8:0.3:18:0.15',
};

export interface PlacedLine {
  lineId: string;
  shotId: string;
  text: string;
  spoken: string;
  start: number;
  end: number;
  windowEnd: number;
  tempo: number;
  file: string;
  provider: string;
  production: boolean;
  note?: string;
}

/** Trim leading/trailing near-silence (TTS engines pad their output). */
function trimSilence(buf: StereoBuffer, threshold = 0.004): StereoBuffer {
  let s = 0;
  let e = buf.length - 1;
  while (s < e && Math.abs(buf.L[s]) < threshold) s++;
  while (e > s && Math.abs(buf.L[e]) < threshold) e--;
  const pad = Math.round(0.02 * buf.sampleRate);
  return buf.slice(Math.max(0, s - pad) / buf.sampleRate, Math.min(buf.length, e + pad) / buf.sampleRate);
}

export async function prepareNarration(spec: ProductionSpec, timeline: Timeline, opts: { dir: string; projectDir: string; log: Logger }): Promise<PlacedLine[]> {
  fs.mkdirSync(opts.dir, { recursive: true });
  const provider = getProvider(spec.voice.provider, opts.projectDir);
  if (!(await provider.available())) throw new Error(`TTS provider "${spec.voice.provider}" is not available in this environment`);
  const raw: Array<Omit<PlacedLine, 'end' | 'windowEnd' | 'tempo'> & { duration: number }> = [];
  for (const shot of spec.shots) {
    const ts = timeline.shots.find((s) => s.id === shot.id)!;
    for (const [i, line] of shot.narration.entries()) {
      const lineId = `${shot.id}-${i}`;
      const spoken = line.spoken ?? line.text;
      const key = crypto.createHash('sha1').update(JSON.stringify([spoken, spec.voice])).digest('hex').slice(0, 10);
      const treated = path.join(opts.dir, `${lineId}-${key}.wav`);
      let result = { provider: provider.id, production: false, note: '' as string | undefined };
      const metaFile = treated + '.json';
      if (!fs.existsSync(treated) || !fs.existsSync(metaFile)) {
        const rawFile = path.join(opts.dir, `${lineId}-${key}.raw.wav`);
        const r = await provider.synthesize({ text: spoken, voice: spec.voice.voice, rate: spec.voice.rate, lineId, projectId: spec.id }, rawFile);
        const pitch = r.provider === 'flite' ? 'rubberband=pitch=0.94,' : '';
        await ffmpeg(['-i', r.file, '-af', `aresample=48000,${pitch}${TREATMENTS[spec.voice.treatment]}`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', treated]);
        const trimmed = trimSilence(readWav(treated));
        writeWav(treated, trimmed);
        result = { provider: r.provider, production: r.production, note: r.note };
        fs.writeFileSync(metaFile, JSON.stringify(result));
        opts.log.info('narration line synthesized', { lineId, provider: r.provider, seconds: Number(trimmed.duration.toFixed(2)) });
      } else {
        result = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      }
      const duration = readWav(treated).duration;
      raw.push({ lineId, shotId: shot.id, text: line.text, spoken, start: ts.start + line.at, file: treated, duration, ...result });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  const placed: PlacedLine[] = [];
  for (const [i, l] of raw.entries()) {
    const windowEnd = i + 1 < raw.length ? raw[i + 1].start - GAP : timeline.duration - TAIL;
    const window = windowEnd - l.start;
    let tempo = 1;
    let file = l.file;
    let duration = l.duration;
    if (duration > window) {
      tempo = duration / window;
      if (tempo > MAX_TEMPO) {
        throw new Error(
          `Narration line ${l.lineId} is ${duration.toFixed(2)}s but its window is ${window.toFixed(2)}s (needs ×${tempo.toFixed(2)} > ×${MAX_TEMPO}). ` +
            `Shorten the line or move the next line later.`,
        );
      }
      file = l.file.replace(/\.wav$/, `.fit${tempo.toFixed(3)}.wav`);
      if (!fs.existsSync(file)) await ffmpeg(['-i', l.file, '-af', `atempo=${tempo.toFixed(4)}`, '-c:a', 'pcm_f32le', file]);
      duration = readWav(file).duration;
      opts.log.info('narration line time-fitted', { lineId: l.lineId, tempo: Number(tempo.toFixed(3)) });
    }
    placed.push({ ...l, file, tempo, end: l.start + duration, windowEnd });
  }
  return placed;
}
