/**
 * Canonical JSON encodings and content hashes: the one definition of each encoding a stored hash depends on
 * (docs/production/adr/ADR-049-canonical-hashing.md; tests/canonical.test.ts holds golden vectors computed with frozen
 * copies of the code these functions replaced).
 *
 * Two encodings are in use. Every recorded hash depends on the exact bytes of one of them (script approvals, shot
 * cache keys, published profile and component snapshots, identity and artefact fingerprints, physics and deformation
 * caches), so neither may change and they cannot be merged into one:
 *
 *   sortedJson(v)  `JSON.stringify` of a copy of `v` whose object keys were inserted in sorted order.
 *                  Used by `hashJson` / `scriptHash` (src/pipeline/production.ts: script approvals, `visualShotKey`),
 *                  `profileHash` (src/engines/render/profiles.ts) and `componentHash` (src/core/look/index.ts).
 *   stableJson(v)  written out by hand: object keys sorted at every level, `undefined` object values left out.
 *                  Used by `hash16` (src/core/generation/artifact.ts: artefact records, character identities,
 *                  appearance, variants, look approvals, detail caches), the deformation and motion fingerprints, and,
 *                  with `{ nonFinite: 'throw' }`, the physics engine's `canonicalJson` (its fingerprint module; core
 *                  never names that engine's folder: tests/physics-garment-pipeline.test.ts).
 *
 * Where the two differ (each case is a golden vector in tests/canonical.test.ts):
 *   - integer-like keys ("2", "10": canonical array indices below 2^32 - 1): sortedJson writes them first, in numeric
 *     order, because `JSON.stringify` enumerates an object's own keys that way; stableJson sorts every key as a
 *     string ("10" before "2"). Any other key ("01", "4294967295", "a") is written in string order by both.
 *   - `undefined`, a function or a symbol as an array element, and an array hole: sortedJson writes `null`; stableJson
 *     writes nothing (`[1,,2]`, so `[]` and `[undefined]` encode the same).
 *   - a function or a symbol as an object value: sortedJson leaves the key out; stableJson writes `"k":undefined`.
 *   - an own `toJSON` function: sortedJson calls it; stableJson writes `"toJSON":undefined`.
 * Where they agree: keys are compared by UTF-16 code unit (`Array.prototype.sort`), strings are escaped by
 * `JSON.stringify`, `undefined` object values are left out, `-0` is written `0`, a class instance is encoded by its own
 * enumerable properties without its prototype (a Date or a Map is `{}`, a typed array is an object with keys "0", "1",
 * …), and a top-level `undefined`, function or symbol gives `undefined` (not a string: hashing it throws).
 *
 * Non-finite numbers. Both encodings write NaN, Infinity and -Infinity as `null` (so NaN, Infinity and null give the
 * same hash). `stableJson(v, { nonFinite: 'throw' })` refuses them instead and names the path of the first one, in key
 * order. sortedJson has no strict mode: its keys (approvals, shot keys, profiles, components) are computed from
 * schema-validated data and must keep their bytes.
 *
 * Which encoding a NEW key uses: `stableJson` with `{ nonFinite: 'throw' }` (`hashOf('stable-strict', v)`), on JSON
 * data only (plain objects, arrays without holes or `undefined`, strings, finite numbers, booleans, null). The lenient
 * modes and sortedJson exist for the keys already recorded with them.
 *
 * Kept elsewhere on purpose (they are not these encodings): `canon` in src/lib/media/frames.ts substitutes buffer views
 * by their hashes; `hashValue` in src/engines/character-detail/timeline.ts is a typed binary encoding; the Cycles
 * fingerprint (src/engines/cycles/fingerprint.ts) hashes flat string records.
 *
 * Node-only (node:crypto). The browser runtime does not import this module.
 */
import { createHash } from 'node:crypto';

/** What `stableJson` does with NaN, Infinity and -Infinity: write `null` (the recorded keys) or throw (new keys). */
export type NonFinite = 'null' | 'throw';

