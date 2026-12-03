/**
 * Engine contracts: every engine (src/engines/*) and integration (src/integrations/*) exports a manifest that
 * says what it is, which version of its own code and of its public contract it ships, and which contract
 * versions of other engines it needs. The registry (src/pipeline/engines.ts) checks the set at start-up.
 *
 *  - `version`   SemVer of the implementation. Bump PATCH for fixes, MINOR for new behaviour, MAJOR when output
 *                changes in a way a reviewer must know about (e.g. a different look or mix).
 *  - `contract`  SemVer of the public interface other modules use (the engine's index.ts). Bump MAJOR on any
 *                breaking change; dependants declare a range on it, never on `version`.
 */

export type EngineKind = 'engine' | 'integration';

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

/** Check a set of manifests: valid versions, unique ids, every dependency present, enabled and in range. */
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
  for (const id of disabled) {
    const m = byId.get(id);
    if (!m) problems.push({ engine: id, message: 'disabled in config but no such engine' });
    else if (m.required) problems.push({ engine: id, message: 'required engine cannot be disabled' });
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
