/**
 * Text-to-speech adapter layer.
 *
 * The audio engine only talks to `TtsProvider`. Providers:
 *   flite      — CMU Flite via FFmpeg's built-in `flite` filter. Free, offline,
 *                deterministic, ROBOTIC. Used as a clearly-labelled SCRATCH voice
 *                for timing and review, never presented as final narration.
 *   file       — imports recorded voice files from projects/<id>/voice/<shot>-<n>.wav
 *                (human recording or audio produced elsewhere by an approved service).
 *   silent     — placeholder silence with estimated duration (no audio tools needed).
 *   external   — template for a paid/cloud provider. Disabled: requires explicit
 *                user approval + API key (see docs/AUDIO.md). Never called implicitly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, run } from '../../rendering/ffmpeg.js';
import { pacing } from '../../core/style.js';

export interface TtsRequest {
  text: string;
  voice: string;
  rate: number;
  /** Stable id of the line, e.g. "S03-0". */
  lineId: string;
  projectId: string;
}

export interface TtsResult {
  file: string; // WAV, any sample rate (resampled later)
  provider: string;
  /** true if this is real, production-grade narration; false for scratch/placeholder audio. */
  production: boolean;
  note?: string;
}

export interface TtsProvider {
  id: string;
  available(): Promise<boolean>;
  synthesize(req: TtsRequest, outFile: string): Promise<TtsResult>;
}

/** Escape text for an ffmpeg filter argument value. */
function filterEscape(s: string) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\u2019").replace(/:/g, '\\:').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

export const fliteProvider: TtsProvider = {
  id: 'flite',
  async available() {
    const r = await run('ffmpeg', ['-hide_banner', '-filters'], { allowFail: true });
    return /\bflite\b/.test(r.stdout);
  },
  async synthesize(req, outFile) {
    const voices = ['awb', 'kal', 'kal16', 'rms', 'slt'];
    const voice = voices.includes(req.voice) ? req.voice : 'rms';
    // flite reads text from a file to avoid any shell/filter quoting issues with long lines
    const txt = outFile.replace(/\.wav$/, '.txt');
    fs.writeFileSync(txt, req.text.replace(/[\u2018\u2019]/g, "'"));
    const tempo = Math.min(2, Math.max(0.5, req.rate));
    await ffmpeg(['-f', 'lavfi', '-i', `flite=textfile='${filterEscape(txt)}':voice=${voice}`, '-af', `aresample=48000,atempo=${tempo}`, '-ac', '1', outFile]);
    return { file: outFile, provider: 'flite', production: false, note: `CMU Flite scratch voice "${voice}" — placeholder, not final narration` };
  },
};

export function fileProvider(projectDir: string): TtsProvider {
  const lookup = (lineId: string) => ['wav', 'flac', 'mp3', 'm4a'].map((ext) => path.join(projectDir, 'voice', `${lineId}.${ext}`)).find((f) => fs.existsSync(f));
  return {
    id: 'file',
    async available() {
      return fs.existsSync(path.join(projectDir, 'voice'));
    },
    async synthesize(req, outFile) {
      const src = lookup(req.lineId);
      if (!src) throw new Error(`No recorded voice file for line ${req.lineId} in ${path.join(projectDir, 'voice')}`);
      await ffmpeg(['-i', src, '-ac', '1', '-ar', '48000', outFile]);
      return { file: outFile, provider: 'file', production: true, note: `imported ${path.basename(src)}` };
    },
  };
}

export const silentProvider: TtsProvider = {
  id: 'silent',
  async available() {
    return true;
  },
  async synthesize(req, outFile) {
    const words = req.text.split(/\s+/).filter(Boolean).length;
    const seconds = Math.max(0.6, words / pacing.wordsPerSecond / req.rate);
    await ffmpeg(['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono`, '-t', seconds.toFixed(3), outFile]);
    return { file: outFile, provider: 'silent', production: false, note: 'silent placeholder with estimated duration' };
  },
};

/**
 * Template for a paid cloud TTS service. Intentionally inert: it refuses to run
 * unless the operator has (1) approved the cost, (2) set FAE_TTS_APPROVED=1 and
 * (3) provided credentials through the environment — never through the repo.
 */
export function externalProvider(name: string): TtsProvider {
  return {
    id: name,
    async available() {
      return false;
    },
    async synthesize() {
      throw new Error(
        `TTS provider "${name}" is not connected. Paid services require explicit approval. ` +
          `Implement the HTTP call in src/audio/tts/provider.ts, set FAE_TTS_APPROVED=1 and supply the key via environment/secret store.`,
      );
    },
  };
}

export function getProvider(id: string, projectDir: string): TtsProvider {
  switch (id) {
    case 'flite':
      return fliteProvider;
    case 'file':
      return fileProvider(projectDir);
    case 'silent':
      return silentProvider;
    default:
      return externalProvider(id);
  }
}