export interface StableJsonOptions {
  /** default 'null' */
  nonFinite?: NonFinite;
}

/** The encodings `hashOf` can hash: sortedJson, stableJson, and stableJson with `{ nonFinite: 'throw' }`. */
export const ENCODINGS = ['sorted', 'stable', 'stable-strict'] as const;
export type Encoding = (typeof ENCODINGS)[number];

/** A copy of `x` whose object keys were inserted in sorted order (arrays keep their order; other values are kept). */
function sortKeys(x: unknown): unknown {
  return Array.isArray(x)
    ? x.map(sortKeys)
    : x && typeof x === 'object'
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, sortKeys((x as Record<string, unknown>)[k])]),
        )
      : x;
}

/** The sortedJson encoding (see the header): `JSON.stringify` of `v` with its object keys inserted in sorted order. */
export function sortedJson(v: unknown): string {
  return JSON.stringify(sortKeys(v));
}

/** A path for a message: `$`, `$.a`, `$["a b"]`, `$.a[2]`. */
function pathText(path: readonly (string | number)[]): string {
  return `$${path.map((p) => (typeof p === 'number' ? `[${p}]` : /^[A-Za-z_$][\w$]*$/.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`)).join('')}`;
}

/** The stableJson encoding of `v`; `path` holds the keys from the root to `v` (read only to name a refused number). */
function stableEncode(v: unknown, strict: boolean, path: (string | number)[]): string {
  if (Array.isArray(v))
    return `[${v
      .map((x, i) => {
        path.push(i);
        const s = stableEncode(x, strict, path);
        path.pop();
        return s;
      })
      .join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => {
        path.push(k);
        const s = `${JSON.stringify(k)}:${stableEncode(o[k], strict, path)}`;
        path.pop();
        return s;
      })
      .join(',')}}`;
  }
  if (strict && typeof v === 'number' && !Number.isFinite(v)) throw new Error(`stableJson: non-finite number ${v} at ${pathText(path)} (a canonical key holds finite numbers only)`);
  return JSON.stringify(v);
}

/**
 * The stableJson encoding (see the header): object keys sorted at every level, `undefined` object values left out.
 * NaN and ±Infinity are written `null`, or refused with `{ nonFinite: 'throw' }`.
 *
 * Declared as `stableJsonOf` and exported as `stableJson`: tests/shared-helpers.test.ts pins the one declaration
 * named `stableJson` to src/core/generation/artifact.ts, which keeps that name as a one-line call to this function.
 */
function stableJsonOf(v: unknown, options: StableJsonOptions = {}): string {
  const nonFinite = options.nonFinite ?? 'null';
  if (nonFinite !== 'null' && nonFinite !== 'throw') throw new Error(`stableJson: nonFinite must be 'null' or 'throw', not ${JSON.stringify(nonFinite)}`);
  return stableEncode(v, nonFinite === 'throw', []);
}
export { stableJsonOf as stableJson };

/** SHA-256 of a string (UTF-8) or of bytes, as 64 lowercase hex digits. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * SHA-256 of the given encoding of `v`, as lowercase hex, cut to `hexLength` digits (1–64; default 64). A value whose
 * encoding is not a string (a top-level `undefined`, function or symbol) throws, as hashing it always did.
 */
export function hashOf(encoding: Encoding, v: unknown, hexLength = 64): string {
  if (!Number.isInteger(hexLength) || hexLength < 1 || hexLength > 64) throw new Error(`hashOf: hexLength must be an integer from 1 to 64, not ${hexLength}`);
  let text: string;
  if (encoding === 'sorted') text = sortedJson(v);
  else if (encoding === 'stable') text = stableJsonOf(v);
  else if (encoding === 'stable-strict') text = stableJsonOf(v, { nonFinite: 'throw' });
  else throw new Error(`hashOf: unknown encoding ${JSON.stringify(encoding)} (one of ${ENCODINGS.join(', ')})`);
  return sha256Hex(text).slice(0, hexLength);
}
