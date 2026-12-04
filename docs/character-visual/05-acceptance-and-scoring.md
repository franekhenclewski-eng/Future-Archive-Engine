# 5. Visual acceptance criteria and scoring

> Provenance: this file was written during the first PoC iteration but never committed and was lost from the
> working tree. It was recovered verbatim from the authoring session log (its original text, not a rewrite) and
> describes the state after iteration 1; see 06-iteration-2.md for what changed since.

No automated score replaces looking at the frames. The metrics below (contact error, foot drift, reach error) are
printed by the PoC scripts and are necessary, not sufficient: a criterion passes only when the metric is in range
**and** the frame was inspected by eye.

## 5.1 Ten minimum acceptance criteria

| # | Criterion | How it is checked |
|---|---|---|
| 1 | **Continuous, deforming body** — no visible ball joints, gaps or intersections at shoulders, elbows, hips, knees in any PoC pose. | Inspect stills A/B/C and preview frames at 100 %. |
| 2 | **The suit reads as a garment, not painted skin** — anatomy (chest, seat, muscle) is hidden; the suit has volume, seams/closure, straps. | Inspect stills; compare against the Three.js baseline. |
| 3 | **Material separation** — fabric, rubber, painted shell, metal and visor glass are distinguishable under the same light. | Inspect still A and the close crops. |
| 4 | **Clean construction lines** — panel borders, piping and straps are smooth curves (no stair-steps, wobble or floating strips). | Inspect at 100 %, Cycles and Three.js. |
| 5 | **Hands are believable** — relaxed hands curl naturally, the thumb lies along the index; no splayed or broken fingers. | Inspect stills A/B. |
| 6 | **Object interaction is exact** — in scene B the fingertip touches the key (metric: fingertip-to-key error < 5 mm) and the pointing hand aims at the display. | `CONTACT` line printed by `scenes.py`, plus the still. |
| 7 | **Ground contact** — soles touch the floor in stills; during the walk planted feet do not slide (metric: ankle drift in flat stance < 5 mm; leg reach error in contact < 5 mm). | `FOOTLOCK` line printed by `scenes.py`, plus preview frames. |
| 8 | **Natural walk** — knees track forward, heel strike and toe-off visible, pelvis bob/sway and arm swing present, no robotic symmetry. | Preview C, frame strip. |
| 9 | **Cinematic integration** — the character sits in the light of the set (key, rim, haze, bounce), with depth of field and a composed vertical frame. | Inspect stills A/B/C. |
| 10 | **Facial policy and originality** — no uncovered face; helmets/visors or profiles only; no imitation of a known film, franchise or character. | Inspect all frames. |

## 5.2 Scoring axes (each 1–5, kept separate)

- **Technical correctness** — geometry, deformation, contact, metrics.
- **Visual quality** — image quality, materials, light.
- **Artistic quality** — composition, mood, character design.
- **Production suitability** — render cost, automation, determinism, licence, maintainability.

The scores and the verdict for each criterion are recorded in `03-poc-results.md` after the frames were inspected.
