# Internal Stage 2 Part V (global stage 3): technology audit of human-generation alternatives (F1)

The question: is the FAE generator, built on the MakeHuman CC0 assets, still the right base for cinematic
stylized-realism humans, or should part of it be replaced?

This audit extends [PART2_TECHNOLOGY_EVALUATION.md](PART2_TECHNOLOGY_EVALUATION.md) (MPFB 2 measured behind the
adapter) and [TECHNOLOGY_EVALUATION.md](TECHNOLOGY_EVALUATION.md) (renderers). A licence is "verified" only where it
was read from the asset itself or from the repository's own licence file.

## Candidates

The licence column gives what was established and how.

| Candidate | What it is | Licence | Tried here | Verdict |
|---|---|---|---|---|
| **FAE generator** (`mh-skeletal`, our code on MakeHuman CC0 data) | parametric body (macro and surface targets, per-segment skeleton), rig, weights, head proxies, garments, hair, equipment | FAE code; assets CC0-1.0 (licence files committed with the pins) | yes: all internal Stage 2 runs | **kept** as the production generator |
| **Blender Human Base Meshes** v1.4.1 (Blender Studio) | sculpt and animation base meshes: realistic/stylized bodies, heads, hands, feet, eyes, jaws, skull | **CC0, verified from the asset metadata** of every asset in the bundle (authors: Dan Ulrich, Julien Kaspar, Paul Kotelevets, Tonatiuh de San Julián) | yes: downloaded (50.6 MB, not committed), measured and rendered against FAE (below) | **reference and component source, not a generator**: no rig, no weights, no shape keys, no parametric range |
| **MPFB 2** (MakeHuman plugin for Blender) | Blender extension over the same MakeHuman data | GPL-3.0-or-later code (assets CC0) | yes, Part II (behind the adapter) | **comparison provider** only; fails C1 without per-segment control ([MPFB_ADAPTER.md](MPFB_ADAPTER.md)) |
| **Anny** (NAVER LABS) | differentiable parametric human body in PyTorch, built on the MPFB 2 / MakeHuman assets | code Apache-2.0, assets CC0 (from the project's own statements, read in Part V research); an optional SMPL-X-topology variant is non-commercial | **no**: it needs PyTorch (a download of hundreds of MB, which the brief asks to clear first) | **not adopted**: same base mesh and targets as ours, so no geometric gain; its value (fitting to scans and images) is outside internal Stage 2 |
| **CharMorph** | Blender add-on for morphable characters with several base models | add-on GPL; its MB-Lab base is AGPL-3.0; the other bases are CC-BY (per base) | no | **rejected for production**: AGPL base excluded by the brief (§18); a CC-BY base would need attribution tracking per character, with no measured gain |
| **MB-Lab** (ManuelbastioniLAB successor) | Blender add-on with realistic base characters | AGPL-3.0 (code and base data) | no | **rejected**: AGPL in the production chain |
| **SMPL / SMPL-X / STAR** | statistical body models learned from scans | non-commercial research licences (commercial licence by agreement) | no | **rejected**: licence |
| **MakeHuman 1.x application** | desktop application over the same data | AGPL-3.0 code | no | rejected (Part II) |
| **Human Generator, Character Creator, Daz** | commercial character tools and stores | paid, proprietary EULAs | no | **not tried**: paid (needs the user's approval); their EULAs restrict redistribution of the meshes |
| **MetaHuman** (Epic Games) | high-end digital humans authored in Epic's tools | Epic's licence terms (changed in 2025; not re-verified in this session) | no | **not tried**: proprietary toolchain and account; terms would need a legal review before any use |
| **Skin shading sets** (third-party textures and shaders for realistic skin) | texture and shader packs | mostly paid; a few CC0 texture sets exist | no | not adopted; skin stays on the CC0 MakeHuman skin textures with FAE's own shading ([SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md)) |

## Measured comparison: Blender Human Base Meshes against FAE

Run with `src/engines/character/generation/blender/hbm_compare.py` (read-only on both files):

- bundle: `human-base-meshes-bundle-v1.4.1` from download.blender.org;
- FAE side: e2e-01's dressed character in the stand pose;
- light and framing: grey clay and wireframe under one soft key light, each part framed by its own bounding box.

![Human Base Meshes vs FAE, head and hand](benchmark/hbm-vs-fae.jpg)

| Part | Blender HBM | FAE (e2e-01) |
|---|---|---|
| head, base cage | 3,307 vertices, 99 % quads (`GEO-head_sculpting_realistic`) | 4,136 vertices (cut above the neck), 100 % quads |
| head, as rendered | 13,212 vertices (the bundle's own subdivision modifier) | 4,136 (no subdivision) |
| hand, as rendered | 3,300 vertices (the base cage is under 900, subdivided) | 1,595 vertices, 100 % quads |
| rig, weights | none | full MakeHuman rig, smoothed weights, measured deformation (C10) |
| shape keys / parametric range | none (one fixed sculpt per asset) | macro and surface targets, per-segment proportions, age, build (BUILD_CALIBRATION.md) |
| UVs | yes, one per asset | yes (MakeHuman UVs, used by the CC0 skin textures) |
| eyes, teeth, tongue, lashes | eye and jaw as separate assets | fitted proxies, checked per expression |

What the pictures show:

- **Head.** The HBM head is a cleaner sculpt base:
  - the ear, the nostril and the lip line are sharper;
  - the edge flow around the eyes and mouth follows the muscles closely (good for animation).

  The FAE head carries the same features at a lower density. It reads as a plausible adult head, but softer at the
  nostrils and the lips.
- **Hand.** The HBM hand has tighter knuckles and nail beds. It is posed straight, without a skeleton. The FAE hand
  is coarser but skinned, posed in stand and used by the grasp engine.

The difference comes mostly from subdivision and sculpt detail. It is not a different anatomy: FAE renders without
subdivision.

## Decision and migration policy

1. **The FAE generator stays** the production generator. No candidate gives a parametric, rigged, measured body
   under a licence the production chain accepts. The two that do have a parametric range are excluded: MB-Lab and
   CharMorph's MB-Lab base by AGPL, SMPL-X by a non-commercial licence. Anny is the same data as ours.
2. **Blender Human Base Meshes are accepted as a CC0 reference and component source**, not committed and not used
   in production in Part V:
   - as a visual reference for head and hand detail;
   - as a possible donor of corrective sculpt shapes (S3-1 of Stage III, global stage 4) once a topology transfer to the
     MakeHuman mesh exists.

   Any use must commit its licence statement next to the asset (`assets/` rule) and name the authors from the
   asset metadata.
3. **Render-time subdivision** of the generated body (one level, for close-ups) is the cheap way to close part of the
   density gap. It changes the deformation and the garment fit tolerances, so it is listed as a Stage III item and not
   switched on here (STAGE3_DEPENDENCIES.md).
4. **Migration rule.** A component may replace part of the generator only if all of these hold:
   - its licence is CC0, MIT, BSD or Apache, verified;
   - it passes the same objective checks as the part it replaces: C1, C4, C5, C10 and the visual-quality checks A–G
     ([STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md));
   - it improves the quality sheets in a before/after comparison.

   Nothing in this audit met that rule as a replacement.
