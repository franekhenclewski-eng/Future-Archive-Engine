# Asset adapter architecture

Internal Stage 2 Part III (global stage 3). How external libraries enter FAE without the rest of the code knowing their
formats, and how one can be replaced. Code: `src/engines/character/system/asset-registry.ts` (registry, providers,
lifecycle, invalidation), `asset-import.ts` (what a file may contain), `assets.ts` (licence policy, Part I). Tests:
`tests/asset-registry.test.ts`, `tests/appearance.test.ts`.

## Layers

```
external library ──► provider adapter ──► FAE schema ──► consumers
 (MakeHuman files,     (only code that     (RegistryEntry,  (body generator, appearance
  Blender, docs)        knows the format)   AppearanceRequest, stage, renderers, productions)
                                            BodyRequest)
```

- **Consumers see FAE schemas only.** The body generator receives a `BodyRequest` with factors, the appearance stage
  an `AppearanceRequest` with item ids, layers, clearances and file paths that were validated. No production spec
  names a MakeHuman file.
- **A provider adapter** is recorded in `PROVIDERS` with its version, the categories and formats it handles, where
  its conversion code lives, what it reads and what it refuses to execute:

| Provider | Version | Categories | Formats | Conversion code | Never executed / ignored |
|---|---|---|---|---|---|
| `makehuman-mesh` | 1.3.0 | anatomy, rig, morph | obj, target, mhskel, mhw | `body_gen.py` (mh-skeletal provider) | nothing executable in these formats; unknown lines are an error |
| `makehuman-proxy` | 0.1.0 | clothing, footwear, headwear, hair, face-part, skin | mhclo, mhmat, obj, png | `asset-import.ts` (validation), `appearance_gen.py` (fitting) | `shader*` lines, `mtllib`, `vertexboneweights_file` (listed per asset) |
| `fae-procedural` | 1.0.0 | procedural, material, prop, clothing | code | `src/engines/render`, `src/engines/cycles` | — |
| `reference-document` | 1.0.0 | licence-text | md, txt | none (kept as evidence) | everything |
| `blender-tool` | 5.0.1 | tool | binary | `config/blender.json`, `scripts/setup-blender.sh` | scripts in `.blend` files (FAE never opens third-party `.blend`; Blender runs with `--factory-startup`) |

The provider version is part of every record's fingerprint: a new adapter version makes every record it converts
stale ([ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)).

The MPFB comparison provider of Part II (`mpfb` in the body generator) is a body provider, not an asset adapter:
it runs MPFB's own code as an external tool, and its output is compared, not registered.

## Registry record

One `RegistryEntry` per resource:

| Field | Meaning |
|---|---|
| `id`, `name`, `category`, `type`, `format`, `version` | identity; `version` is a pinned commit or archive hash, never "latest" |
| `status` | lifecycle (below) |
| `source`, `licence` | where it comes from; SPDX id, commercial use, evidence, whether a credit line is needed |
| `provider` | adapter id, adapter version and its settings (an appearance item: its layer) |
| `partOf` | the pack it was acquired in (an item of the appearance pack) |
| `files` | path, sha256, size |
| `dependsOn` | records it needs (every MakeHuman proxy: `mh-base-mesh`) |
| `integration` | how it enters a character (pinned file, fitted proxy, FAE code, build tool) |
| `fingerprint` | hash of id, version, provider, sorted file hashes and dependencies |

`buildRegistry(manifest)` builds it from the committed manifest (`src/engines/cycles/assets.manifest.json`) and the
appearance catalog. Today it holds 27 records:

- 10 integrated: the MakeHuman body data, rig, targets, head proxies, Blender and FAE's procedural content;
- the licence text (integrated, as evidence);
- the appearance pack and its 15 items, all `validated` and none available to productions.

## Lifecycle

```
catalogued → licence-verified → acquired → validated → integrated → approved
                    any state → deprecated | rejected
```

- `transition()` moves a record one step forward, or to `deprecated` or `rejected`; a skipped or reversed step
  throws.
- A record cannot become `validated` or later while the registry reports an error about it.
- `availableForProduction()` returns only `integrated` and `approved` records with no error. Being downloaded or
  validated is not enough.
- A record that is available but depends on a rejected or deprecated record is an error.

## Replacing a provider

`replaceProvider(entry, provider, files)` makes a new record for the same role with another adapter. It gets a new
fingerprint and status `acquired`, so it must pass validation again before anything may use it. Everything that
depended on the old record is listed by `staleAssets()`. Tested in `tests/asset-registry.test.ts`.

This is the mechanism; no provider has been replaced in practice. The candidates (Blender Studio base meshes,
CharMorph's Vitruvian base, community clothing) are listed in [ASSET_DISCOVERY.md](ASSET_DISCOVERY.md). Each would
need its own adapter: none shares MakeHuman's topology except community proxies, which use `makehuman-proxy` as is.

## Duplicates and integrity

`registryIssues()` checks:

- **Identifiers:** none used twice.
- **Categories and providers:** both known, and the provider handles the category.
- **Dependencies:** they exist, and a pack part's pack exists.
- **Fingerprints:** each matches its record. A record edited without re-registering is an error.
- **Licence policy:** `assetPolicyIssues`, for third-party records at `licence-verified` or later.
- **Files:** every file pinned with a sha256.
- **Duplicate content:** identical files in records that are not a pack and its part.

The duplicates it finds in the real data are reported as information:

- **shoes02 and shoes06** use the same mesh (`shoes02.obj = shoes06.obj`): one asset with two materials;
- **identical targets:** two macro targets are identical files (`female-` and `male-young-averagemuscle-averageweight-maxheight`);
  so are four `universal-*-averagemuscle-averageweight` targets in the macro and age sets. These are MakeHuman's
  neutral (empty) targets.

## Boundaries

- **Opt-in:** the registry is not consulted by the production pipeline yet. Productions still use only the assets
  they always used (the manifest's integrated records) and the appearance stage is a separate command. Wiring
  `availableForProduction` into spec validation is a Stage III (global stage 4) task, together with a spec field for
  appearance.
- **One provider per category in use:** the adapter boundary is tested with records, not with a second real library.
