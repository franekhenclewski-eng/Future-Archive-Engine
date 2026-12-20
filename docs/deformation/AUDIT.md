# Audit before code (Stage III Part III)

Stage III Part III is work inside global stage 4.

The Part III brief asks for an audit before any deformation code (§2). This document records it: how a generated body
is rigged and skinned, how each renderer skins it, how C10 is measured and judged, what Part II reads, which
conventions a deformation engine must keep, and which defects or stale statements the audit found and left in place.

The audit changed no file. The deformation engine that followed it is opt-in and disabled by default; no production
stage calls it, and production skinning is unchanged ([README.md](README.md), [FEATURE_FLAGS.md](FEATURE_FLAGS.md)).
C10, C5 and internal Stage 2 (global stage 3) are not accepted.

## Scope and method

- **Repository.** Commit `eb566ea`. The deformation engine was not registered then; only untracked drafts of its math,
  skinning and rig-export reader existed.
- **Bodies.** The three end-to-end bodies at generator 1.5.0, Blender 5.0.1, in this container:

  | body | directory under `output/_characters/` |
  | --- | --- |
  | e2e-01 | `e2e-01-standard/9acf6acdc1760cbe` |
  | e2e-02 | `e2e-02-tall-heavy/5447aa750a8690c1` |
  | e2e-03 | `e2e-03-senior-petite/6e3157821739d8bd` |

  `output/` does not survive the container. The stored numbers quoted below come from these directories; a new
  container has to regenerate them.
- **Read.** The files in the table below, the character-system and physics docs named in the findings, and the git
  history of the generator.
- **Run.**
  - Blender 5.0.1 in the background with `--factory-startup`. Stored `body.blend` files were loaded into an empty
    scene and never saved. The probes read the armature modifier, the vertex groups, the object matrices and the
    evaluated meshes.
  - The C10 baseline was rebuilt from disk. The generator's own `deformation()` on each stored `body.blend` gives
    dicts identical to `result.json` `deformation.generated` for 3 bodies × 6 poses. The reference body rebuilt from
    `request.json` gives the same counts and edge extremes as `deformation.reference`.
  - Blender's skinning was reproduced outside Blender in numpy (section 2).
  - `git status` before and after: no change.
- **Review.** An adversarial review checked the audit notes against the code and corrected several of them. Where it
  did, this document uses the correction.
- **Re-check for this document.**
  - Every line number below was re-read in the current files. None of the cited files outside the deformation engine
    is modified in the working tree.
  - Five figures were repeated on the rig exports that Part III wrote later (`output/_deformation/<character>/rig/`,
    read with `readRigExport()` in `src/engines/deformation/rig-export.ts`): the weight statistics, the label
    disagreement, the Blender DQS–LBS distance, the dressed body against the rig export, and the bone rotations. They
    are marked "rig export".

| short name | file |
| --- | --- |
| body_gen.py | `src/engines/character/generation/blender/body_gen.py` |
| generation.ts | `src/engines/character/system/generation.ts` |
| body-generation.ts | `src/pipeline/body-generation.ts` |
| appearance_gen.py | `src/engines/character/generation/blender/appearance_gen.py` |
| pose.py, identity_asset.py, acting.py | `src/engines/cycles/blender/pose.py`, `src/engines/cycles/blender/identity_asset.py`, `src/engines/cycles/blender/acting.py` |
| builder.py, costume.py, mh.py | `src/engines/cycles/blender/builder.py`, `src/engines/cycles/blender/costume.py`, `src/engines/cycles/blender/mh.py` |
| pose_source.py | `src/engines/cycles/blender/pose_source.py` |
| dq-skinning.ts, skinned.ts | `src/engines/character/runtime/dq-skinning.ts`, `src/engines/character/runtime/skinned.ts` |
| export_dressed.py | `src/engines/physics/blender/export_dressed.py` |
| dressed.ts, run.ts, fingerprint.ts, body-surface.ts, convert.ts | `src/engines/physics/garment/dressed.ts`, `src/engines/physics/garment/run.ts`, `src/engines/physics/garment/fingerprint.ts`, `src/engines/physics/garment/body-surface.ts`, `src/engines/physics/garment/convert.ts` |
| units.ts | `src/engines/physics/units.ts` |

## 1. The rig and the skin

Provider `mh-skeletal` 1.5.0 (`GENERATOR_VERSION`, body_gen.py:55; `BODY_PROVIDERS`, generation.ts:40).

