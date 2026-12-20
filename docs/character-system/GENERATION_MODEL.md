# Generation model

How a character goes from a description to something a renderer can build. Code:
`src/engines/character/system/spec.ts`, `anthropometry.ts`, `components.ts`, `representation.ts`.

## 1. From description to specification

```
"Senior biotechnologist, tall, lean, protective suit, gloves, dark reflective visor"     (story text)
        │  authoring: a person, or later the story engine's LLM adapter proposing a draft
        ▼
character spec (JSON, schema 1.0.0)          ← the source of truth; reviewed and versioned
        │  resolve(): deterministic, seeded
        ▼
assembly (proportions, sockets, blocks, face, issues, build reports)
        │  backend adapters
        ▼
geometry, rig, materials in Three.js / Cycles
```

The spec is structured data, not prose. A description is the narrative layer: it is recorded and hashed, but it
creates no geometry by itself. Turning prose into a spec draft can be automated later by the story engine's existing
LLM adapter (`src/engines/story/`), proposing values that a person reviews. No paid service is used or needed for
this. Nothing in internal Stage 2 Part I (global stage 3) calls a model.

The example `config/characters/example-senior-biotechnologist.json` encodes the brief's illustrative character. It is
an example, not a template: no code reads it as a default.

## 2. The specification (schema 1.0.0)

| Layer | Fields | Notes |
|---|---|---|
| identity | `id`, `name`, `version`, `variantOf?` | a variant shares body and head with its base |
| narrative | `role`, `occupation`, `description`, `setting?`, `traits?` | free text; never part of the appearance |
| body | `height`, `build`, `muscularity`, `frame`, `skeletalForm?`, `age?`, `posture?`, `variation?`, `foundation?` | see §3 |
| head | `face` (visible / partial / covered), `structure?`, `hair?`, `facialHair?`, `skin` | faces visible or covered are both first-class |
| wardrobe | items: `component@version`, `colors`, `materials`, `params`, `marking` | garments, footwear, gloves, headwear |
| equipment | items, plus `mount` (socket) | mounted on body sockets |
| motion | `gait?` | tempo only; global stage 4 owns motion |
| generation | `seed`, `generator` | the only source of variation; the version of the rules |

Rules:
- every building block is pinned as `id@MAJOR.MINOR.PATCH`;
- unknown fields are rejected (`strict`);
- colours are sRGB hex;
- material choices reference internal Stage 1 (global stage 1) PBR presets, so no character invents its own material
  model.

`renderers` on an item exists only for legacy records, whose two backends were built with different costume systems.
New characters do not use it.

## 3. Human foundation: proportions

`proportions(body)` returns joint-centre heights, segment lengths and half widths in metres, plus girth indices.

**Foundation table `fae-anthro@1.0.0`.** Ratios of stature at both ends of the skeletal-form axis. They were
measured on the CC0 MakeHuman bodies this repository builds (identity assets, pose P0,
`src/engines/character/measurements.json`):

| Ratio of stature | form 0 | form 1 | Ratio of stature | form 0 | form 1 |
|---|---|---|---|---|---|
| eye height | 0.9599 | 0.9628 | hip joint height | 0.5423 | 0.5607 |
| shoulder joint height | 0.8162 | 0.8227 | knee height | 0.3112 | 0.3156 |
| shoulder half width | 0.0973 | 0.1176 | ankle height | 0.0619 | 0.0605 |
| upper arm | 0.1463 | 0.1440 | hip half width | 0.0577 | 0.0627 |
| forearm | 0.1340 | 0.1546 | head height (anthropometric) | 0.128 | 0.130 |
| hand (wrist to middle tip) | 0.1048 | 0.1206 | foot length (anthropometric) | 0.148 | 0.152 |

- **Skeletal form** is a body-shape axis: 0 is female-typical proportions, 1 is male-typical (pelvis, shoulder girdle,
  hands, segment ratios). It says nothing else about the character. When a spec leaves it open, it is drawn from the
  seed. The draw is bimodal (an end plus a small spread), because human skeletal form is bimodal.
