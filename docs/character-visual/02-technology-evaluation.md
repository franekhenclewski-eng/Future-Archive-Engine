# 2. Technology evaluation

All measurements were taken in the project's cloud container. Anything not measured is marked *(not measured)*
with the source of the statement.

## 2.1 Hardware report (measured)

| Item | Value |
|---|---|
| CPU | 4 vCPU, Intel Xeon @ 2.30 GHz |
| RAM | 15 GB |
| GPU | **none** (no `/dev/dri`, no `nvidia-smi`, no EGL/libGL in the image) |
| Disk | ~57 GB free at the start of the milestone |
| OS | Ubuntu 24.04, Linux 6.x |
| Consequences | Only CPU renderers run here: Three.js through SwiftShader, Blender Cycles (CPU). Eevee/Workbench need EGL and do not start (`Couldn't open libEGL.so.1`, observed). UE5 cannot render here at all. |

## 2.2 Options

### A. Improved Three.js (current renderer)
- **Can be fixed in Three.js:** skinned meshes (`SkinnedMesh`, glTF import), normal/roughness maps, a proper
  garment layer, foot locking. These are asset/animation problems, not renderer problems.
- **Cannot be fixed in Three.js on this hardware:** global illumination, soft area shadows, volumetric light, path
  traced glass. SwiftShader is CPU rasterisation: the current final quality already costs ~3 s/frame
  (`docs/PERFORMANCE.md`); adding shadow-mapped area lights or screen-space GI would multiply that and still not
  produce bounce light. Three.js path tracers (WebGL path tracing) need a GPU to be practical.
- **Verdict:** keep it for drafts/previews and layout; it is not the path to "cinematic stylized realism" on CPU.

### B. Blender (tested: 4.5.17 LTS, Cycles CPU)
- Headless and scriptable: `blender -b --factory-startup --python scene.py -- args` works in the container
  (tested). Python API builds bodies, rigs, suits, sets, lights and cameras procedurally — no GUI, no manual steps.
- Cycles CPU gives path-traced GI, area lights, glass, volumetrics, DOF, motion blur, OIDN denoising. AgX view
  transform for filmic tone mapping.
- Batch: one process per shot/frame range; deterministic (fixed seeds, procedural assets).
- Integration: as a **render backend** reading the same spec (shot → scene description → Blender script); or as an
  **asset stage** that exports GLB for Three.js; or both (see §2.3 and the PoC).
- Cost: free (GPL-3; output is not covered by the GPL). Download 378 MB, ~1.2 GB unpacked, outside git.
- Weakness: CPU render time (measured in the PoC, see `03-poc.md`); learning curve of the bpy API.

### C. Unreal Engine 5 (evaluated on paper, **not run**)
- Lumen/Nanite/MetaHuman/Control Rig/Sequencer/Movie Render Queue would give the best real-time quality.
- **Cannot run here:** needs a GPU. Epic's Linux requirements recommend a quad-core CPU, 32 GB RAM and a
  GeForce 2080-class GPU and warn that the Vulkan RHI needs a dedicated GPU with plenty of VRAM
  ([Linux development requirements](https://dev.epicgames.com/documentation/en-us/unreal-engine/linux-development-requirements-for-unreal-engine)).
  The container has no GPU and 15 GB RAM.
- Install: tens of GB (engine + derived data), source build or Epic account binaries; headless MRQ on Linux has
  reported Vulkan issues on cloud hosts (forum reports, no official headless guide found).
- Licence: Epic EULA. Rendered video is a "Non-Engine Product" and is generally royalty-free; the 5 % royalty
  applies to products that include engine code, above USD 1 M gross
  ([EULA](https://www.unrealengine.com/en-US/eula), [FAQ](https://www.unrealengine.com/en-US/faq)). Not a free/open
  licence; terms can change; MetaHuman has its own licence terms (not reviewed in depth).
- **Verdict:** not viable without paid GPU hardware or a cloud GPU service — both outside the current approval.

### D. Hybrid (recommended direction, see `04-architecture.md`)
- One character definition (body parameters, costume modules, identity) → **two backends**:
  Three.js for drafts/previews (fast, existing), Blender/Cycles for final picture of character shots.
- The spec stays the single source of truth; the backend is a per-shot or per-quality choice.

### E. Legal asset and animation libraries
| Source | Licence | Used | Notes |
|---|---|---|---|
| MakeHuman 1.x base mesh, targets, default skeleton + weights | **CC0 1.0** (assets; code is AGPL and not used) | Yes | Verified in `LICENSE.md` §C and every file header. Fetched by `poc/character-visual/fetch_assets.sh` → `scripts/fetch-makehuman.sh` (moved in iteration 3), sha256-pinned, ~7.8 MB, gitignored. |
| Blender | GPL-3 (tool); renders are the user's | Yes | Not redistributed. |
| Mixamo | Adobe terms, account required, not an open licence | No | Licence not verifiable for redistribution in a repository. |
| CMU motion capture | Free for use, attribution requested | No | Large; not needed for the PoC (procedural walk). Candidate later, needs approval. |
| Poly Haven (HDRIs/textures) | CC0 | No | Not needed: all materials are procedural. Candidate later. |
| MetaHuman | Epic licence, UE-bound | No | Requires UE. |

## 2.3 Structured comparison

Scores 1–5 (5 = best) **for this project on this hardware**; "UE5" scores are from documentation, not tests.

| Criterion | Three.js (current) | Three.js + new assets | Blender Cycles | UE5 | Hybrid (Three.js drafts + Blender finals) |
|---|---|---|---|---|---|
| Image quality | 2 | 3 | 4 | 5 (GPU) | 4 |
| Character realism | 1 | 3 | 4 | 5 | 4 |
| Animation | 3 | 3 | 4 | 5 | 4 |
| Materials | 2 | 3 | 5 | 5 | 5 (finals) |
| Lighting (GI, haze) | 2 | 2 | 5 | 5 | 5 (finals) |
| Camera (DOF, motion blur) | 3 | 3 | 5 | 5 | 5 |
| Speed per frame (CPU) | 5 (~0.3–3 s) | 4 | 1 (minutes) | n/a (no GPU) | 3 |
| Hardware needs | 5 | 5 | 4 (CPU, RAM) | 1 (GPU) | 4 |
| Memory | 5 | 5 | 4 | 2 | 4 |
| Automation / headless | 5 | 5 | 5 | 2 | 5 |
| Batch | 5 | 5 | 5 | 3 | 5 |
| Integration effort | 5 | 4 | 3 | 1 | 3 |
| Maintenance | 4 | 4 | 3 | 2 | 3 |
| Licence | 5 (MIT) | 5 | 5 (GPL tool, free output) | 3 (EULA) | 5 |
| Cost | 5 | 5 | 5 | 2 (GPU hardware/cloud) | 5 |
| Scalability (more films) | 5 | 5 | 2 on 4 vCPU, 4 with more cores | 4 with GPUs | 3 |
