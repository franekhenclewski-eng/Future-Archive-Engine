# ADR-049. One canonical hashing module in core

**Status.** Accepted (draft). Stage III Part VI (global stage 4), package X8. Behaviour-neutral for every recorded hash:
no stored hash, cache key, snapshot or approval changes. The one visible change is the message of the physics
`canonicalJson` when it refuses a non-finite number: it now names the value's path.

## Problem

Every production record and cache in the repository is keyed by a hash of a canonical JSON text: the script approval
of a film (`scriptHash`, bound in `production.json`), every shot's render cache key (`visualShotKey`,
`src/pipeline/cache.ts`), the published quality profiles (`src/engines/render/quality-snapshots.json`), the published
look components (`src/core/look/snapshots.json`), the character building blocks
(`src/engines/character/system/snapshots.json`), identity, appearance and artefact fingerprints, and the physics,
deformation and motion caches. Before this change the canonical encodings were written out seven times:

| Where (at `part6-xbase` 204d120) | Encoding | Non-finite numbers |
|---|---|---|
| `src/pipeline/production.ts` `hashJson` (script approvals, shot keys) | a key-sorted copy, then `JSON.stringify` | written `null` |
| `src/engines/render/profiles.ts` `profileHash` | the same, written out again | written `null` |
| `src/core/look/index.ts` `componentHash` | the same, written out again | written `null` |
| `src/core/generation/artifact.ts` `stableJson`, `hash16` (25 call sites) | written by hand, keys sorted | written `null` |
| `src/engines/physics/fingerprint.ts` `canonicalJson` | the same as `stableJson`, written out again | refused |
| `sha256` helpers of the physics, deformation and motion fingerprints | SHA-256 hex, three copies | — |

Why that was inadequate:

- **Duplicated, untested contracts.** No test said what bytes an encoding produces. A fix to one copy (or a
  reformatting that "simplifies" it) would silently diverge from the others, and a changed byte un-approves the ARCHIVE
  scripts and re-keys every rendered shot.
- **Two encodings that look alike but are not.** The key-sorted-copy encoding and `stableJson` differ for integer-like
  keys and for `undefined` in arrays (below). Nothing in the code said so, and nothing said which one a new key should
  use.
- **An implicit non-finite rule.** `stableJson` wrote NaN and ±Infinity as `null` without a word, so `{a: NaN}`,
  `{a: Infinity}` and `{a: null}` give the same cache key; the physics copy refused them. Which behaviour a key had
  depended on which copy its author found.

## Alternatives

1. **Leave the copies, add tests for each.** Pins the bytes but keeps seven definitions and the ambiguity about which
   one to use.
2. **One encoding for everything.** Impossible without a migration: the two encodings differ on inputs that occur
   (integer-like keys), and every recorded hash depends on its own encoding's bytes. A migration would re-approve every
   script and re-render every cached shot, for no gain in correctness.
3. **One module that defines each encoding in use once, byte-identical to today, with the non-finite rule as an
   explicit option; the old names become calls to it.** Chosen.

## Decision

`src/core/canonical.ts` (Node-only; the browser runtime does not import it):

- `sortedJson(v)`: `JSON.stringify` of a copy of `v` whose object keys were inserted in sorted order. Used by
  `hashJson` / `scriptHash`, `profileHash` and `componentHash`.
- `stableJson(v, { nonFinite: 'null' | 'throw' })`: the hand-written encoding, keys sorted at every level, `undefined`
  object values left out. `'null'` (the default) is the recorded behaviour of `stableJson` and `hash16`; `'throw'` is
  the physics behaviour, and its error names the path of the first non-finite number in key order
  (`stableJson: non-finite number NaN at $.a.b[1] …`).
- `sha256Hex(data)`: SHA-256 of a string (UTF-8) or of bytes, as 64 hex digits.
- `hashOf(encoding, v, hexLength = 64)`, `encoding` one of `sorted`, `stable`, `stable-strict`.

The kept names are now one-line calls: `hashJson(v)` is `hashOf('sorted', v, 16)`, `profileHash` and `componentHash`
likewise; `hash16(v)` is `hashOf('stable', v, 16)`; artifact `stableJson(v)` is core `stableJson(v)`; physics
`canonicalJson(v)` is `stableJson(v, { nonFinite: 'throw' })`; the physics and deformation `sha256` and the motion
`sha` are `sha256Hex`. No call site changed.

**Where the two encodings differ** (each is a golden vector in `tests/canonical.test.ts`):

