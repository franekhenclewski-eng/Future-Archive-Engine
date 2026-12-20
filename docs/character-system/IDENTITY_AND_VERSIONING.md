# Identity and versioning

Code: `src/engines/character/system/fingerprint.ts`, `spec.ts`, `legacy.ts`; snapshots:
`src/engines/character/system/snapshots.json`.

## 1. What is versioned

| Thing | Version | Immutable? |
|---|---|---|
| Spec schema | `schema` (1.0.0) | a breaking change needs a new major and a migration (approval) |
| A character | `identity.version` (semver) | each approved version is kept; a change publishes a new version |
| Generator (resolution rules, foundation table) | `generation.generator` (1.0.0) and `fae-anthro@1.0.0` | yes: a character pins the generator it was approved with |
| Building blocks | `id@MAJOR.MINOR.PATCH` | yes: content-hashed in `snapshots.json`; any change fails the test until it is published as a new version |
| Props | `id@MAJOR.MINOR.PATCH` | yes, the same snapshot test |
| Internal Stage 1 (global stage 1) materials | `id@version` | yes (internal Stage 1 look snapshots) |

## 2. Layered fingerprints

Each layer of a spec is hashed on its own (sha256, 16 hex, keys sorted):

| Fingerprint | Covers | Changes when |
|---|---|---|
| `body` | body spec + seed + generator, without the habitual posture | anatomy changes |
| `head` | head spec + seed + generator | face, hair or skin changes |
| `wardrobe` | wardrobe items + generator | clothing changes |
| `equipment` | equipment items + generator | equipment changes |
| `posture` | habitual posture (internal Stage 2 Part III, global stage 3; [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md)) | how the body is held changes; not in identity or appearance |
| `motion` | gait | movement character changes |
| `narrative` | story text | text changes |
| **identity** | id + body + head | the person changes |
| **appearance** | body + head + wardrobe + equipment | anything a renderer draws changes |

The guarantees the brief asks for are tests (`tests/character-system.test.ts`):
- a clothing change changes `wardrobe` and `appearance`, never `body`, `head` or `identity`;
- an equipment or narrative change leaves `identity` alone; narrative never changes `appearance`;
- held props are not in the spec at all. They belong to a shot, so they cannot change identity or anatomy;
- a body change is a different identity;
- a posture change changes only `posture` (`tests/character-posture.test.ts`).

## 3. Variants and continuity

A variant (`identity.variantOf: base@version`) is the same person in different clothes or gear. `variantIssues` fails
when a variant changes the body or head of its base. A different body is a different identity, not a variant.

Across productions, a character is referenced by `id@version`. The same version resolves to the same assembly
(deterministic), and its built assets are cached by content. The cache key is the appearance fingerprint + block
versions + the backend builder's source hash, as `identity-assets.ts` does for cinematic identities today.

## 4. Approvals

An approval records the appearance fingerprint, the layer fingerprints and the generator version, with the evidence
reviewed (a sheet or a render run), who approved and when (`ApprovalRecord`). `approvalStatus(record, spec)` returns:
- `current`: nothing drawn has changed. Narrative, motion and posture edits keep an approval;
- `changed`: lists the layers that changed and whether the generator changed. A shared block or generator update
  therefore never alters an approved character silently: it surfaces as a stale approval needing review;
- `other-identity`: the record belongs to another character.

## 5. Compatibility and migration

- **Legacy records.** `fromLegacy` and `toLegacy` are lossless for every library character, and the legacy
  `identityHash` is unchanged (tested). Existing productions keep their records and hashes. Nothing is migrated.
- **Schema changes:**
  - additive and optional fields → minor version;
  - removing or reinterpreting a field → a new major with a written migration function and a test that migrates
    every committed spec, applied only with approval.
- **Generator changes:** a new generator version is opt-in per character (`generation.generator`). An approved
  character keeps the old rules until a person re-approves it under the new ones.
- **Block changes:** a block's new version gets a new reference. Characters pinning the old one are unaffected.
