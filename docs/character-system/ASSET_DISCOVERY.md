# Asset discovery: catalog and assessment

Internal Stage 2 Part III (global stage 3). This is a catalog of external resources that could extend FAE's character
generation. For each it gives what it is, how it would enter FAE, its licence and how sure we are of it, and a
recommendation.

Nothing listed as a *candidate* was downloaded. The only external content in use is the MakeHuman CC0 data already
pinned in the manifest. That includes the appearance pack added in this part, under the owner's approval for this
part: 86 files, 102 MB (see [ASSET_LICENSES.md](ASSET_LICENSES.md)).

Licence evidence levels:

- **repo**: the licence statement was read in the files themselves (headers, LICENSE) and is recorded in
  `assets.manifest.json`;
- **source**: the provider's licence page, as found on 2026-12-07 (links in ASSET_LICENSES.md). To be read again,
  and the files' own statements checked, before any download;
- **unclear**: terms found only second-hand or ambiguous. Not usable without the owner's review.

## 1. Anatomy and base models

| Resource | What | Licence (evidence) | Integration | Recommendation |
|---|---|---|---|---|
| MakeHuman 1.x base mesh, rig, targets | 13,380-vertex body with helpers, 163-bone rig, morph targets (macro, face, measure, age) | CC0-1.0 (**repo**) | **in use**: `mh-skeletal` provider | keep as primary |
| MPFB 2 (MakeHuman Plugin for Blender) | Blender add-on over the same data: UI, rigs, skins | code GPL-3.0-or-later; assets CC0 (**source**) | **in use** as a comparison provider (`mpfb` adapter, Part II) | keep as comparison; the code is GPL, so FAE calls it as a tool and never copies it in |
| Blender Studio "Human Base Meshes" | 17+ sculpting base meshes (bodies, heads, hands, feet), several detail levels; v1.4.1, 49 MB, `.blend` | CC0 (**source**: blender.org asset bundles page) | candidate: reference and detail sculpts; no rig, no shared topology with MakeHuman | worth a small test (heads and hands as detail references); needs approval to download; open only in a factory-startup Blender with scripts disabled |
| CharMorph | Blender morphing add-on; bases: Antonia (CC-BY), Reom (CC-BY), Vitruvian (CC0), MB-Lab base (AGPL) | code GPL-3; content per base (**source**, docs possibly dated) | candidate provider for a second body family | only the Vitruvian base (CC0) is clean; CC-BY needs attribution handling; the AGPL base is excluded for assets |
| MB-Lab | morphing body add-on | AGPL-3 for the base models (**source**) | — | excluded: share-alike on assets |
| SMPL / SMPL-X / STAR | statistical body models | non-commercial research licences | — | excluded (refused by `REFUSED_LICENCE`: NC) |
| MetaHuman | high-end digital humans | Epic EULA; since 2025 reported usable with other engines, exact terms not read (**unclear**) | — | not now: proprietary terms, Unreal-centred pipeline; review with the owner if ever needed |
| Character Creator / Human Generator / Daz | commercial generators | paid, proprietary | — | excluded (paid; no approval) |

## 2. Clothing and equipment

| Resource | What | Licence (evidence) | Integration | Recommendation |
|---|---|---|---|---|
| MakeHuman system clothes | casual, formal, sport, work suits; shoes; fedora (15 items pinned) | CC0 (**repo**) | **in use** (opt-in appearance stage) | keep; see coverage in CLOTHING_FIT_SYSTEM.md |
| MakeHuman community asset repository | user-made clothes (uniforms, lab coats, gloves, helmets...), each with its own licence | per asset: CC0 or CC-BY mostly (**unclear** until each is read) | candidate via the same `makehuman-proxy` adapter | the cheapest way to fill gaps (lab coat, uniform, gloves); licence must be read per item, and each item recorded |
| Quaternius (Universal Base Characters, Modular Character Outfits) | stylised low-poly characters and modular outfits | CC0 on the pack pages (**source**), but the site-wide Quaternius Asset License v1.0 conflicts with it (UAL not verified, not downloaded; RESOURCE_REGISTRY.md `quaternius-ual`) | candidate for props and stylised gear; not body-fitted | low priority for realistic characters |
| FAE procedural costume system | sealed suit, helmets, visors, gloves, boots, gear blocks (internal Stage 1, global stages 1 and 2) | project code | **in use** in productions | keep for protective clothing, spacesuits, uniforms: the CC0 pack has none |
| Marvelous Designer / CLO | pattern-based garments | paid | — | excluded (paid) |

