/** Public interface of the editing engine (captions, graphics, composition). Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { composeFilm, composeArgs, audioSourceOf, mixSource, buildVideoGraph, FILM_COMMENT, type AudioSource, type ComposeOptions, type FilmEncoding } from './compose.js';
export { buildSubtitles, type LayoutBox, type SubtitleBuild } from './subtitles.js';
