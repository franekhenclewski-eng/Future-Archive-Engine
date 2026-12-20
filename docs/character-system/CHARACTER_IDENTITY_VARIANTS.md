# Character identity and variants

Internal Stage 2 Part III (global stage 3) extends [IDENTITY_AND_VERSIONING.md](IDENTITY_AND_VERSIONING.md), which
defines the layered fingerprints and approvals. That system is unchanged, apart from the posture layer described in
[POSTURE_SYSTEM.md](POSTURE_SYSTEM.md).

This part adds:

- the classification of variant changes;
- variant fingerprints;
- change history and rollback;
- dependency-aware invalidation;
- drift checks between repeated runs.

Code:

- `src/engines/character/system/variants.ts` (pure);
- the CLI: `character.ts variant | history | rollback`.

Tests: `tests/character-variants.test.ts`.

## What a variant may change

A variant names its base: `identity.variantOf: base@version`. Every difference from the base is classified field by
field:

| Class | Fields | Result |
|---|---|---|
| **variant** | `wardrobe`, `equipment`, `posture` (and the legacy `body.posture`), `motion`, `narrative`, the variant's own `identity.id/name/version` | allowed: this is what variants are for |
| **declared** | `head.hair`, `head.facialHair`, `head.skin.roughness`, `body.age`, but only if the variant lists the change in `identity.variantChanges` (`hair`, `facialHair`, `skinMaterial`, `age`) | allowed and named in the report |
| **drift** | any other change to the body, face, skin tone or generation (seed, generator); or one of the above that is not declared | the variant is refused: "NOT a variant", with the path and the reason |

The identity-defining features are preserved by construction:

- anatomy and proportions (`body`, except declared age);
- face (`head.structure`, `head.face`);
- skin tone;
- the generation seed and generator, which fill in and resolve everything unspecified.

The brief's controlled changes need an explicit declaration:

- hairstyle;
- facial hair;
- skin material;
- age.

So an accidental edit can never look like an intended one.

`variantIssues` (Part I) now uses this classification. A variant that changes its body or head without declaring it
fails as before.

```bash
npx tsx src/cli/character.ts variant <base.json> <variant.json>
```

The report shows:

- each change, with its class and reason;
- the layers that changed and what they invalidate;
- the **variant fingerprint**: a hash of the base reference and the changes, the variant's own id and version
  excluded. Two variants that make the same changes to the same base have the same variant fingerprint.

## Versioning, history and rollback

- **History file.** `character.ts history <spec> --record [--note=…]` records the spec under its `identity.version`
  in `config/characters/history/<id>.json`. Each entry holds:
  - the full spec and its hash;
  - all fingerprints;
  - the layers changed from the previous entry;
  - the date and a note.
- **Refusals.**
  - Content that changes under an unchanged version is refused: "bump identity.version".
  - Recording the same content again does nothing.
  - A spec of another identity is refused.
- **Rollback.** `character.ts rollback <spec> <version> [--out=<file>]` writes the recorded spec back exactly. If the
  history file was edited and a spec no longer matches its hash, rollback refuses.
- **Approvals.** These are the Part I `ApprovalRecord`s. A rolled-back spec is approved again only if its appearance
  fingerprint equals the one approved, and `approvalStatus` tells.

No history file is committed yet: no character design has been approved. The benchmark and end-to-end characters are
test subjects, not designs.

## Dependency-aware invalidation

`invalidatedBy(layers)` lists what a change makes stale:

| Layer | Invalidates |
|---|---|
| body | generated body, appearance fitted on it, grips (hand dimensions), benchmark renders, approval |
| head | generated body (face targets, head proxies), appearance (hair, skin), benchmark renders, approval |
| wardrobe, equipment | appearance, benchmark renders, approval |
| posture | shot staging (eyelines, seat heights) |
| motion | shot animation (global stage 4) |
| narrative | nothing built |

The same dependencies are recorded on the artefacts themselves ([../GENERATION_INTEGRITY_ADAPTATION.md](../GENERATION_INTEGRITY_ADAPTATION.md)):

- the appearance record depends on the body record's key and fingerprint;
- a grip record depends on the hand fingerprints.

## Consistency: drift between runs and variants

| Comparison | How | Evidence |
|---|---|---|
| repeated body generation | geometry hash and head-proxy hash must be identical (`generationDrift`) | `character generate --repeat`: identical for all 11 bodies ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)) |
| repeated appearance | per-item geometry hashes must be identical | two runs of bench-03 `e2e-layered` gave the same hashes ([ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)) |
| variant against base | field classification above; layer fingerprints | `character.ts variant` |
| renders across runs | the visual benchmark's shot comparison | [VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md) |
| proportions, face geometry | equal body and head fingerprints guarantee the same request, hence the same geometry; a declared age variant is a new body and is measured again (C1, C4) | body report |
| approved reference data | `approvalStatus` against the approval record | Part I |

**Intentional or accidental.** An intentional change is in a variant field, or is declared. Anything else is drift.

### Continuity across appearance versions and a recolour (Part IV)

The persistent artefact index (`config/characters/artifacts.json`) splits each appearance fingerprint into a
geometry layer (which items, fitted to which body) and a look layer (surface presets, colours, wear). Two checks on
e2e-01, from the index:

| Appearance record | Generator | Body | `layer:geometry` | `layer:look` | item hashes |
| --- | --- | --- | --- | --- | --- |
| `e2e-01@06263413489edea7` | 0.3.0 | `e2e-01-standard@7cd0bee390537942` | `b1781cc2375226ff` | `b1bbde489d6ab6c2` | casual suit, shoes01, short02: equal |
| `e2e-01@707769406be402a8` | 0.4.0 | same | `b1781cc2375226ff` | `87d3dc2dbe4f5529` | equal |
| `e2e-01@e5c476056eed6648` | 0.4.1 | same | `b1781cc2375226ff` | `87d3dc2dbe4f5529` | equal |
| `e2e-01-recolour@8a49e54ac46f1285` | 0.4.1 | same | `b1781cc2375226ff` | `d42241f3def9cd01` | equal |

- **Across versions.** The material work of Part IV (0.3.0 → 0.4.0) changed the look layer and left the geometry
  layer as it was. 0.4.0 → 0.4.1 added UVs to equipment, which e2e-01 does not wear: both layers stay equal.
- **Recolour** (`config/characters/e2e/recolour/e2e-01-recolour.json`): the same items with grey hair and darker
  shoes. Only the look layer changed. The body, the items and their fitted geometry are the same, and so are the
  fit checks (25 of 26 pass in both; the one failure is the same P0 check,
  [VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md)).

So a colour or material change is recognisable as a look change and does not count as drift of the person or the
fit. A geometry change shows in `layer:geometry` even when the colours are the same.

## Limits

- **Hair, facial hair and skin material are not in the appearance spec's item list.** The appearance stage takes its
  own item list. A declared hair change in the character spec is therefore checked here and must also be made in the
  appearance request. Joining the two is owner decision O2 ([STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md)).
- **"Scene-specific appearance" means variants.** A shot that needs a dirty or wet look is a variant with other
  wardrobe materials. There is no per-shot override.
