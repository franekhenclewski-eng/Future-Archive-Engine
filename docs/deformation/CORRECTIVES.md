# Corrective stack (Stage III Parts III–VI)

Stage III Parts III–VI are work inside global stage 4.

The deformation engine deforms a body in two steps: skinning, then a stack of correctives applied in order. This
document describes the three correctives the code implements, as the code implements them: what each one corrects,
its algorithm, its options and their defaults, its guards, its diagnostics, its determinism, its cost and its
limitations. It reports no measured results of its own. It quotes two: why `skin-contact` holds its edge ratio range
per body part, from [ADR-017](adr/ADR-017-solver-correctives.md), and the `guardViolations` of `tension-relax` in the
stored C10 runs, from [benchmarks/c10.json](benchmarks/c10.json). Results are in
[C10_DIAGNOSIS.md](C10_DIAGNOSIS.md),
[MORPHOLOGY.md](MORPHOLOGY.md), [POSE_SPACE.md](POSE_SPACE.md), [TEMPORAL.md](TEMPORAL.md) and
[PART2_INTEGRATION.md](PART2_INTEGRATION.md).

**Part VI (engine 0.6.0).** The default stack has four stages and never moves the head
([ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md); section "The default stack of engine 0.6.0" below). On a
track the corrections are solved at whole frames and, since engine 0.7.0, may change only within a budget of the
motion of the skin near each vertex ([ADR-052](adr/ADR-052-correction-within-a-budget-of-the-motion.md), [TEMPORAL.md
§12](TEMPORAL.md)). Solving every pose on its own is an option.

**Part IV.** The default stack until engine 0.5.0 was `tension-relax` 2.0.0 then `skin-contact` 2.0.0: the same
purposes as 1.0.0 without the yes-or-no decisions that made 1.0.0 jump between neighbouring poses
([TEMPORAL.md §8](TEMPORAL.md)). Unless a paragraph says otherwise, "the default stack" in the sections on Part III and
Part IV means the one of its time. The sections on the 1.0.0
correctives below describe 1.0.0, which stays selectable by version; the 2.0.0 versions and `joint-volume` are
described in "Part IV correctives" near the end, and in full in their source headers.

The engine is opt-in and disabled by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). No production stage calls it,
and production skinning is unchanged. C10, C5 and internal Stage 2 (global stage 3) are not accepted or resolved by
anything described here.

- Code: `src/engines/deformation/deform.ts` (`CORRECTIVES`, `DEFAULT_CORRECTIVES`, `deformationConfig`,
  `resolvedOptions`, `prepareBody`, `faceRotations`, `deformPose`),
  `src/engines/deformation/correctives/tension-relax.ts`, `src/engines/deformation/correctives/contact.ts`,
  `src/engines/deformation/correctives/pose-space.ts`, `src/engines/deformation/topology.ts` (`BODY_PARTS`,
  `partOfBone`, `meshTopology`, `umbrellaLaplacian`), `src/engines/deformation/tri-intersect.ts`,
  `src/engines/deformation/rbf.ts`, `src/engines/deformation/fk.ts`, `src/cli/deformation.ts`.
- Tests: `tests/deformation-engine.test.ts`, describes "deformation engine: geometry and correctives",
  "deformation engine: kinematics and RBF" and "deformation engine: pose-space model files". `tests/deformation-c10.test.ts` needs a rig export of a generated body and
  is skipped where none exists, which includes CI.
- Decision records: [adr/ADR-017-solver-correctives.md](adr/ADR-017-solver-correctives.md) (tension relaxation and
  skin contact), [adr/ADR-018-pose-space.md](adr/ADR-018-pose-space.md) (pose-space correctives),
  [adr/ADR-022-anatomy-and-soft-tissue.md](adr/ADR-022-anatomy-and-soft-tissue.md) (joint correction and soft tissue
  as space constraints on the skin, no muscle simulation).

## The stack

`deformPose()` skins the pose with the configuration's skinning mode, then runs every enabled corrective of
`config.correctives` in list order. Each corrective receives the positions the one before it returned (the skinned
positions for the first) and returns new positions.

```
bind ─skinning─▶ skinned ─tension-relax─▶ ─tension-relax─▶ ─joint-volume─▶ ─skin-contact─▶ deformed
                          hips, shoulders    thumb             shoulder        contacts
```

| id | version | in `DEFAULT_CORRECTIVES` | file | what it corrects |
| --- | --- | --- | --- | --- |
| `tension-relax` | 2.0.0 | yes, first and second | `correctives/tension-relax2.ts` | over-stretched and crushed skin at the hip and lower spine and, in the default stack since 0.6.0, at the shoulder and the thumb; no yes-or-no decision. *Corrected in the final review:* not exactly continuous: where an edge reaches its limit the divisor of its end vertices' edge average changes, a jump that does not shrink with the step, 1.49 µm (e2e-02 frame 28) and 7.66 µm (e2e-03 frame 25), recorded, not fixed ([TEMPORAL.md](TEMPORAL.md) §9.1) |
| `skin-contact` | 2.0.0 | no (the default until engine 0.5.0) | `correctives/contact2.ts` | skin pushed through skin between body parts; pairs inside one hand ignored; no yes-or-no decision, but not continuous on deep sliding contact ([TEMPORAL.md](TEMPORAL.md) §8.9). *Corrected in the final review* ([TEMPORAL.md](TEMPORAL.md) §9.1): continuous at the probed resolution (no jump: at the two steepest points the change shrinks with the interval down to 2e-6 and 6e-8 of a frame), but with a high gain on deep sliding contact, up to about 35× the skin's own motion (35.6 and 34.9 at the two steepest points), which reads as jumps at the frame rate; H1 stays FAIL for animation. No head rule: it can move head vertices (below, "What does not hold") |
| `skin-contact` | 2.1.0 | yes, fourth | `correctives/contact2.ts` | 2.0.0 with head vertices pinned (they never test and never move; head triangles stay partners); same options; 2.0.0's bits wherever 2.0.0 moves no head vertex ([TEMPORAL.md](TEMPORAL.md) §10.13) |
| `tension-relax` | 1.0.0 | no (selectable) | `correctives/tension-relax.ts` | as 2.0.0, with a guard that switches (Part III default) |
| `skin-contact` | 1.0.0 | no (selectable) | `correctives/contact.ts` | as 2.0.0, also inside one part (finger against finger), with accept/reject steps (Part III default) |
| `skin-contact` | 3.0.0 | no (experimental) | `correctives/contact3.ts` | volumetric contact without iteration: continuous, but corrects far less ([TEMPORAL.md](TEMPORAL.md) §9.2) |
| `skin-contact` | 4.0.0 | no (experimental) | `correctives/contact4.ts` | depth behind the partner segment's skinned surface, fixed three passes; no self-contact within a segment ([TEMPORAL.md](TEMPORAL.md) §10) |
| `skin-contact` | 4.1.0 | no (EXPERIMENTAL, never default) | `correctives/contact4.ts` | 4.0.0 with the partner normal smoothed over `normalSweeps` rings (default 1; 0 is 4.0.0 bit for bit). With `tension-relax` 3.0.0 it passes the H1 criterion at every probed step, but leaves more pairs than 2.0.0 on every track and adds `sit` folds in C10 ([TEMPORAL.md](TEMPORAL.md) §10.11–10.12) |
| `tension-relax` | 3.0.0 | no (experimental) | `correctives/tension-relax3.ts` | as 2.0.0, with a continuous projection count (no µm jump where an edge reaches its limit; [TEMPORAL.md](TEMPORAL.md) §10.2) |
| `joint-volume` | 1.1.0 | yes, third, at the shoulder | `correctives/joint-volume.ts` | volume lost about a bent joint: shoulder, elbow, wrist, fingers, knee; its weights fade to zero at the head |
| `joint-volume` | 1.0.0 | no (opt-in) | `correctives/joint-volume.ts` | the same without the fade: it moves neck skin when an arm is raised |
| `pose-space` | 1.0.0 | no | `correctives/pose-space.ts` | a smooth approximation of the two solvers (1.0.0), interpolated from training poses |

A configuration names a corrective by id and version; `CORRECTIVE_VERSIONS` in `deform.ts` registers every version
above. A body the stack cannot run on is refused before any pose ([MORPHOLOGY.md](MORPHOLOGY.md) §5).

### What a corrective is

A corrective has two halves: the spec a configuration names, and the implementation this build registers.

**The spec** (`CorrectiveSpecSchema`, `src/engines/deformation/contracts.ts`), one entry of `config.correctives`:

| field | type | default | meaning |
| --- | --- | --- | --- |
| `id` | string, not empty | none | which corrective: a key of `CORRECTIVES` |
| `version` | string, not empty | none | must equal the version this build implements |
| `enabled` | boolean | `true` | `false` skips it in `deformPose()` and leaves it out of the fingerprint |
| `options` | object | `{}` | overrides of the corrective's defaults; part of the fingerprint as given |

**The implementation** (`CorrectiveImpl` and the registry `CORRECTIVES`, `src/engines/deformation/deform.ts`):

| member | meaning |
| --- | --- |
| `version` | the one version this build has (`TENSION_RELAX_VERSION`, `CONTACT_VERSION`, `POSE_SPACE_VERSION`) |
| `defaults` | every option the corrective accepts, with its default value (`DEFAULT_TENSION_RELAX`, `DEFAULT_CONTACT`, `{ model: '' }`) |
| `run(ctx, input, options)` | returns `positions` (3 per vertex), `detail` (corrective-specific diagnostics) and optionally `outOfRange` (strings) |

