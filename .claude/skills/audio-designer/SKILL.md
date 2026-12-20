---
name: audio-designer
description: Design narration, ambience, SFX and music for a Future Archive film via the spec (shot.audio, narration, voice, music) and the procedural audio library (src/engines/audio). Use when adding or tuning sounds, fixing mix/loudness/sync QC failures, or wiring a narration provider.
---

# Audio designer

Reference: docs/AUDIO.md. Mix levels are in `mix` (`src/core/style.ts`).

## Per-shot sound design (spec)

```json
"audio": {
  "ambience": ["lab-room-tone", "instrument-hum"],
  "sfx": [{ "id": "relay-click", "at": 0.4, "gain": -4 }, { "id": "signal-burst", "at": 1.1, "gain": 0 }],
  "musicIntensity": 0.55,
  "footsteps": true
}
```

- Every visual event gets a sound at the **same shot-relative time** as its keyframe (flash, alarm on, screen
  glitch, device charge). QC measures the climax sync (luma onset vs audio onset): pass ≤ 3 frames (100 ms), fail > 6 frames.
- Ambience changes at cuts tell the audience the place changed; keep one bed constant through a scene.
- Music: raise `musicIntensity` monotonically to the climax, `musicCut` at the impact time, silence/coda after.
- Leave narration space: no loud SFX within ±0.3 s of a line start; music ducks automatically.
- **Sound ↔ picture** (validator warnings, `src/engines/story/sound-picture.ts`). Off-screen sources are fine;
  contradictions are not:
  - alarm/klaxon without alarm lights (an `*.alarm` track or an alert/anomaly preset);
  - impact-boom without a flash or shake; whiteout-ring without a flash;
  - flashlight-click with no flashlight;
  - a `footstep-*` cue on another floor than the set's `footstepSurface`;
  - only exterior beds indoors, or only interior beds outdoors (wind layered over the room tone is fine);
  - a new full flash nobody hears (a whiteout carried over a cut counts as the previous shot's);
  - alarm lights with no alarm sound in this or the previous shot;
  - a character walking in frame with `audio.footsteps: false`.
  Add a rule there (with a test in `tests/sound-picture.test.ts`) when a new event sound needs a visible source.

## Adding a sound

Add a generator to `SFX` in `src/engines/audio/sfx.ts` (category, description, defaultDuration, gainDb, `gen(duration,
seed)`) built from `dsp.ts` (noise colours, biquads with frequency envelopes, ADSR, oscillators, reverb,
saturation). Listen: `npx tsx -e "import {renderSfx} from './src/engines/audio/sfx.ts'; import {writeWav} from './src/engines/audio/buffer.ts'; writeWav('/tmp/x.wav', renderSfx('alarm', 2, 1))"`.
The library test checks every sound is finite, non-silent, ≤ 0 dBFS and deterministic.

## Narration

- `voice.provider: "flite"` is a scratch voice. Say so in every report. QC marks it WARN.
- Real narration: record or obtain lines as `projects/<id>/voice/S01-0.wav` … and set `provider: "file"`.
- Paid TTS: only after the user approves provider and cost; implement it in `tts/provider.ts` and make it require
  `FAE_TTS_APPROVED=1` and an env key. Today every external provider is a stub that always refuses, and no code
  reads `FAE_TTS_APPROVED`. Never commit keys.
- If a line is sped up beyond ×1.2 (see logs: `tempo`), shorten the text instead.

## Fixing QC audio failures

| QC check | Typical cause | Fix |
|---|---|---|
| loudness | very sparse or very dense mix | normalisation loop handles ±; check for a single loud SFX dominating (lower its gain) |
| av-measured | flash keyframe and SFX not aligned | align `post.flash` key, `sfx.at` and `musicCut` |
| av-structural | cue placed after shot end | move cue inside shot + handle |