- **Variation** is given in standard deviations per segment: leg length, neck, arm length, shoulder and hip width,
  head, hand and foot size. Stature is held fixed: longer legs mean a shorter trunk, a longer neck lowers the
  shoulders. The coefficients of variation (2–4.5 % per SD) are engineering estimates.
- **Frame** widens the shoulders and narrows the pelvis (±8 % / ∓6 % at the ends).
- **Build and muscularity** change girth only, never lengths (tested).
- **Plausibility** (`proportionIssues`): 21 measures (heights, segments, widths, reach, crural, brachial and
  intermembral indices, shoulder-to-hip ratio) must lie inside adult ranges. The ranges are engineering bounds, not
  survey percentiles. They contain the MakeHuman bodies and ±2.5 SD on any one axis (tested), and they catch gross
  errors. Variation beyond 2 SD is a warning.

**Calibration check** (tested): with no variation, the table reproduces the measured MakeHuman bodies to within
1.5 mm on every joint and segment.

## 4. Building blocks, not finished characters

A character combines any number of blocks (`components.ts`). Each block declares:
- `covers`: the body regions it covers (head, face, neck, torso, upper arms, forearms, hands, pelvis, thighs, shins,
  feet);
- `layer`: base, mid, outer or shell. Two blocks may share a region only on different layers;
- `socket`: equipment's mount point, and whether it needs that socket alone;
- its palette and material slots, and its parameters with types and ranges;
- `face`: how it changes the face's visibility. A visor depends on its tint parameter;
- `build`: per backend, whether it builds the block natively, approximately or not at all.

Registry 1.0.0 contains exactly what the existing builders draw: 5 outfit bases, 6 headgear, 12 gear items and work
gloves (Three.js), and the sealed suit (Cycles, 0.2.0). That is a small vocabulary. The architecture's growth path is
**generators** registered as new blocks: a garment generator that derives a coat, coverall or suit from any body
mesh with parameters (length, fit, closure, panels), and an equipment generator that sizes modules to the sockets.
New occupations then become new parameter sets, not new code. See [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md).

## 5. Resolution: `resolve(spec)` → assembly

1. Body: skeletal form taken from the spec, else from the pinned foundation, else drawn from the seed. The source is
   recorded.
2. Proportions and plausibility issues.
3. Items: each block looked up; list membership checked (equipment under wardrobe is an error); palette, material
   (against the internal Stage 1 registry) and parameter checks; sockets resolved.
4. Per backend:
   - layer conflicts, socket exclusivity and coverage of torso and pelvis;
   - the face visibility the blocks produce, against the specified one (a sealed visor on a "visible" face is an
     error; "covered" with nothing covering it is a warning).
5. Sockets from the proportions (character frame: +Y up, +Z forward, +X the character's left, feet on y = 0, P0).
6. Build reports: what each backend can build today and what it draws differently.

Deterministic: the same spec gives the same assembly (tested). The seed is the only source of variation, and it is
part of the body and head fingerprints.

## 6. Generation technology: what is needed

| Need | Approach | External dependency |
|---|---|---|
| Body shapes | MakeHuman CC0 macro and measure targets (already pinned), driven by the proportions | none new |
| Faces with structure | MakeHuman CC0 face targets (part of the same CC0 data set; not yet fetched) or procedural head geometry | fetching more CC0 targets is a download (small, but needs approval) |
| Garments | derived from the body mesh (costume technique), parameterised | none |
| Hair | Blender hair curves; or cards for Three.js | none (Blender 4.5 has curves hair) |
| Text → spec | the story engine's existing LLM adapter, reviewed by a person | no paid service in the default path |

No paid service, model download or subscription is needed for the next Parts. Neural body-shape models (SMPL and
similar) are excluded: their licences restrict commercial use. Large scanned-human libraries are excluded too, since
they would need a download and a licence review.