| property | value | source |
| --- | --- | --- |
| mesh | MakeHuman CC0 `base.obj`, faces of group `body` only: 13,380 vertices, 13,378 faces, 26,756 triangles | body_gen.py:118-120, 437-440; rig export |
| skeleton | MakeHuman `default.mhskel`: 163 bones, one root (`root`), built parents first | body_gen.py:203-218; rig export |
| joints | mean of the joint helper vertices of the shaped base | body_gen.py:220 |
| bone roll | from the MakeHuman rotation planes (`align_roll`) | body_gen.py:464-468 |
| bone links | every bone parented with `use_connect = False`; all 163 deform; no B-bone segments; pose identity in `body.blend` | body_gen.py:470-473; Blender probe |
| vertex groups | 139 groups; 124 bones carry a non-zero weight on a body vertex | Blender probe; [TOPOLOGY_UV_DEFORMATION_READINESS.md](../character-system/TOPOLOGY_UV_DEFORMATION_READINESS.md); rig export |
| influences | at most 9 per vertex; 1,859 vertices have more than 4 | rig export (the same on e2e-01, -02 and -03) |
| weight sums | 0.954–1.063 per vertex; 1,161 vertices differ from 1 by more than 0.001; no unweighted vertex | rig export |
| armature modifier | `use_deform_preserve_volume = True` (dual quaternion skinning, DQS); vertex groups on, envelopes off, multi-modifier off, no vertex-group mask | body_gen.py:481-483; Blender probe |
| correctives | none: no shape keys, no corrective bones (no `shape_key` in body_gen.py or appearance_gen.py) | grep; Blender probe |

### Where the weights come from

- **Published weights.** MakeHuman CC0 `default_weights.mhw`, loaded at body_gen.py:223. The numpy copy `sk.W` is
  normalised per vertex (body_gen.py:234-236). It is the base of the proportioning weights, of the smoothed shoulder
  band and of the proxy weights, and it gives the C10 labels. The dict `sk.weights` keeps the raw values.
- **Rig skin.** `smoothed_skin()` (body_gen.py:330-370, settings `SKIN_SMOOTHING` at :306) replaces the weights of the
  shoulder and armpit band.
  - Only vertices that carry a shoulder bone and whose dominant bone is in the shoulder zone change: clavicle,
    shoulder01, upperarm01, upperarm02, spine01–03, breast (:302-305).
  - 20 iterations of uniform neighbour averaging, alpha 0.5. Each changed vertex keeps its 4 largest weights,
    renormalised; weights below 1e-4 are dropped (:352-362).
  - `result.json` reports 1,195 smoothed vertices on all three bodies.
  - Every other vertex keeps the raw published weight. `build_objects()` writes this dict into the vertex groups
    (:475-479). That is why the stored sums are not 1.
- **Rest-shape weights.** `REST_SMOOTHING` (body_gen.py:313-318, `rest_weights()` at :384-424) smooths a neck zone and
  a seat zone for the proportioning only (`sk.Wd`). These weights are never exported. `result.json` reports 775 neck
  and 618 seat vertices on all three bodies.
- **The same skin on every body.** The weights depend only on the topology. The rig exports of e2e-01, -02 and -03 have
  identical weight statistics. The review recomputed the weights from `default_weights.mhw` plus `smoothed_skin()` and
  found them equal to the stored vertex groups within 3.0e-8 (float32 rounding).

### Normalisation

- Blender normalises by the weight sum when it evaluates the modifier. An audit probe skinned every weight linearly in
  numpy, divided by the weight sum, and matched Blender's modifier (with preserve volume switched off in memory) to
  ≤ 4.7e-7 m.
- The glTF exports keep 4 influences per vertex. The Blender 5.0.1 exporter defaults are `export_influence_nb = 4` and
  `export_all_influences = False`; no FAE export call sets either (grep). The exporter renormalises the 4 weights, and
  three.js `GLTFLoader` calls `normalizeSkinWeights()` again (three 0.187.0).

### Labels

| label | rule | used by | source |
| --- | --- | --- | --- |
| C10 vertex label | dominant bone of the **published** normalised weights `sk.W`; `-` for a vertex with no published weight | the folded-face rotation, region and bone attribution | body_gen.py:1318; exported unchanged by `src/engines/deformation/blender/rig_tool.py` (:50) |
| C10 face bone | the most common label among the face's vertices; ties go to the alphabetically first bone | folded faces, `foldedAt`, `intersectionsAt`, regions | body_gen.py:861-866 |
| C10 region | hands (finger, metacarpal, wrist), shoulders (clavicle, shoulder01, upperarm01/02), hips (upperleg01/02, pelvis, spine05, root), other | regions only | body_gen.py:825-833 |
| dressed export `dom` | dominant bone of the vertex groups of `dressed.blend` (the rig skin as stored), ignoring `fae_hidden_by_clothes` | Part II regions | export_dressed.py:87-90 |

The C10 label and the rig skin disagree on 126 of 13,380 vertices (rig export; the review counted 136 of 13,378 faces
with a different face bone). All are in the smoothed shoulder band. The largest groups, per side: breast → spine02
(13), upperarm02 → lowerarm01 (13), upperarm01 → upperarm02 (11), spine02 → spine01 (6 in total). The count is the
same on every body, because the weights are.

