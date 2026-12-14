# Body proportion engine

From a character's body description to target proportions the generator builds and then measures.

```
text description ──(fae-describe@1.0.0)──► spec.body ──(fae-anthro@1.1.0)──► proportions ──► BodyRequest ──► Blender
   optional                                 parameters                          targets          (hashed)       generator
```

## 1. Parameters (spec 1.1.0, `src/engines/character/system/spec.ts`)

| Group | Parameters | Units |
|---|---|---|
| Stature, age | `height` (m), `age` (years) | |
| Global body | `build` (adiposity), `muscularity`, `frame` (bone robustness), `skeletalForm` (0 … 1 proportion axis) | 0 … 1 |
| Segments | `variation.legLength`, `armLength`, `shoulderWidth`, `hipWidth`, `neckLength`, `headSize`, `handSize`, `footSize`, `fingerLength`, `fingerThickness` | SD |
| Soft tissue | `shape.chest`, `waist`, `hips`, `vShape` | SD, surface only |
| Asymmetry | `asymmetry` | 0 (none) … 1 (clearly visible); pattern from the seed |
| Face | `head.structure.*` ([HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md)) | SD |

Every 1.1.0 field is optional and additive. A 1.0.0 spec parses and hashes as before.

## 2. From a description (`describe.ts`, interpreter `fae-describe@1.0.0`)

```bash
npx tsx src/cli/character.ts describe "tall adult male ~30, athletic, broad shoulders, narrow waist, long limbs, moderately muscular" --id=bench-01-athletic-tall --seed=101 --out=config/characters/benchmark/bench-01-athletic-tall.json
```

The interpreter is deterministic:
- **Vocabulary.** A fixed vocabulary of phrases, each mapped to explicit parameter values. The longest match is
  applied first ("short legs" is a leg length, not stature).
- **Intensifiers** scale SD and unit values: very ×1.5, slightly ×0.5, moderately ×0.6, …
- **Numbers.** Explicit numbers are read: "172 cm", "41 years old", "~30", "in his 60s".
- **Contradictions are errors.** "slim heavy" is not averaged. A second phrase in the same direction strengthens the
  first.
- **Unknown words are reported** (`unknown`), never guessed.
- **Explicit parameters win** over the text.
- **Neutral fallbacks.** A parameter no phrase sets keeps its neutral value. Height falls back to the reference mean
  of the skeletal form (1.63 m / 1.76 m, SD 0.065 / 0.07 m: engineering values, not survey data).

The output records the interpreter version, the text, which phrase set which parameter, and the defaults used.
The written spec is an ordinary spec, validated like a hand-written one.

The brief's example gives `height 1.851, build 0.35, muscularity 0.71, frame 0.8, skeletalForm 1, age 30`,
`variation {shoulderWidth 1, legLength 1, armLength 1}`, `shape {waist −1.2, vShape 0.5}`. That spec is benchmark
body 01.

## 3. Proportions (`anthropometry.ts`, `proportions(body, version)`)

Joint-centre targets for the body come from the foundation ([ANATOMICAL_FOUNDATION.md](ANATOMICAL_FOUNDATION.md)):
interpolation by skeletal form, then the variation SDs × `VARIATION_CV`. The frame narrows or widens the girdles.
`proportionIssues` checks every ratio and index against `plausibleFor(foundation)`. Errors block, warnings inform.

Per side: `generation.ts` `bodyRequest` applies the seeded asymmetry factors to arm, leg, shoulder span, hand and
foot (at most ±1.2 %, ±0.6 %, ±2 %, ±1 %, ±1 %). The two sides change in opposite directions, and `asymmetry`
scales the amount.

## 4. The request (`BodyRequest`)

`bodyRequest(spec)` holds:
- the provider and its version;
- the seed and the height;
- the MakeHuman macro weights and every target weight (macro grid, shape, face, fingers);
- the proportions with their foundation;
- the per-side targets and the asymmetry factors.

`requestHash` is the SHA-256 of all of it except the view settings. Narrative, wardrobe and colours are not in it:
**a clothing change never invalidates the anatomy** (tested). A generator 1.0.x spec is refused: it pins
fae-anthro 1.0.0, which is too high for a bare body.

## 5. Building to the targets

The Blender generator ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)):
1. applies the target weights to the CC0 base mesh;
2. scales the mesh to the requested stature;
3. proportions the skeleton by per-bone axial and uniform scale factors, carried to the mesh by linear blend
   skinning with the default weights;
4. measures in P0 and corrects the factors. It runs 5 iterations, and the factors are rounded to 5 decimals before
   every build, so a rebuild is bit-identical.

The solve corrects:
- thigh, shin, upper arm and forearm (axial, per side);
- hand and foot (uniform, inherited by the fingers and toes);
- clavicle and pelvis spans (half widths);
- spine (shoulder height over the corrected legs);
- neck (eye height);
- head (uniform, eye to vertex).

Typical result: the largest error falls from 13–24 mm to 0.05–2 mm (benchmark logs `FAE_GEN_SOLVE`).
