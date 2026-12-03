/**
 * Voice adapter layer. The audio engine only talks to `TtsProvider`.
 *
 * Every result carries a **tier**, which Quality Control uses to decide production readiness:
 *
 *   recorded     a human recording from projects/<id>/voice/ (per-line files or one continuous take,
 *                aligned to the script automatically)                      → production
 *   neural       local neural TTS (Kokoro-82M, Apache-2.0, CPU)             → production
 *   external     a paid/cloud TTS — inert until the user approves it       → production when enabled
 *   scratch      CMU Flite (robotic, for timing only)                       → BLOCKS production readiness
 *   placeholder  silence of estimated length                                → BLOCKS production readiness
 */
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, run } from '../../rendering/ffmpeg.js';
import { pacing } from '../../core/style.js';
import type { Logger } from '../../core/logger.js';

export type VoiceTier = 'recorded' | 'neural' | 'external' | 'scratch' | 'placeholder';
export const PRODUCTION_TIERS: VoiceTier[] = ['recorded', 'neural', 'external'];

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
  tier: VoiceTier;
  /** true if this is production-grade narration (tier recorded/neural/external). */
  production: boolean;
  note?: string;
}

export interface ScriptLine {
  lineId: string;
  text: string;
  spoken: string;
}

export interface TtsProvider {
  id: string;
  tier: VoiceTier;
  available(): Promise<boolean>;
  /** Optional whole-script preparation (e.g. aligning one continuous recorded take). */
  prepare?(lines: ScriptLine[], workDir: string, log: Logger): Promise<void>;
  synthesize(req: TtsRequest, outFile: string): Promise<TtsResult>;
}

/** Escape text for an ffmpeg filter argument value. */
function filterEscape(s: string) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

export const fliteProvider: TtsProvider = {
  id: 'flite',
  tier: 'scratch',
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
    await ffmpeg(['-f', 'lavfi', '-i', `flite=textfile='${filterEscape(txt)}':voice=${voice}`, '-af', `aresample=48000,atempo=${tempo},rubberband=pitch=0.94`, '-ac', '1', outFile]);
    return { file: outFile, provider: 'flite', tier: 'scratch', production: false, note: `CMU Flite scratch voice "${voice}" — placeholder, not final narration` };
  },
};

export const silentProvider: TtsProvider = {
  id: 'silent',
  tier: 'placeholder',
  async available() {
    return true;
  },
  async synthesize(req, outFile) {
    const words = req.text.split(/\s+/).filter(Boolean).length;
    const seconds = Math.max(0.6, words / pacing.wordsPerSecond / req.rate);
    await ffmpeg(['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono`, '-t', seconds.toFixed(3), outFile]);
    return { file: outFile, provider: 'silent', tier: 'placeholder', production: false, note: 'silent placeholder with estimated duration' };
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
    tier: 'external',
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

export async function getProvider(id: string, projectDir: string): Promise<TtsProvider> {
  switch (id) {
    case 'kokoro':
      return (await import('./kokoro.js')).kokoroProvider;
    case 'file':
      return (await import('./recorded.js')).recordedProvider(projectDir);
    case 'flite':
      return fliteProvider;
    case 'silent':
      return silentProvider;
    default:
      return externalProvider(id);
  }
}

export const VOICE_FILE_EXT = ['wav', 'flac', 'mp3', 'm4a', 'ogg'];
export const voiceDir = (projectDir: string) => path.join(projectDir, 'voice');
