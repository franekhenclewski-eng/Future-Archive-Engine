# Asset licences and usage restrictions

Internal Stage 2 Part III (global stage 3). Policy code: `assetPolicyIssues` in `src/engines/character/system/assets.ts`
(unchanged since Part I). Registry: `src/engines/character/system/asset-registry.ts`. Records:
`src/engines/cycles/assets.manifest.json`. Policy summary ([ASSET_LIBRARY.md](ASSET_LIBRARY.md)):

- **Accepted:** CC0-1.0 without conditions. MIT, BSD, Apache-2.0, CC-BY-4.0 and OFL-1.1 are accepted with a credit
  line (`attributions()`).
- **Refused:** NC, ND, unknown and proprietary.
- **Owner review:** anything else, including share-alike licences on assets.
- **Being downloadable is never a licence.**

## Assets in use

| Registry id | Content | Source | Author | Licence | Commercial use | Attribution | Modification | Redistribution | Version | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| mh-base-mesh | base.obj | makehumancommunity/makehuman (makehuman/data) | MakeHuman team | CC0-1.0 | yes | not required | allowed | allowed | master, sha256-pinned | LICENSE.md section C; file headers "explicitly released as CC0 in september 2020" |
| mh-default-rig | default skeleton and weights | same | same | CC0-1.0 | yes | no | yes | yes | same | same |
| mh-macro-targets, mh-generation-targets, mh-age-targets | morph targets | same | same | CC0-1.0 | yes | no | yes | yes | same | same; per-file headers |
| mh-head-proxies | eyes, brows, lashes, teeth, tongue | makehuman_system_assets_cc0.zip | same | CC0-1.0 | yes | no | yes | yes | zip sha256 b542127a… | headers of every .mhclo/.mhmat (checked by `licenceOf`) |
| mh-appearance-pack (new, 15 items, 86 files, 102 MB) | clothes, shoes, fedora, 6 hairstyles, 6 skins, 4 iris textures | same zip | same | CC0-1.0 | yes | no | yes | yes | same zip | every `.mhclo` and `.mhmat` header read by the validator; an item without a verifiable CC0 header is refused before Blender runs |
| mh-licence | the licence text itself | makehuman repo | — | n/a | — | — | — | — | pinned | kept as evidence |
| blender | Blender 5.0.1 (generation, render) and 4.5.17 LTS (kept) | blender.org | Blender Foundation | GPL-3.0-or-later (tool) | output not covered by GPL | no | — | FAE never redistributes Blender | 5.0.1 / 4.5.17 | blender.org licence page |
| Quaternius UAL (comparison candidate) | animation library | quaternius.com | Quaternius | **not verified**: the pack page says CC0, the site-wide Quaternius Asset License v1.0 forbids redistribution | — | — | — | — | **not downloaded** | REQUIRES FURTHER EVALUATION ([RESOURCE_REGISTRY.md](../resources/RESOURCE_REGISTRY.md), `quaternius-ual`; [licence re-check](../character-visual/09-shared-identity-models.md)) |

The appearance pack was downloaded with the owner's approval for this part (approval for every resource listed above).
It is in the cache, not in git: `scripts/fetch-makehuman.sh --appearance` downloads exactly the pinned
hashes.

## Candidates (not downloaded)

| Resource | Licence found | Restrictions that matter | Status |
|---|---|---|---|
| Blender Studio Human Base Meshes v1.4.1 | CC0 ([blender.org asset bundles](https://www.blender.org/download/demo-files/), [wiki](https://wiki.blender.org/features/asset_system/asset_bundles/human_base_meshes/)) | `.blend`: open only with factory startup and scripts disabled | candidate; approval needed (49 MB) |
| Poly Haven models and textures | CC0 ([polyhaven.com/license](https://polyhaven.com/license)) | may not be relicensed or claimed as one's own | candidate |
| ambientCG materials | CC0 ([docs.ambientcg.com/license](https://docs.ambientcg.com/license)) | — | candidate |
| Smithsonian Open Access 3D | CC0 for items marked CC0 ([si.edu/openaccess](https://www.si.edu/openaccess)) | third-party rights may remain, and items not marked CC0 have conditions | candidate, per item |
| NASA 3D Resources | "free to use and without copyright" ([nasa.gov/3d-resources](https://nasa.gov/3d-resources)); [media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/) | insignia and logotype are **not** public domain; no implied endorsement | candidate, without insignia |
| Kenney kits | CC0 ([kenney.nl](https://kenney.nl/assets/space-station-kit)) | — | low priority |
| Quaternius character packs | CC0 ([quaternius.com](https://quaternius.com/packs/universalbasecharacters.html)) | — | low priority |
| MPFB 2 | code GPL-3.0-or-later ([extensions.blender.org](https://extensions.blender.org/add-ons/mpfb/)); assets CC0 ([makehumancommunity license](https://static.makehumancommunity.org/about/license.html)) | GPL code is not copied into FAE; used as an external tool | in use as comparison provider |
| CharMorph | code GPL-3; bases Vitruvian CC0, Antonia and Reom CC-BY, MB-Lab base AGPL ([docs](https://charmorph-docs.readthedocs.io/en/main/Introduction.html)) | the AGPL base is excluded; CC-BY needs a credit line | Vitruvian only, after reading its files |
| BlenderKit | per asset "royalty-free" (no resale of the asset) or CC0 ([blenderkit.com/docs/licenses](https://www.blenderkit.com/docs/licenses/)) | needs an account and an add-on that runs code | not now |
| MetaHuman | Epic EULA; reported usable outside Unreal since 2025 ([metahuman.com/license](https://www.metahuman.com/license)) | current EULA not read; proprietary | not now; owner review |
| Mixamo | Adobe additional terms: commercial use in works, no redistribution of raw files, no ML training (per forum statements; the terms PDF itself not read) | raw files cannot be committed or cached for redistribution | excluded for the library |
| SMPL family | non-commercial | NC | refused |
| MakeHuman community assets | per item (CC0, CC-BY, others) | each must be read | candidate, per item |

The licences listed as found on web pages were read on 2026-12-07. Before a download, the files' own statements are
read again and recorded. That rule is what `licenceOf` enforces for MakeHuman assets.

## Usage restrictions that apply today

- **No credit line needed in films:** nothing in use requires attribution (all CC0).
- **No restriction on redistributing FAE outputs.** Rendered frames and exported GLBs of generated characters carry
  CC0 inputs only. The Blender licence does not cover output.
- **The cache stays out of git:** large files under `assets/cache/` (repository rule, docs/ASSET_STRATEGY.md).
