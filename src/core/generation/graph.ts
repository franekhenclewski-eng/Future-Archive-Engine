/**
 * Dependency graph of generated artefacts: dependency-aware fingerprints, invalidation and partial regeneration
 * (docs/UNIVERSAL_GENERATION_ARCHITECTURE.md).
 *
 * A change is made to one artefact's inputs (or generator). Everything built on it, directly or through others, is
 * stale; nothing else is. The plan lists exactly those artefacts in an order in which each one's dependencies come
 * first, so a partial regeneration rebuilds the least and never uses a stale input.
 */
import { artifactFingerprint, artifactKey, type ArtifactRecord } from './artifact.js';

export class ArtifactGraph {
  private readonly byKey = new Map<string, ArtifactRecord>();

  constructor(records: ArtifactRecord[] = []) {
    for (const r of records) this.add(r);
  }

  add(r: ArtifactRecord) {
    const k = artifactKey(r);
    if (this.byKey.has(k)) throw new Error(`artefact ${k} is already registered`);
    this.byKey.set(k, r);
  }

  get(key: string): ArtifactRecord {
    const r = this.byKey.get(key);
    if (!r) throw new Error(`unknown artefact ${key}`);
    return r;
  }

  keys() {
    return [...this.byKey.keys()];
  }

  /** Missing dependencies and cycles. */
  issues(): string[] {
    const out: string[] = [];
    for (const [k, r] of this.byKey) for (const d of r.dependencies) if (!this.byKey.has(d)) out.push(`${k} depends on ${d}, which is not registered`);
    try {
      this.order(this.keys());
    } catch (e) {
      out.push((e as Error).message);
    }
    return out;
  }

  /** Artefacts that depend on `key`, directly or not. */
  dependents(key: string): string[] {
    const out = new Set<string>();
    const walk = (k: string) => {
      for (const [x, r] of this.byKey)
        if (r.dependencies.includes(k) && !out.has(x)) {
          out.add(x);
          walk(x);
        }
    };
    walk(key);
    return [...out];
  }

  /** Dependencies first (topological order); throws on a cycle. */
  order(keys: string[]): string[] {
    const want = new Set(keys);
    const out: string[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (k: string, path: string[]) => {
      if (state.get(k) === 'done') return;
      if (state.get(k) === 'visiting') throw new Error(`dependency cycle: ${[...path, k].join(' → ')}`);
      state.set(k, 'visiting');
      for (const d of this.byKey.get(k)?.dependencies ?? []) if (this.byKey.has(d)) visit(d, [...path, k]);
      state.set(k, 'done');
      if (want.has(k)) out.push(k);
    };
    for (const k of [...keys].sort()) visit(k, []);
    return out;
  }

  /** The fingerprint each artefact should have now, from its own record and its dependencies (recursively). */
  expectedFingerprints(): Map<string, string> {
    const fp = new Map<string, string>();
    for (const k of this.order(this.keys())) {
      const r = this.byKey.get(k)!;
      fp.set(
        k,
        artifactFingerprint(r, (d) => fp.get(d) ?? 'missing'),
      );
    }
    return fp;
  }

  /** Artefacts whose recorded fingerprint no longer matches their inputs and dependencies. */
  stale(): string[] {
    const fp = this.expectedFingerprints();
    return this.order(this.keys().filter((k) => this.byKey.get(k)!.fingerprint !== fp.get(k)));
  }

  /**
   * What to regenerate after the given artefacts changed: the changed ones and everything that depends on them,
   * dependencies first. Everything else is reused as it is.
   */
  regenerationPlan(changed: string[]): { regenerate: string[]; reuse: string[] } {
    const hit = new Set<string>();
    for (const k of changed) {
      this.get(k);
      hit.add(k);
      for (const d of this.dependents(k)) hit.add(d);
    }
    return { regenerate: this.order([...hit]), reuse: this.order(this.keys().filter((k) => !hit.has(k))) };
  }

  /** Record a regeneration: set each artefact's fingerprint to the expected one, dependencies first. */
  refresh(keys: string[]) {
    const fp = this.expectedFingerprints();
    for (const k of this.order(keys)) {
      const r = this.byKey.get(k)!;
      r.fingerprint = fp.get(k)!;
      if (r.lifecycle === 'stale') r.lifecycle = 'registered';
    }
  }

  /** Mark stale artefacts (the lifecycle's step 12); returns them. */
  markStale(): string[] {
    const s = this.stale();
    for (const k of s) this.byKey.get(k)!.lifecycle = 'stale';
    return s;
  }
}
