/** Shared audio-engine contracts (no implementation, no imports of other audio modules). */
import type { StereoBuffer } from './buffer.js';

/** One procedural sound generator in the SFX library. */
export interface SfxDef {
  category: 'ambience' | 'foley' | 'device' | 'signal' | 'impact' | 'transition';
  description: string;
  defaultDuration: number;
  gainDb: number; // library default level (relative to sfx bus)
  loop?: boolean;
  gen: (dur: number, seed: number) => StereoBuffer;
}
