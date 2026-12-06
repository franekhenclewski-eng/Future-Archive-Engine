# Master reference library (Part 4, §6)

These are the controlled scenes every visual change is judged against. The registry is
`testbeds/reference-library.json` and the code is `src/pipeline/reference-library.ts`.

```bash
npx tsx src/cli/reference-library.ts status                      # consistency and coverage
npx tsx src/cli/lookref.ts testbed-cinematic-reference preview     # render the scenes in both renderers
npx tsx src/cli/reference-library.ts check  output/testbed-cinematic-reference/lookref/<run>
npx tsx src/cli/reference-library.ts record output/testbed-cinematic-reference/lookref/<run> --change "why"
```

## What each entry holds

| Field | Meaning |
|---|---|
| `id`, `version` | A stable name and a SemVer. A new major version means the scene itself changed; a new minor means a new reference measurement of the same scene. |
| `testbed`, `shot` | The scene: a shot of a testbed spec (stable config: camera, lights, look, materials, characters, environment). |
| `covers` | The categories of the brief (§6) it tests. |
| `renderers` | `threejs`, `cycles`, or both. |
| `kind` | `lookref`: a still compared between the renderers. `temporal`: a moving window against a high-sample reference. |
| `configHash` | Hash of the shot's visual spec, environment version, cast, format, seed and production look. Narration and descriptions are excluded. |
| `reference` | The run that produced the reference output, its quality and commit, the committed sheet, and the measurements (mean luminance and Lab of the frame, figure, set and reflective regions per renderer). |
| `limitations` | What the scene does not show, or where the renderers knowingly differ. |
| `history` | One line per version: date and why. |

**Traceability.** `tests/reference-library.test.ts` recomputes every `configHash` from the testbeds. A changed scene
fails the test until it is recorded as a new version, with its history line and a new reference.
`npm run fae -- validate` still checks each testbed spec itself.

**Versioned assets.** A scene's assets are pinned through its spec:
- look components are `id@version`;
- environments carry a version (`catalog.ts`, part of `configHash`);
- characters are versioned identities;
- the Cycles adapter, the pinned external assets and the Blender version are in the Cycles cache key.

## Coverage

| Category (§6) | Scenes | Note |
|---|---|---|
| lab | lab, metal-glass, temporal-walk | |
| spaceship | suit-character | **No spaceship set exists.** The sci-fi control-centre interior stands in. A real spaceship set would be a new environment (creative). |
| industrial | industrial (S11, Part 4) | **No industrial set exists.** The corridor's plant room with the `industrial-dust` look stands in. |
| corridor | volumetric-corridor | |
| material close-ups | material-closeup, temporal-closeup-push | |
| glass, metal | metal-glass, rim-steam-metal | |
| character | lab, suit-character, dof-composition, temporal-walk | |
| rim | suit-character, rim-steam-metal, temporal-steam-orbit | |
| smoke / steam | emergency-smoke, rim-steam-metal, temporal-steam-orbit | |
| night | night-exterior (S12, Part 4) | rain is Three.js-only |
| dark | volumetric-corridor, direct-indirect, industrial | |
| high contrast | emergency-smoke, direct-indirect | |
| indirect light | direct-indirect | |
| deep atmosphere | volumetric-corridor, rim-steam-metal, exterior-grade, night-exterior, temporal-steam-orbit | |
| moving subjects | temporal-walk | |
| moving cameras | temporal-walk, temporal-steam-orbit, temporal-closeup-push | |

S11 and S12 were appended to `testbed-cinematic-reference` in Part 4. The keys of S01–S10 are unchanged, because a
shot's key depends on its own index and fields.

## Reference outputs

Images are not stored in git beyond small sheets in `docs/reference-scenes/` (docs/ASSET_STRATEGY.md). A
reference is the run directory under `output/` that the measurements came from (rebuilt with `lookref` on any
machine), the measurements themselves in the registry, and a committed sheet.

*The first references are recorded from the Part 4 full run; see the section below once it is done.*
