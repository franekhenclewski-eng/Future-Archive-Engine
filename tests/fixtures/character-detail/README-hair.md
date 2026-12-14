# Scalp fixtures (hair)

Reduced from the full head exports `output/_detail/head/<id>.json` (`fae.character-detail.head-export/1`, exporter
1.2.0) for `tests/character-detail-hair.test.ts` and `tests/character-detail-dynamics.test.ts`. Plain JSON
(`fae.character-detail.scalp-fixture/1`, `hair/scalp.ts` `ScalpFixture`), positions in the hair head frame (origin at
the head joint, x = character left, y = back, z = up; metres rounded to 0.1 mm). Original procedural geometry of
generated characters (MakeHuman CC0 base mesh and rig through the repository's own generator; the hair card meshes
are the MakeHuman CC0 system assets of the appearance catalogue); no downloaded asset is copied.

| file | character | hair cards | helmet | size |
| --- | --- | --- | --- | --- |
| `scalp-e2e-01.json` | e2e-01 standard (+ torso) | `App_short02` | — | 142 KB |
| `scalp-e2e-01-field.json` | e2e-01 field variant | `App_ponytail01` | — | 88 KB |
| `scalp-e2e-01-helmet.json` | e2e-01 with helmet | `App_short02` | `Eq_helmet_shell` (inner wall) | 141 KB |

*Exporter 1.3.0 waiver (final review):* `head_export.py` is at 1.3.0 since the opt-in face correction profile; 1.3.0
changes only the per-vertex `drivers.eyes` weights, and only on a rig whose bones follow an eye bone by a constraint or
a Blender driver (the profile's lid follow). These fixtures come from characters built without a profile, for which
1.3.0 exports the same geometry, states, views, ray casts and drivers as 1.2.0, so they were not regenerated; a
regenerated file would differ in its recorded exporter version only.

What each file keeps: the scalp mesh (321 vertices, 556 triangles), the scalp landmarks, every k-th cranium vertex
(≤ 400) for the head-collider fit, the neck base and neck-weighted skin samples (≤ 200), the card root triangles of
the hair object, the inner wall of the helmet shell (≤ 800 vertices) and the skin as a radial surface. `measured`
holds the numbers taken on the full export when the file was made (scalp area 561.2 cm², hairline 63 mm above the
brows, cranium fit RMS 7.86 mm, neck radius 53.3 mm, card root fraction 0.746 / 0.839, helmet fit RMS 0.08 mm); the
tests recompute what they check.

Regenerate (needs the full exports, written by `src/engines/character-detail/blender/head_export.py` from the dressed
`.blend` of each character, and the body export for the torso; regenerating gave byte-identical files on 2026-12-12,
and for `scalp-e2e-01.json` with the torso on 2026-12-13):

```bash
npm run detail -- hair-body output/_characters/e2e-01-standard/9acf6acdc1760cbe/appearance/e2e-01-bee77ffb9fff6d90/dressed.blend --name e2e-01 --mode validation
npm run detail -- scalp-fixture output/_detail/head/e2e-01.json tests/fixtures/character-detail/scalp-e2e-01.json e2e-01 --torso output/_detail/hair/body/e2e-01-torso.json
npm run detail -- scalp-fixture output/_detail/head/e2e-01-field.json tests/fixtures/character-detail/scalp-e2e-01-field.json e2e-01-field
npm run detail -- scalp-fixture output/_detail/head/e2e-01-helmet.json tests/fixtures/character-detail/scalp-e2e-01-helmet.json e2e-01-helmet
```

Torso (round B2): `scalp-e2e-01.json` also keeps `torso`, the upper body of the same character (GenBody and the
garment, rest pose, without the neck) as a radial surface in the hair head frame, 72 × 41 directions from inside the
upper chest, radii rounded to 0.1 mm (`hair/torso.ts` torsoSurfaceFromBody of the body export written by
`blender/body_export.py`; `fixtureTorsoSurface`). Adding it left every other field byte-identical (checked against a
regeneration without `--torso`). The other two fixtures have no torso; most hair tests still use the shoulder capsules
of the CC0 rig fixture (`tests/fixtures/motion/makehuman-rig.json`) and, where a test says so, synthetic colliders.
