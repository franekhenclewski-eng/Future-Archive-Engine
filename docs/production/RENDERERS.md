# Renderers: the Part VI record (Three.js and Cycles on Blender 5.0.1)

The closing record of the renderer evaluation (brief §4.3–§4.6): which backend produces the films, what each backend
is for, what must match between them and what may differ, what they cost, which effects are worth their cost, what
cannot be done here, and how a further backend would be added. Every number names the run that produced it
([§10](#10-runs-fingerprints-and-how-to-re-check)); the instrument that runs the comparisons is described in
[RENDERER_COMPARISON.md](RENDERER_COMPARISON.md).

**Labels.** *measured*: a run on this machine at the commit given in §10. *Agent inspection*: an image opened and
described by the agent that ran it; it is never the owner's visual acceptance, which is outstanding for every image on
this page. *Theoretical*: follows from documented requirements, not run. Every Three.js number is a **SwiftShader**
number (Chromium's CPU rasteriser; the machine has no GPU). Every Cycles number is **CPU Cycles on Blender 5.0.1**
unless a column says 4.5.17.

## 1. Selected production backend

**Three.js (r187) is the production backend.** `config/render.json` sets `backends.default: "threejs"`; every shot of
ARCHIVE 001–003 renders in it. **Cycles (Blender 5.0.1, CPU)** is a second backend that a shot asks for with
`shot.render.backend: "cycles"`, behind a feature flag that is off (`backends.cycles.enabled: false`; `FAE_CYCLES=1`
for one session). Nothing in Part VI changes either default (PLAN rule 7: no `config/render.json` value, quality tier
or flag changes).

Why it stays so (measured below; the full selection matrix is
[engine-evaluation/README.md](../engine-evaluation/README.md) §4): on this machine a final-tier Three.js frame costs
seconds (§5) and a production-profile Cycles frame minutes, so a 40 s film is about an hour in Three.js and days in
Cycles. Cycles is the quality ceiling for the shots Three.js cannot draw faithfully (many shadowing lights, glass,
dense media: §4, §6), and it is used for those shots, per shot, when a production opts in.

## 2. Role of each backend

**The Three.js runtime resolves the scene for every backend.** It loads the shot, evaluates the camera, lights,
characters, poses and look per frame (`FAE.sample`) and exports the set (`FAE.exportSet`); the scene contract it
writes (`src/core/scene-contract.ts`, built by `src/engines/cycles/contract.ts`) is the only input of the Blender
adapter. Every Cycles frame in this record was resolved this way. A further backend would read the same contract
(§8).

| Candidate role (brief §4.3) | Three.js | Command that performs it | Run here | Finding |
|---|---|---|---|---|
| Interactive previews | not provided: the runtime runs headless in Chromium and has no viewer; a still takes 0.5–4 s (§5) | — | — | the nearest is a look-dev still (next rows) |
| Real-time scene inspection | provided per frame, not in real time: `RuntimeSession.inspect` reports what the camera sees of each character (framing QC, preflight) | `npm run fae -- framing <id> --shot S01,S07` | M10c | (pending) |
| Lightweight visualization | the draft tier (360×640, no AO, no DOF) | `npm run fae -- stills <id> S07:1 S08:1 --quality draft` | M10b | (pending) |
| Character and asset previews | procedural characters, or the shared identity model (`FAE_CINEMATIC_IDENTITIES=1`) beside the Cycles build | `npx tsx src/cli/lookdev-cycles.ts <id> <quality> S01:1` (third panel: the shared model) | M6 | (pending) |
| Shot composition | look-dev stills and the exposure preview | `npx tsx src/cli/lookdev.ts <id> preview S01:1 S07:1`; `npm run fae -- exposure <id> --quality draft` | M10a, M10d | (pending) |
| Material previews | the same material specification drawn by both backends | `npx tsx src/cli/parity.ts testbed-material-parity preview` (material and renderer pairs) | M2 | (pending) |
| Debug visualization | object-ID mattes, shadow plates, one light group at a time, the additive effects removed | `parity` matte overlay; `lookref --lights=…` solo groups | M1, M3 | (pending) |
| Production review | the production renderer: every tier of every film, and the preview and poster of each registered version | `npm run fae -- produce <id> --quality preview` | not here (the rehearsals Q1, Q6 and scenario runs of X19) | — |

Cycles' role: the per-shot quality backend (opt-in), the reference for light transport in the comparison suite
(parity, lookref, reference library), and the builder of the shared identity models that Three.js draws
(`identity_asset.py`). It never renders an ARCHIVE shot.

## 3. What must match and what may differ

(pending: filled from the renderer-compare summary of M13.)

## 4. Known differences

### 4.1 Known parity gaps

(pending)

## 5. Performance

(pending)

## 6. Image quality: contribution, cost and decision per effect

(pending)

## 7. Limitations

What cannot be done here, or is not done by either backend (the full list is
[../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md); the items below are the renderer ones that bound this record):

- **No GPU.** Every Three.js frame is SwiftShader and every Cycles frame CPU (4 vCPU). GPU numbers are assumptions
  (§8); a final-tier Cycles film is days here (§5), so no film is rendered in Cycles and the Cycles measurements are
  stills and short frame ranges at reduced profiles.
- **No interactive viewer.** The Three.js runtime is headless; "real-time" in this record means per-frame inspection
  (§2), never an interactive session.
- **Shading that Three.js does not have:** no bounce light, an unoccluded ambient unless a set opts in
  (`look.ambientOcclusion`), non-physical light falloff unless `look.falloff: "physical@1.0.0"`, no in-scattering in
  media (the fog colour is a constant), no refraction of objects behind other glass and no caustics, rect lights that
  cannot shadow, no subsurface scattering (in either backend), no motion blur, GTAO only at the final tier.
- **What Cycles does not get from the contract:** the S10 exterior sky dome is not exported; the sets' additive haze
  cones, glow sprites and particles are Three.js only; per-frame post controls (`post.flash`, `post.glitch`,
  `post.fade`) are not applied to Cycles frames; no image-based lighting from an HDRI and no light linking in the
  contract (neither backend uses them).
- **Hair is not compared.** Production characters wear catalogue hair cards; the hair system is not used by any
  production workflow, and no hair appears in a parity pair.
- **Visual acceptance is outstanding.** Every image description here is agent inspection; the owner's acceptance of
  the Blender 5.0.1 look (brief §4.6) has not been given.
- **The ratios are SwiftShader against CPU Cycles at reduced profiles.** A different rasteriser (a GPU WebGL driver)
  could move Three.js values by small amounts (MSAA resolve, texture filtering); nothing here measures that.

## 8. Future migration and extension

- **A further backend plugs in behind the render-backend interface** (package X16 of Part VI and its decision record
  ADR-046, integrated separately from this record): it reads the same scene contract,
  declares its capabilities, and the run, the scheduler, the frame persistence, the encode, QC, catalogue and delivery
  stay as they are. The stub-backend conformance test of that package is the evidence that no orchestration code has
  to change.
- **Cycles on a GPU** is the first and cheapest step up (theoretical here: no GPU on this machine, and renting one is a
  paid service that needs the owner's approval). The adapter already selects a GPU device when one is present
  (`cycles.device: "auto"` in `config/render.json`); the same commands (`cycles-sampling`, `lookdev-cycles`, `baseline`, `parity`) would measure
  it. `config/render-benchmarks.json` keeps a GPU speed-up of 10× as a labelled assumption, not a measurement.
- **Unreal Engine 5 or NVIDIA Omniverse** (paper evaluation only; neither can run here, both need a GPU, Unreal's
  licence has a revenue threshold): either would be an adapter from the scene contract, as Blender is. The natural
  interchange for Omniverse is OpenUSD; the mapping (set objects to prims, lights to UsdLux, the PBR presets to
  UsdPreviewSurface, identity models to UsdSkel) is in [../HYBRID_ARCHITECTURE.md](../HYBRID_ARCHITECTURE.md). Neither is
  proposed: the brief authorises the extensibility, not a migration or a paid dependency.
- **Migrating the films to Cycles** is not proposed: it would change the backend of ARCHIVE 001–003 (protected), and a
  final-tier Cycles film costs days on this machine (§5).
- **What would make a Three.js gap closable without a new backend** is listed per gap in §4 and
  [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md) (opt-in ambient occlusion per set, the physical falloff model, the
  in-scattering pass). Each is opt-in; activating one for new productions is the owner's decision after its QC gate.

## 9. What was inspected

(pending)

## 10. Runs, fingerprints and how to re-check

### 10.1 Runs

(pending)
