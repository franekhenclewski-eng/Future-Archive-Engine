# Character asset library

Code: `src/engines/character/system/components.ts` (building blocks), `props.ts` (props), `assets.ts` (licence and
integrity policy); third-party records: `src/engines/cycles/assets.manifest.json`; snapshots:
`src/engines/character/system/snapshots.json`.

## 1. Structure

The library holds capabilities that combine into characters. It does not hold finished characters.

| Category | Today | Addressed as | Grows by |
|---|---|---|---|
| Body foundations | `fae-anthro@1.0.0` proportions; MakeHuman CC0 base mesh, rig and macro targets | foundation id + version; asset records | more CC0 targets (measure, face), new foundation versions |
| Anatomical components | none separate (part of the body) | — | face and hand targets, as asset records |
| Heads and faces | Three.js procedural head; MakeHuman head | head spec (structure in SD units) | head generator (Part III of the [internal Stage 2 roadmap](IMPLEMENTATION_ROADMAP.md)) |
| Hands and feet | articulated procedural hand; MakeHuman hands and feet | part of the foundation | — |
| Clothing | 5 outfit bases, sealed suit | `outfit-*@1.0.0`, `sealed-suit@0.2.0` | garment generators as new blocks |
| Footwear, gloves | part of the outfit bases; `gloves-work@1.0.0`; sealed-suit gloves and boots | blocks | separate footwear and glove generators |
| Helmets and visors | 6 headgear blocks; 3 sealed-suit helmets | blocks, with `visor` parameter | helmet generator sized to the head |
| Equipment | 12 gear blocks; sealed-suit role modules | blocks on sockets | socket-sized equipment generator |
| Hand props | 6 built props + 2 designed | `prop@version`, holds | prop builders per backend |
| Materials | Internal Stage 1 (global stage 1) PBR presets | `id@version` (`src/core/look/materials.ts`) | character presets: skin, hair, fabrics, coated textiles, visor coatings |
| Rigging components | MakeHuman default skeleton (163 bones) | asset record | — |

Every block and prop is versioned and content-hashed. Changing a published one fails the snapshot test until it is
published under a new version, as for the internal Stage 1 look library.

## 2. External assets: what each must record

Following the existing manifest:
- `id`, `name`, `version`, `kind`;
- `source` (URL), `licence` (SPDX id), `licenceEvidence` (where the licence is stated), `commercialUse`;
- `files[]` with `path` (under `assets/cache/`, never in git), `sha256` and `size`;
- `dependsOn`, and the fetch script that downloads exactly these hashes.

## 3. Licence policy (`assetPolicyIssues`)

- **Accepted:** CC0-1.0 (no attribution); MIT, BSD-2/3-Clause, Apache-2.0, CC-BY-4.0, OFL-1.1 (attribution:
  `attributions()` lists the credit lines a production must carry).
- **Refused:** NC, ND, "unknown", proprietary, editorial-only.
- **Anything else** needs a review and the owner's approval, for example GPL for assets or share-alike licences.
- **Required for every third-party asset:** licence evidence, confirmed commercial use, a source, and pinned files with
  sha256 under `assets/cache/`.
- **Being publicly downloadable is never enough.**

The committed manifest passes the policy as it is (tested): the MakeHuman data is CC0, and Blender is a tool whose
output its licence does not cover.

## 4. Downloads

Nothing was downloaded in internal Stage 2 Part I (global stage 3). Future candidates, each needing approval and a
licence check before download:

| Candidate | Why | Licence (to verify) |
|---|---|---|
| MakeHuman face, measure and proportion targets | facial structure and segment variation on the cinematic body | CC0 (same data set as the pinned targets) |
| MakeHuman hair and eyebrow proxies | hair for visible faces | CC0 for the system assets; individual community assets vary and need a check each |
| Poly Haven fabric and leather textures | fabric detail for close-ups | CC0 |

Excluded:
- statistical body models with non-commercial licences (SMPL family);
- scanned-human libraries with editorial or per-seat licences;
- anything without a licence file.

## 5. Library hygiene

- Heavy files are never in git. Built identity assets are about 6 MB per GLB and live under
  `output/_assets/identities/`, rebuilt from content keys.
- Reference measurements (small JSON) are committed, as `src/engines/character/measurements.json` is today.
- A block's `builders` field names the code that builds it. A block without a builder for a backend says `none`
  there, and the build report shows it.
