# Cross-stage generation roadmap

Internal Stage 2 Part III (global stage 3). Which stage owns each generation domain, what it depends on, and the
first concrete step. The shared record, graph and domain interface are described in
[UNIVERSAL_GENERATION_ARCHITECTURE.md](UNIVERSAL_GENERATION_ARCHITECTURE.md); integrity rules in
[GENERATION_INTEGRITY_ADAPTATION.md](GENERATION_INTEGRITY_ADAPTATION.md).

**About the stage plan.** Stage numbers in this document are global stages, the nine stages of
[GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md). This file was written before that plan, in internal Stage 2 Part III. Until
2026-12-20 it used an older numbering, in which its Stages 2–7 were one lower than the global ones. The key to it
is the [table](GLOBAL_ROADMAP.md#global-stage--the-older-numbering-of-cross_stage_generation_roadmapmd) in
GLOBAL_ROADMAP.md. On that date its stage labels were rewritten in global numbers and its own copy of that table
was removed; no owner, dependency or order changed.

## Ownership

| Stage | Owns | Builds on (must exist first) |
|---|---|---|
| 3 (this) | anatomy, body generation, head and face parts, clothing and hair fitting, character assets and their registry, static object interaction (grasp), character artefact records | Stages 1 and 2 renderers, look library, Blender environment |
| 4 | motion for generated bodies, reach and arm IK, grasp approach/hold/release, object manipulation and hand-over, cloth and hair dynamics, pose-time collision and corrective shapes, facial animation, character–character interaction | Stage 3 bodies, rig, sockets, grip solutions, appearance results |
| 5 | layout-as-data, procedural locations, environment objects and props in sets, set-scale geometry generation, lighting from a location | shared record (Stage 3), the prop and interaction-object catalogues (Stage 3), lighting contracts (Stage 1) |
| 6 | sound from scene events (footsteps on materials, object contacts), sound asset adaptation, particles and other effects | Stage 4 contact events, Stage 5 materials and spaces, the existing audio engine (this stage's baseline) |
| 7 | story-driven selection of characters, wardrobe, props and locations; interaction planning from a script | registries and records of Stages 3–6 (something to select from) |
| 8 | post driven by generated metadata, delivery adaptations | records of everything upstream (what changed, what to re-render) |
| 9 | orchestration and distribution (per the brief; distribution also touches Stage 8) | not described in the repository: no requirement can be checked |

## Why this order

Code dependencies, not convenience, decide each line:

- **Cloth simulation is Stage 4, not 3.** It needs pose sequences (motion) to be worth anything. The static fitting
  and the per-pose measurements of internal Stage 2 Part III are its input and its regression test.
- **Pose-time collision fixes are Stage 4.** The C10 and appearance poke-through failures are both linear-blend-skinning
  limits in skinned poses ([C10_DEFORMATION_IMPROVEMENTS.md](character-system/C10_DEFORMATION_IMPROVEMENTS.md),
  [CLOTHING_FIT_SYSTEM.md](character-system/CLOTHING_FIT_SYSTEM.md)). Corrective shapes and collision belong with
  the deformation work that animates them.
- **Drawing solved grips is Stage 4.** The renderers draw the tablet contract only. A solved grasp needs arm IK to
  place the hand, and IK is Stage 4.
- **Environment generation is Stage 5.** Placing props in sets needs layout-as-data, which does not exist (task
  "environment foundation" is still pending). The interaction-object catalogue is ready to be placed.
- **Story-driven selection is Stage 7.** It needs registries to select from. Today only character assets have one.
- **Stage 6 sound from contacts waits for Stage 4,** because there are no dynamic contacts to sound.

## Per stage: what internal Stage 2 Part III leaves ready, and the first step

### Stage 4: physics and animation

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

### Stage 5: environment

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

### Stage 6: audio and effects

Ready: the audio engine (this stage's baseline) and the effect profiles.

Needed from earlier stages: contact events (Stage 4) and surface materials per location (Stage 5).

First step: an `audio` record adapter, so a changed shot invalidates its mix stems.

### Stage 7: story

Ready:

- **Typed specs:** characters, appearance specs and interaction intents (`read`, `carry`, `present`...) are typed
  and validated, so a story engine can select them.
- **Registry status:** `availableForProduction` says which assets may be selected.

First step: a selection layer that proposes characters and wardrobe from the registry for a script. Its output is
reviewed by the owner and never auto-approved.

### Stage 8: post and delivery

Ready: the grade stage and shot QC (Stage 1), and composition and delivery conversion (this stage's baseline).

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
