/**
 * Kokoro-82M neural TTS (Apache-2.0), run locally on CPU through kokoro-js / ONNX Runtime.
 *
 * Measured on a 4 vCPU container: model load ~6 s once per process, synthesis ~0.2× real time.
 * Voices are graded by the model author; the default narrator is af_heart (grade A).
 * Pace: `rate` maps to Kokoro's speed. Intonation is steered through punctuation in `spoken`
 * (commas, full stops, ellipses, em dashes create pauses and phrase-final falls).
 */
import fs from 'node:fs';
import { MODELS, configureTransformers, modelCached } from '../../../integrations/models/index.js';
import { StereoBuffer, writeWav } from '../buffer.js';
import type { TtsProvider } from './types.js';
import { offline } from '../../../core/config.js';

/** Voices worth using for documentary narration, with the author's quality grade. */
export const KOKORO_VOICES: Record<string, { grade: string; accent: 'US' | 'UK'; gender: 'F' | 'M' }> = {
  af_heart: { grade: 'A', accent: 'US', gender: 'F' },
  af_bella: { grade: 'A-', accent: 'US', gender: 'F' },
  af_nicole: { grade: 'B-', accent: 'US', gender: 'F' },
  bf_emma: { grade: 'B-', accent: 'UK', gender: 'F' },
  am_michael: { grade: 'C+', accent: 'US', gender: 'M' },
  am_fenrir: { grade: 'C+', accent: 'US', gender: 'M' },
  am_puck: { grade: 'C+', accent: 'US', gender: 'M' },
  bm_george: { grade: 'C', accent: 'UK', gender: 'M' },
  bm_fable: { grade: 'C', accent: 'UK', gender: 'M' },
};

type KokoroInstance = { generate(text: string, o: { voice: string; speed: number }): Promise<{ audio: Float32Array; sampling_rate: number }> };
let instance: Promise<KokoroInstance> | null = null;

async function load(): Promise<KokoroInstance> {
  await configureTransformers(MODELS.kokoro);
  const { KokoroTTS } = await import('kokoro-js');
  return (await KokoroTTS.from_pretrained(MODELS.kokoro.repo, { dtype: MODELS.kokoro.dtype, device: 'cpu' })) as unknown as KokoroInstance;
}

/** Load (and on first use download) the model. */
export const warmKokoro = () => (instance ??= load());

export const kokoroProvider: TtsProvider = {
  id: 'kokoro',
  tier: 'neural',
  async available() {
    try {
      await import('kokoro-js');
    } catch {
      return false;
    }
    return modelCached(MODELS.kokoro) || !offline();
  },
  async synthesize(req, outFile) {
    if (!KOKORO_VOICES[req.voice]) throw new Error(`Kokoro voice "${req.voice}" is not in the curated list (${Object.keys(KOKORO_VOICES).join(', ')})`);
    instance ??= load();
    const tts = await instance;
    const speed = Math.min(1.6, Math.max(0.6, req.rate));
    const a = await tts.generate(req.text, { voice: req.voice, speed });
    const buf = StereoBuffer.mono(a.audio, a.sampling_rate);
    writeWav(outFile, buf, 'f32');
    if (!fs.existsSync(outFile)) throw new Error('kokoro produced no audio');
    const v = KOKORO_VOICES[req.voice];
    return {
      file: outFile,
      provider: 'kokoro',
      tier: 'neural',
      production: true,
      note: `Kokoro-82M v1.0 (Apache-2.0), voice ${req.voice} (grade ${v.grade}, ${v.accent} ${v.gender}), speed ${speed}`,
    };
  },
};
