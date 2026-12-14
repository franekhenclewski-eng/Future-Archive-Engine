/** Public interface of the local-model integration (Kokoro/Whisper download, cache and ASR). Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { MODELS, modelCached, modelCacheDir, modelFileUrl, fetchModel, verifyModel, configureTransformers, readAudio16k, type ModelInfo, type ModelFilePin, type FetchModelOptions } from './models.js';
export { transcribe, transcribeRange, transcribeFile, wordErrorRate, textSimilarity, normaliseWords } from './asr.js';
