/** Public interface of the audio engine. Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { buildSoundtrack, measureLoudness, type Cue, type SoundtrackResult } from './mixer.js';
export { prepareNarration, type PlacedLine } from './narration.js';
export { SFX, renderSfx } from './sfx.js';
export { ACOUSTICS } from './sfx-v2.js';
export { MUSIC_CUES, type MusicPlan } from './music.js';
export type { SfxDef } from './types.js';
export { getProvider, PRODUCTION_TIERS, type VoiceTier, type TtsProvider, type TtsResult } from './tts/provider.js';
export { voiceRecordings, type VoiceRecordings } from './tts/voice-files.js';
export { KOKORO_VOICES, warmKokoro } from './tts/kokoro.js';
