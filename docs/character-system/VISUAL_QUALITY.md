# Character visual quality

Target: **cinematic stylized realism**. Characters should read as believable people photographed in a high-quality
science-fiction film. Passing unit tests never approves a character. Code: `src/engines/character/system/gate.ts`.

## 1. Character Visual Acceptance Gate

| Id | Criterion | Measured by | State at internal Stage 2 Part I (global stage 3) |
|---|---|---|---|
| C1 | Overall human proportions | joint-centre ratios and indices in adult ranges; later: built P0 skeleton vs representation | **automated** (proportions) |
| C2 | Anatomical plausibility | proportions now; joint limits, mass distribution, surface anatomy on built geometry | partly automated |
| C3 | Silhouette | object-ID matte in P0 and reference poses; distinctness against the production's other characters | planned |
| C4 | Geometry integrity | manifold, degenerate faces, normals, triangle budget per tier | planned |
| C5 | Clothing structure and fit | layers and regions now; body–garment penetration and gaps in reference poses | structure automated |
| C6 | Equipment placement | sockets and exclusivity now; attachment distance to the body surface | structure automated |
| C7 | Material quality | internal Stage 1 (global stage 1) presets resolve; review sheet under the reference lights | references automated; quality reviewed |
| C8 | Hands and feet | proportions; finger joint ranges; foot contact (`contact-metrics.ts`) | planned |
| C9 | Hand-prop contact and grip | hold feasibility for this hand now; per-digit gap and penetration on built hands | feasibility automated |
| C10 | Pose compatibility | reference pose set: P0, reach, sit, kneel, walk; no penetration or collapse | planned |
| C11 | Close-up quality | close-up sheet | human review |
| C12 | Lighting compatibility | internal Stage 1 reference scenes with the character | **blocked** by internal Stage 1 acceptance |
| C13 | Renderer consistency | parity suite on the character, against the known Three.js/Cycles gaps | **blocked** by internal Stage 1 J |
| C14 | Temporal consistency | shot QC + per-region stability on the figure matte | planned (needs §3) |
| C15 | Human visual review | a person reviews sheets, poses, close-ups; approval recorded (`ApprovalRecord`) | human review |

Each criterion has a status: pass, fail, not-measured, blocked or needs-review. The verdict is at best
`ready-for-review`, never "accepted". In Part I, every character is `not-ready`: the geometry and render
measurements do not exist yet, and that is reported as such (`npx tsx src/cli/character.ts check <spec>`).

The failure modes the brief lists map to criteria:

| Failure mode | Criteria |
|---|---|
| mannequin bodies, generic proportions, tubular anatomy | C1, C2, C3 |
| plastic clothing | C7 |
| clothing penetrating the body | C5 |
| floating equipment | C6 |
| poor hands and feet | C8 |
| identical silhouettes, procedural repetition | C3 |
| floating props, finger placement, hand–object penetration | C9 |
| poorly integrated helmets | C5, C6, C11 |

Poor anatomy is not to be hidden by lighting, camera or post. C1–C10 are measured under neutral reference conditions
(P0, the neutral-reference grade), not in the film's look.

## 2. Character Quality Benchmark Library (design)

A fixed set that every generator change is measured against, like the internal Stage 1 reference library:

| Axis | Values |
|---|---|
| Characters | 8–12 representative specs: both skeletal forms; height 1.55–1.95 m; lean to heavy; visible, partial and covered faces; occupations: lab, medical, industrial, security, civilian, explorer |
| Poses | P0, reach forward, sit, kneel, walk contact frame, two-handed hold |
| Camera distances | wide (full body), medium, medium close-up, close-up (head and hands) |
| Lighting | neutral reference rig; two internal Stage 1 reference scenes (lab, corridor) once internal Stage 1 lighting is accepted |
| Clothing types | single layer, layered (coat over coverall), sealed suit with helmet, civilian |
| Props | one per grasp type: tablet (palm, edge), flashlight (power), vial (precision), case (hook), analyser (two hands) |

Each entry records:
- the spec and its fingerprints;
- the generator and block versions;
- per-criterion measurements;
- a review sheet (small JPEG in `docs/`);
- the reviewer's decision.

The library gets the same `record` / `check` / `status` commands as the internal Stage 1 reference library, with limits
for silhouette, proportions and luminance per region.

## 3. Temporal consistency (planned with internal Stage 1's missing metrics)

Internal Stage 1 lacks four temporal measurements: motion blur, focus breathing, reflection stability and character
stability.
For characters:
- **character stability:** per-frame figure matte (the existing object-ID matte), and inside it the shimmer, popping
  and colour-shift measures of shot QC, restricted to the figure;
- **reflection stability:** the same, restricted to visor and helmet regions (a material-ID matte; designed);
- **focus breathing:** the sharpest-tile focus measure already in shot QC, tracked over a focus pull (needs a
  reference sequence);
- **motion blur:** needs an approved profile with motion blur before anything can be measured. Motion blur stays off.

See also the Three.js glint flicker finding ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)). Glossy visors and helmets
are exactly the surfaces it affects.

## 4. Integration with the internal Stage 1 gate

The character gate sits on top of the internal Stage 1 Visual Quality Acceptance Gate
([../ACCEPTANCE_GATE.md](../ACCEPTANCE_GATE.md)):
- C12 and C13 stay `blocked` until internal Stage 1 J is accepted. `characterGate(…, { stage1Accepted: true })` unblocks
  them only when a person has recorded that acceptance;
- C14 uses internal Stage 1 shot QC and its calibration;
- C7 uses internal Stage 1 materials only.