### What a generated body stores

| file | written at | content |
| --- | --- | --- |
| `body.blend` | body_gen.py:1372-1376 | objects `GenBodyRig` and `GenBody` only; no material, no proxies; bind pose (the rig is reset before writing) |
| `body.glb` | body_gen.py:1368-1371 | one skin with 163 joints, the body and its head proxies (5 in the inspected files); 4 influences; vertices split at UV seams (14,517 glTF vertices for `GenBody`, [COMPATIBILITY_MATRIX.md](../character-system/COMPATIBILITY_MATRIX.md)); no morph targets |
| `result.json` | body_gen.py:1384-1398 | factors, skin and rest-weight settings, measurements, C4 integrity, `deformation.{generated, reference}`, geometry hash, timing |

- `body.glb` is in the bind pose. The export call leaves `export_rest_position_armature` at its Blender 5.0.1 default
  (`True`), so the joints are written in the rest pose. An inspected file had joint world matrix × inverse bind matrix
  equal to identity within 0.07°.
- The `body.blend` rig keeps the P0 grounding offset in `location.z`. `acting.ground_all()` moves the rig object
  (acting.py:21-33), and `pose.reset()` resets pose bones only (pose.py:55-62). Probe values: 0.00511 m (e2e-01),
  −0.00921 m (e2e-02), −0.00378 m (e2e-03). `GenBody` has identity `matrix_local` and `matrix_parent_inverse`.
- Per-pose bone transforms are stored nowhere: `body.blend` holds the rest bones, `result.json` holds bone names only,
  and the dressed export has no bones. They have to be recomputed by posing the rig in Blender. Part III exports them
  with `rig_tool.py export` ([OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)).

## 2. How production skins generated bodies

| path | what is skinned | skinning | weights | source |
| --- | --- | --- | --- | --- |
| C10 measurement (generator) | `GenBody` and the reference `RefBody` | DQS | rig skin, all influences (≤ 9) | body_gen.py:483 |
| generator head proxies | eyes, brows, lashes, teeth, tongue | DQS | barycentric blends of the body weights, clipped at 0 and renormalised | body_gen.py:1006-1018, 1066 |
| Cycles, `cast[].body` | the Suit (a copy of the body, subdivided once) and the gloves; the body itself is hidden | DQS | the body's weights, copied (the Suit's interpolated by its subdivision) | builder.py:194-216; costume.py:111-123, 247-254, 1178-1179, 1267-1269 |
| Cycles costume parts | shell pieces and parts skinned to the Suit | preserve volume not set | the Suit's weights (kept from the cut, or copied from the nearest Suit vertex) | `shell_piece()` and `skin_to_suit()`, costume.py:361-407, 877-901 |
| appearance generator | garments (`App_*`) | DQS | per garment | appearance_gen.py:682 |
| appearance generator | rigid parts (`Eq_*`) | preserve volume not set | one vertex group at weight 1.0 | appearance_gen.py:522-542 |
| Three.js, default | the meshes of the identity GLB | linear blend skinning (LBS) | 4 per vertex, renormalised | `DEFAULT_SKINNING_MODE = 'linear'`, dq-skinning.ts:23 |
| Three.js, opt-in D3 | the same | DQS | 4 per vertex | `applySkinningMode(root, 'dual-quaternion')`, dq-skinning.ts:234 |

- **Blender and Cycles.** Every Blender path that deforms the generated body's own mesh, or the Suit copied from it,
  uses preserve-volume DQS over all weights. The body has had it since generator 1.1.0, the first committed version
  of body_gen.py (commit `805c5d7`, `GENERATOR_VERSION = '1.1.0'`, `use_deform_preserve_volume = True`). The
  production MakeHuman builder sets it too (mh.py:156).
- **Three.js.** three.js `SkinnedMesh` blends 4 bone matrices per vertex. The DQS path is a material patch behind
  `applySkinningMode`. No production code calls it; outside its own file, only
  `src/engines/character/runtime/exchange-probe.ts` and `tests/dq-skinning.test.ts` import the module (grep).
- **What Three.js draws.** Three.js draws a generated body only through the identity asset `model.glb`, and only with
  `threejs.cinematicIdentities` or `FAE_CINEMATIC_IDENTITIES=1` (`src/pipeline/identity-models.ts`, :31-33). The
  asset is built by the Blender builder, which dresses the body in the Suit and hides the body (costume.py:113, 254).
  The identity GLB inspected in the audit held the Suit and costume parts and no bare body mesh. Its joints are
  exported in P0 (`export_rest_position_armature=False`, identity_asset.py:201-202).
- **So the production skinning mode depends on the renderer:** DQS over all weights in Blender and Cycles, LBS over 4
  weights in Three.js.

### How far apart the modes are