| Input | `sortedJson` | `stableJson` |
|---|---|---|
| integer-like keys `{"10":…, "2":…, "a":…}` (canonical array indices below 2^32 − 1) | numeric order first: `{"2":…,"10":…,"a":…}` (how `JSON.stringify` enumerates own keys) | string order: `{"10":…,"2":…,"a":…}` |
| `undefined`, a function or a symbol in an array; an array hole | `null` | nothing: `[1,,2]`, so `[]` and `[undefined]` encode the same |
| a function or a symbol as an object value | key left out | `"k":undefined` |
| an own `toJSON` function | called | `"toJSON":undefined` |

They agree on everything else: keys compared by UTF-16 code unit, strings escaped by `JSON.stringify`, `undefined`
object values left out, `-0` written `0`, a class instance encoded by its own enumerable properties (a Date or a Map is
`{}`, a typed array is an object with keys "0", "1", …), and a top-level `undefined` gives `undefined`, which cannot be
hashed (it throws, as before).

**Which encoding a new key uses:** `stableJson` with `{ nonFinite: 'throw' }` (`hashOf('stable-strict', v)`), on JSON
data only: plain objects, arrays without holes or `undefined`, strings, finite numbers, booleans and `null`. The lenient
`stableJson` and `sortedJson` exist for the keys already recorded with them; `sortedJson` has no strict mode, because
its keys are computed from schema-validated data and must keep their bytes.

`tests/architecture-production.test.ts` holds this rule: `RECORDED_KEYS` lists the modules with keys in a lenient
encoding, and a call of `hashJson`, `hash16` or `hashOf` with `sorted` or `stable` in any other module fails. The keys
written between this decision and that guard were moved over: `sceneKey` and `planKey`
(`src/pipeline/production-plan.ts`), `characterContractKey` and `rigRequirementHash`
(`src/engines/character/production-contract.ts`). The two encodings give the same bytes for finite JSON without
integer-like keys, so no value changed.

**A key of files is not a JSON key.** `generatorSourceKey` (`src/engines/character/system/generation-inputs.ts`), the hash
of the skeleton file in `readRigSource` (`src/pipeline/character-production.ts`), `cyclesSourceHash` and the like hash
the bytes of files, with their names, directly. No canonical encoding applies to them.

**Kept apart on purpose** (they are not these encodings): `canon` in `src/lib/media/frames.ts` substitutes glTF buffer
views by their hashes; `hashValue` in `src/engines/character-detail/timeline.ts` is a typed binary encoding; the Cycles
fingerprint (`src/engines/cycles/fingerprint.ts`) hashes flat string records, and changing its text would re-key
Cycles frames.

**The name `stableJson`.** `tests/shared-helpers.test.ts` pins the one declaration named `stableJson` under `src/` to
`src/core/generation/artifact.ts` (it guards against private copies), and this package does not change that test. So
the core function is declared as `stableJsonOf` and exported as `stableJson`, and `artifact.ts` keeps its declaration as
a one-line call to it. `tests/canonical.test.ts` checks that the artifact declaration is that call, and that the two
algorithms are written out nowhere else under `src/`.

## Change-impact analysis

1. **Affected components, Parts and Stages.** Core (`canonical.ts`, `generation/artifact.ts`, `look/index.ts`), the
   pipeline's records (`production.ts`), the render quality profiles (`profiles.ts`), the physics, deformation and
   motion fingerprints; through `stableJson` and `hash16`, every internal Stage 1 (global stages 1 and 2), internal
   Stage 2 (global stage 3) and Stage III (global stage 4) consumer of artefact, identity, appearance, variant, grasp,
   look-approval, detail-cache and render-host keys.
2. **Dependencies and public interfaces.** Kept unchanged: `hashJson`, `scriptHash`, `profileHash`, `componentHash`,
   `stableJson` and `hash16` (artifact, and the character identity re-export), physics `canonicalJson` and `sha256`,
   deformation `sha256`. New: the exports of `src/core/canonical.ts`. `canonical.ts` imports only `node:crypto`.
3. **Consumers that rely on the exact bytes.** Script approvals and run history in every `production.json`; the shot
   cache keys; `quality-snapshots.json`; the look snapshot; the character snapshot; identity hashes; the physics,
   garment, deformation and motion caches; `src/engines/character/system/fingerprint.ts` (its own `hash16`, the same
   bytes as core `hashOf('stable', v, 16)`, not edited here).
