/**
 * Content-keyed evaluation cache of the character detail engine (Stage III Part V, §3; global stage 4). A key is the
 * sha256 of the stable JSON of every material input of an evaluation: the engine version and contract, what is
 * evaluated (kind, component, level) and its inputs. Two evaluations with the same key give the same result, so a hit
 * replaces the evaluation; anything that could change a result must be in `inputs`.
 */
import crypto from 'node:crypto';
import { stableJson } from '../../core/generation/artifact.js';
import { manifest } from './manifest.js';

export const DETAIL_CACHE_SCHEMA = 'fae.character-detail.cache/1';

export interface DetailKeyParts {
  /** what is evaluated (visibility, plan, lod, strands …) */
  kind: string;
  component?: string;
  level?: string;
  /** every input the evaluation reads */
  inputs: unknown;
  /** engine version (default: the manifest's) */
  engine?: string;
}

/** sha256 (hex) of the stable JSON of the key parts, the engine version and the contract version. */
export function detailKey(parts: DetailKeyParts): string {
  const body = {
    schema: DETAIL_CACHE_SCHEMA,
    engine: parts.engine ?? manifest.version,
    contract: manifest.contract,
    kind: parts.kind,
    component: parts.component ?? null,
    level: parts.level ?? null,
    inputs: parts.inputs ?? null,
  };
  return crypto.createHash('sha256').update(stableJson(body)).digest('hex');
}

export interface DetailCacheStats {
  hits: number;
  misses: number;
  /** evaluations a hit replaced (= hits of getOrCompute) */
  evaluationsAvoided: number;
  /** time those evaluations took when they were computed (ms; measured, varies between runs) */
  msAvoided: number;
  entries: number;
  invalidations: number;
  evictions: number;
}

/** A bounded map from detail keys to results; insertion-ordered eviction (deterministic). */
export class DetailCache<T> {
  private readonly map = new Map<string, { value: T; ms: number }>();
  private s: DetailCacheStats = { hits: 0, misses: 0, evaluationsAvoided: 0, msAvoided: 0, entries: 0, invalidations: 0, evictions: 0 };
  constructor(private readonly opts: { maxEntries?: number } = {}) {
    if (opts.maxEntries !== undefined && !(opts.maxEntries >= 1)) throw new Error('cache: maxEntries must be at least 1');
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  /** The cached result (counts a hit or a miss). */
  get(key: string): T | undefined {
    const e = this.map.get(key);
    if (e) this.s.hits++;
    else this.s.misses++;
    return e?.value;
  }

  set(key: string, value: T, ms = 0): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, ms });
    const max = this.opts.maxEntries;
    while (max !== undefined && this.map.size > max) {
      this.map.delete(this.map.keys().next().value as string);
      this.s.evictions++;
    }
  }

  /** The cached result, or compute, store and return it. */
  getOrCompute(key: string, compute: () => T): T {
    const e = this.map.get(key);
    if (e) {
      this.s.hits++;
      this.s.evaluationsAvoided++;
      this.s.msAvoided += e.ms;
      return e.value;
    }
    this.s.misses++;
    const t0 = performance.now();
    const v = compute();
    this.set(key, v, performance.now() - t0);
    return v;
  }

  /** Drop one key, or every entry a predicate selects. Returns how many were dropped. */
  invalidate(which: string | ((key: string, value: T) => boolean)): number {
    let n = 0;
    if (typeof which === 'string') n = this.map.delete(which) ? 1 : 0;
    else
      for (const [k, e] of [...this.map]) {
        if (which(k, e.value)) {
          this.map.delete(k);
          n++;
        }
      }
    this.s.invalidations += n;
    return n;
  }

  clear(): void {
    this.s.invalidations += this.map.size;
    this.map.clear();
  }

  stats(): DetailCacheStats {
    return { ...this.s, entries: this.map.size };
  }
}
