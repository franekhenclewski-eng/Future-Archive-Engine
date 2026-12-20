# Visibility fixtures (character detail engine, Stage III Part V §3)

Stage III Part V is internal work inside global stage 4 (`docs/GLOBAL_ROADMAP.md`).

Both files are reduced from the real Blender head exports `output/_detail/head/{e2e-01,e2e-01-helmet,e2e-01-field,e2e-02,e2e-03}.json`
(schema `fae.character-detail.head-export/1`, exporter 1.2.0 of `src/engines/character-detail/blender/head_export.py`,
9 states × 5 views each). `output/` is not in git and CI has no Blender, so the tests read only these fixtures.

*Exporter 1.3.0 waiver (final review):* `head_export.py` is at 1.3.0 since the opt-in face correction profile; 1.3.0
changes only the per-vertex `drivers.eyes` weights, and only on a rig whose bones follow an eye bone by a constraint or
a Blender driver (the profile's lid follow). These fixtures come from characters built without a profile, for which
1.3.0 exports the same geometry, states, views, ray casts and drivers as 1.2.0, so they were not regenerated; a
regenerated file would differ in its recorded exporter version only.

- `visibility-groundtruth.json` (`fae.character-detail.visibility-groundtruth/1`, ~78 KB): per export, state and view the
  camera, the measured ray-cast fractions `[visible, throughTransparent, samples]` of teeth, tongue, eyes, brows, lashes,
  hair and skin, and the pose-bone matrices of head, jaw, eye.L and eye.R (row-major 4×4, world, 6 decimals). Read by
  `compareGroundTruth` in `tests/character-detail-visibility.test.ts`.
- `visibility-proxies.json` (`fae.character-detail.visibility-proxies/1`, ~89 KB): per export, the neutral and the
  widest-jaw state, at most 32 sampled vertices of each proxy part (face, scalp, ears, eyes, brows, lashes, teeth,
  tongue in the jaw frame, hair crown) in the head-bone frame, 0.1 mm, and the head scale. Read by `proxyContainment`.

Produced with (from the repository root, after the head exports exist):

```bash
npx tsx -e "import fs from 'node:fs'; import { buildGroundTruthFixture, buildProxyFixture } from './src/engines/character-detail/visibility.ts'; const ids = ['e2e-01', 'e2e-01-helmet', 'e2e-01-field', 'e2e-02', 'e2e-03']; const ex = Object.fromEntries(ids.map((i) => [i, JSON.parse(fs.readFileSync('output/_detail/head/' + i + '.json', 'utf8'))])); fs.writeFileSync('tests/fixtures/character-detail/visibility-groundtruth.json', JSON.stringify(buildGroundTruthFixture(ex)) + '\n'); fs.writeFileSync('tests/fixtures/character-detail/visibility-proxies.json', JSON.stringify(buildProxyFixture(ex)) + '\n');"
```

Regenerate both when the head exporter, its default states/views, or `extractGroundTruth` / `headExportParts` change.