Blender's own DQS against Blender's own LBS, both over all weights, generated body (rig export: `rig_tool.py` reads the
evaluated mesh with preserve volume on and off). Per-vertex distance in mm, maximum / 99th percentile (the sorted value
at index ⌊0.99 (n − 1)⌋; linear interpolation gives up to 0.06 mm more):

| pose | e2e-01 | e2e-02 | e2e-03 |
| --- | --- | --- | --- |
| P0 | 4.50 / 3.11 | 6.39 / 4.21 | 3.83 / 2.36 |
| stand | 4.16 / 2.31 | 5.96 / 3.34 | 3.59 / 2.12 |
| walk | 5.24 / 3.41 | 7.16 / 4.70 | 4.42 / 2.74 |
| sit | 21.68 / 13.79 | 24.12 / 15.01 | 19.07 / 13.00 |
| reach | 24.83 / 12.96 | 30.42 / 15.52 | 18.75 / 8.82 |
| overhead | 51.90 / 19.68 | 69.17 / 24.39 | 35.03 / 13.48 |

Three.js against Blender's DQS on the same three bodies, p99 / max in mm, was measured in internal Stage 2
([SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md), lines 145-149): linear 3.93–6.45 / 10.8–17.4,
opt-in DQS 1.01–1.31 / 10.8–16.7. The maximum stays because 4 influences are kept.

### Reproducing Blender's skinning outside Blender (audit probe, numpy, 3 bodies × 6 C10 poses)

| variant | agreement with Blender's evaluated mesh |
| --- | --- |
| LBS over all weights, divided by the weight sum, deform matrix = pose matrix × `matrix_local`⁻¹ | ≤ 4.7e-7 m (float32 rounding) |
| textbook rigid DQS over all weights, in vertex-group order, sign aligned to the running sum | ≤ 5.8e-7 m on e2e-01 and e2e-03; up to 4.9e-5 m on e2e-02 |
| the same with Blender's scale branch modelled | 1.0e-5 m on e2e-02 |

- The e2e-02 residual sits on forearm and shoulder bones whose float32 matrices are not quite orthonormal (posed
  singular values 1 ± 2.3e-5, rest `matrix_local` 1 ± 3.4e-5).
- No sign flip occurred in any of the 18 body × pose runs, so running-sum and largest-weight sign alignment cannot be
  told apart on the C10 poses.
- Bit-exact reproduction of Blender's DQS: NOT VERIFIED. Blender's C source is not in the repository.
- `src/engines/character/generation/blender/skinning_compare.py` compares variants through Blender's own modifier; it
  is not an outside-Blender reproduction.
- What the engine does with this: [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md), [ADR-016](adr/ADR-016-skinning.md).

## 3. How C10 is measured and judged

### Where

| step | code |
| --- | --- |
| reference body: the shaped base (targets and stature) with no per-segment proportioning, `sk.deform(B0, {}, {})` | body_gen.py:1313 |
| reference rig and body: the same rig skin, the same DQS modifier | body_gen.py:1314 |
| C10 labels | body_gen.py:1318 |
| measure the reference, then the generated body | `deformation()`, body_gen.py:839-913; called at :1319 and :1331 |
| stored | `result.json` `deformation.{generated, reference}` |
| judged | `c10Checks()`, generation.ts:442-476; tolerance `DEFORMATION_TOLERANCE = { edge: 0.15 }`, :378; called by `judge()`, body-generation.ts:57-60 |
| enforced | `character generate` exits 1 on a C10 failure (`src/cli/character.ts`, :305); a production only warns ("reported, not refused", `src/pipeline/generated-bodies.ts`, :36) |

Both rigs are built at the origin and measured before `ground_all()` (body_gen.py:1314-1331). `world_verts()` applies
`matrix_world` (:490-497), which is the identity there, so C10 positions are armature-space positions.

### Poses

`C10_POSES` (body_gen.py:822; mirrored in generation.ts:375). Each pose starts from `pose.reset()`, the bind pose, not
from P0 (body_gen.py:871-875). No grounding: the measures do not change under rigid motion.

| pose | what the code does | source |
| --- | --- | --- |
| P0 | `reference_pose()`: `identity_asset.reference_pose` (arm, wrist and finger bones aimed straight down, forearm twisted palm to thigh, leg bones straight down), then each `upperarm01` turned out 6° about the front axis (since 1.5.0, decision D1) | body_gen.py:65-73; identity_asset.py:50-71 |
| stand | `arms_down` both sides, `relax_hand`, `contrapposto('R')` | body_gen.py:771-775 |
| walk | left thigh aimed 25° forward, left shin 5° forward; right thigh 12° back, right shin 40° back; left arm swung back, right arm forward (`back` ±0.35) | body_gen.py:778-793 |
| sit | thighs aimed (0, −1, −0.08), shins (0, 0.05, −1), arms down; pelvis and spine unchanged | body_gen.py:796-803 |
| reach | right upper arm aimed (−0.12, −1, 0.05), right forearm (−0.05, −1, 0.1); left arm down | body_gen.py:806-812 |
| overhead | right upper arm and forearm aimed (−0.25, −0.1, 1); left arm down | body_gen.py:815-819 |

