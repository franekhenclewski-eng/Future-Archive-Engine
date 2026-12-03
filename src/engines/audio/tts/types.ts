/** Contract of the narration (TTS) adapters. Providers implement `TtsProvider`; see provider.ts for the registry. */
import type { Logger } from '../../../core/logger.js';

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

