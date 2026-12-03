# Roadmap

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

## Next (v0.2) — quality of the film

- [ ] **Production narration**: choose a voice path (recorded human VO via `projects/<id>/voice/`, a local
      neural TTS such as Piper if its model licence checks out, or an approved paid API). *Needs a decision.*
- [ ] Characters: higher-fidelity heads/hands, cloth-like parka shading, secondary motion, blink and breathing
- [ ] Lighting: baked ambient occlusion for static sets, contact shadows under props and feet
- [ ] Look-dev regression: golden stills per set compared with a perceptual threshold in CI
- [ ] More SFX variety (room-specific impulse responses), second music cue

## Later (v0.3) — breadth

- [ ] More sets: ocean platform, observatory, desert test site, city archive room, train interior
- [ ] More story templates bound to those sets; LLM refinement adapter (`StoryModel`) once approved
- [ ] Prop library growth through kit-bashing helpers; optional glTF import for CC0 assets with licence manifest
- [ ] Remote render workers (several cloud sessions or a CPU pool) sharing a cache in object storage
- [ ] Publishing package: title/description/hashtags, thumbnail variants, platform presets (Shorts/Reels/TikTok)
- [ ] Web review UI: script diff, shot-by-shot playback, approve/reject with notes

## Known limitations

- Only two sets and one story template; the generator cannot stage topics that need other places.
- Rendering is CPU-bound: ~10–12 min per film at final quality on 4 vCPUs.
- Flite narration is intelligible but robotic and is labelled as scratch in every QC report.
