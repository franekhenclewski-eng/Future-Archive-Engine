# Testbeds

Technical test scenes in the production spec format. They are **not films of the series**: no script approval,
no delivery, no creative status. They exist to exercise engines (backends, characters, environments) on scenes that
are independent of ARCHIVE 001–003, which stay untouched as creative productions.

Every `fae` command that takes a project id resolves `projects/<id>` first and then `testbeds/<id>`, so a testbed
validates and renders like a film (`npm run fae -- validate testbed-hybrid-control`). Output goes to
`output/<id>/` as usual (git-ignored). Validation warns that the id does not follow the series pattern and that
there is no end card; that is expected.

| Testbed | Purpose |
|---|---|
| `testbed-hybrid-control` | Hybrid render backends: three cinematic identities (`researcher-hb04`, `operator-ops11`, `security-sec02`) in the control centre. S01 stays on Three.js (it uses `operate`, which the Blender acting library does not perform); S02 (walk with a tablet) and S03 (press from the stool, look, point) ask for Cycles. Render with `FAE_CYCLES=1 npm run fae -- render testbed-hybrid-control --quality draft`. |
| `testbed-reference-suite` | Visual and rendering baseline: five fixed frames from existing sets and identities — lab interior (S01), suited character (S02), helmet visor close-up (S03), metal and glass (S04), corridor with fog and haze (S05). Render with `npx tsx src/cli/baseline.ts testbed-reference-suite preview` (both backends, settings, timings, memory). |
| `testbed-cinematic-reference` | Cinematic reference suite S01–S10 (look library, both backends): `npx tsx src/cli/lookref.ts`. docs/REFERENCE_SCENES.md. |
| `testbed-material-parity` | Parity of the three cinematic identities standing still, full figure, in both backends (materials and silhouette; docs/MATERIALS.md). |
| `testbed-generated-body` | `testbed-material-parity` with generated bodies (`cast[].body`) for the operator and the security officer; the researcher keeps the library body. `npx tsx src/cli/lookdev-cycles.ts testbed-generated-body preview S01:1 S02:1 S03:1` (docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md). |
| `testbed-seated-posture` | Seated postures of the three identities (console stool, office chair): legs, hips, contact. |
| `testbed-tablet-grip` | Tablet grips `read` / `carry` (docs/TABLET_GRIP.md). |
| `testbed-temporal-reference` | Temporal stability: three moving shots — a walk past a dolly (lab, S01), an orbit around a figure in steam (control centre, S02), a material close-up push-in at f/2 (S03). Rendered as frame windows by `npx tsx src/cli/cycles-temporal.ts` (denoiser and sampling, docs/TEMPORAL_QUALITY.md). |
| `testbed-production-film` | Multi-shot production scenario (10.0 s, five shots, two cast members, Kokoro `af_heart` narration: a synthetic voice, two lines): S01 wide static in the control centre (operator on a stool at the console, researcher waiting with a tablet), S02 `track` rig following the researcher's walk to the console (tablet `grip: carry`), S03 `dolly` under a low-key look while the operator presses a key (the researcher stands where S02 ended), S04 close static at f/2 as she reads the tablet (`grip: read`, operator `offscreen`) with a 0.5 s dissolve, S05 `crane` with light handheld in the lab. Four looks, no `render.backend`. `npm run fae -- validate testbed-production-film` and `npm run fae -- framing testbed-production-film`; `tests/testbed-scenarios.test.ts`. |
| `testbed-locomotion-extended` | What locomotion 2.0.0 does beyond a level walk. Steps: down one tier of the control centre (S01, operator), up from its floor (S02, researcher), up to the telescope of the observatory (S03, operator), off the laboratory's platform (S04, researcher). Runs: walk, run at 2.5 m/s and walk again down the service corridor (S05, operator), a run at 2.8 m/s from standing to standing on the research platform (S06, researcher). `npx tsx src/cli/foot-contact.ts --project testbed-locomotion-extended --models` measures the drawn feet; with `--backend cycles` in Blender. |
| `testbed-lighting-matrix` | One staging under four lighting rigs: four 1.3 s shots, identical except `look.lighting` (`laboratory`, `low-key`, `backlight-rim`, `emergency`), with atmosphere `clear@1.0.0` and grade `cinematic-neutral@1.1.0` (researcher, an equipment case, a locked camera, lab interior, preset `work`). `tests/testbed-scenarios.test.ts` keeps the shots equal. |

Rules: original procedural content only; keep shots short (a testbed is rendered often); never reuse a film's
narration or titles.
