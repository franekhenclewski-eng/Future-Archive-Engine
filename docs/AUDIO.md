# Audio engine

All sound in a Future Archive film is generated or imported by `src/engines/audio`. There are no sample packs and no
stock music. Every procedural sound renders deterministically from a seed, so re-mixing a film gives the same
mix.

## Signal flow

```
narration (TTS provider → treatment → silence trim → tempo fit) ───────────────┐
ambience beds per shot (looped, 0.25 s crossfades at cuts)                       │
SFX cues (shot.audio.sfx) + auto footsteps (from locomotion, per-set surface)   ─┤─ per-shot acoustic bus
                                                     └─ reverb(room, damp) × wet ┘   (set acoustics)
music cue (intensity curve from shots, hard cut at climax, coda)                ─┐
                                    buses ─▶ ducking (music −9 dB under VO, 60 ms attack / 450 ms release)
master: sum → gain → limiter (−2 dBFS ceiling) → measure (ffmpeg ebur128) → repeat ≤ 4× until −14 ±0.5 LUFS
outputs: output/<id>/audio/mix.wav, stem-*.wav, cues.json (the cue sheet QC uses)
```

Levels come from `mix` in `src/core/style.ts`:

| Bus | Level |
|---|---|
| narration | −3 dB |
| music | −14 dB |
| ambience | −20 dB |
| SFX | −8 dB |
| master target | −14 LUFS, true peak ≤ −1.5 dBTP |

## Spec → sound

| Spec field | Effect |
|---|---|
| `shot.audio.ambience: string[]` | Looped beds for the shot. Story-engine drafts use the set's `defaultAmbience` from the catalog. |
| `shot.audio.sfx: [{id, at, gain, duration?}]` | One-shot effects at shot-relative times. |
| `shot.audio.musicIntensity: 0..1` | Keyframes the music intensity curve (tempo, density, register, riser). |
| `shot.audio.musicCut: seconds` | Hard music cut (the climax silence); the coda starts after it. |
| `shot.audio.footsteps: bool` | Footsteps at the heel strikes of the locomotion plan (`footstepEvents`; the legacy walk solver in a pinned production), on the set's `footstepSurface`: concrete, snow, tile, metal or gravel. |
| `spec.music.cue / seed` | Which score (below) and its seed. |
| `shot.narration[].text / spoken / at` | Caption text / text sent to TTS / start time. |

## Set acoustics (`ACOUSTICS` in `sfx-v2.ts`)

SFX and footsteps of a shot go through a bus with a reverb tuned to the set. Ambience beds already contain
their space and stay dry.

| Set | wet | room | damp | Character |
|---|---|---|---|---|
| lab-interior | 0.22 | 0.75 | 0.4 | small concrete room |
| station-exterior | 0.04 | 0.3 | 0.7 | open snow, almost dry |
| biotech-lab | 0.20 | 0.62 | 0.2 | hard tiled surfaces, bright |
| control-center | 0.12 | 0.55 | 0.6 | large room, carpet and panels |
| service-corridor | 0.30 | 0.88 | 0.35 | long metal tunnel |
| observatory | 0.34 | 0.92 | 0.3 | resonant dome |
| research-platform | 0.05 | 0.3 | 0.7 | open sea deck |
| array-exterior | 0.03 | 0.25 | 0.8 | open desert |

## SFX library (`sfx.ts` + `sfx-v2.ts`)

There are 39 procedural generators. Each one is normalised to ≤ −0.2 dBFS peak (unit-tested) and differs
measurably from the others (spectral-centroid tests in `tests/audio-v2.test.ts`).

- **Ambience:**
  - lab room tone, instrument hum, device drone, exterior wind, fluorescent buzz;
  - `sea-swell`, `rain-deck`, `control-room-hum`, `biolab-air`, `corridor-machinery`, `dome-interior`,
    `desert-wind`.
- **Footsteps:** concrete, snow, `footstep-metal`, `footstep-tile`, `footstep-gravel`. They are triggered
  automatically by the heel strikes and scuffs of the locomotion plan, turn and balance steps included (a pinned production:
  by the legacy walk solver), with per-step variation. A step of a run is louder and shorter than a walking one.
- **Events:**
  - wind gust, static, signal burst/blip, relay click, flashlight click, typing, teleprinter, alarm, device
    charge, impact boom, whiteout ring, sting, sub drop, low whoosh, paper;
  - `thunder`, `servo`, `door-hiss`, `steam-burst`, `klaxon`, `console-beep`.

Story-engine drafts pick set-specific events from each stage's `sounds`:

| Stage `sounds` key | Examples |
|---|---|
| `alarm` | klaxon in the biotech lab, control centre and corridor |
| `arrive` | door hiss at the biotech lab entrance |
| `climax` | steam burst in the corridor |
| `storm` | rain on deck plus thunder on the platform |