### The four checks per pose

Each body is compared with its **own** bind pose; then the generated body's number is compared with the reference's.
6 poses × 4 checks = 24 checks. A pose missing from either body fails as `<pose>.measured`.

| check | measure | passes when |
| --- | --- | --- |
| `foldedFaces` | faces whose posed normal is more than 90° from the expected normal. Expected = bind normal rotated by the face bone's rotation, the normalised 3×3 of `pose.matrix × matrix_local⁻¹`; a face labelled `-` keeps its bind normal. Normals are unnormalised fan cross products. | generated ≤ reference |
| `newIntersections` | triangle pairs that intersect in the pose and not in the same body's bind pose; pairs that share a vertex index are dropped | generated ≤ reference |
| `edgeMin` | smallest ratio posed length ÷ bind length over every edge of the body | generated ≥ reference × 0.85 |
| `edgeMax` | largest such ratio | generated ≤ reference × 1.15 |

Sources: body_gen.py:843-844 (bind lengths), 846-852 (normals), 854-856 (pairs), 858-859 (bind normals and pairs),
878-890 (per pose); generation.ts:452-473 (rules).

- **Only counts are compared,** not which pairs or faces. Pairs present in the bind pose and pairs removed by the pose
  are ignored; bind-pose pairs are C4's subject.
