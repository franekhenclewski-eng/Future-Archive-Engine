# Internal Stage 2 Part V (global stage 3): human visual-quality report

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
  - a status: `open`, or `stage3` where the cause is known and its fix is listed for Stage III (global stage 4) in
    [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md);
  - the regression check that would catch it again.
- **Subjective notes** come from a separate `review.json` and are marked with their author. The notes in this report
  are the agent's own; they are not the owner's review.

## Results

Final Part V, run on 2026-12-08: one run per e2e character from its final e2e report, in Blender 5.0.1 on 4 vCPU,
pose `stand`, 42 shots and 7 ID masks per character, 107–148 s each.

```bash
npx tsx src/cli/character.ts quality <appearance-dir> --out=output/_characters/quality-p5f/<id> --e2e=output/_characters/e2e-p5f/<id>/e2e-report.json --reference=output/_characters/quality-p5/<id>
```

The reference is the first full run (`quality-p5`). Between the two, only the head close-up was reframed (below). In
all five comparisons, exactly the six head shots changed and the other 36 are unchanged.

Sheets (rows: distances; columns: lights and the ID mask):

- [quality-e2e-01.jpg](benchmark/quality-e2e-01.jpg)
- [quality-e2e-01-field.jpg](benchmark/quality-e2e-01-field.jpg)
- [quality-e2e-01-helmet.jpg](benchmark/quality-e2e-01-helmet.jpg)
- [quality-e2e-02.jpg](benchmark/quality-e2e-02.jpg)
- [quality-e2e-03.jpg](benchmark/quality-e2e-03.jpg)

### Image checks

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 |
| --- | --- | --- | --- | --- | --- |
| framing (7 distances) | pass; equipment n/m | pass | upper, head: flag (visor) | pass; equipment n/m | pass; equipment n/m |
| skin.clipped (≤ 3 %) | pass | pass | pass | pass | pass |
| skin.crushed (≤ 5 %) | pass | pass | pass | pass | pass |
| skin.saturation, neutral head | 0.25 | 0.24 | 0.29 (neck) | 0.49 | 0.21 |
| skin saturation, cinematic head (not checked) | 0.16 | 0.16 | — | 0.37 | 0.14 |
| eyes.visible (≥ 0.3 %) | 0.33 % | 0.33 % | 0 % (visor) | **0.28 %: flag** | 0.37 % |

### Dimension checks A–G

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 |
| --- | --- | --- | --- | --- | --- |
| A anatomy (C1, C4) | pass | pass | pass | pass | pass |
| B mouth closed | pass | pass | pass | pass | **14 teeth triangles** |
| C skin material | pass | pass | pass | pass | pass |
| D hair (clipping, scalp) | pass (short02) | pass (ponytail01) | pass | pass | pass |
| E hands in garment | 15 vertices (wrist, cuff) | 15 vertices | pass | pass | 134 vertices (`stand`) |
| F clothing poke | casualsuit02: 1 vertex, 4.6 mm (overhead) | the same | worksuit01: 12, 13.6 mm (sit) | sportsuit01: 7, 5.6 mm; worksuit01: 12, 21.0 mm; layers 124, 36.8 mm (sit) | casualsuit01: 9, 5.6 mm (walk) |
| G equipment | n/m (none) | wrist device 3.14 mm (`present`) | pass (helmet, chest light) | n/m (none) | n/m (none) |

### Defects

One row per defect, per character.

| Character | Defect | Severity | Component | Fix | Status | Regression |
| --- | --- | --- | --- | --- | --- | --- |
| e2e-01, -field, e2e-03 | `hands.contact` | minor | appearance_gen / body_gen poses (no body–garment collision) | S3-2 contact correction | stage3 | `contactInside` in appearance.json |
| e2e-01, -field, -helmet, e2e-02, e2e-03 | `clothing.*.poke` | major | appearance_gen (garment skinning) | S3-2; the upper-arm count is the garment's own panels ([C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md)) | stage3 | C5 step; `c5_sleeve_contact.py` |
| e2e-02 | `clothing.male_worksuit01.layers` | major | appearance_gen (layer resolve in bind only) | S3-3 per-pose layer resolve | stage3 | `layerPoke`; `tests/appearance.test.ts` |
| e2e-01-field | `equipment.wrist-device.penetration` | minor | appearance_gen (rigid parts on sockets) | S3-4 skinned attachment | stage3 | `equipment.*.poses` |
| e2e-01-helmet | `framing.upper`, `framing.head`, `eyes.visible` | cosmetic | glass-visor@1.0.0 (covers the face by design) | none in the character; owner decision on the visor (D8) | by-design | the same checks on a run without the visor (e2e-01) |
| e2e-02 | `eyes.visible` 0.28 % | minor | head proxies or the head framing | the eyes are open and fully visible on the sheet; they are small in a frame sized to a large head | open | `eyes.visible` |
| e2e-03 | `face.mouth-closed` (14) | minor | head proxies (teeth against the inner lip) | S3-7; the body report's reference head has the same 14 (C4: 0 new) | stage3 | C4 `proxies.teeth` |