To add a sound, register a generator with a category, a description, a default duration and a gain. Then add a
test that it is not silent and does not clip.

## Music (`music.ts`)

A cue is a function of a `MusicPlan` (`duration`, intensity curve, `cutAt`, `motifAt`, `seed`), so the score
always fits the edit exactly.

| Cue | Key / colour | Used by (story engine) | Character |
|---|---|---|---|
| `archive-tension` | D minor, tritone G# | mysterious-discovery, documentary-investigation, ARCHIVE 001 | detuned pad, heartbeat pulse 62→110 bpm, riser, FM bell motif D–A–G# |
| `deep-pulse` | A minor | unknown-signal, inexplicable-phenomenon, alternate-history | sub drone with slow beating, sonar pings whose rate follows intensity, minor-second cluster above 0.55, ping motif E–C–B |
| `cold-glass` | E Phrygian | experiment-out-of-control, discovery-with-consequences, unexpected-technology | bowed drone, glassy FM arpeggio that rises with intensity, high shimmer, motif E–F–B |
| `quiet-hours` | Cmaj7 → Am9 | ordinary-disturbing | soft electric-piano chords, one detuned high B creeping in above 0.4, no riser: the cut is a dead stop (blackout) |

All cues cut hard at `musicCut` and return as a low coda after a breath of silence.

## Narration and TTS

Providers implement `TtsProvider` (`tts/provider.ts`). Every result carries a **tier**, and QC uses the tier to
decide production readiness.

| Provider | Tier | Status | Notes |
|---|---|---|---|
| `kokoro` | neural (production) | working | Kokoro-82M (Apache-2.0) run locally on CPU through kokoro-js/ONNX. Model load takes ~6 s; synthesis is ~0.2× real time on 4 vCPU. Curated voices with the author's grades: `af_heart` (A, default), `af_bella`, `bf_emma`, `af_nicole`, plus male voices graded C/C+. It is a **synthetic voice**: disclose it where a platform requires that. |
| `file` | recorded (production) | working | Recorded VO in `projects/<id>/voice/`: one file per line (`S03-0.wav`; wav, flac, mp3, m4a or ogg, the line id and the extension in any letter case) or one continuous take. A take is split by silence detection, transcribed locally with Whisper and aligned to the script. Lines are cleaned (high-pass, denoise, de-ess, compression, loudness). |
| `flite` | scratch | working | CMU Flite through ffmpeg. Robotic. **Blocks production readiness.** |
| `silent` | placeholder | working | Silence of estimated length, for timing only. **Blocks production readiness.** |
| `external` | external | stub | Always throws: no external provider is connected, and no code reads `FAE_TTS_APPROVED` today. The variable is reserved for a provider implemented later, only after the user approves it and its cost, with its key in the environment. |

Local models are downloaded once into `assets/cache/hf` (not committed) with `npm run fae -- models fetch`
(~620 MB), from pinned Hugging Face commits with every file SHA-256 verified on download and again before each model
load ([engines/models.md](engines/models.md)). `models status` shows what is cached (sizes only); `models verify`
re-hashes it.

| Model | Repository | Licence | Size | Purpose |
|---|---|---|---|---|
| Kokoro-82M | onnx-community/Kokoro-82M-v1.0-ONNX | Apache-2.0 | ~326 MB | narration |
| Whisper base.en | onnx-community/whisper-base.en | Apache-2.0 weights, MIT code | ~290 MB | narration intelligibility QC and take alignment |

Each line is cached by a hash of the spoken text, the voice spec and the processing-chain version. The line
then gets the voice treatment (`documentary` or `transmission`), is silence-trimmed and is time-fitted: if it
would overrun the gap before the next line, it is sped up with `atempo` (max ×1.3, logged).

Intonation for Kokoro is steered through punctuation in `spoken`:
- commas and full stops create pauses;
- ellipses and em dashes create longer pauses;
- `speakable()` in the composer turns years, clock times and small numbers into words.

## Sync

Sound events are anchored to shots (shot-relative times), so re-timing a shot moves its sounds. QC measures
A/V sync at the climax: the light onset in the decoded video against the impact onset in the decoded audio.

## Audio QC

| Check | Result |
|---|---|
| loudness | −14 LUFS ±1, true peak |
| `av-structural` | every cue lies inside its shot; narration lines do not overlap |
| `av-measured` | flash-to-impact offset |
| `narration` | voice tier; scratch or placeholder blocks production; a film with no narration line ("film has no narration") blocks it too |
| `intelligibility` | local Whisper transcribes the mix and compares the transcript with the script |
| `audio-dead-air` | no silent stretch outside the intended climax silence |