- **Intersection test.** `BVHTree.FromPolygons(…, all_triangles=True, epsilon=0.0)` and `tree.overlap(tree)`, keeping
  `a < b`. Observed in Blender 5.0.1 on small synthetic cases (the callback was not read in Blender's source): bounding
  boxes that overlap without contact are not reported, crossing triangles are, a vertex lying on a face is, and
  coplanar overlapping triangles are not. A fold around a single shared vertex is removed by the shared-index filter.
  Coordinates are Blender float32.
- **Regions are diagnostic.** `c10Checks` never reads `regions`. A region's `newIntersections` counts a pair in every
  region either triangle belongs to (body_gen.py:901), so region counts add up to more than the total: e2e-03 stand has
  302 + 42 + 84 + 84 = 512 against a total of 386.
- **Other stored fields.** `worstEdges` (4 edges with their bone labels), `maxNormalDeviationDeg`, `foldedAt` (up to 8
  bones) and `intersectionsAt` (the 6 most frequent bone pairs) (body_gen.py:902-910). None stores vertex indices or bone
  transforms. Nothing reads them (section 6).
- **History.** `deformation()` and `c10Checks()` were introduced in commit `65c26f7` (generator 1.2.0). `git log -L`
  shows no later change to `c10Checks()`. `deformation()` changed once, in `d66529c` (generator 1.5.0, D1): P0 became
  the generator's own `reference_pose()` with the 6° turn.
- **Tests before Part III.** No test called `c10Checks()`, and no test runs `deformation()` in Blender. `tests/body-generation.test.ts` covers `judge()` for C1 and C4 only. Part III added
  `tests/deformation-c10.test.ts`, which calls `c10Checks()`.

### Baseline (generator 1.5.0, Blender 5.0.1, stored `result.json`)

| body | checks passed | failing checks: generated (reference) |
| --- | --- | --- |
| e2e-01 | 18/24 | `newIntersections`: stand 271 (265), walk 267 (265), sit 335 (325), reach 223 (220), overhead 221 (218); `foldedFaces` sit 11 (9) |
| e2e-02 | 20/24 | `edgeMax`: P0 3.7069 (3.0671), walk 5.2566 (4.254), sit 10.71 (8.35); `edgeMin` sit 0.1277 (0.1696) |
| e2e-03 | 18/24 | `newIntersections`: P0 666 (559), stand 386 (260), walk 336 (260), sit 404 (302), reach 259 (217), overhead 257 (215) |

What the audit found about these failures, before any code (per-failure detail: [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)):

- **The joint transforms are the same.** The rotation of every bone's deform matrix is equal in the generated and the
  reference rig, in every C10 pose, within 0.0004° (rig export, all 163 bones, 3 bodies). Proportioning keeps each
  bone's direction except under the foot's vertical scale (`transforms()`, body_gen.py:243-263), which no C10 pose
  turns, and the pose functions aim bones at fixed directions. The failures come from different geometry under the
  same skin and the same rotations.
- **e2e-02 edges.** In the three `edgeMax` failures the posed edge is within about 3 % of the reference's posed length,
  but its bind length is 20–21 % shorter: proportioning compresses the seat zone. The ratio to the body's own bind
  length fails, not the posed shape.
- **Intersections are not only arm–torso.** The excess pairs are mostly upperarm02 against spine01 (e2e-01) or spine02
  (e2e-03), but on e2e-03 stand 42 of the 126 excess pairs are right-hand fingers against the right thigh
  (finger5-2.R / upperleg01.R +28, finger5-3.R / upperleg01.R +14), and e2e-03 P0 has finger1-2.R / metacarpal1.R 65
  against 64. The review corrected an earlier note that said finger counts were identical.
- **The hands dominate the counts.** On e2e-01 P0, 376 of the 386 new pairs touch a hand face (`regions.hands`).
- **The edge checks take one extreme edge** of the whole body, so a single short edge decides them.

### Scores count checks

"18/24" and "20/24" count checks (6 poses × 4), as the e2e report prints them ("… checks",
`src/pipeline/character-e2e.ts`, :180). Several docs call them poses (section 6).

## 4. What Part II exports and how its body relates to the rig export

### The dressed export `fae.physics.dressed-poses/1`

- Schema `DRESSED_SCHEMA` and Zod checks in dressed.ts (:13-58). `parseDressed()` requires `nb × 3` body positions in
  every pose and positions for every item in every pose (:63-72).
- Written by export_dressed.py from an appearance's `dressed.blend` (`npm run physics -- dressed`). The `.blend` is not
  saved.
- Poses (export_dressed.py:37-38): `bind` (`pose.reset`, the rest pose), `stand`, `walk`, `sit`, `reach`, `overhead`
  (the C10 pose functions), and `present` (`reference_pose`, the same pose as C10's `P0`).
- Body fields: `tris` (26,756 triangles), `positions` per pose as flat xyz, `dom` (labels above), `visible` (skin not
  hidden by the clothes mask, :91-97). `units` is `"m, rig space, Z up"` (:146).
- Positions are the evaluated mesh's object-local coordinates (`v.co`, :50-56), after the clothes MASK modifier is
  switched off (:45-47). `GenBody` has an identity `matrix_local`, so this is rig space; the rig's `location.z` is not
  included.
- Positions are rounded to 1e-5 m (`flat()`, :82-83).
- **Not in the format:** skin weights, normals, tangents, bones, rest matrices, per-pose bone matrices.

### Body positions against the rig export

All five dressed exports in `output/_physics/dressed/` (e2e-01, e2e-01-field, e2e-01-helmet, e2e-02, e2e-03) were
compared with the rig export of the matching body (rig export):

| quantity | result |
| --- | --- |
| vertex count | 13,380 in both |
| bind | equal to the rig export's bind positions within 0.005 mm per coordinate |
| stand, walk, sit, reach, overhead | equal to the rig export's Blender DQS positions of the same pose within 0.005 mm per coordinate |
| present | equal to the rig export's Blender DQS positions of `P0` within 0.005 mm per coordinate |

- 0.005 mm is half the export's 1e-5 m rounding step. The largest per-vertex distance is 0.0086 mm, inside the
  0.009 mm that [ADR-021](adr/ADR-021-part2-gating.md) quotes. The vertex order is the same: the comparison is index by
  index.
- So C10, `body.blend`, the rig export and the Part II input share one 13,380-vertex order and one skinning (Blender
  DQS over the rig skin). The appearance build adds no change to the body shape.
- Frames differ only by the rig offset: C10 and the rig export measure with the rig at the origin; the dressed export
  is rig-local. This matters only when absolute positions are compared with a grounded scene.

### How Part II reads the body

- Every consumer reads `d.body.positions[pose]`: the fit (run.ts:105), the equipment-seating layers (run.ts:107), the
  contact measurement (`measurePose()`, `src/engines/physics/garment/measure.ts`, :98), the fingerprint (run.ts:158).
- `BodySurface.update()` copies positions, refits the BVH and recomputes normals (body-surface.ts:55-60). Normals are
  never read from a file.
- The pose fingerprint hashes the posed body positions as float64 bit patterns (fingerprint.ts:90, `hashNumbers` at
  :21-25). The bind positions are in the system fingerprint (fingerprint.ts:64). A changed posed body therefore changes
  that pose's fingerprint; a changed bind changes the system fingerprint.
- The Part I character proxies used by `npm run physics -- feet` are built from the `body.glb` skeleton and the girths
  in `report.json` (`loadCharacter()`, `src/engines/physics/character-run.ts`, :50-58), not from skin positions. A skin
  corrective does not reach them.
- The committed Part II registry has exactly two C5 failures after the fit:
  `e2e-02:female_sportsuit01.under.male_worksuit01.sit` and `e2e-03:female_casualsuit01.reach.pokeThrough`
  (`tests/physics-garment-regressions.test.ts`, :83).

How Part III feeds corrected skin into this without changing Part II: [PART2_INTEGRATION.md](PART2_INTEGRATION.md).

## 5. Conventions

| data | space | up / forward | units | matrices | source |
| --- | --- | --- | --- | --- | --- |
| MakeHuman `base.obj` | model | Y up, facing +Z | decimetres | — | converted at body_gen.py:189-190 |
| generator, `body.blend`, C10 | armature space (rig at the origin during C10) | +Z up, facing −Y | m | Blender `Matrix`, rows | body_gen.py:189-190, 490-497 |
| rig export | armature space; `rigWorld` identity | +Z up, facing −Y | m | row-major 4×4, float64 copies of Blender's float32 values | `src/engines/deformation/blender/rig_tool.py`; `SkinRig`, `src/engines/deformation/skinning.ts` |
| dressed export | rig space (object-local) | Z up | m, rounded to 1e-5 | none | export_dressed.py:82-83, 146 |
| garment result | rig space | +Z up, forward −Y | m | none | run.ts:36, 193; [CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md) |
| glTF, Three.js | model / world | +Y up | m | column-major (`Matrix4.elements`) | skinned.ts:281-284; pose_source.py:37-38 |
| physics Part I specs | world | +Y up | SI | quaternions x, y, z, w | units.ts:8-9, 31-32 |
| character representation sockets | character frame | +Y up, +Z forward, +X the character's left | m | — | `src/engines/character/system/representation.ts`, :8-9 |
| deformation engine output | armature space | +Z up, forward −Y, right-handed | m | row-major | `DEFORMATION_FRAME`, `src/engines/deformation/contracts.ts`; [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md) |

- **Axis mapping.** Y-up to Z-up is (x, y, z) → (x, −z, y) (`toZUp`, units.ts:40-43; matrix `C`, pose_source.py:34).
  `toRenderer()` converts a garment result for three.js only at that boundary (convert.ts).
- **Bone frames.** Rest matrices are `bone.matrix_local` in armature space; the deform matrix of bone *b* is
  pose matrix × rest⁻¹ (body_gen.py:882 for the C10 rotation). Bone roll comes from the MakeHuman rotation planes, so
  bone frames are not glTF's: a glTF bone's frame differs from its Blender frame by a constant rotation K_b per bone,
  measured in P0 (pose_source.py:15-19). three.js code treats glTF bones as pointing +Y (skinned.ts:273).
- **Bone names.** The 163 MakeHuman names keep their dots in Blender and in the glTF JSON (`wrist.L`). `GLTFLoader`
  strips the dots (`wristL`); `pose_source.sanitize()` (pose_source.py:42) and `boneKey` (skinned.ts:103) apply the same
  sanitising to a Blender name to match it.
- **Reference poses.** Three poses are in use and must not be mixed:

  | pose | what | used by |
  | --- | --- | --- |
  | bind (rest) | the armature rest pose; `pose.reset()` | `body.blend`, `body.glb`, rig export bind, dressed `bind`, every C10 pose starts here |
  | P0 (straight down) | `identity_asset.reference_pose` | production identity GLB joints (identity_asset.py:201-202); production identity assets keep it (body_gen.py:59-64) |
  | P0 v2 (+6°) | `body_gen.reference_pose` | C10 `P0`, dressed `present`, generator measurements since 1.5.0 |

- **Precision.** Blender meshes and matrices are float32; the generator's numpy work is float64 and is checked against
  the Blender mesh to 1e-6 m (body_gen.py:1349-1354). The geometry hash rounds positions to 1e-5 m (body_gen.py:918);
  the dressed export rounds to 1e-5 m.
- **Vertex identity.** glTF splits vertices at UV seams (13,380 → 14,517 for `GenBody`) and reorders them. Only the
  Blender vertex order is shared by C10, `body.blend`, the rig export and the dressed export.

## 6. Findings left unchanged by Part III

Defects and stale statements the audit found. Part III changed none of them: the C10 measure must stay as it is
([ADR-019](adr/ADR-019-c10-methodology.md)), and the others are outside its scope. Each entry was confirmed by the
review or by reading the file and line given, in the current file.

| # | where | what it says or does | what is true | checked |
| --- | --- | --- | --- | --- |
| 1 | body_gen.py:1338-1341 (comment) | the P0 artefact comes from "linear blend skinning with the default weights" and "P0 aims the arms straight down" | P0 is posed through the DQS modifier (:483) with the smoothed rig skin (:1301, :1326); since 1.5.0 P0 turns the upper arms out 6° (:65-73) | review; reading |
| 2 | body_gen.py:27 (docstring) | "body.glb (skinned, P0, proxies included)" | `body.glb` is in the bind pose: the export at :1370-1371 keeps the exporter's default `export_rest_position_armature = True`; an inspected file confirmed it | reading; Blender 5.0.1 exporter default; inspection |
| 3 | [DEFORMATION.md](../character-system/DEFORMATION.md):21 | P0 is "arms straight down; `identity_asset.reference_pose`" | C10's P0 is `body_gen.reference_pose`, with the 6° turn, since 1.5.0 (body_gen.py:65-73, 872-873) | review; reading |
| 4 | DEFORMATION.md:23 | walk: "the other extended 15°, the trailing knee bent 30°" | the code aims the right thigh 12° and the right shin 40° behind the vertical (body_gen.py:785-789) | reading |
| 5 | DEFORMATION.md:26 | overhead: "both arms raised above the head" | only the right arm is raised; the left arm is down (body_gen.py:815-819) | reading |
| 6 | DEFORMATION.md:30 | C10 records "the six worst edges" | C10 records four (`worstEdges`, body_gen.py:905); six is C4's `integrity()` (:733) | reading |
| 7 | [C10_DEFORMATION_IMPROVEMENTS.md](../character-system/C10_DEFORMATION_IMPROVEMENTS.md):108-110 | the failures "come from linear blend skinning without volume correction" | C10 is measured with DQS (body_gen.py:483), as [STAGE3_DEPENDENCIES.md](../character-system/STAGE3_DEPENDENCIES.md):39-40 says | review; reading |
| 8 | units.ts:8-9 | "+Y up … nothing inside FAE stores Z-up data" | the dressed export is Z up (export_dressed.py:146), the garment result is +Z up (run.ts:36, 193), and so is the deformation output | review; reading |
| 9 | `result.json`, per pose (body_gen.py:905-909) | writes `worstEdges`, `foldedAt`, `intersectionsAt` | nothing in `src` or `tests` reads them; `PoseDeformation` (generation.ts:358-366) declares `foldedAt` and `intersectionsAt` but not `worstEdges`; the Part III mirror does not read them either | review; grep |
| 10 | body_gen.py:1318 | C10 labels are the argmax of the published weights | the body is deformed with the smoothed rig skin; 126 vertices are labelled differently from the skin that moves them (section 1). Labels choose the folded-face rotation and the region and bone attribution; the intersection total and the edge extremes do not use them. Kept because C10 must not change | review; rig export |
| 11 | appearance_gen.py:522-542 | rigid parts `Eq_*` do not set preserve volume | not a defect: each part has one vertex group at weight 1.0, so the setting has no effect. Listed because an audit note flagged it | review; reading |
| 12 | generation.ts:13 (header) | "One exists: `mh-skeletal@1.1.1`" | the provider version is 1.5.0 (generation.ts:40; body_gen.py:55) | reading |
| 13 | [BLENDER_GENERATION_PIPELINE.md](../character-system/BLENDER_GENERATION_PIPELINE.md):23 | the cache skips "when `report.json` has the same request hash …" | the code reads `result.json` (body-generation.ts:87-93) | review; reading |
| 14 | STAGE3_DEPENDENCIES.md:33; [STAGE2_HANDOVER_RECONCILIATION.md](../physics/STAGE2_HANDOVER_RECONCILIATION.md):48 | e2e-03 P0 new intersections "1706 vs 1574" | those are generator 1.4.0 values; the stored 1.5.0 result has 666 against 559 | stored `result.json` of both versions |
| 15 | [STAGE2_QUALITY_GATE_STATUS.md](../character-system/STAGE2_QUALITY_GATE_STATUS.md):74; STAGE2_HANDOVER_RECONCILIATION.md:28, 143; [PART2_REGRESSION_REPORT.md](../physics/PART2_REGRESSION_REPORT.md):251; [STAGE2_ACCEPTANCE_CHECKLIST.md](../character-system/STAGE2_ACCEPTANCE_CHECKLIST.md):72 | C10 "18/24 poses" | 18/24 counts checks (6 poses × 4); the e2e report says checks (character-e2e.ts:180) | reading |
| 16 | STAGE3_DEPENDENCIES.md:45 | `tests/body-generation.test.ts` covers "C10 judging against the reference" | that file has no C10 test; it covers `judge()` for C1 and C4 | grep |
| 17 | `src/engines/character/system/gate.ts`, :35 | C10 method: "reference pose set (P0, reach, sit, kneel, walk) … (planned)" | the measured set is P0, stand, walk, sit, reach, overhead; there is no kneel, and it is implemented | reading |

## Not verified

- Bit-exact equality with Blender's DQS: not verified (section 2). The engine's own agreement is in
  [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md).
- Blender's triangle–triangle overlap callback: behaviour observed, source not read.
- Computing the C10 pose matrices outside Blender (re-implementing `pose.aim`, `pose.rot` and the pose chain): not
  attempted. Part III takes the posed bone matrices from Blender through the rig export.
- Whether skin deformation contributes to the Part II `contactInside` regressions: not covered by the audit.
- Equality across machines: not tested. Every number here comes from one container (Blender 5.0.1, linux-x64).
