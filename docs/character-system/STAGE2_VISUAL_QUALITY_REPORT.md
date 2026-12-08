# Stage 2 Part V: human visual-quality report

The visual-quality system renders each dressed character at seven camera distances under six lighting setups. It
measures every picture against an ID mask, reads the character's own fit and deformation measurements, and lists what
fails as defects. Each defect names its component, a fix and a status.

- Code: `src/engines/character/system/visual-quality.ts` (pure: plan, checks, defects),
  `src/pipeline/visual-quality.ts` (the run) and `src/engines/character/generation/blender/quality_views.py`
  (posing, cameras, lights, renders).
- Command:

  ```bash
  npx tsx src/cli/character.ts quality <appearance-dir> [--e2e=<e2e-report.json>] [--reference=<earlier run>] [--review=<review.json>]
  ```

- Tests: `tests/visual-quality.test.ts`.

## Method

### Distances

Each lens lies inside the lens grammar of `src/core/style.ts` for its shot size.

| id | Frame | Lens | Subject that must fill the frame |
|---|---|---|---|
| full | full body | 35 mm | garment ≥ 5 % |
| medium | waist up | 50 mm | garment ≥ 20 % |
| upper | chest up | 65 mm | skin ≥ 8 % |
| head | head close-up | 85 mm | skin ≥ 25 % |
| hand | left-hand close-up, framed on the vertices weighted to the hand | 85 mm | skin ≥ 10 % |
| clothing | sleeve and shoulder seam | 85 mm | garment ≥ 30 % |
| equipment | first worn equipment item (radio preferred) | 85 mm | equipment ≥ 3 % |

### Lights

Area lights in Cycles, AgX view transform. The environment light uses Blender's procedural sky, so no image asset is
involved.

| id | Setup | What the skin may do |
|---|---|---|
| neutral | grey world and one large soft frontal key | even: no clipping, no crushing, saturation in band |
| cinematic | key, fill and rim | no clipping, no crushing |
| side | one small hard lamp at 90° | no clipping |
| lowkey | dark world, small key, weak fill | free (meant to be dark) |
| backlight | strong rim behind, weak front fill | free (a rim may clip) |
| environment | procedural sky with sun at 35° | no clipping |

### Objective checks

The checks below are kept apart from subjective notes.

- **Image checks**, per shot against the mask of its camera. The mask is a Workbench flat render coloured per object
  class: skin, eyes, hair, garment, equipment, other.
  - Framing: the subject's share of the frame, the lowest over the six lights.
  - `skin.clipped`: share of skin pixels with a channel at 250 or above, at most 3 % under the neutral, cinematic,
    side and environment lights.
  - `skin.crushed`: share of skin pixels with luminance below 0.02, at most 5 % under the neutral and cinematic
    lights.
  - `skin.saturation`: mean HSV saturation of the skin under neutral light, within 0.15–0.75. Below that the skin
    reads grey or waxy; above it reads painted.
  - `eyes.visible`: in the head close-up, the eyes take at least 0.3 % of the frame.

  These limits are estimates from this benchmark. A flag sends a person to the shot; it is not a verdict.
- **Dimension checks A–G**, read from `appearance.json`, and from the e2e gate when it is given:

  | Dimension | Checks |
  |---|---|
  | A anatomy | C1 and C4 from the e2e gate |
  | B head and face | mouth closed with no teeth or tongue through the lips |
  | C skin and eyes | a skin texture and subsurface set |
  | D hair | clipping vertices and scalp coverage per hair item |
  | E hands | garment vertices inside the hands (`contactInside`) |
  | F clothing | poke-through per garment and per layer pair |
  | G equipment | penetration of each equipment item into body and garments |

  These are the same measurements the C-criteria use. Their tolerances are unchanged.
- **Regression.** With `--reference`, each picture is compared with the same picture of an earlier run (the visual
  benchmark rule: changed or unchanged).

### Defects and subjective notes

- **Defects.** Each flagged check becomes a defect:
  - severity: high for penetration and visible poke, medium otherwise;
  - the component that owns it;
  - a fix;
  - a status: `open`, or `stage3` where the cause is known and its fix is listed in
    [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md);
  - the regression check that would catch it again.
- **Subjective notes** come from a separate `review.json` and are marked with their author. The notes in this report
  are the agent's own; they are not the owner's review.

## Results

Filled in from the Part V runs below.
