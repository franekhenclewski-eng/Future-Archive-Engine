/** Public interface of the editing engine (captions, graphics, composition). Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { composeFilm, buildVideoGraph } from './compose.js';
export { buildSubtitles, type LayoutBox, type SubtitleBuild } from './subtitles.js';
