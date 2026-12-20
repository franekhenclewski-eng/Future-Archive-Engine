# ADR-033. Effective transmission of covers from the material preset, and a measured iris colour

**Status.** Accepted for the opt-in `character-detail` engine. Stage III Part V (global stage 4).

## Problem

Two decisions of the visibility model depended on numbers nobody had measured.

1. **Is a visor transparent?** The look library's `glass-visor@1.0.0` preset declares `transmission: 0.25`. Read as
   "a quarter of the light passes", the eyes behind it would be visible and would need full detail. The Cycles render
   of e2e-01 with that visor (Part V visual validation) shows a dark amber mirror: the face is not visible under any of
   the lights, not even in an eye close-up.
2. **Is the iris the declared colour?** The visual validation showed red irises on a character whose catalogue eye
   colour is `brown`.

## Alternatives

For covers: (a) the preset's `transmission` field; (b) a per-preset hand-tuned visibility flag; (c) the transmission
the renderer's material model actually produces, computed from the preset's own fields.

For irises: (a) trust the catalogue label; (b) a renderer check; (c) measure the texture the catalogue item points to.

## Decision

- **Covers (`optics.ts`).** The effective transmission of one pass through a cover follows the Principled BSDF the
  presets are written for: `(1 − metalness) × transmission × luminance(base colour, linear) × (1 − F0)`, with
  `F0 = ((n − 1)/(n + 1))²` from the preset's IOR. A solidified shell has two surfaces on every line of sight, and the
  renderer evaluates the whole BSDF at each, so two passes are the square of one (`optics.ts` 1.1.0; 1.0.0 applied
  the metallic share and the transmission weight once and squared only the tint and the Fresnel loss, which gave
  6e-5 instead of 5e-6 for `glass-visor`: the same class, the wrong number). `presetOptics(ref)` evaluates a preset
  by `id@version` or by latest id; the coverage model classifies a visor from the two-pass value, so `glass-visor`
  (0.0023 one pass, 5.2e-6 two) is opaque and `glass-clear` (0.96, 0.92) is transparent.
- **Irises (`iris.ts`).** Measure the iris ring of the eye texture (pupil located as the darkest cluster, mean colour
  of a ring between two radii, in HSV) and compare it with a provisional hue/saturation range per catalogue colour.
  The ranges are provisional: they are not calibrated against a reference set of real eyes, and the check says so.

## Reasons

- The metalness and the base-colour tint dominate: `glass-visor` is 65 % metallic with a dark amber base (linear
  luminance about 0.027), so almost no light passes even though its `transmission` field is 0.25. A model that reads
  the field alone gets the most visible failure of the visual validation backwards.
- Computing the value from the preset keeps one source of truth (the look library); a hand flag would drift.
- Measuring the texture catches the catalogue/asset mismatch where it is, without a render.

## Evidence

`tests/character-detail-optics.test.ts`; `tests/character-detail-iris.test.ts`; measured on the catalogue textures:
`brown` hue 10.5°, saturation 0.95 (sRGB about 69, 15, 3: red) → FAIL; `brownlight` 34.8° PASS; `blue` 197.6° PASS;
`green` 117.5° PASS. The renders behind both findings are listed in
[VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md).

## Limitations

- The model covers the view path through the cover only. The clear-visor renders show two effects it does not
  include: reflections of the lights on the visor that can cover an eye in a close-up (VISUAL_VALIDATION F12), and a
  face about 28 % darker than the open-visor reference when the visor is drawn as refractive glass (F14). F14 was
  traced to the renderer: direct light does not pass refractive glass in Cycles. Drawn as a thin sheet the same face
  is 0.97–0.98 of the reference, close to the model's 0.92. Neither effect changes a visibility class; both are
  renderer questions for Part VI.
- The optics model ignores absorption over thickness (`glass-tinted` reads 0.96 although its attenuation would darken
  it), roughness scattering (`glass-frosted` is transparent in this model, blurred in the render), and coat layers.
  It is a classification aid, not a renderer.
- The iris check covers four catalogue colours with ranges set by inspection; it measures a texture, not a rendered
  eye under a light rig.

## Consequences

The `brown` eye texture is a catalogue problem: replacing it (or mapping `brown` to a hue-corrected texture) changes
appearance fingerprints of existing characters and is an owner decision (carryover class 4). *Update (round C2):*
the opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../../character-system/HEAD_AND_FACE_GENERATION.md))
recolours the brown iris on request (hue 28°, saturation × 0.72, written as a new texture); the default is unchanged.
*Update (rounds H, L, N):* profiles 1.2.0–1.4.0 keep the 1.1.0 iris recolour unchanged. With 1.3.0 the front lookDown
pupil of e2e-01, which read dark red, reads dark brown: the camera sees the eye-socket lining through the cornea, and
1.3.0 recolours that lining from the skin (HEAD_AND_FACE_GENERATION.md, "1.3.0"). The visor finding is
resolved in the model; the preset itself is unchanged.
