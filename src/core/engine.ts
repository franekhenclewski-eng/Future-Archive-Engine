/**
 * Engine contracts: every engine (src/engines/*) and integration (src/integrations/*) exports a manifest that
 * says what it is, which version of its own code and of its public contract it ships, and which contract
 * versions of other engines it needs. The registry (src/pipeline/engines.ts) checks the set at start-up.
 *
 *  - `version`   SemVer of the implementation. Bump PATCH for fixes, MINOR for new behaviour, MAJOR when output
 *                changes in a way a reviewer must know about (e.g. a different look or mix).
 *  - `contract`  SemVer of the public interface other modules use (the engine's index.ts). Bump MAJOR on any
 *                breaking change; dependants declare a range on it, never on `version`.
 *  - `activation` how the engine is switched on and off, and whether a production consumes it (ADR-048,
 *                docs/production/adr/ADR-048-engine-activation.md). Each engine has exactly one switch.
 */

export type EngineKind = 'engine' | 'integration';

/**
 * How an engine is switched (ADR-048). The six mechanisms of the repository are these four switches, a feature
 * constant inside an engine (`EngineFeature`) and the production pin list (`core/locomotion-pin.ts`: productions that
 * keep an older behaviour of an engine; `activationReport` lists it as `production-pin`).
 */
export type EngineActivation =
  /** a required engine: always on; nothing switches it off */
  | { switch: 'always' }
  /**
   * an optional engine that `disabled` in config/engines.json switches off, read where the engine acts on it (for
   * `models`, `offline()` in config.ts). `off`: what being listed does, in words (for `models`: no download; cached
   * models are still used)
   */
  | { switch: 'engines-config'; off: string }
  /** switched by a boolean key of config/render.json (dotted path), or for one session by `env`=1 */
  | { switch: 'render-config'; key: string; env?: string }
  /**
   * a validation-only engine: it runs only in a run mode a command or a test asks for, or `env` names
   * (src/core/run-mode.ts; default disabled). `production`: whether a production stage consumes its results, the one
   * value its production-opt-in gate reads. `opensWith`: the document that lists what must be true before
   * `production` may become true.
   */
  | { switch: 'run-mode'; env: string; production: boolean; opensWith: string };

export type EngineSwitch = EngineActivation['switch'];

/** A feature inside an engine that a constant in code switches (for example a production path not wired yet). */
export interface EngineFeature {
  id: string;
  /** the exported constant that holds the value in code */
  flag: string;
  /** whether productions use the feature: the constant's value */
  production: boolean;
  /** the document that lists what must be true before `production` may become true */
  opensWith: string;
}

export interface EngineManifest {
  id: string;
  kind: EngineKind;
  name: string;
  /** Implementation version (SemVer). */
  version: string;
  /** Public-contract version (SemVer). */
  contract: string;
  purpose: string;
  /** Public entry point, relative to the repository root. */
  entry: string;
  inputs: string[];
  outputs: string[];
  /** Other engines this one imports, with the contract range it was written against ("^1.0.0", "~1.2.0", "1.2.3", ">=1.0.0"). */
  dependsOn: Record<string, string>;
  /** false: the pipeline can run without it (degraded, reported). Required engines cannot be disabled. */
  required: boolean;
  /** Environment variables / config keys it reads. */
  config: string[];
  /** Maintenance doc. */
  docs: string;
  /** How the engine is switched (ADR-048). */
  activation: EngineActivation;
  /** Features inside the engine that a constant switches. */
  features?: EngineFeature[];
}

/** The run-mode activation of a validation-only engine; throws for an engine switched another way. */
export function runModeActivation(m: Pick<EngineManifest, 'id' | 'activation'>): Extract<EngineActivation, { switch: 'run-mode' }> {
  if (m.activation?.switch !== 'run-mode') throw new Error(`${m.id}: activation is "${m.activation?.switch}", not "run-mode"`);
  return m.activation;
}

/** The value of a feature an engine's manifest declares; throws when the manifest does not declare it (no default). */
export function featureFlag(m: Pick<EngineManifest, 'id' | 'features'>, id: string): boolean {
  const f = m.features?.find((x) => x.id === id);
  if (!f) throw new Error(`${m.id}: the manifest declares no feature "${id}"`);
  return f.production;
}

