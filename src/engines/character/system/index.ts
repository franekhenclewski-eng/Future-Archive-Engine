/**
 * Universal character system, internal Stage 2 Part I foundations (global stage 3; docs/character-system/README.md).
 * Renderer-independent and opt-in: nothing in a production uses it yet, and it changes no existing character, renderer
 * or film.
 */
export * from './spec.js';
export * from './anthropometry.js';
export {
  COMPONENTS,
  REGIONS,
  LAYERS as GARMENT_LAYERS,
  SOCKETS,
  component,
  refOf as componentRef,
  type CharacterComponent,
  type ComponentKind,
  type Region,
  type Layer,
  type Socket,
  type BuildSupport,
  type ParamDef,
} from './components.js';
export * from './fingerprint.js';
export {
  variantIssues,
  variantReport,
  classifyChanges,
  recordVersion,
  rollback,
  emptyHistory,
  invalidatedBy,
  generationDrift,
  diffFields,
  type CharacterHistory,
  type HistoryEntry,
  type VariantReport,
  type ClassifiedChange,
} from './variants.js';
export * as variants from './variants.js';
export { fromLegacy, toLegacy, legacyIssues, seedOf, LEGACY_GENERATOR } from './legacy.js';
export { resolve, bodySockets, drawSkeletalForm, rng, BACKENDS, type CharacterAssembly, type ResolvedItem, type AssemblyIssue, type BuildReport, type Backend } from './representation.js';
export * from './props.js';
export * from './gate.js';
export * from './assets.js';
export * from './generation.js';
export * from './generation-inputs.js';
export * from './describe.js';
// internal Stage 2 Part III (experimental, opt-in): appearance, safe asset import, object interaction
export * as appearance from './appearance.js';
export * as assetImport from './asset-import.js';
export * as gltfImport from './gltf-import.js';
/** Which vertices of a boot are its sole, for whoever measures or records a foot (gait/sole.ts). */
export * as footSole from '../gait/sole.js';
export * as surfaces from './surfaces.js';
export * as graspScene from './grasp-scene.js';
export * as assetRegistry from './asset-registry.js';
export * as grasp from './grasp.js';
export * as artifacts from './artifacts.js';
export * as exchange from './exchange.js';
export * as interaction from './interaction-objects.js';
export * as posture from './posture.js';
export * as readiness from './readiness.js';
export * as visualBenchmark from './visual-benchmark.js';
export * as visualQuality from './visual-quality.js';
