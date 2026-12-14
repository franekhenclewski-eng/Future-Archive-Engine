/**
 * Engine registry: the manifests of every engine and integration, the enable/disable configuration and the
 * compatibility check run before a production. `npm run fae -- engines` prints it.
 */
import { checkCompatibility, type CompatibilityProblem, type EngineManifest } from '../core/engine.js';
import { loadEnginesConfig } from '../core/config.js';
import { manifest as story } from '../engines/story/manifest.js';
import { manifest as render } from '../engines/render/manifest.js';
import { manifest as character } from '../engines/character/manifest.js';
import { manifest as audio } from '../engines/audio/manifest.js';
import { manifest as editing } from '../engines/editing/manifest.js';
import { manifest as qc } from '../engines/qc/manifest.js';
import { manifest as cycles } from '../engines/cycles/manifest.js';
import { manifest as physics } from '../engines/physics/manifest.js';
import { manifest as deformation } from '../engines/deformation/manifest.js';
import { manifest as motion } from '../engines/motion/manifest.js';
import { manifest as characterDetail } from '../engines/character-detail/manifest.js';
import { manifest as models } from '../integrations/models/manifest.js';

export const ENGINES: EngineManifest[] = [story, render, character, cycles, physics, deformation, motion, characterDetail, audio, editing, qc, models];

export interface EngineStatus {
  manifests: EngineManifest[];
  disabled: string[];
  problems: CompatibilityProblem[];
}

export function engineStatus(disabled = loadEnginesConfig().disabled): EngineStatus {
  return { manifests: ENGINES, disabled, problems: checkCompatibility(ENGINES, disabled) };
}

export function isEnabled(id: string, disabled = loadEnginesConfig().disabled): boolean {
  return !disabled.includes(id);
}

/** Throw if the configured engine set is inconsistent. Called by the runner before any stage. */
export function assertEnginesCompatible(disabled = loadEnginesConfig().disabled): void {
  const problems = checkCompatibility(ENGINES, disabled);
  if (problems.length) throw new Error(`engine set is not compatible:\n${problems.map((p) => `  ${p.engine}: ${p.message}`).join('\n')}`);
}

/** id → implementation version, recorded with every run (production.json history) and in delivery manifests. */
export function engineVersions(): Record<string, string> {
  return Object.fromEntries(ENGINES.map((m) => [m.id, m.version]));
}
