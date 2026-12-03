/** Public interface of the local-model integration (Kokoro/Whisper download, cache and ASR). Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { MODELS, modelCached, modelCacheDir, configureTransformers, readAudio16k, type ModelInfo } from './models.js';
export { transcribe, transcribeRange, transcribeFile, wordErrorRate, textSimilarity, normaliseWords } from './asr.js';