4. **Compatibility and migration.** None allowed and none needed: every byte is unchanged (golden vectors, key gate).
   The only observable difference is the text of the physics non-finite error, which now carries the path; nothing
   matched the old text.
5. **Baselines.** Frozen copies of the replaced code (verbatim from `part6-xbase` 204d120) inside the test; the key
   gate output at the base; the runtime bundle hash at the base; timings of old against new encodings.
6. **Expected improvement and acceptance.** One tested definition of each encoding; the non-finite rule explicit and
   selectable; new keys have a documented choice. Accepted when the new code equals the frozen code for every tracked
   project and testbed JSON file (raw and parsed), every look component, every quality profile, the character
   snapshots and the edge cases; the ARCHIVE script hashes equal a hash their `production.json` recorded; the existing
   snapshot tests pass unchanged; the shot keys and the runtime bundle hash are equal at the base and at the head.
7. **Controlled implementation.** Seven call-site-free edits, each a one-line call to core; the module and the test in
   separate commits of one package branch.
8. **Contracts and documentation.** This ADR; the module header (which encoding, where they differ, the non-finite
   rule); the shared-document deltas (ADR register row, `docs/ARCHITECTURE.md` core line, `docs/DEVELOPMENT.md` "which
   encoding a new key uses") are applied by the documentation package.
9. **Regression tests across affected systems.** `tests/canonical.test.ts`, and unchanged `tests/shared-helpers.test.ts`,
   `tests/look.test.ts`, `tests/character-system.test.ts`, `tests/quality-profiles.test.ts`, `tests/physics.test.ts`,
   `tests/interaction.test.ts` (the ARCHIVE script hashes), then the full `npm run check`.
10. **Validation on the final state.** Re-run the key gate and the bundle gate on the integration head after merge.

## Evidence

- **Golden vectors.** `tests/canonical.test.ts` (13 tests): every tracked `projects/**/*.json` and `testbeds/**/*.json`
  file raw, every spec parsed and each of its shots; every look component against `src/core/look/snapshots.json`; every
  Three.js tier and Cycles profile against the newest entry of `quality-snapshots.json`; every character component and
  prop against `src/engines/character/system/snapshots.json`; 23 edge cases with both encodings' bytes written out.
- **ARCHIVE scripts (read only).** The script hashes of ARCHIVE 001–003 computed by the new code equal the frozen code
  and the `specHash` their last runs recorded (`b346f3dc2b2b1248`, `3c6af7cb5682a289`, `f5ffc37d81aaa7bd`, also pinned
  by `tests/interaction.test.ts`). The script approvals of ARCHIVE 001 (`2ba6bc82427cf5d4`) and 002
  (`c5275e7769f81b62`) were given for earlier versions of their specs (their runs since record
  `scriptApproved: false`), and ARCHIVE 003 has no approval. The test therefore asks that the hash be one its record holds (approval or run). 002's
  approval reproduces, with the old and the new code alike, from the spec as committed at 40d8d50; 001's reproduces
  from no committed version under today's schema with either code, so the difference is in the spec, not the encoding.
- **Key gate.** `visualShotKey` of all 536 shot keys (every shot of the 11 tracked specs, four quality tiers, with and
  without a fixed backend record, fixed runtime hash), the script hash of every spec, every profile hash and every
  component hash: identical at the base and at the head.
- **Bundle gate.** The runtime bundle hash is the same at the base and at the head (the source hash changes, because
  `src/core` is part of the bundle's source tree; the built files do not).
- **The test fails on the old code.** With the seven edited files put back to the base, two tests fail: the physics
  error carries no path, and the copy guard finds the four other definitions. The golden vectors themselves pass on the
  old code, which shows the frozen copies are the old code. Mutations of the new module (an array `undefined` written
  `null`, keys compared with `localeCompare`, `undefined` object values kept) each fail two to four tests.

## Consequences

- A change to an encoding now fails a test that names the input and both outputs, instead of un-approving a script
  silently.
- Remaining copies outside this package's files (`hash16` in `src/engines/character/system/fingerprint.ts`, the
  `createHash('sha256')` calls of other modules) are left for the cross-stage weakness register; each can become a call
  to `hashOf` or `sha256Hex` the same way, with the same golden-vector proof.
- `tests/shared-helpers.test.ts` could later pin `stableJsonOf` in `src/core/canonical.ts` instead of the name in
  `artifact.ts`; until then the alias stays.
