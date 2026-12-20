/**
 * Public interface of the character detail engine (Stage III Part V; docs/engines/character-detail.md; global stage 4).
 * Opt-in and renderer-independent: no production stage calls it. Contract: see manifest.ts.
 */
export { manifest } from './manifest.js';
export * from './modes.js';
export * from './contracts.js';
export * from './iris.js';
export * from './optics.js';
export * from './regions.js';
export * from './coverage.js';
export * from './visibility.js';
export * from './dependency.js';
export * from './lod.js';
export * from './cache.js';
export * from './shot.js';
export * from './identity.js';
export * from './head-export.js';
export * from './eyes.js';
export * from './face.js';
export * from './rig-contracts.js';
export * from './oral.js';
export * from './expression.js';
export * from './hair/index.js';
export * from './timeline.js';
export * from './secondary.js';
export { FIXTURE_PRESETS, REDUCTION_RULE, selectHeadSubset, reduceHeadExport, writeHeadFixture, triangleOwners, type FixturePreset, type Reduction } from './fixture.js';
