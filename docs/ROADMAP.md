# Roadmap

## Nine-stage product roadmap

The product roadmap is now [GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md): the nine global stages, their status with
evidence, and how they map to the internal Stage 1, Stage 2 and Stage III work. Resources for every stage are in
[resources/RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md). This file stays the release history (v0.1–v0.3)
and the release-level backlog.

## Done (v0.1)

- [x] Production spec schema, validator, timeline with transition handles, script/shot-list output
- [x] 3D runtime in headless Chromium: lab interior and station exterior sets, device and props, lighting presets,
      animated screens, particles, volumetric cones, cinematic grade
- [x] Procedural characters with consistent definitions, walk/work/react clips, held flashlights
- [x] Camera rigs: static, dolly, orbit, track, crane, POV; handheld and shake
- [x] Procedural audio: 23 SFX, original music cue, auto footsteps, ducking, −14 LUFS mastering, cue sheet
- [x] Narration adapters: Flite scratch voice, recorded-file provider, silent; inert stub for external services
- [x] Captions and documentary graphics with safe-area layout; SRT side-car
- [x] Composition (cuts, dissolves, dips), delivery encode
- [x] QC with 13 automated checks, previews and reports
- [x] Resumable pipeline: hash cache, parallel shot rendering, retries, approvals, history, file queue
- [x] Rule-based story generator (one template), 8 Claude Code skills
- [x] ARCHIVE 001 — THE LAST SIGNAL produced end-to-end

## Done (v0.2) — production upgrade

**Narration**
- [x] Local neural TTS: Kokoro-82M, Apache-2.0, CPU.
- [x] Recorded takes: one file per line, or one continuous take split and aligned with local Whisper.
- [x] Voice tiers in QC.
- [x] ASR intelligibility check.

**Characters**
- [x] Anatomy, articulated hands with fingers, faces with restrained expressions.
- [x] Modular outfits, helmets and visors.
- [x] IK acting and foot roll.

**Sets**
- [x] A modular kit and six new sets: biotech lab, control centre, service corridor, observatory, research
      platform, array exterior.

**Rendering**
- [x] GTAO, thin-lens depth of field, PMREM environment reflections, per-shot seeded randomness.
- [x] Measured cost per feature (docs/RENDERING.md).

**Story engine v2**
- [x] Nine narrative structures and five story worlds, with stage tables per set.
- [x] Story critique inside `validate`.
- [x] Concept scoring.
- [x] Fixed operator titles.
- [x] Local-only LLM refinement adapter.

**Audio v2**
- [x] 39 procedural sounds (set ambiences, five footstep surfaces, set-specific events).
- [x] Per-set reverb.
- [x] Four music cues.

**Pipeline v2**
- [x] Visual-only render cache keys: narration, caption and sound edits never re-render 3D.
- [x] Verified cache (frame count, size, sha256).
- [x] Stage retries.
- [x] Memory-aware worker count.
- [x] Engine version and a timing breakdown per run.

**QC v2**
- [x] Per-shot exposure, scene integrity, character framing (runtime projection + occlusion), story critique and
      dead air.
- [x] Production readiness separate from technical QC.
- [x] Approvals remain human.

**Consistency**
- [x] Set clocks and screens follow the story's time.

## Done (v0.3) — architecture and production readiness

- Engines with manifests, SemVer versions, contracts and a compatibility check; boundaries enforced by tests.
- CI (static, unit, integration render, manual draft film); dependency and licence inventory.
- Run policy (drafts without approval, labelled), four film states, creative review, delivery package.
- Framing preflight and framing intent; exposure against lighting intent; insert clipping; narration line and
  caption sync checks; sound ↔ picture and identity rules; reaction shots as lost profiles; hair fix.

## Next (v0.3) — quality of the film

- [ ] Characters still read as stylised mannequins. Next steps: sculpted head meshes from a CC0/CC-BY base with
      a licence file, skinned deformation instead of rigid segments, cloth shading.
- [ ] Look-dev regression: golden stills per set compared with a perceptual threshold in CI.
- [ ] Escalation over-the-shoulder and reaction shots in dark presets: a rim light that follows the subject
  (today they pass as declared low-key only while the subject reads).
- [ ] More music: a second cue per structure family, stingers bound to cuts.
- [ ] Optional local LLM for narration refinement (global stage 7). Qwen2.5-1.5B-Instruct (Apache-2.0) and llama.cpp
      are downloaded and checked in the git-ignored resource cache, not integrated. *Needs a decision*: CPU time
      (15.8 tokens/s on 4 vCPU) and output quality.

## Later — breadth

- [ ] More sets: city archive room, train interior, desert test site.
- [ ] Prop library growth through kit-bashing helpers; optional glTF import for CC0 assets with a licence
      manifest.
- [ ] Remote render workers (several cloud sessions or a CPU pool) sharing a cache in object storage.
- [ ] Publishing package: title/description/hashtags, thumbnail variants, platform presets.
- [ ] Web review UI: script diff, shot-by-shot playback, approve/reject with notes.

## Known limitations

- **CPU-only rendering.** About 3 s per frame at final quality on SwiftShader. A 38 s film is ~1150 frames, so
  roughly 20–25 min with 3 workers on 4 vCPU. A GPU would make it 20–50× faster with no code change.
- **Character fidelity.** Characters are procedural and stylised; close-ups show it.
- **Narration lines** are rule-based. No LLM is installed or connected (a candidate is only in the download cache).
- **Kokoro** is a synthetic voice: production tier, but it must be disclosed where platforms require it.
- **The story engine** can only stage what the sets and stage tables support. A topic that needs another place
  falls back to the closest world.
