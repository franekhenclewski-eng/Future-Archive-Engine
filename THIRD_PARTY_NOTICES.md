# Third-party notices

This file lists the third-party material this repository contains or fetches, with its licence and where the full
record is kept. It adds no licence terms of its own; see the "Licence and ownership" section of the
[README](README.md) for the repository itself.

## Committed in this repository

| Material | Files | Copyright | Licence | Licence text and provenance |
|---|---|---|---|---|
| Inter 4.000 (Medium, SemiBold) | `assets/fonts/Inter-*.otf` | Copyright 2016 The Inter Project Authors | SIL Open Font License 1.1 | [`assets/fonts/licenses/OFL-Inter.txt`](assets/fonts/licenses/OFL-Inter.txt) |
| JetBrains Mono 2.304 (Regular, Bold) | `assets/fonts/JetBrainsMono-*.ttf` | Copyright 2020 The JetBrains Mono Project Authors | SIL Open Font License 1.1 | [`assets/fonts/licenses/LICENSE-JetBrainsMono.txt`](assets/fonts/licenses/LICENSE-JetBrainsMono.txt) |
| Numbers about how people walk, computed from "A public dataset of overground and treadmill walking kinematics and kinetics in healthy individuals" (2018, data set version 6): percentiles of 42 walkers and laws fitted to them. The recordings themselves are not in this repository. | `tests/helpers/recorded-walkers.ts`, `tests/gait-knees.test.ts`, `src/engines/character/gait/params.ts`, `src/engines/motion/locomotion.ts`, `src/engines/motion/stance.ts`, `tests/motion-walk-run.test.ts`, `docs/motion/README.md`, `docs/FOOT_CONTACT.md`, `docs/KNOWN_LIMITATIONS.md`, `CHANGELOG.md` | C. A. Fukuchi, R. K. Fukuchi and M. Duarte | [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) | Article: PeerJ 6:e4640, [doi:10.7717/peerj.4640](https://doi.org/10.7717/peerj.4640); data: [doi:10.6084/m9.figshare.5722711.v6](https://doi.org/10.6084/m9.figshare.5722711.v6). Where the licence is stated and how the numbers were made: the head of `tests/helpers/recorded-walkers.ts` |
| Numbers about how people run, from "A public dataset of running biomechanics and the effects of running speed on lower extremity kinematics and kinetics" (2017): cadence, contact time and percentiles of joint angles, and laws fitted to them. The recordings themselves are not in this repository. | `src/engines/character/gait/params.ts`, `tests/gait-run.test.ts`, `docs/FOOT_CONTACT.md`, `docs/motion/README.md`, `src/engines/motion/locomotion.ts`, `tests/motion-walk-run.test.ts` | R. K. Fukuchi, C. A. Fukuchi and M. Duarte | [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) | Article: PeerJ 5:e3298, [doi:10.7717/peerj.3298](https://doi.org/10.7717/peerj.3298); data: [doi:10.6084/m9.figshare.4543435](https://doi.org/10.6084/m9.figshare.4543435). Licence as registered for both DOIs (Crossref, DataCite), read on 2026-12-24 |
| Numbers about how people climb and go down stairs, computed from "Lower-limb kinematics and kinetics during continuously varying human locomotion" (2021): means, spreads and ranges of thigh and knee of ten people. The recordings themselves are not in this repository. | `tests/gait-steps.test.ts`, `src/engines/character/gait/params.ts`, `docs/FOOT_CONTACT.md`, `docs/KNOWN_LIMITATIONS.md` | E. Reznick, K. R. Embry, R. Neuman, E. Bolívar-Nieto, N. P. Fey and R. D. Gregg | Article and collection: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). The data file itself: [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) | Article: Scientific Data 8:282, [doi:10.1038/s41597-021-01057-9](https://doi.org/10.1038/s41597-021-01057-9); collection: [doi:10.6084/m9.figshare.c.5175254](https://doi.org/10.6084/m9.figshare.c.5175254); the file used, "Normalized Dataset": [doi:10.6084/m9.figshare.14558184](https://doi.org/10.6084/m9.figshare.14558184). Licences as registered for these DOIs (Crossref, DataCite) and as shown at figshare, read on 2026-12-24 and 2026-12-27 |
| Numbers about one person walking, running and standing, measured on three files of the "100STYLE" data set (2022): foot slide, foot drift, sudden changes of a joint, the pace of the swinging foot. The recordings themselves are not in this repository. | `docs/motion/README.md`, `src/engines/motion/qc.ts`, `src/engines/motion/locomotion.ts`, `CHANGELOG.md` | I. Mason, S. Starke and T. Komura | [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) | Article: "Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases", [doi:10.1145/3522618](https://doi.org/10.1145/3522618); data: Zenodo record [8127870](https://zenodo.org/records/8127870). The record states the licence, read on 2026-12-22; the archive holds no licence file. How the numbers were made: `docs/motion/README.md`, "Thresholds against motion capture" |

The licence of each font is the one declared in the font file's own name table; the licence files record the
package each binary came from and its SHA-256. No other third-party model, texture, sound, animation or copied
source code is committed: geometry, textures, sound effects and music are generated by this repository's code.

## Fetched at setup or first use (not committed)

Each item is downloaded into a git-ignored folder and checked against a pinned version or hash; its licence is
recorded with it.

| Material | Licence | Record |
|---|---|---|
| npm packages (runtime and development) | each package's own licence, held to an allow-list on every CI run: permissive licences, plus MPL-2.0 (`lightningcss`, development only) and LGPL-3.0-or-later (the prebuilt libvips binaries in the optional platform packages of `sharp`, a runtime dependency of `@huggingface/transformers`); both are used unmodified | [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md) (`node scripts/deps-report.mjs --check`) |
| Kokoro-82M (ONNX) speech synthesis model | Apache-2.0 | `src/integrations/models/models.ts`, [docs/TECH_STACK.md](docs/TECH_STACK.md) |
| Whisper base.en (ONNX) speech recognition model | Apache-2.0 (weights), MIT (code) | `src/integrations/models/models.ts` |
| MakeHuman system assets (body, proxies, clothes, hair, skins) | CC0-1.0 | `scripts/fetch-makehuman.sh`, [docs/character-system/ASSET_LICENSES.md](docs/character-system/ASSET_LICENSES.md) |
| Resources for later roadmap stages | per resource; non-commercial, no-derivatives, unknown and proprietary licences are refused | `config/resources.json`, [docs/resources/RESOURCE_REGISTRY.md](docs/resources/RESOURCE_REGISTRY.md) |

## Tools used, not redistributed

Blender (GPL-3.0-or-later) and the MPFB add-on (GPL-3.0-or-later, installed by `scripts/setup-mpfb.sh` and loaded by
`src/engines/character/generation/blender/mpfb_gen.py` at run time), ffmpeg and Chromium (through Playwright) are
installed on the machine that renders. Their code is not part of this repository; the films and files they produce
are not covered by their licences. The Python scripts in this repository that run inside Blender are this
repository's own code.