**Critical defects: none.** The checks found no clipping or crushed skin, no missing material and no hair inside the
head. They also found no defect that the gate does not already list.

### Before and after (Part V)

| Change | Before | After | Evidence |
| --- | --- | --- | --- |
| Belt sockets point 45° to the rear | belt radio up to 21.7 mm into the suit in five poses | clear in all seven poses | [EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md#part-v-belt-sockets), the e2e equipment step |
| Environment light: sky strength 0.35 → 0.08 | 98 % of skin pixels clipped under the environment light | 0 flags | a calibration of the benchmark's own light, not of the character. The skin limit is unchanged |
| Hand depth quoted only for hand rows | e2e-01 reported a 39.24 mm "hand" depth that was a lower-leg vertex | the depth is quoted only where every contact vertex is a hand vertex | `tests/visual-quality.test.ts` |
| Equipment framing on a character with none | flagged | not measured | the same test file |
| Face flags behind a visor | attributed to the framing and the skin material | attributed to the visor preset, still flagged | the same test file |
| Head close-up framed on head and jaw skin | the frame was cut at the mouth (centred on the head bone) | chin and mouth in frame; the six head shots changed, the other 36 unchanged. On e2e-02 one flag moved to another: `framing.head` went from 24.4 % (flag) to 33.4 % (pass), and `eyes.visible` from 0.35 % (pass) to 0.28 % (flag). Neither limit changed | the sheets |
| Development hair colours (e2e-02, e2e-03) | the assets' light ash-brown on both | dark brown `#2a1d16`; grey `#b5afa8` for age 74 | the sheets; the agent's choice under §24.2, not an artistic approval |

### Rejected experiments (§19)

- **Alpha bleed of the hair card textures**, to remove the light gaps at the ponytail crown. The colour under the
  transparent texels was already dark (mean 0.06, 0.04, 0.03). Bleeding it changed the renders by a mean of about
  0.03 per channel, with no visible difference. Not applied. The gaps are the card layering of the asset (S3-8).
- **Iris colour.** The brown iris texture reads red-brown under the cinematic and low-key lights, and pale amber on
  e2e-02's dark skin. Retexturing it would replace an asset the owner chose to keep. It is documented, not changed.

### Subjective notes (the agent's, not the owner's review)

- **e2e-01 and e2e-01-field.**
  - At full and medium distance, the proportions, clothing and shoes read as a plausible person.
  - Under the cinematic key, light skin goes pale and waxy (saturation 0.16).
  - Hand close-up: four fingers and a thumb, with knuckles and a readable cuff edge. The nails are faint at this
    size.
  - The ponytail reads well at medium distance and shows card gaps at the crown in low-key light.
- **e2e-01-helmet.** The visor hides the face as designed. The chest light sits on the bib strap. The work suit's T-shirt
  is clean at the shoulder.
- **e2e-02.**
  - The dark brown hair suits the character better than the asset colour.
  - The iris reads too light against dark skin.
  - A small patch of skin shows through the T-shirt collar on the right in the head close-up. It is consistent
    with the measured sportsuit01 poke (7 vertices, 5.6 mm).
- **e2e-03.**
  - The grey hair and the age targets read as an older person.
  - The mouth is closed, and no teeth show: the 14 contacts are behind the lips.
  - The right hand rests against the jeans at the hip. This is the measured contact.
  - Under backlight, the skin between the fingers glows red. That is subsurface transmission, not a defect.
- **Across the five.** Skin reads smooth at the 85 mm close-up, with little pore or vein detail. This is a limit of the
  MakeHuman skin textures at this resolution. A higher-detail skin is an asset question (§18), not an internal Stage 2
  change.