Gaps not covered by any CC0 source found: realistic spacesuits, lab coats and medical uniforms fitted to MakeHuman
topology. The procedural costume system covers spacesuits and protective suits. Lab coats and uniforms are a
garment-generator task (roadmap).

## 3. Hair and facial appearance

| Resource | What | Licence (evidence) | Recommendation |
|---|---|---|---|
| MakeHuman hair, brows, lashes, eyes, skins | 6 hairstyles, 4 iris textures, 6 skins, brows, lashes | CC0 (**repo**) | **in use** |
| MakeHuman community hair and beards | more styles, facial hair | per asset (**unclear**) | candidate for facial hair; read each licence |
| Blender hair curves (geometry nodes, built in) | strand grooming | Blender: GPL tool, output not covered | candidate for strand hair in Stage III (global stage 4; needs Three.js strategy) |
| Blender Studio character assets (open movies) | production hair and skin shaders | CC-BY (open movies; **source**, per film) | possible reference; CC-BY needs attribution |

## 4. Props and equipment

| Resource | What | Licence (evidence) | Recommendation |
|---|---|---|---|
| Poly Haven models | ~hundreds of photoscanned props (tools, containers, devices) | CC0 (**source**) | best candidate for realistic hand props; small downloads one at a time with approval |
| Smithsonian Open Access 3D | ~2,200+ scans (instruments, artefacts); glTF/OBJ | CC0 per item marked CC0 (**source**) | candidate for scientific instruments; check each item's CC0 flag |
| NASA 3D Resources | spacecraft, instruments, space suits | US-government work, "without copyright"; NASA insignia not public domain (**source**) | candidate for space equipment; never use insignia or imply endorsement |
| Kenney 3D kits | stylised kits (space station, furniture) | CC0 (**source**) | low priority (stylised) |
| BlenderKit | large library | per asset "royalty-free" (no resale of the asset) or CC0; account and add-on required (**source**) | not now: mixed terms, add-on executes code in Blender |
| Sketchfab downloads | very large | per model (CC0, CC-BY, NC...) | only CC0 models, case by case; NC refused |
| FAE prop library (`props.ts`) + interaction objects | tablet, flashlight, case, vial, card, crate, analyser, scanner, rock | project | **in use**: one-hand, two-hand and fine-finger classes covered |

## 5. Materials and textures

| Resource | What | Licence (evidence) | Recommendation |
|---|---|---|---|
| Poly Haven textures | fabric, leather, metal, plastic, rubber; PBR maps (diffuse, normal, roughness, displacement) | CC0 (**source**) | first choice for fabric detail and worn materials |
| ambientCG | ~2,000 PBR materials incl. fabrics, leather, metals, plastics, damage | CC0 (**source**: docs.ambientcg.com/license) | second choice; same channels |
| MakeHuman skins and clothes textures | diffuse and normal maps per item | CC0 (**repo**) | **in use** |
| FAE material presets (`src/core/look/materials.ts`) | metals, glass, fabrics, coated textiles, shared by both renderers | project | **in use** |

Material consistency between Cycles and Three.js:

- **Known differences.** The internal Stage 1 parity suite and [../MATERIALS.md](../MATERIALS.md) record them:
  subsurface, transmission and displacement do not exist in the runtime, and alpha cards need sorting.
- **New in this part.** Skin subsurface scattering in Cycles; Three.js has no equivalent. This difference is recorded,
  not assumed away.

## Recommendation

1. **Keep MakeHuman CC0 as the foundation.** It is the only source that gives body, rig, morphs, clothes, hair,
   eyes and skins on one topology with one licence.
2. **Next downloads, each a small, approved, licence-checked step:**
   - Poly Haven and ambientCG fabric and leather sets for garment detail;
   - a few Poly Haven props for the grasp engine (replacing primitives with scanned shapes);
   - selected MakeHuman community items for the gaps (lab coat, gloves, beards), each with its licence read.
3. **Excluded:** NC/ND, share-alike asset licences (AGPL), paid tools, and any library that needs its own code
   running in Blender (BlenderKit add-on, embedded scripts).