`input` is the output of the corrective before it, or the skinned positions for the first. `ctx` is the
`CorrectiveContext` (below). `options` is the merge of `defaults` and the spec's `options`.

**Per pose,** `deformPose()` turns each run into a `CorrectiveDiagnostics` entry: `id`, `version`, `movedVertices`,
`maxDisplacement`, `meanDisplacement` (m, against the corrective's own input), `detail` as the corrective returned it,
and `ms`. The `detail` keys of each corrective are listed in its section below.

### Configuration

- `deformationConfig()` without `correctives` uses the default stack. An explicit empty list means no corrective.
- `resolvedOptions()` checks every spec when the configuration is parsed and again before the corrective runs. It
  refuses an id that is not in `CORRECTIVES` ("unknown corrective"), a version other than the one this build has ("is
  not available") and an option name that is not a key of the corrective's defaults ("has no option").
- It checks the kind of each option value against the kind of its default: a number for a number (and finite), a
  string for a string, an array for an array ("must be a …"). It does not check ranges, the contents of a string or
  the elements of an array: the corrective receives `{ ...defaults, ...options }`, cast to its options type.
- A spec with `enabled: false` is skipped and is not in the fingerprint.
- The configuration fingerprint (`configFingerprint()`, `fingerprint.ts`) holds each enabled corrective's id, version
  and the options the spec sets, not the defaults ([CACHE.md](CACHE.md)).
- No corrective reads `config.quality` or the run mode. `run --mode preview` runs the same corrective settings as
  `run --mode validation`.
- Nothing refuses the same id twice in one list; each entry runs in turn.

Test "configs refuse unknown correctives, versions, options and option values of the wrong kind, and fingerprint what matters" checks the three
refusals, the default stack, the empty stack and which changes give another fingerprint. No test covers the kind
check.

### What a corrective is given

`CorrectiveContext` (`deform.ts`):

| field | content |
| --- | --- |
| `prepared` | the body (rig, weights, bind positions, faces, the dominant-bone label of every vertex) with its topology, the body part of every vertex, the triangle pairs that intersect in the bind pose, the dominant bone of every face and the body's identity hashes |
| `boneMatrices` | the pose's armature-space bone matrices, 16 per bone |
| `skinned` | the skinned positions, before any corrective |
| `rotations` | the per-vertex skinning rotation, 3×3: the rotation of the vertex's blended dual quaternion (`vertexRotations()`, `src/engines/deformation/skinning.ts`). `skinPose()` computes it this way for every skinning mode, `linear` and `hybrid` included. A vertex whose weights sum to at most 1e-4, which skinning leaves at its bind position, gets the identity |
| `models` | the loaded pose-space models, by name |

`skinned` is in the context, but none of the three correctives reads it: each works on its `input`.

The C10 reference body is not in this context. C10 compares the generated body with an unproportioned reference body.
The engine reads the reference body only on the measurement side: `run` measures it with the C10 mirror, `bench` and
`psd` compare against its C10 measures, `diagnose` measures it with the mirror, and `measure` re-measures it in
Blender. No corrective reads it, its positions or its measures.

### Diagnostics common to every corrective

`deformPose()` records, per corrective and pose (`CorrectiveDiagnostics`, `src/engines/deformation/contracts.ts`):
the number of vertices it moved, the largest and the mean displacement from its input (m; the mean is over the vertices
it moved), its time (ms) and its own `detail`. Per pose it records `maxCorrection`, the largest distance of the final
positions from the skinned ones, and `outOfRange`, the out-of-range reports of every corrective prefixed with its id.
`run` writes them into `deformation.json` ([OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)).

### Choosing the stack on the command line

`configFromArgs()` in `src/cli/deformation.ts`:

| flags | stack |
| --- | --- |
| none, or `--correctives default` | the four stages of `DEFAULT_CORRECTIVES` |
| `--correctives none` | none: plain skinning |
| `--correctives <id,id>` | the named correctives in the given order. `id@version` takes that version with its own defaults; `id` alone takes the first stage of that name in the default stack, options included (`tension-relax` is the one at hips and shoulders) |
| `--psd <model.json>` | appends `pose-space` with `model` set to the file's base name. Without `--correctives` (or with `default`) the list is empty before the append, so `--psd` alone runs `pose-space` alone. `--correctives tension-relax,skin-contact --psd <model.json>` runs all three (see the `pose-space` limitations on what that adds) |

`--options <json>` merges options into the stage of that id and refuses an id the stack has more than once. A caller
sets any stack through `deformationConfig({ correctives: [{ id, version, options }] })`.

## `tension-relax` 1.0.0

**Problem.** Skinning concentrates a joint's motion on the few edges where the skin weights change fastest. Around the
hip in a seated pose this over-stretches some edges and collapses the crease at the front of the hip (header of
`tension-relax.ts`). The corrective re-solves the strained part of the surface so that its local shape is as close to
the rest shape as the surrounding skinned surface allows. It is the joint correction of the stack (section
"Anatomical joint correction and space constraints").

### Algorithm

`tensionRelax()`:

1. **Strain.** Per vertex, the largest |ln(posed length / bind length)| over its edges (`vertexStrain()`). With
   `strain: 'stretch'` only ln > 0 counts. Edges of length ≤ 1e-12 m in either state are skipped.
2. **Mask.** Per vertex, smoothstep((strain − `strainLow`) / (`strainHigh` − `strainLow`)), a value in [0, 1].
3. **Growth.** `rings` times, every vertex takes the largest of its own mask and `ringFalloff` × each neighbour's.
4. **Scope.** The mask is set to 0 at every vertex whose dominant bone, without its `.L`/`.R` side, is not in `bones`.
5. **Target.** The umbrella Laplacian of the bind positions: δ_v = x_v − the mean of its neighbours
   (`umbrellaLaplacian()`, `topology.ts`). These are the rest-pose Laplacian coordinates (Sorkine et al. 2004, cited
   in the file's header).
6. **Regions and their range.** The vertices with mask > 0 are split into connected regions (mesh edges), numbered by
   their lowest vertex. Each region gets a floor and a ceiling: the smallest and the largest posed / bind edge ratio
   of the input over the edges of its vertices.
7. **Solve.** `iterations` Jacobi sweeps, starting from the input positions p. Each sweep sets every masked vertex to
   x_v ← (1 − m_v) p_v + m_v (mean of its neighbours' current positions + R_v δ_v), where R_v is the vertex's skinning
   rotation. A vertex with mask 0 keeps its input position. The sweep count is fixed; there is no convergence test.
8. **Guard.** After a solve, every edge of a region vertex that ends shorter than floor × bind length or longer than
   ceiling × bind length (tolerance 1e-12) marks both its ends. If no edge does, or `guardRounds` rounds have run, it
   stops. Otherwise the mask is halved at every marked vertex and at each of its neighbours (a vertex next to several
   marked vertices is halved several times), in the last round the marked vertices are set to 0, and the solve is
   repeated.

In the bind pose every strain is 0 (or within rounding of 0), so with `strainLow` > 0 the mask is 0 and the output is the input. Test "tension
relaxation leaves the rest pose and unstrained surfaces untouched" checks this, checks that a stretched row of a
synthetic sheet switches the mask on with no guard violation and no wider edge-ratio range, and checks that nothing
moves when no vertex's bone is in `bones`. Test "a pose with no correctives is plain skinning, and the bind pose needs
no correction" checks that the default stack moves no vertex in the bind pose.

### Options

`DEFAULT_TENSION_RELAX`:

| option | default | meaning |
| --- | --- | --- |
| `strainLow` | `Math.log(1.6)` | strain where the mask starts: an edge at 1.6 times, or (with `'both'`) 1/1.6 of, its bind length |
| `strainHigh` | `Math.log(3)` | strain where the mask is full: 3 times, or 1/3 of, the bind length |
| `rings` | 4 | rings the mask grows by |
| `ringFalloff` | 0.75 | fraction of a neighbour's mask a vertex takes in one ring |
| `iterations` | 120 | Jacobi sweeps per solve |
| `strain` | `'both'` | `'both'`: stretch and compression drive the mask; `'stretch'`: stretch only |
| `bones` | `['spine05', 'pelvis', 'upperleg01', 'root']` | dominant bones whose vertices may move, as base names (both sides) |
| `guardRounds` | 6 | rounds in which the guard may halve the mask |

### Guard: what it promises and what it does not

The guard is a constraint on the corrective's own input. Within each mask region, no edge may end with a posed /
bind ratio below the smallest or above the largest ratio that region had in the input. Every edge whose length can
change touches a region vertex, and each region's range lies inside the whole mesh's range, so when the guard holds
the whole mesh's smallest and largest edge ratio are not widened either.

- It is not a hard guarantee. When `guardRounds` rounds have run, the result is returned as it is, and
  `guardViolations` counts the vertices of edges still outside their region's range. A pose with `guardViolations`
  above 0 has a region whose worst compression or worst stretch is worse than in the input.
- The range is held per mask region, not per body part. A region that spans two body parts (the pelvis and a thigh,
  for example) may give an edge of one part the extreme ratio the region had in the other part. Only the region's and
  the whole mesh's extremes are held.
- The regions are fixed from the first mask. A vertex whose mask a later round sets to 0 still belongs to its region
  for the check.
- It checks edge lengths only. `tension-relax` has no fold guard and no intersection guard.

### Diagnostics

`detail`: `activeVertices` (vertices with mask > 0 after the last round), `guardRoundsUsed`, `guardViolations`.
`tensionRelax()` also returns the per-vertex mask and its own displacement figures; the registry does not pass them
on.

### Determinism and continuity

- A Jacobi sweep reads only the previous sweep, so the result does not depend on the order vertices are visited.
  Neighbour lists are sorted (`meshTopology()`), regions are numbered by their lowest vertex, and nothing is random.
  Repeatability across machines has not been tested ([CACHE.md](CACHE.md)).
- The mask is a continuous function of the pose (a smoothstep of a maximum of strains), so the corrective switches on
  gradually. The guard is not continuous: whether a round halves the mask at a vertex is a yes-or-no decision, and the
  split into regions depends on which vertices have a mask above 0. The header's sentence "Strain, mask and solve are
  continuous in the pose" is true of those three steps, not of the corrective with its guard. Measured continuity:
  [TEMPORAL.md](TEMPORAL.md).

### Cost

Per pose: a few passes over all edges (strain, `rings` growth passes, the Laplacian), then up to `guardRounds` + 1
solves of `iterations` sweeps each over the masked vertices and their neighbours, with one guard pass over the region
edges per solve. With the defaults that is at most 7 solves of 120 sweeps. It runs no intersection search.
`npm run deformation -- perf` times it alone (stack `tension-relax`).

### Limitations

- It moves only vertices whose dominant bone is in `bones`: by default the hip and the lower spine. Every other joint
  gets no relaxation.
- The shape it restores is the body's own bind shape. It knows nothing else about anatomy: no muscle bulge, no skin
  sliding over bone.
- Each vertex's rest Laplacian is turned by the vertex's skinning rotation, not by a rotation fitted to its
  neighbourhood. The Laplacian is uniform (no area or angle weights).
- Its bone list and thresholds were chosen on the e2e bodies and are not derived from anatomy
  ([ADR-017](adr/ADR-017-solver-correctives.md)).

## `skin-contact` 1.0.0

**Problem.** Skinning moves each body part rigidly about its joints and knows nothing about the neighbouring part. A
hanging upper arm sinks into the ribcage, a flexed thigh into the lower belly, a finger into the next finger (header
of `contact.ts`). Soft tissue flattens on contact instead. The corrective removes such interpenetration by stepping
both surfaces into their own bodies. It is the space constraint of the stack.

### What counts as a contact

A contact pair is a pair of fan triangles of the body's polygons that share no vertex and intersect
(`selfIntersectingPairs()`, `tri-intersect.ts`: Möller's interval-overlap triangle–triangle test in float64;
coplanar pairs are not reported, touching counts), minus the pairs that already intersect in the bind pose
(`prepared.bindPairs`), minus the pairs whose two triangles belong to one body part that is listed in `ignoreWithin`.
A triangle's body part is that of its first vertex, unless its other two vertices share another part (`triPart()`).

With `ignoreWithin` empty, the default, these are exactly the triangle pairs the C10 mirror counts as new
intersections for the same positions: the same fan triangulation, the same intersection test and the same removal of
bind-pose pairs (`prepareBody()`; `c10Topology()` and `measureC10Pose()` in `src/engines/deformation/c10-mirror.ts`).

### Algorithm

`resolveContacts()`:

1. **Input ranges.** For each body part, the smallest and the largest posed / bind edge ratio of the input over the
   edges touching that part. An edge counts for the parts of both its ends; edges with a bind length ≤ 1e-12 m are
   skipped.
2. **Pairs.** The contact pairs of the input. `pairsBefore` and `byParts` are counted here.
3. **Iterations.** Up to `maxIterations` times, while pairs remain:
   1. **Push field** (`pushField()`). For each pair, both ways round, and each vertex of one triangle: s is its signed
      distance from the partner triangle's plane, along the partner's unit normal. The vertex is skipped if
      s ≥ `margin`, if −s > `maxDepth`, or if its own (area-weighted) vertex normal and the partner's normal do not
      face each other: their cosine must be at most `facingCos`. Otherwise its step points along its own inward
      normal and is sized so that its distance along the partner's normal grows by `share` × (`margin` − s). A vertex
      in several pairs keeps its largest step.
   2. **Spread.** `smoothing` sweeps. A vertex without a step of its own takes the mean of its neighbours' steps once
      any neighbour has one; a vertex with its own step keeps it.
   3. **Clusters.** The vertices with a step are split into connected clusters, visited in order of their lowest
      vertex.
   4. **One step per cluster.** The local pairs of a cluster are the contact pairs with at least one triangle touching
      it; a cluster without local pairs is skipped. The step is tried scaled by λ = 1, then 0.5, then 0.25 (fixed in
      the code). For each λ, up to `maskRounds` + 1 attempts: apply the step to the cluster's vertices that are not
      held, find the damaged vertices (next table), hold them (their step is dropped) and try again. If damage remains
      after the last attempt, that λ is rejected. Otherwise the step is accepted only if the local pairs decrease. The
      first accepted λ is applied, and the next cluster starts from the result.
   5. **Stop.** If no cluster's step was accepted, it stops with `stop: 'no-improving-step'`. Otherwise all contact
      pairs are counted again; if none is left, `stop` is `'resolved'`.
4. If the iterations run out with pairs left, `stop` is `'max-iterations'`.

When its input is the bind positions, every intersecting pair is a bind-pose pair, so there is no contact pair and
nothing moves.

**Damage tests** (`damagedVertices()`). They look at the vertices that move in the attempt and compare the state
before the step (X), the attempt (Y), the corrective's input and the bind pose:

| test | a vertex is damaged when |
| --- | --- |
| triangle fold | a triangle touching it is not folded in X and is folded in Y. Folded: the triangle's normal points more than 90° away from its bind normal turned by the sum of its three vertices' skinning rotations (`folded()`) |
| polygon fold | a polygon touching it is not folded in X and is folded in Y. Folded: the C10 test, the polygon's fan-sum normal more than 90° away from its bind normal turned by the rotation of the polygon's dominant bone (`polygonFolded()`, rotations from `faceRotations()`) |
| crushed edge | an edge of it got shorter and ends below `minEdgeRatio` of its length in X |
| part range, compression | an edge of it got shorter and ends with a posed / bind ratio below the input minimum of the body part of either end |
| compressed skin | an edge of it got shorter, ends below `compressionFloor` × its bind length and is more than `compressedShrink` shorter than in the input |
| part range, stretch | an edge of it got longer and ends with a ratio above the input maximum of the body part of either end |
| stretched skin | an edge of it got longer, ends above `stretchCeiling` × its bind length and is more than `stretchedGrow` longer than in the input |

For a damaged edge, both ends are held if both move. The polygon test runs only when face rotations are given. The
registry always gives them: `faceRotations(ctx.prepared, ctx.boneMatrices)`, one per polygon. A wrong count throws
("face rotations").

### Options

`DEFAULT_CONTACT`:

| option | default | meaning |
| --- | --- | --- |
| `margin` | `2e-4` | clearance, in m, a pushed vertex ends at in front of the partner's plane (0.2 mm) |
| `share` | 0.5 | fraction of the gap each side's vertex closes |
| `maxIterations` | 12 | iterations of push, spread and cluster steps |
| `smoothing` | 3 | neighbour-averaging sweeps that spread a push |
| `ignoreWithin` | `[]` | body parts (`BODY_PARTS`) whose internal contacts are ignored |
| `facingCos` | -0.3 | a vertex is pushed only if the cosine between its normal and the partner's normal is at most this |
| `maxDepth` | 0.06 | a vertex more than this far behind the partner's plane, in m, is not pushed |
| `minEdgeRatio` | 0.5 | a step may not shorten an edge below this fraction of its length before the step |
| `compressionFloor` | 0.5 | an edge below this fraction of its bind length counts as compressed |
| `compressedShrink` | 0.05 | a compressed edge may end at most this fraction shorter than in the input |
| `stretchCeiling` | 2 | an edge above this multiple of its bind length counts as stretched |
| `stretchedGrow` | 0.05 | a stretched edge may end at most this fraction longer than in the input |
| `maskRounds` | 4 | further attempts per λ, each with the damaged vertices of all earlier attempts held |

### Guards: what follows from them

All of these are relative to the corrective's own input:

- No triangle and no polygon ends folded that was not folded in the input: each accepted step folds nothing that was
  unfolded before it.
- For every body part, no edge touching it ends outside the input's edge-ratio range for that part. So the whole
  mesh's smallest and largest edge ratio are not widened.
- A compressed edge ends at most `compressedShrink` shorter, a stretched edge at most `stretchedGrow` longer, than in
  the input.
- Every accepted step lowers the local pair count, and pairs between triangles away from the cluster do not change.
  So the number of contact pairs never rises. Pairs that intersect in the bind pose, and pairs inside a part listed in
  `ignoreWithin`, are not counted, so they are not covered.
- `minEdgeRatio` is relative to the length before each step, not to the input. Over several accepted steps an edge
  can shorten more than that; the part range still bounds it.

**Why the range is per body part.** An edge's posed / bind ratio must stay inside the input ranges of both body parts
its ends belong to: above the larger of their two minima and below the smaller of their two maxima. An earlier
version held only the whole mesh's range. A hand region's largest ratio then rose from about 1.83 to about 1.99
while the mesh's largest stayed in the torso, which the C10 regions exposed
([ADR-017](adr/ADR-017-solver-correctives.md)). So the range is held per body part.

With `ignoreWithin` empty and face rotations given, as the registry calls it, the C10 mirror's folded-face count,
new-intersection count and whole-mesh edge-ratio extremes of the output are therefore no worse than those of the
corrective's input. Of the mirror's per-region edge extremes (`hands`, `shoulders`, `hips`, `other`, `regionOf()` in
`src/engines/deformation/c10-mirror.ts`), only `hands` covers the same edges as a body part (`hand.L`, `hand.R`), so
only its extremes follow from the guard; the other C10 regions cut across body parts. This says nothing about the
reference body, which the corrective does not read, and so nothing about whether a C10 check passes.

Tests:

- "skin contact resolves a local penetration, never adds pairs and is deterministic": one synthetic sheet dented
  through another; fewer pairs after; every accepted step has fewer local pairs after than before; a second run gives
  the same positions; contacts inside one body part count, unless that part is in `ignoreWithin`.
- "skin contact never stretches an edge past its guards, keeps every body part extreme edge ratio and never folds a
  polygon against its expected rotation": with `stretchCeiling: 0, stretchedGrow: 0` no edge ends longer than in the
  input; with the defaults no part's extreme edge ratios get worse; with identity face rotations no polygon turns
  against its bind orientation; a wrong number of face rotations throws.

### Diagnostics

`detail`: `pairsBefore`, `pairsAfter`, `iterations` (iterations with at least one accepted step), `stop`, `byParts`
(the pairs before, by sorted body-part pair, for example `arm.L / torso`), `clusterSteps` (cluster steps tried) and
`acceptedSteps`. `resolveContacts()` also returns every step it tried (iteration, cluster size, λ, vertices held,
local pairs before and after, accepted); the registry passes only the two counts on.

### Determinism and continuity

- Clusters are visited in order of their lowest vertex, damaged vertices are sorted, pair lists are sorted
  (`selfIntersectingPairs()`), λ is tried in a fixed order, and nothing is random. The test above checks that two runs
  give the same positions. Repeatability across machines has not been tested.
- It is a per-pose solve with accept and reject decisions, so it is not continuous in the pose by construction
  ([ADR-017](adr/ADR-017-solver-correctives.md)). Measured continuity: [TEMPORAL.md](TEMPORAL.md).

### Cost

The work is dominated by triangle-pair searches. `selfIntersectingPairs()` builds a uniform grid over all triangles
on every call; the `only` flags restrict which pairs are tested, not the grid. Per pose it runs one full search at the
start; in every iteration, for every cluster, one restricted search before the step (a cluster without local pairs
stops there) and, for a cluster with local pairs, one for each λ that passes the damage tests; and one full search
after every iteration with an accepted step. Each attempt also runs the damage tests over the cluster's triangles,
polygons and edges: up to 3 × (`maskRounds` + 1) attempts per cluster and iteration. Every call also builds the face
rotations and the bind polygon normals. The bind-pose pairs are found once per body, in `prepareBody()`. The cost
therefore grows with the number of contact pairs and clusters in the pose, not only with the mesh size.
`npm run deformation -- perf` times it alone (stack `skin-contact`).

### Limitations

- A visual approximation: no material, mass, volume preservation or dynamics (next section but one).
- It acts only where triangles intersect. Skin that comes close without intersecting is not touched; there is no
  contact zone and no flattening by proximity.
- Pairs that intersect in the bind pose are left alone in every pose.
- A vertex more than `maxDepth` behind the partner's plane is not pushed. The depth is measured to the partner
  triangle's plane, not to the partner body.
- `stop` may be `no-improving-step` or `max-iterations` with pairs left; `pairsAfter` counts them.
- `share` splits the depth between the two sides at a fixed fraction; it is not derived from tissue stiffness.
- It sees the body mesh only. Garments, equipment and props are not inputs.
- Its thresholds were chosen on the e2e bodies and are not derived from anatomy
  ([ADR-017](adr/ADR-017-solver-correctives.md)).

## `pose-space` 1.0.0

**Problem.** The two solvers are computed per pose with discrete steps and are not guaranteed to be continuous
between poses. The pose-space corrective is pose space deformation (Lewis, Cordner and Fong 2000) with Gaussian
radial-basis-function interpolation, written for this engine: a model trained from the solvers (the *teacher*) at
sampled poses, smooth in its features by construction. It approximates its teacher. It is experimental, opt-in only
(`--psd`) and not in the default stack ([ADR-018](adr/ADR-018-pose-space.md)).

### The model

`PoseSpaceModel`, schema `fae.deformation.pose-space/1` (`POSE_SPACE_SCHEMA`):

| field | content |
| --- | --- |
| `schema`, `version` | `fae.deformation.pose-space/1`, `POSE_SPACE_VERSION` |
| `body` | topology hash and bind hash of the body it was trained on (`psd` stores the whole body identity, which also holds the weights, skeleton and labels hashes) |
| `teacher` | id and version of each teacher corrective, for provenance |
| `trainingPoses` | names of the training poses that were used, sorted |
| `regions` | per region: name, driver bones, the vertices it may correct, the fitted RBF (centres, weights, radius, regularisation) and its out-of-range distance |

### Algorithm

**Features** (`poseFeatures()`): for each driver bone, the rotation vector (axis × angle, in radians) of its local
rotation, concatenated. The local rotations are recovered from the armature-space pose matrices by inverting
Blender's forward kinematics (`localBases()`, `fk.ts`), each as a unit quaternion with w ≥ 0. A driver that is not in
the rig throws.

**Training** (`trainPoseSpace()`), per region:

1. The bind pose is the first centre, with a zero correction.
2. For each training sample: its features. A sample within 1e-9 rad (every component) of an existing centre is
   skipped. Otherwise it becomes a centre whose value is the teacher's correction of every region vertex in bind
   space, R_vᵀ (corrected − skinned).
3. `fitRbf()` (`rbf.ts`): kernel φ(r) = exp(−(r / radius)²); weights from (Φ + λI) W = V, solved by Cholesky in
   float64. A matrix that is not positive definite throws.
4. The out-of-range distance is `radius` × `rangeFactor`.

**Evaluation** (`evaluatePoseSpace()`), per region: the pose's features; the distance to the nearest centre; the
kernel activations; out of range when the distance exceeds the region's range; the correction Σ φ_i w_i. Each region
vertex's correction is turned by its skinning rotation R_v and added to the corrective's input, so it adds to whatever
ran before it. An out-of-range pose is still evaluated: the Gaussian kernel makes the correction fade to zero away
from every centre.

### Options

| option | default | meaning |
| --- | --- | --- |
| `model` | `''` | name of a model in `ctx.models`; a name that is not loaded throws ("is not loaded") |

It is the only option. `run --psd` sets it; the default `''` names no model, so a spec without it throws.

### Guards

None. `pose-space` has no fold, edge-ratio or intersection guard. Out of range is a diagnostic only: an out-of-range
pose is still evaluated and its correction still added.

Training options, `DEFAULT_POSE_SPACE_TRAINING`. They are arguments of `trainPoseSpace()`. The model keeps `radius`
and `regularization` in each region's `rbf`, and `rangeFactor` only through the region's `range` (radius ×
rangeFactor). They are not options of the corrective and are not in the configuration fingerprint; what the model
keeps of them reaches the run fingerprint with the model's content (`modelFingerprints()`, see the limitations).

| option | default | meaning |
| --- | --- | --- |
| `radius` | 0.6 | kernel radius, in feature units (radians) |
| `regularization` | 1e-6 | ridge λ added to the kernel matrix diagonal |
| `rangeFactor` | 1 | out-of-range distance as a multiple of the radius |

### How the model is trained

`npm run deformation -- psd <id>` (`psdExperiment()`, `src/engines/deformation/experiments.ts`):

- Teacher: the default stack (`tension-relax`, then `skin-contact`).
- Training poses (`trainingGrid()`): both thighs flexed 0, 30, 60, 90 or 110° and abducted −8, 0 or 15°; each thigh
  alone flexed 30, 60 or 90°; each upper arm lowered 0, 15, 30, 45 or 55° and swung −20, 0, 25 or 50°. The rest pose
  itself is not in the grid. The six C10 poses are never training poses.
- Regions (`PSD_DRIVERS`): `hips`, driven by `upperleg01.L` and `upperleg01.R`; `shoulder.L`, driven by
  `upperarm01.L`; `shoulder.R`, driven by `upperarm01.R`. A region's vertices are those the teacher moved in that
  region's training poses, limited to the region's body parts (`hips`: `pelvis`, `leg.L`, `leg.R`; `shoulder.L`:
  `arm.L` and the `torso` vertices with bind x > 0; `shoulder.R`: `arm.R` and the other `torso` vertices).
- It writes the model to `output/_deformation/<id>/pose-space.json` and measures it on the C10 poses it did not see.
  Results: [POSE_SPACE.md](POSE_SPACE.md).

### Diagnostics

`detail`: `model` (the name) and `regions`, per region `name`, `distance` (rad, to the nearest centre: the bind pose
or a training pose),
`maxActivation` (the largest kernel activation: 1 at a centre, towards 0 far from every centre) and `outOfRange`. Each
out-of-range region adds `pose-space:<region>(<distance> rad from the nearest training pose)` to the pose's
`outOfRange`; `run` prints such poses with "OUT OF RANGE".

### Determinism and continuity

The fit is a float64 Cholesky solve; the same centres, values and options give the same weights (test "RBF
interpolates its centres, fades to zero far away and is deterministic", which also checks that the interpolant
reproduces its centres and is near zero far from them). Evaluation has no accept or reject step: the correction is a
smooth function of the driver rotations. One exception follows from the features: a rotation vector is taken from a
quaternion with w ≥ 0 (`basisRotation()`, `quatLog()` in `src/engines/deformation/fk.ts`), so it jumps where a
driver's local rotation passes through 180°. Test "forward kinematics inverts exactly" checks `localBases()` against
`poseFromBases()`.

In the bind pose the correction is close to zero but not guaranteed to be exactly zero: with the ridge term λ > 0 the
fit does not pass exactly through its samples, the zero-correction bind sample included.

### Cost

Evaluation, per region: one inversion of the forward kinematics over all bones, distances and activations over its n
centres (at most the number of training samples plus one), and a weighted sum over n × 3 × the region's vertices.
Training: the full teacher stack on every training pose, then per region an n × n kernel matrix, its Cholesky
factorisation and one pair of triangular solves per output column (3 per region vertex).

### Limitations

- It approximates its teacher. On the held-out C10 poses it does not reproduce its teacher well enough to replace it,
  and it is not selected for the default stack ([ADR-018](adr/ADR-018-pose-space.md), [POSE_SPACE.md](POSE_SPACE.md)).
- It is trained to replace the solvers, not to follow them: its values are the teacher's whole correction
  (teacher output − skinned), and `psd` evaluates it on the skinned positions alone. `evaluatePoseSpace()` adds its
  correction to whatever it is given, so `--correctives tension-relax,skin-contact --psd <model.json>` applies the
  solvers' correction and then the model's approximation of the same correction on top of it.
- Test "a trained model reproduces its training correction, survives a file round trip, and a model that cannot be
  evaluated is refused" trains a model on a two-bone rig with `trainPoseSpace()` and evaluates it. Test "a pose with no
  correctives is plain skinning, and the bind pose needs no correction" runs `pose-space` through `deformPose()` with
  models that have no regions, to check the body refusal below; the other tests cover `rbf.ts` and `fk.ts`.
- `run --psd` reads the file with `poseSpaceModelFromJson()`, which refuses a model whose `schema` or `version` is
  not this build's, whose body hashes are missing, which has no regions, or whose regions do not have the expected
  shape. The registry then refuses a model whose `body.topology` or `body.bind` differs from the body being deformed
  ("trained on another mesh", "trained on another body shape"). `evaluatePoseSpace()` itself checks nothing.
- The config holds only the model's name (`options.model`, the file's base name with `--psd`). The run fingerprint
  adds a hash of the content of every model an enabled `pose-space` corrective names (`modelFingerprints()` in
  `src/engines/deformation/run.ts`), so a model retrained into the same file gets a new fingerprint and is computed,
  not read from the store ([CACHE.md](CACHE.md)). A run without `pose-space` hashes exactly as before.
- The model's `rbf.centers` and `rbf.weights` are `Float64Array`s, which plain `JSON.stringify` would write as
  objects keyed by index. `psd` therefore writes the model with `poseSpaceModelToJson()` (arrays), and
  `poseSpaceModelFromJson()` turns them back into `Float64Array`s and refuses a file where they are not arrays of
  numbers. Before this was fixed in Part III, `psd` wrote the model with plain `JSON.stringify` and `run --psd` read
  it back unconverted: every region then counted as out of range and the corrective added nothing, without an
  error. The test above checks the round trip (bit-equal positions) and the refusal of such a file.
- `part2` loads no model, so `part2 --psd` stops with "is not loaded".
- The regions, drivers and training grid are fixed lists in `experiments.ts`. A model belongs to the one body it was
  trained on.

## Practical soft tissue vs physical simulation

`skin-contact` flattens skin where two surfaces of the body pass through each other. Each side steps into its own
body by `share` of the depth needed to clear the other side's plane by `margin`, and the step is spread over the
neighbouring skin, as soft tissue flattens where it presses against soft tissue. It is a visual approximation of that result, computed from geometry
alone:

| property | in `skin-contact` |
| --- | --- |
| material (stiffness, Poisson ratio, damping) | none. `share` splits the depth between the two sides at a fixed fraction |
| mass, inertia, gravity | none |
| volume | not preserved. Pushed skin moves inward; nothing bulges out elsewhere |
| time | none. Every pose is solved from its own skinned input; no state is carried from one frame to the next, so there is no jiggle or secondary motion |
| force or pressure | none. The only quantity is the geometric clearance `margin` |

`tension-relax` is not physical either. It pulls strained skin towards its own bind shape; it has no elastic energy
and no material.

Physical soft tissue is not used. There is no FEM, no tetrahedral body and no tissue model in the deformation engine.
The physics engine (Stage III Parts I and II) stays opt-in, its garment mode defaults to `disabled`
([../physics/FEATURE_FLAGS.md](../physics/FEATURE_FLAGS.md)), and no corrective calls it: the deformation engine's
TypeScript imports no other engine (test "no production code reaches the deformation engine, and it reaches no other
engine"; its Blender tool `src/engines/deformation/blender/rig_tool.py` uses the character generator's Python
functions). Part I's deformable strategy (ADR-004, status "Proposed") keeps FEM for props and specimens and does
not plan FEM tissue for characters
([../physics/adr/ADR-004-deformable-strategy.md](../physics/adr/ADR-004-deformable-strategy.md)). The one command that
runs a part of the physics engine is `part2`, which runs the Part II garment engine in `validation` mode on bodies the
correctives changed, as a regression measurement ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)). It simulates no
tissue.

## Anatomical joint correction and space constraints

**Joint correction: `tension-relax`.** It corrects the skin around a joint where skinning crushes or over-stretches
it. Every masked vertex is moved, in proportion to its mask, towards the mean of its neighbours plus its rest-pose
Laplacian coordinate (its offset from that mean in the bind pose), turned with the vertex's skinning rotation. Only vertices whose dominant bone is in
`bones` may move: by default `spine05`, `pelvis`, `upperleg01` and `root`, both sides, that is the hip and the lower
spine. No other joint (shoulder, elbow, wrist, fingers, knee, ankle, neck) gets a joint correction; there the skin is
as skinning leaves it, apart from what `skin-contact` changes. The skinning benchmark measures a skin-patch volume
around seven joint types (`jointPatches()`, `experiments.ts`); that is a measure, not a correction. Since engine 0.6.0 the
default stack also relaxes the shoulder and the thumb and restores part of the volume a raised shoulder loses
(`joint-volume`); that corrective can do the same at the elbow, wrist, fingers and knee, where it is opt-in.

**Space constraint: `skin-contact`.** It keeps skin out of skin: between body parts (an upper arm against the ribcage,
a thigh against the belly, a hand against a thigh) and, in 1.0.0, because `ignoreWithin` is empty by default, inside
one part (a finger against the next finger of the same hand). 2.0.0 ignores pairs inside one hand by default. Pairs that already intersect in the bind pose are left alone.
The body part of a vertex comes from its dominant bone (`partOfBone()`, `topology.ts`):

| body part | dominant bones (base name, by prefix; `.L`/`.R` gives the side) |
| --- | --- |
| `hand.L`, `hand.R` | `finger`, `metacarpal`, `wrist` |
| `arm.L`, `arm.R` | `shoulder01`, `upperarm`, `lowerarm` |
| `leg.L`, `leg.R` | `upperleg`, `lowerleg` |
| `foot.L`, `foot.R` | `foot`, `toe` |
| `pelvis` | `spine05`, `pelvis`, `root` (exact names) |
| `head` | `neck`, `head`, `jaw`, `eye`, `levator`, `oculi`, `oris`, `orbicularis`, `risorius`, `special`, `temporalis`, `tongue`, `nose`, `cheek`, `brow`, `ear`, `mouth`, `lip`, `teeth` |
| `torso` | every other bone, for example `spine01` to `spine04` and `clavicle` |

**The polygon fold guard uses the face's dominant bone rotation, as C10 does.** `prepareBody()` picks each polygon's
dominant bone the way the C10 measure picks it: the most common vertex label, ties to the alphabetically first. A
polygon whose dominant label is not a bone of the rig makes `prepareBody()` throw. `faceRotations()` gives that bone's rotation in the
pose: the normalised 3×3 of pose · rest⁻¹, as `measureC10Pose()` computes it. `skin-contact` refuses a step that turns
a polygon's normal more than 90° away from that rotation of its bind normal, unless the polygon was folded already.
The per-triangle fold guard uses the mean skinning rotation of the triangle's vertices instead.

**Order.** The joint correction runs first and the space constraint second. `skin-contact`'s guards take the output
of `tension-relax` as their baseline. The stack as a whole therefore has no guarantee against plain skinning:
`tension-relax` has no fold or intersection guard, and what it changes becomes the input `skin-contact` is held to.
The next section spells this out.

## The default stack of engine 0.6.0

`DEFAULT_CORRECTIVES` (`deform.ts`), in this order. Decision and alternatives:
[ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md).

| stage | corrective | options | what it is for |
| --- | --- | --- | --- |
| 1 | `tension-relax` 2.0.0 | `bones`: `spine05`, `pelvis`, `upperleg01`, `root` (its defaults) and `clavicle`, `shoulder01`, `upperarm01` | crushed and over-stretched skin at the hip and, new, at the raised shoulder. It also smooths the skin the third stage pushes outwards: without it any gain of that stage folds a face at the shoulder of bench-07 |
| 2 | `tension-relax` 2.0.0 | `bones`: `finger1-1`, `finger1-2`, `metacarpal1`; `iterations` 3; since engine 0.7.0 `strain` `stretch` | the web of the thumb, where e2e-03's C10 `P0` failed in Blender by one finger pair. A stage of its own because three smoothing steps are enough there: with the 120 of the first stage, ctrl-hands-feet-large fails its `walk` pairs (403, limit 401); with 3 it has 399 |
| 3 | `joint-volume` 1.1.0 | `joints`: `shoulder`; `gain` 0.4 | part of the volume a raised shoulder loses |
| 4 | `skin-contact` 2.1.0 | none | skin pushed through skin; last, so that nothing after it can put a contact back |

A body without the skin a stage works on is refused before any pose, as before ([MORPHOLOGY.md](MORPHOLOGY.md) §5): a
test mesh that is not a whole body has to name its stack.

**C10 in the mirror**, 16 bodies × 6 poses × 4 checks, against the default of engine 0.5.0, both on skinning 2.0.0
(`benchmarks/joint-volume-part6.json`, stacks `dqs+default-0.5.0` and `dqs+default`):

| | engine 0.5.0 | engine 0.6.0 |
| --- | --- | --- |
| checks passed | 379 of 384 | 381 of 384 |
| new pairs, all poses | 28 068 | 27 704 |
| folded faces, all poses | 704 | 538 |
| `P0` pairs, e2e-03 | 560 | 544 |
| largest movement of a head vertex | 1.85 mm (bench-05 `reach`) | 0 |
| volume change of the raised shoulder, best to worst body | −27.9 to −42.6 % | −13.7 to −24.5 % |

Every check that passed still passes; bench-02 `P0` (368 → 360) and bench-06 `P0` (390 → 382) pass now. Three checks
fail in both: bench-02 `walk` smallest edge (0.1836), bench-05 `reach` folds (1) and bench-06 `reach` folds (2 → 1; the
reference has none). The largest correction is 31.4 mm (a torso vertex, bench-01 `overhead`).

**C10 in Blender** (5.0.1, the authoritative measure; `benchmarks/c10-part6.json`), the same 16 bodies: 381 of 384 checks,
three more than with the stack of 0.5.0 (378, the `default` rows of `benchmarks/c10.json`). No check is lost. The three won are
`P0` pairs: e2e-03 560 → 544 (limit 559), bench-02 368 → 360 (365), bench-06 390 → 382 (388). The three e2e bodies pass 72 of 72,
one more than before. The mirror gives the same verdict for all 384 checks and 187 of the 192 counts of folds and pairs; the
other five are the pairs of `sit` on five bodies, by 1 to 6 pairs, all under their limits (the closest is bench-06: 348,
Blender 342, limit 357). The bench, control and testbed bodies are the stored ones of generator 1.4.0, which the mirror's
record uses as well; the rows of 0.5.0 are of bodies generated again with 1.5.0. Both give the same values without
correction and for the reference body, but for 0.0001 in an edge ratio of `P0` on two bodies. For the twelve bodies of 1.4.0
`measure` reports that Blender's re-measure differs from their stored `result.json`: in `P0` only, whose arms generator 1.5.0
turned out by 6 degrees after those results were written.

**What still fails** is one edge and two polygons, on three synthetic bench bodies, in Blender and in the mirror alike:

| check | where | value, limit | without correction |
| --- | --- | --- | --- |
| bench-02 `walk` smallest edge | one 6 mm edge of the left armpit (`upperarm02.L`, `spine01`) | 0.1836, at least 0.1865 | the same edge, the same value |
| bench-05 `reach` folds | one polygon at the base of the neck (three corners `neck01`, one `spine01`), beside the head part that is held still | 1, none allowed | none: contact makes it, in 0.5.0 as well |
| bench-06 `reach` folds | one polygon at the right collarbone (`clavicle.R`) | 1, none allowed | two folds, this one among them |

They are accepted as named exceptions of the Part VI close-out: no film and no test bed uses these three bodies, the e2e and
test-bed bodies pass every check, and a body made for a film is measured by C10 before it is used.

**The gain of the third stage** is the largest, in steps of 0.05, that loses no check: 0.45 brings bench-06's
`overhead` largest edge ratio to 4.5383, over its limit of 4.5370. **`joint-volume` 1.0.0 in the same place** passes
one check more (bench-05 `reach` folds, 382 of 384), but only because it moves neck skin that belongs to the head: up
to 3.5 mm on every body. 1.1.0 fades the weights to zero over the four mesh rings before the head part, so nothing of
the head moves and the neck has no step.

**Looked at**, old stack beside new, flat-shaded: the hand of e2e-03 in `P0` and the raised shoulder of e2e-01 and
e2e-03 in `overhead`. The raised shoulder is a little fuller, a small change to the eye. The deep crease between it and
the neck stays, and from behind the top of the shoulder has a small ridge that the old stack does not have. At the thumb
of e2e-03 a crumpled face on the back of the hand is gone, and at the base of the thumb a small slit shows back faces
that it did not show before. Counted, the folded faces of that pose fall from 22 to 18, all of them at the two thumbs:
three fewer along each thumb, one more at each base.

### Engine 0.7.0: the thumb stage on stretched skin only

The second stage has one more option, `strain: 'stretch'`
([ADR-052](adr/ADR-052-correction-within-a-budget-of-the-motion.md)). By default `tension-relax` works on every vertex
with an edge that is stretched or squeezed too much. In a held grip the ball of the thumb is squeezed, not stretched;
the stage evened it out and pushed it into the skin beside it. That is where the pairs of e2e-02 came from:

| pairs inside the hand while the cup is held (the most frequent count of the track) | engine 0.5.0 | engine 0.6.0 | engine 0.7.0 |
| --- | --- | --- | --- |
| e2e-02 | 257 | **264** | 255 |
| e2e-03 | 76 | 65 | 68 |
| e2e-01 | 207 | 181 | 188 |

**C10 in the mirror, sixteen bodies:** 381 of 384, the same three failures as with 0.6.0 (above) and none that the default of 0.5.0
does not have as well (`benchmarks/joint-volume-part6b.json`). The option costs something in these poses: the
folded faces of all 96 are 661, not 538 (704 with the default of 0.5.0), and the pairs 27,741, not 27,704 (28,068). In `P0` there
are 140 pairs fewer than with 0.6.0 and 30 folded faces more; in `stand`, `walk` and `sit` 59 pairs and 31 folded faces more
each; in `reach` and `overhead` nothing changes.

**C10 in Blender** (5.0.1, the authoritative measure; `benchmarks/c10-part6b.json`), the same sixteen bodies: 381 of 384 with the same
three failures as with 0.6.0, and **72 of 72** on the three e2e bodies. The mirror gives the same verdict for all 384 checks and
187 of the 192 counts of folds and pairs; the other five are the pairs of `sit` on five bodies, by 1 to 6 pairs, all under
their limits.

**The margin is smaller than with 0.6.0.** Of the 192 counts of folds and pairs, 81 now equal their limit, the count of the
reference body, where 0.6.0 had 25 (the default of 0.5.0: 102). Most are the hands in `stand` and `walk`, whose squeezed thumb the
stage no longer touches. They pass, because the rule allows as many as the reference has, but with nothing to spare. Against
the default of 0.5.0, 42 counts are lower and one is higher (bench-04 `P0` folds, 24 → 26, limit 28).

**Looked at**, flat-shaded: the hand of e2e-02 around the cup (frame 300) without correction and with the stacks of 0.5.0, 0.6.0 and
0.7.0. 0.6.0 opens a slit at the base of the thumb where back faces show; with 0.7.0 it is much smaller, about as large as in
the skin without any correction. The rest of the hand looks the same.

## Part IV correctives

### `tension-relax` 2.0.0 and `skin-contact` 2.0.0 (the default until engine 0.5.0)

Same purposes, masks and pair definition as 1.0.0. What changed, and why, is in [TEMPORAL.md §8.1](TEMPORAL.md); the
algorithms step by step are in the source headers of `src/engines/deformation/correctives/tension-relax2.ts` and
`src/engines/deformation/correctives/contact2.ts`. Defaults (`DEFAULT_TENSION_RELAX2`, `DEFAULT_CONTACT2`):

| corrective | options that differ from 1.0.0 | meaning |
| --- | --- | --- |
| `tension-relax` 2.0.0 | `limitRings` 4, `projectRounds` 4, `projectIterations` 10, `eps` 0.001, `ceilingFraction` 0.95 | per-vertex limits from a fixed 4-ring neighbourhood; mask-weighted projection sweeps instead of guard rounds |
| `skin-contact` 2.0.0 | `iterations` 8 (fixed), `satCap` 1.5, `depth0`/`depth1` 0.02/0.03 m, `facing0`/`facing1` 0.2/0.4, `alongFloor` 0.5, `spreadRings` 3, `spreadFalloff` 0.6, `guardMode` `single`, `guardSoftness` 0.3, `postGuard` on, `projection` `gauss-seidel` with `projectIterations` 10 and `mobilityRef` 0.001 m, `normals` `current`, `benefitRings` 0, `ignoreWithin` `hand.L`, `hand.R` | push capped by the pair's penetration depth; smooth hold factors in one guard evaluation; no benefit test; pairs inside one hand ignored |

**Guarantees that changed.** 1.0.0 never returned more intersecting pairs or a newly folded face than its input,
because it refused any step that did. 2.0.0 cannot refuse a step without a switch, so it limits both smoothly and
reports them (`pairsBefore`, `pairsAfter`, `newFolds`, `violations`, `worstLogExcess`). Measured cost: one newly folded
face in 96 poses on 16 bodies (bench-05 `reach`, at `neck01`), and C10 3 of 384 checks below 1.0.0
([TEMPORAL.md §8.5](TEMPORAL.md)). The polygon fold guard of 2.0.0 orients a face by the mean skinning rotation of its
corners, not by its dominant bone as 1.0.0 and C10 do; that difference is the likely cause of the bench-05 fold
(not verified).

**Hands.** Pairs inside one hand are not corrected by 2.0.0; a hand against another part is. Finger-to-finger
interpenetration of the generator's mesh therefore stays as skinning gives it. Reason and evidence:
[TEMPORAL.md §8.5](TEMPORAL.md).

**Head (Round G).** 2.0.0 has no head rule (see "What does not hold"). `skin-contact` 2.1.0, in the default stack since
engine 0.6.0, is the same code with head vertices pinned: they never test (no need) and their spread is set to 0
after the ring spread, so they do not move and have mobility 0 in the projection; head triangles still act as
partners. Same options and defaults. Where 2.0.0 gives no head vertex a need or a spread, 2.1.0 performs the same
operations in the same order and returns the same bits ([TEMPORAL.md §10.13](TEMPORAL.md)). The bench-05 `reach` pose
with the new fold at `neck01` above is also the one C10 pose where 2.0.0 moves head vertices; 2.1.0 does not remove
that fold (measured in Part VI: 1 with either).

### `joint-volume` 1.0.0, and 1.1.0 (at the shoulder in the default stack)

Restores the patch volume a bent joint loses under skinning, joint by joint in the order shoulder, elbow, wrist,
fingers, knee (`JOINT_REGIONS`, `DEFAULT_JOINT_VOLUME`). Per joint and side: the volume of the joint's faces about the
head of its centre bone (the skinning benchmark's measure); a soft threshold on the relative change (`deadband` 0.03,
`gain` 0.6, `direction` `loss`); a displacement along the vertex normals weighted by the vertex's summed skin weight on
the joint's bones, solved from the linearised volume with 2 secant steps and a smooth clamp (`maxOffset` 0.012 m).
Continuous in the pose, exact no-op at bind pose and under rigid motion (`tests/deformation-joint-volume.test.ts`).

Run it with `--correctives tension-relax,joint-volume,skin-contact` or `npm run deformation -- joints <id>…`, which
compares DQS, the default stack, and the default stack with `joint-volume` at gain 0.6 and 0.9 on C10 and on the volume
of every joint (`docs/deformation/benchmarks/joint-volume-part4.json`, 16 bodies):

| stack | C10 checks (of 384) | worst shoulder change (range over bodies) | worst elbow | worst hip |
| --- | --- | --- | --- | --- |
| DQS + default | 379 | −27.9 to −42.6 % | +3.4 to +17.0 % | −11.2 to +9.6 % |
| + `joint-volume`, gain 0.6 | 377 | −14.4 to −22.2 % | +3.6 to +18.0 % | unchanged |
| + `joint-volume`, gain 0.9 | 367 | −18.3 to +9.9 % | +3.6 to +18.2 % | unchanged |

- Gain 0.6 halves the shoulder loss on every body and fixes one check (bench-05 `reach` folded faces), but breaks three
  in the `overhead` pose (bench-02 `edgeMin`, bench-06 `edgeMax`, bench-07 folded faces): net −2. Gain 0.9 breaks ten
  more. So it was not in the default stack of Part IV. Behind a relaxed shoulder a gain of 0.4 loses no check, and with
  the head kept still (1.1.0) it is the third stage of the default stack since engine 0.6.0 (above).
- In `loss` mode elbow gains (bent elbows bulge under DQS) are left alone: `both` mode removed them but compressed
  skin that C10 then failed (edge compression), measured during development.
- Wrist (+4.4 to +5.0 %) and knee (−3.2 to +3.9 %) changes are within or near the deadband and barely touched.
- The hip is not in its joint list. The default stack's `skin-contact` flattens the thigh against the belly in `sit`,
  which is where the hip patch loses volume (e2e-02: −8.2 % under DQS, −11.2 % with the default stack). Restoring that
  volume would push the skin back into contact; the two goals conflict there and are not reconciled.

## What the stack guarantees and what it does not

### What holds

Each line holds for one corrective, measured against that corrective's own input.

| corrective | what holds | condition |
| --- | --- | --- |
| `tension-relax` | only vertices with a mask above 0 move, and only those whose dominant bone is in `bones`; no mask region's smallest or largest edge ratio widens, so neither does the whole mesh's | the first part always; the edge-ratio part when `guardViolations` is 0 (reported per pose) |
| `skin-contact` | the number of contact pairs never rises; no triangle or polygon ends folded that was not folded; no body part's edge-ratio range widens, so neither does the whole mesh's; a compressed or stretched edge gets at most `compressedShrink` / `stretchedGrow` worse | always. The polygon test needs face rotations, which the registry always gives |
| `pose-space` | nothing beyond the interpolation itself: no guard | none |
| every corrective | the same body, configuration, pose (and model) give the same positions in one build: no randomness, fixed iteration order | tested for `skin-contact` alone and for the default stack on the `sit` pose (`tests/deformation-c10.test.ts`, skipped without a rig export). The bits of the default stack and of its blend over time are pinned on a small body where every stage works (`tests/deformation-temporal.test.ts`), so CI checks them on a second machine; another CPU architecture is not measured |
| `tension-relax`, `skin-contact` | no change in the bind pose: no strain and no new contact pair | test "a pose with no correctives is plain skinning, and the bind pose needs no correction" (synthetic rig) |
| the default stack; `tension-relax` (any version), `joint-volume` 1.1.0, `skin-contact` 2.1.0, 3.0.0, 4.0.0, 4.1.0 | no head vertex moves (`tension-relax`: only because of its `bones` option, hip and lower spine by default; 2.1.0: head vertices get no need and their spread is set to 0, so they are not moved and have mobility 0 in the projection; 3.0.0: head vertices do not test; 4.x: head vertices are not mobile, the head is a fixed partner) | always; tested with a forearm pressed into the head (`tests/deformation-head-boundary.test.ts`: `skin-contact` 2.1.0 alone and after `tension-relax` 2.0.0, 3.0.0, 4.0.0 and 4.1.0 alone, and 4.x after `tension-relax` 3.0.0), a test that fails when the 2.1.0, 3.0.0 or 4.x rule is removed; for 2.1.0 each half of the pin (spread set to 0, no test) is deleted in turn and each deletion fails one test on a connected neck fixture. A `bones` option of `tension-relax` with head bones would move the head; the default's have none. The default stack as a whole is tested on the same fixtures, and on e2e-03's six C10 poses where its export exists |

### What does not hold

- **The guards are relative to each corrective's own input.** They are not relative to plain skinning, to the bind
  pose or to C10. In the default stack `tension-relax` is held to the skinned positions and `skin-contact` to what
  `tension-relax` returned. A fold or an intersection that `tension-relax` creates becomes part of `skin-contact`'s
  baseline; `skin-contact` will not make it worse, but nothing removes it for that reason. `tension-relax` holds
  ranges per mask region, not per body part, so a body part's extreme ratio may already be wider when `skin-contact`
  starts. Against plain skinning, the default stack therefore holds only the whole mesh's smallest and largest edge
  ratio, and only when `guardViolations` is 0. It holds no fold count, no pair count and no per-part range against
  plain skinning. A different order or another corrective changes which input each guard refers to.
- **The C10 reference body is never read by a corrective.** C10 compares the generated body with an unproportioned
  reference body. `CorrectiveContext` holds only the body being deformed, and every caller of `bodyFromExport()`
  (`src/engines/deformation/run.ts`) passes the generated body. No corrective threshold comes from a reference value.
  Whether a C10 check passes after the stack is a measured outcome ([C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)), not a
  property of any corrective.
- **It is not physics.** No material, mass, volume preservation, force, dynamics or time (section "Practical soft
  tissue vs physical simulation"; [ADR-022](adr/ADR-022-anatomy-and-soft-tissue.md)). Every pose is computed on its own
  from its own skinned positions; no state passes from one pose to the next. The path envelope over the frames of a
  track ([TEMPORAL.md §12](TEMPORAL.md)) has no state either: the order in which frames are asked for changes nothing.
- **It is not continuous in the pose.** `skin-contact` accepts or rejects steps, tries λ in steps of one half, holds
  vertices and splits clusters; `tension-relax`'s guard halves the mask by yes-or-no decisions. Two nearby poses can
  therefore get corrections that differ by a jump, however close the poses are. `pose-space` is smooth in its features (apart from
  a 180° driver rotation) but has no guard. Measured continuity: [TEMPORAL.md](TEMPORAL.md).
- **`skin-contact` 2.0.0 and 1.0.0 have no head rule, so the default stack could move the head until engine 0.5.0.** In each
  iteration 2.0.0 gives a need to every vertex of both triangles of every new intersecting pair (not intersecting in
  the bind pose, not inside one hand), whatever their body part, spreads it 3 rings and moves every vertex whose spread
  need is above 0; the projection then moves only those same vertices again (a vertex with spread 0 has mobility 0 and
  stays put). A vertex of the `head` part (neck, head, jaw, eyes, face bones) therefore
  moves whenever a head triangle is in a new pair or a need spreads to it. Measured: a forearm pressed into the head
  of the test fixture moves head vertices by 7.7, 12.6 and 21.3 mm at 5, 10 and 20 mm of overlap
  (`tests/deformation-head-boundary.test.ts` pins this); on the C10 poses, one of 96 (bench-05-muscular-female
  `reach`: 12 `neck01` vertices, 1.85 mm, the base of the neck against the upper torso); on the motion tracks, 0 mm on
  every frame ([TEMPORAL.md](TEMPORAL.md) §10.13). 1.0.0 rejected every step on that fixture, so it moved nothing
  there; it has no rule either. **Part V is unaffected**: the `character-detail` engine never consumes corrected
  positions (it reads bone frames and Blender-exported head geometry; an architecture test enforces its imports), so
  this affected only the deformation engine's own validation output. `skin-contact` 2.1.0 is 2.0.0 with the
  head pinned (bit-identical to 2.0.0 on 95 of the 96 C10 poses; on the one that differs, the pose above, non-head
  vertices differ too, by up to 1.9247 mm). It is the default's since engine 0.6.0.
- **It does not finish the job.** `skin-contact` may stop with pairs left (`stop` other than `'resolved'`,
  `pairsAfter` above 0); ADR-022 records finger-on-finger pairs left in every pose. `tension-relax` acts only at the
  bones in `bones`. `pose-space` acts only on its regions' vertices.
- **Option values are checked for kind, not range.** `resolvedOptions()` refuses an unknown option name and a value
  of another kind than the option's default (number, string or array; numbers must be finite). A value of the right
  kind but out of a sensible range reaches the corrective as it is.
- **A fingerprint does not pin the defaults.** The defaults of a corrective are not hashed; only its version and the
  options a config sets are ([CACHE.md](CACHE.md), [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)). A change of a default
  without a version bump is reused from the store under the old fingerprint. The content of a pose-space model is
  hashed (above).

## Source comments that differed from the code (fixed)

Found while writing this document by reading the code. Each was corrected in the same Part III change; the right
column says how.

| old comment | what the code does, and the fix |
| --- | --- |
| header of `tension-relax.ts`: "the corrective never makes a region's worst compression or worst stretch worse than plain skinning" | after `guardRounds` rounds it returns the result with any remaining violations and reports them as `guardViolations`, and it compares with its input, not with plain skinning. The header now says so; `guardViolations` was 0 in all 96 C10 poses of the 16 bodies of the mirror regression (`docs/deformation/benchmarks/c10.json`) (the stored default-stack runs in [benchmarks/c10.json](benchmarks/c10.json), section `blender`) |
| header of `tension-relax.ts`: "Strain, mask and solve are continuous in the pose" | true of those steps; the guard rounds and the region split are not continuous. The header now says so |
| header of `deform.ts`: "Every corrective is a pure function of the body, the pose and its options" | `pose-space` also depends on the loaded model. The header now names it, and the model's content is in the run fingerprint |
| header of `deform.ts`: refusing unknown versions and options means "a fingerprint always means the same computation" | option values were not checked and model contents were not hashed. Option kinds are now checked, model contents hashed; the header says that defaults belong to the version |
| `CorrectiveDiagnostics.detail` in `contracts.ts`: "mask size, pairs before/after, RBF weights, …" | no corrective reports RBF weights. The comment now lists what is reported |

## Authoring workflow

How to add a corrective or change one:

1. **Write it as a pure function** of the body, the pose and its options, in a new file next to the three in the
   engine's `correctives/` directory: no file access, no randomness, no import of another engine (test "no production
   code reaches the deformation engine, and it reaches no other engine" checks the engine's imports). Export its id, version, defaults and function, and re-export them from
   `src/engines/deformation/index.ts` as `tension-relax` and `skin-contact` do (`pose-space` keeps its one default,
   `model: ''`, in the registry).
2. **Register it in `CORRECTIVES`** (`deform.ts`) with
   - `version`;
   - `defaults`: every option it accepts. Their keys are the only option names `resolvedOptions()` lets through;
   - `run(ctx, input, options)`, returning `positions`, `detail` and, if it has one, `outOfRange`.

   `run` must return a new array and must not write into `input`. `deformPose()` measures a corrective's movement by
   comparing `input` with the returned positions, and the first corrective's `input` is the `skinned` array itself,
   which `maxCorrection` is measured against. `detail` is written into `deformation.json` and read back from a stored
   run, so it must be small JSON. Use only what `CorrectiveContext` gives; it holds no reference body, and it must
   stay that way.
3. **Validate option ranges inside the corrective** if they need it. `resolvedOptions()` checks names and the kind of
   each value (that of its default), not ranges.
4. **The default stack.** Adding a corrective to `DEFAULT_CORRECTIVES` changes the fingerprint of every default run,
   and it is a decision for an ADR. `--correctives <id,id>` picks only from the default stack; a corrective outside
   it needs its own flag in `src/cli/deformation.ts`, as `pose-space` has `--psd`.
5. **Bump the version on any change** of the algorithm or of a default value. The fingerprint holds the id, the
   version and only the options a spec sets, so a change under the old version keeps the old fingerprint, and `run`
   reuses results computed before the change ([CACHE.md](CACHE.md)). After a bump `resolvedOptions()` refuses the old
   version ("is not available"). The command line builds its stack from `DEFAULT_CORRECTIVES` (through
   `deformationConfig()`) and gives `--psd` the version `POSE_SPACE_VERSION`. These places spell a version out and
   must follow: the `perf` stacks in `perfScaling()` (`experiments.ts`), the test "a run stores its result by
   fingerprint, reads it back with its diagnostics, and ignores a stale or broken file" (for `tension-relax`), the
   test "a pose with no correctives is plain skinning, and the bind pose needs no correction" (for `pose-space`), the
   test "a trained model reproduces its training correction, survives a file round trip, and a model that cannot be
   evaluated is refused" (for `pose-space`), and the tables of this document.
6. **Add tests** in `tests/deformation-engine.test.ts`, describe "deformation engine: geometry and correctives". They
   run on small synthetic meshes (the `sheet()` helper builds a flat grid of quads) and need no Blender and no
   `output/`. Cover at least: no change in the bind pose; no change where there is nothing to correct; every guard,
   on a case built to break it; two runs give the same positions; the configuration refuses an unknown option. Every
   bug fix in pure code gets a test (CLAUDE.md). Tests on real rig exports go in `tests/deformation-c10.test.ts`,
   which is skipped where no rig export exists.
7. **Measure.** The run mode defaults to `disabled`: without `--mode` and with `FAE_DEFORMATION` unset, `run` prints
   that nothing runs and writes nothing.

   | what | command | needs |
   | --- | --- | --- |
   | a rig export of a body, once per body | `npm run deformation -- export <character dir>` | Blender |
   | C10 mirror checks before and after, per corrective: vertices moved, largest displacement, time | `npm run deformation -- run <id>… --mode validation [--correctives …] [--no-cache]` | a rig export |
   | the authoritative C10: Blender's `body_gen.deformation` on the positions of the latest `run` | `npm run deformation -- measure <id>…` | Blender, a `run` |
   | skinning variants with and without the correctives: C10 checks, volume and joint-patch volume, timings | `npm run deformation -- bench <id>…` | a rig export |
   | frame-to-frame continuity of the corrections, repeatability | `npm run deformation -- temporal <id>…` | a rig export |
   | time per stack | `npm run deformation -- perf <id>…` | a rig export |
   | pose-space training and evaluation on held-out poses | `npm run deformation -- psd <id>` | a rig export |
   | the Part II regression gate | `npm run deformation -- part2 <dressed.json>…`, then again with `--correctives none` | the dressed exports in `output/_physics/dressed/`, a matching rig export |

   `--write <file>` on `bench`, `temporal`, `perf`, `psd` and `part2` writes the record to that file; the header of
   `src/cli/deformation.ts` gives files under `docs/deformation/benchmarks/` as examples. Leave it off while
   iterating.
8. **Check before keeping a change.**
   - C10: iterate with the mirror; every C10 claim that is reported cites `measure` in Blender, and mirror numbers
     are labelled as such ([adr/ADR-019-c10-methodology.md](adr/ADR-019-c10-methodology.md)). No check that passed
     before the change may fail after it. Results so far: [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md).
   - The 16-body regression in [MORPHOLOGY.md](MORPHOLOGY.md), under the same rule. `run` and `bench` take several
     rig exports at once.
   - The Part II gate ([adr/ADR-021-part2-gating.md](adr/ADR-021-part2-gating.md),
     [PART2_INTEGRATION.md](PART2_INTEGRATION.md)). `part2` prints how many C5 checks pass and fail (with one line
     per failing or changed check), how many broke or got fixed against
     `docs/physics/benchmarks/garment-regressions.json`, in how many poses G07 and G13 fail (the poses are in the
     `--write` record), which garment QC checks that passed in the registry no longer pass, and in how many poses the
     fingerprint and state hash equal the registry's. With
     `--correctives none` they must be equal in every pose; with the correctives no passing check may fail and G07
     must pass in every pose.
   - Continuity: `temporal` ([TEMPORAL.md](TEMPORAL.md)).
9. **Never tune on the reference body.** The reference body is the yardstick C10 compares against. A corrective must
   not read it, its positions or its measures, and no option may be set from a reference value: C10 would then measure
   the tuning, not the deformation. A pose-space model is never trained on the C10 poses.
10. **Update this document and the corrective's ADR** in the same change.

## Not verified

- Repeatability on another CPU architecture: not tested for any corrective ([CACHE.md](CACHE.md)).
- `run --psd` on a real rig export with a model written by `psd`: the file round trip is tested on a synthetic rig
  only, and no `run --psd` was run for this document.
- The statements on what each guard implies (sections "Guards" and "What the stack guarantees and what it does not")
  follow from reading the code. The tests check them on small synthetic meshes only, and no test drives
  `tension-relax` to `guardViolations` above 0, `skin-contact` into its `minEdgeRatio` or compression guards, or any
  `stop` reason.
- This document reports no test or benchmark outcome of its own, apart from the ADR-017 figure quoted under
  `skin-contact` and the `guardViolations` figure from `benchmarks/c10.json`. Measured results are in the documents
  linked at the top.
