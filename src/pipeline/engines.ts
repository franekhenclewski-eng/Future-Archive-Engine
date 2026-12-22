/**
 * Engine registry: the manifests of every engine and integration, the enable/disable configuration, the compatibility
 * check run before a production and the activation report (ADR-048: how each engine is switched, its state now,
 * whether a production consumes it, the document that lists what opens it). `npm run fae -- engines` prints it.
 */
import { activationSummary, checkCompatibility, type CompatibilityProblem, type EngineManifest, type EngineSwitch } from '../core/engine.js';
import { loadEnginesConfig, loadRenderConfig } from '../core/config.js';
import { RUN_MODES, resolveRunMode } from '../core/run-mode.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS, LOCOMOTION_LEGACY_VERSION, LOCOMOTION_PLAN_VERSION } from '../core/locomotion-pin.js';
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

/** Throw if the configured engine set is inconsistent. Called by the runner before any stage. */
export function assertEnginesCompatible(disabled = loadEnginesConfig().disabled): void {
  const problems = checkCompatibility(ENGINES, disabled);
  if (problems.length) throw new Error(`engine set is not compatible:\n${problems.map((p) => `  ${p.engine}: ${p.message}`).join('\n')}`);
}

/** id → implementation version, recorded with every run (production.json history) and in delivery manifests. */
export function engineVersions(): Record<string, string> {
  return Object.fromEntries(ENGINES.map((m) => [m.id, m.version]));
}

/** One row of the activation report: an engine, or a feature inside one (`<engine>/<feature>`). */
export interface ActivationRow {
  id: string;
  /**
   * the switch; `constant` for a feature switched by a constant in code; `production-pin` for a behaviour every
   * production has except the ones a list in code pins to its former version (ADR-048, sixth mechanism)
   */
  switch: EngineSwitch | 'constant' | 'production-pin';
  /** how it is switched, as a predicate ("it …") */
  how: string;
  /** its state for this configuration and environment */
  state: string;
  /** whether a production run uses it when it is on */
  production: boolean;
  /** the document that lists what must be true before a production may use it (run-mode engines and features) */
  gate?: string;
}

export interface ActivationInputs {
  /** config/engines.json `disabled` */
  disabled?: string[];
  /** config/render.json, parsed */
  render?: unknown;
  env?: NodeJS.ProcessEnv;
}

/** A boolean at a dotted path of a parsed configuration file; undefined when the path does not hold a boolean. */
function configBoolean(config: unknown, key: string): boolean | undefined {
  let v: unknown = config;
  for (const part of key.split('.')) v = v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined;
  return typeof v === 'boolean' ? v : undefined;
}

/**
 * How every engine is switched and where it stands now. Built from the manifests, config/engines.json,
 * config/render.json and the environment only: it loads no engine.
 */
export function activationReport(o: ActivationInputs = {}): ActivationRow[] {
  const disabled = o.disabled ?? loadEnginesConfig().disabled;
  const env = o.env ?? process.env;
  const rows: ActivationRow[] = [];
  for (const m of ENGINES) {
    const a = m.activation;
    const row = { id: m.id, switch: a.switch, how: activationSummary(a) };
    switch (a.switch) {
      case 'always':
        rows.push({ ...row, state: 'on', production: true });
        break;
      case 'engines-config':
        rows.push({ ...row, state: disabled.includes(m.id) ? 'off (config/engines.json "disabled")' : 'on', production: true });
        break;
      case 'render-config': {
        const fromConfig = configBoolean(o.render ?? loadRenderConfig(), a.key);
        if (fromConfig === undefined) throw new Error(`${m.id}: config/render.json has no boolean ${a.key} (the manifest's activation key)`);
        const fromEnv = !!a.env && env[a.env] === '1';
        const state = fromEnv ? `on (${a.env}=1)` : fromConfig ? `on (config/render.json ${a.key})` : 'off';
        rows.push({ ...row, state, production: true });
        break;
      }
      case 'run-mode': {
        let state: string;
        try {
          // the label starts the message of a refused value: it names the variable that holds it (FAE_GARMENT_PHYSICS
          // for the physics engine), as the message of the engine's own command does not
          const r = resolveRunMode({ label: a.env, subject: m.name, env: a.env, modes: RUN_MODES, productionConsumer: a.production, notConsumedMessage: 'no production stage consumes it' }, { env });
          state = r.source === 'environment' ? `${r.mode} (${a.env})` : `${r.mode} (${r.source})`;
        } catch (e) {
          state = `refused at run time: ${(e as Error).message}`;
        }
        rows.push({ ...row, state, production: a.production, gate: a.opensWith });
        break;
      }
    }
    for (const f of m.features ?? [])
      rows.push({
        id: `${m.id}/${f.id}`,
        switch: 'constant',
        how: `is switched by the constant ${f.flag} in code (a code change)`,
        state: f.production ? 'on' : 'off',
        production: f.production,
        gate: f.opensWith,
      });
    if (m.id === character.id)
      rows.push({
        id: `${m.id}/locomotion`,
        switch: 'production-pin',
        how: `runs locomotion ${LOCOMOTION_PLAN_VERSION}; pinned to ${LOCOMOTION_LEGACY_VERSION}: ${LEGACY_LOCOMOTION_PRODUCTIONS.join(', ') || 'none'} (src/core/locomotion-pin.ts, narrowed by the owner only)`,
        state: 'on',
        production: true,
      });
  }
  return rows;
}