/** How an activation switches its engine, as a predicate ("it …"): the `fae engines` listing and the compatibility messages. */
export function activationSummary(a: EngineActivation): string {
  switch (a.switch) {
    case 'always':
      return 'is always on (required)';
    case 'engines-config':
      return `is switched off by "disabled" in config/engines.json (then ${a.off})`;
    case 'render-config':
      return `is switched by config/render.json ${a.key}${a.env ? ` or, for a session, ${a.env}=1` : ''}`;
    case 'run-mode':
      return `runs only in a run mode asked for with a command's --mode or ${a.env} (default disabled)`;
  }
}

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemVer(v: string): SemVer {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) throw new Error(`not a SemVer version: "${v}"`);
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}

export function compareSemVer(a: string, b: string): number {
  const x = parseSemVer(a);
  const y = parseSemVer(b);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch;
}

/**
 * Does `version` satisfy `range`? Supported: exact "1.2.3", caret "^1.2.3" (same major; for 0.x same minor),
 * tilde "~1.2.3" (same major.minor), ">=1.2.3".
 */
export function satisfies(version: string, range: string): boolean {
  const r = range.trim();
  if (r.startsWith('>=')) return compareSemVer(version, r.slice(2)) >= 0;
  if (r.startsWith('^')) {
    const base = parseSemVer(r.slice(1));
    const v = parseSemVer(version);
    if (compareSemVer(version, r.slice(1)) < 0) return false;
    return base.major > 0 ? v.major === base.major : v.major === 0 && v.minor === base.minor;
  }
  if (r.startsWith('~')) {
    const base = parseSemVer(r.slice(1));
    const v = parseSemVer(version);
    return compareSemVer(version, r.slice(1)) >= 0 && v.major === base.major && v.minor === base.minor;
  }
  return compareSemVer(version, r) === 0;
}

export interface CompatibilityProblem {
  engine: string;
  message: string;
}

/**
 * Check a set of manifests: valid versions, unique ids, an activation that agrees with `required`, every id in
 * `disabled` an engine that config/engines.json switches (ADR-048), every dependency present, enabled and in range.
 */
export function checkCompatibility(manifests: EngineManifest[], disabled: string[] = []): CompatibilityProblem[] {
  const problems: CompatibilityProblem[] = [];
  const byId = new Map<string, EngineManifest>();
  for (const m of manifests) {
    if (byId.has(m.id)) problems.push({ engine: m.id, message: 'duplicate engine id' });
    byId.set(m.id, m);
    for (const [field, v] of [
      ['version', m.version],
      ['contract', m.contract],
    ] as const) {
      try {
        parseSemVer(v);
      } catch {
        problems.push({ engine: m.id, message: `${field} "${v}" is not SemVer` });
      }
    }
  }
  for (const m of manifests) {
    if (!m.activation) problems.push({ engine: m.id, message: 'the manifest does not say how the engine is switched (activation, ADR-048)' });
    else if (m.required !== (m.activation.switch === 'always'))
      problems.push({
        engine: m.id,
        message: `required is ${m.required} but activation is "${m.activation.switch}": a required engine is always on, an optional one names its switch`,
      });
  }
  for (const id of disabled) {
    const m = byId.get(id);
    if (!m) problems.push({ engine: id, message: 'disabled in config but no such engine' });
    else if (m.required) problems.push({ engine: id, message: 'required engine cannot be disabled' });
    else if (m.activation && m.activation.switch !== 'engines-config')
      problems.push({
        engine: id,
        message: `"disabled" in config/engines.json does not switch this engine: it ${activationSummary(m.activation)}; remove "${id}" from "disabled"`,
      });
  }
  for (const m of manifests) {
    if (disabled.includes(m.id)) continue;
    for (const [dep, range] of Object.entries(m.dependsOn)) {
      const d = byId.get(dep);
      if (!d) problems.push({ engine: m.id, message: `depends on missing engine "${dep}"` });
      else if (disabled.includes(dep) && d.required) problems.push({ engine: m.id, message: `depends on disabled engine "${dep}"` });
      else {
        try {
          if (!satisfies(d.contract, range)) problems.push({ engine: m.id, message: `needs ${dep} contract ${range}, found ${d.contract}` });
        } catch (e) {
          problems.push({ engine: m.id, message: `bad range for ${dep}: ${(e as Error).message}` });
        }
      }
    }
  }
  return problems;
}
