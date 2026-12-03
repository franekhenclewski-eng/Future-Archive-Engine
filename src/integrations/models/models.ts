/**
 * Local ML models (free, licence-checked, CPU-only) and their on-disk cache.
 *
 * Models are downloaded once from Hugging Face into assets/cache/hf (git-ignored)
 * and loaded offline afterwards, so production runs do not depend on the network
 * (and do not hit Hugging Face rate limits). `npm run fae -- models fetch` warms
 * the cache explicitly; it is also done lazily on first use.
 *
 * Licence review (Dec 2026) — see docs/TECH_STACK.md:
 *   kokoro   onnx-community/Kokoro-82M-v1.0-ONNX  Apache-2.0 weights & code; trained on permissive /
 *            non-copyrighted audio; commercial use allowed. Voice packs ship inside the kokoro-js npm package.
 *   whisper  onnx-community/whisper-base.en (ONNX export of openai/whisper-base.en)  Apache-2.0 (weights),
 *            MIT (reference code). Used only for verification (QC) and aligning recorded takes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../core/paths.js';
import { offline } from '../../core/config.js';

export interface ModelInfo {
  id: string;
  repo: string;
  /** Files that must exist in the cache for offline loading. */
  files: string[];
  dtype: 'fp32' | 'q8' | 'fp16';
  licence: string;
  purpose: string;
  approxMB: number;
}

export const MODELS: Record<'kokoro' | 'whisper', ModelInfo> = {
  kokoro: {
    id: 'kokoro',
    repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model.onnx'],
    dtype: 'fp32',
    licence: 'Apache-2.0 (weights and code), commercial use permitted',
    purpose: 'neural narration (production TTS)',
    approxMB: 326,
  },
  whisper: {
    id: 'whisper',
    repo: 'onnx-community/whisper-base.en',
    files: ['config.json', 'tokenizer.json', 'onnx/encoder_model.onnx', 'onnx/decoder_model_merged.onnx'],
    dtype: 'fp32',
    licence: 'Apache-2.0 (openai/whisper-base.en weights), MIT code',
    purpose: 'speech recognition for narration QC and recorded-take alignment',
    approxMB: 290,
  },
};

export const modelCacheDir = () => process.env.FAE_MODEL_CACHE ?? path.join(ROOT, 'assets', 'cache', 'hf');

export function modelCached(m: ModelInfo): boolean {
  return m.files.every((f) => fs.existsSync(path.join(modelCacheDir(), m.repo, f)));
}

/**
 * Configure transformers.js for this model: offline when cached, otherwise allow the
 * one-time download (Node's fetch only honours HTTPS_PROXY with NODE_USE_ENV_PROXY=1).
 */
export async function configureTransformers(m: ModelInfo) {
  const { env } = await import('@huggingface/transformers');
  env.cacheDir = modelCacheDir();
  env.localModelPath = modelCacheDir();
  const cached = modelCached(m);
  env.allowRemoteModels = !cached && !offline();
  env.allowLocalModels = true;
  if (!cached && !env.allowRemoteModels)
    throw new Error(`model ${m.repo} is not cached and downloads are off (FAE_OFFLINE=1 or "models" disabled in config/engines.json) — run: npm run fae -- models fetch`);
  if (!cached && (process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== '1')
    throw new Error(`model ${m.repo} must be downloaded; behind a proxy Node's fetch needs NODE_USE_ENV_PROXY=1 (the npm scripts set it)`);
  return env;
}

/** Decode any audio file to 16 kHz mono float32 (for ASR) via ffmpeg. */
export async function readAudio16k(file: string): Promise<Float32Array> {
  const { run } = await import('../../lib/media/ffmpeg.js');
  const tmp = `${file}.16k.f32`;
  await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 'f32le', tmp]);
  const b = fs.readFileSync(tmp);
  fs.rmSync(tmp);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}
