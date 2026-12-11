# Cross-stage generation roadmap

Stage 2 Part III. Which stage owns each generation domain, what it depends on, and the first concrete step. The
shared record, graph and domain interface are described in
[UNIVERSAL_GENERATION_ARCHITECTURE.md](UNIVERSAL_GENERATION_ARCHITECTURE.md); integrity rules in
[GENERATION_INTEGRITY_ADAPTATION.md](GENERATION_INTEGRITY_ADAPTATION.md).

**About the stage plan.** The nine-stage FAE plan is now recorded in [GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md). This
file was written before it, in internal Stage 2 Part III, and keeps its own stage numbers: its Stages 2–7 are one
lower than the global ones, its Stage 1 covers global stages 1 and 2, and its "8–9" is global stage 9. The rest of
this file is unchanged. Read its stage numbers with this table:

| Stage in this file | Global stage ([GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md)) |
|---|---|
| 1 | 1 Visual & Rendering and 2 Rendering Engine Evaluation (the audio engine named "Stage 1" here is global 6; composition and delivery are global 8) |
| 2 | 3 Character & Anatomy |
| 3 | 4 Physics & Animation (internal Stage III) |
| 4 | 5 Assets & Environment |
| 5 | 6 Audio & Cinematic Effects |
| 6 | 7 Story & Content Generation |
| 7 | 8 Post-Production & Delivery |
| 8–9 | 9 Production Orchestration & Optimization (distribution also touches global 8) |

## Ownership

| Stage | Owns | Builds on (must exist first) |
|---|---|---|
| 2 (this) | anatomy, body generation, head and face parts, clothing and hair fitting, character assets and their registry, static object interaction (grasp), character artefact records | Stage 1 renderers, look library, Blender environment |
| 3 | motion for generated bodies, reach and arm IK, grasp approach/hold/release, object manipulation and hand-over, cloth and hair dynamics, pose-time collision and corrective shapes, facial animation, character–character interaction | Stage 2 bodies, rig, sockets, grip solutions, appearance results |
| 4 | layout-as-data, procedural locations, environment objects and props in sets, set-scale geometry generation, lighting from a location | shared record (Stage 2), the prop and interaction-object catalogues (Stage 2), lighting contracts (Stage 1) |
| 5 | sound from scene events (footsteps on materials, object contacts), sound asset adaptation, particles and other effects | Stage 3 contact events, Stage 4 materials and spaces, Stage 1 audio engine |
| 6 | story-driven selection of characters, wardrobe, props and locations; interaction planning from a script | registries and records of Stages 2–5 (something to select from) |
| 7 | post driven by generated metadata, delivery adaptations | records of everything upstream (what changed, what to re-render) |
| 8–9 | orchestration and distribution (per the brief) | not described in the repository: no requirement can be checked |

## Why this order

Code dependencies, not convenience, decide each line:

- **Cloth simulation is Stage 3, not 2.** It needs pose sequences (motion) to be worth anything. The static fitting
  and the per-pose measurements of Part III are its input and its regression test.
- **Pose-time collision fixes are Stage 3.** The C10 and appearance poke-through failures are both linear-blend-skinning
  limits in skinned poses ([C10_DEFORMATION_IMPROVEMENTS.md](character-system/C10_DEFORMATION_IMPROVEMENTS.md),
  [CLOTHING_FIT_SYSTEM.md](character-system/CLOTHING_FIT_SYSTEM.md)). Corrective shapes and collision belong with
  the deformation work that animates them.
- **Drawing solved grips is Stage 3.** The renderers draw the tablet contract only. A solved grasp needs arm IK to
  place the hand, and IK is Stage 3.
- **Environment generation is Stage 4.** Placing props in sets needs layout-as-data, which does not exist (task
  "environment foundation" is still pending). The interaction-object catalogue is ready to be placed.
- **Story-driven selection is Stage 6.** It needs registries to select from. Today only character assets have one.
- **Stage 5 sound from contacts waits for Stage 3,** because there are no dynamic contacts to sound.

## Per stage: what Part III leaves ready, and the first step

### Stage 3: physics and animation

Ready:

- **Bodies:** generated bodies with rig, weights (rest-weight smoothing), C10 measurements in six poses, and
  attachment sockets on the outer surface.
- **Grip solutions:** per hand and object (`GraspSolution`), with contacts, opposition and support.
- **Appearance results:** per-pose measurements: poke-through, layer poke, contact inside.
- **Artefact records:** for body, appearance and grip, so a change in motion invalidates exactly what depends on
  it.

First steps:

1. Arm IK to a solved grip frame, for one prop and one generated body, measured with the grip metrics.
2. Pose-time garment collision (or corrective shapes) for the neck and upper-arm openings, judged by the existing
   appearance gates unchanged.
3. A motion artefact domain (`animation`) with its record adapter.

### Stage 4: environment

Ready:

- **Objects:** interaction objects with sourced masses and forbidden zones.
- **Props:** a prop library with grip sites.
- **Contracts:** the material and lighting contracts.
- **Records:** the asset registry and the artefact graph.

First steps:

1. Layout-as-data on one existing set.
2. An `environment` record adapter.
3. Props placed from the interaction catalogue, with their grips still valid (a placement that moves a grip site
   makes the grip stale through the graph).

### Stage 5: audio and effects

Ready: the audio engine (Stage 1) and the effect profiles.

Needed from earlier stages: contact events (Stage 3) and surface materials per location (Stage 4).

First step: an `audio` record adapter, so a changed shot invalidates its mix stems.

### Stage 6: story

Ready:

- **Typed specs:** characters, appearance specs and interaction intents (`read`, `carry`, `present`...) are typed
  and validated, so a story engine can select them.
- **Registry status:** `availableForProduction` says which assets may be selected.

First step: a selection layer that proposes characters and wardrobe from the registry for a script. Its output is
reviewed by the owner and never auto-approved.

### Stage 7: post and delivery

Ready: the grade stage, composition, delivery conversion and shot QC (Stage 1).

First step: use the artefact graph's regeneration plan to re-render only the shots whose upstream records changed.
Today the render cache uses its own content hash per shot.

## Shared infrastructure: next steps, in order

1. **Persist the graph:** one artefact index per project (records from every report), read by the runners before
   regenerating. Today each runner keeps its own cache.
2. **Use `PhysicalValue` for masses and grasp limits** (mechanical: the source fields already exist).
3. **Record adapters for each domain** as it is touched by its owning stage. Do not retrofit domains that are not
   changing.
4. **Wire the asset registry** into spec validation (`availableForProduction`) when the spec gains an appearance
   field. That field requires owner approval (it changes what productions can contain).
