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
| `testbed-hybrid-control` | Hybrid render backends: three cinematic identities (`researcher-hb04`, `operator-ops11`, `security-sec02`) in the control centre. S01 stays on Three.js (it uses `operate`, which the Blender acting library does not perform); S02 (walk with a tablet) and S03 (press, look, point) ask for Cycles. Render with `FAE_CYCLES=1 npm run fae -- render testbed-hybrid-control --quality draft`. |
| `testbed-reference-suite` | Visual and rendering baseline: five fixed frames from existing sets and identities — lab interior (S01), suited character (S02), helmet visor close-up (S03), metal and glass (S04), corridor with fog and haze (S05). Render with `npx tsx src/cli/baseline.ts testbed-reference-suite preview` (both backends, settings, timings, memory). |

Rules: original procedural content only; keep shots short (a testbed is rendered often); never reuse a film's
narration or titles.
