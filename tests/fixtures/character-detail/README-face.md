# Head-export fixtures (face, eyes, mouth)

Reduced head exports (`fae.character-detail.head-export/1`, exporter 1.2.0) for `tests/character-detail-face.test.ts`,
`tests/character-detail-oral.test.ts` and `tests/character-detail-rig.test.ts`. Plain JSON, original procedural
geometry of generated characters (MakeHuman CC0 base mesh and rig through the repository's own generator); no
downloaded asset. Each file carries a `reduced` block: the content key of the full export it was cut from, the vertex
counts kept, the rule and the precision.

| file | preset | states | kept |
| --- | --- | --- | --- |
| `head-e2e-03.json` | mouth | neutral, jaw8, jaw15, jaw30 | skin 657/4316, teeth 669/3868, tongue 226/226 |
| `head-e2e-01.json` | face | neutral, jaw30, lookUp | skin 1493/4316, eyes 764/1064, brows 124/124 |

*Exporter 1.3.0 waiver (final review):* `head_export.py` is at 1.3.0 since the opt-in face correction profile; 1.3.0
changes only the per-vertex `drivers.eyes` weights, and only on a rig whose bones follow an eye bone by a constraint or
a Blender driver (the profile's lid follow). These fixtures come from characters built without a profile, for which
1.3.0 exports the same geometry, states, views, ray casts and drivers as 1.2.0, so they were not regenerated; a
regenerated file would differ in its recorded exporter version only.

Regenerate (needs the full exports in `output/_detail/head/`, written by
`src/engines/character-detail/blender/head_export.py` from the dressed `.blend` of each character):

```bash
npm run detail -- fixture output/_detail/head/e2e-03.json tests/fixtures/character-detail/head-e2e-03.json mouth
npm run detail -- fixture output/_detail/head/e2e-01.json tests/fixtures/character-detail/head-e2e-01.json face
```

The full exports themselves (3–7 MB) are not committed. Re-export one with:

```bash
/opt/blender-5.0.1-linux-x64/blender -b --factory-startup <dressed.blend> \
  --python src/engines/character-detail/blender/head_export.py -- x output/_detail/head/<name>.json
```

What survives the cut and what does not (measured when the fixtures were made, 2026-12-12):

- mouth preset: every teeth/tongue × skin contact of the kept states (teeth × skin 14 / 0 / 16 / 292 pairs at
  jaw 0 / 8 / 15 / 30, the same as the full export and as Blender `BVHTree.overlap` on it), the lower teeth's rigidity
  (positions at 1 µm), the jaw kinematics and the lip seam. Crown occlusion, tongue × teeth and the bite clearance
  only see the 3 front crowns of each arch.
- face preset: landmarks and distances of the eyes, nose, mouth and chin, the palpebral aperture (22.8 mm × 7.5 mm, one
  blob), limbus/iris and the lid checks. The eyes are cut to a 75° front cap, so the fitted eyeball radius (15.09 mm)
  and cornea bulge (1.06 mm) differ from the full export (15.37 / 1.21 mm). Ears, jaw angles, forehead and hairline are
  not in the subset.
- The `visibility` block of every state is copied from the full export (measured on the full meshes).
