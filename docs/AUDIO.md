# Audio engine

All sound in a Future Archive film is generated or imported by `src/audio` — no sample packs, no stock music.

## Signal flow

```
narration (TTS provider → pitch/treatment → silence trim → tempo fit) ─┐
ambience beds per shot (looped, 0.25 s crossfades at cuts)             ├─▶ buses ─▶ ducking ─▶ master
SFX cues (spec: shot.audio.sfx) + auto footsteps (from locomotion)     │      (music −9 dB under VO,
music cue (intensity curve from shots, hard cut at climax, coda)      ─┘       60 ms attack / 450 ms release)
master: sum → gain → limiter (−2 dBFS ceiling) → measure (ffmpeg ebur128) → repeat ≤ 4× until −14 ±0.5 LUFS
outputs: output/<id>/audio/mix.wav, stems/*.wav, cues.json (cue sheet used by QC)
```

Levels come from `mix` in `src/core/style.ts` (narration −3 dB, music −14 dB, ambience −20 dB, SFX −8 dB,
target −14 LUFS, true peak ≤ −1.5 dBTP).

## Spec → sound

| Spec field | Effect |
|---|---|
| `shot.audio.ambience: string[]` | Looped beds for the shot (e.g. `lab-room-tone`, `instrument-hum`, `exterior-wind`) |
| `shot.audio.sfx: [{id, at, gain, duration?}]` | One-shot effects at shot-relative times |
| `shot.audio.musicIntensity: 0..1` | Keyframes the music intensity curve (pulse tempo, density, riser) |
| `shot.audio.musicCut: seconds` | Hard music cut (the climax silence); the coda starts after |
| `shot.audio.footsteps: bool` | Footsteps from the walk solver on the environment's surface (concrete/snow) |
| `shot.narration[].text / spoken / at` | Caption text / text sent to TTS / start time |

## SFX library (`sfx.ts`)

23 procedural generators: room tone, instrument hum, device drone, exterior wind, wind gust, static,
signal burst/blip, relay click, flashlight click, typing, teleprinter, fluorescent buzz, alarm, device charge,
impact boom, whiteout ring, sting, sub drop, low whoosh, paper, footsteps (concrete, snow). Each renders
deterministically from a seed and is normalised to ≤ −0.2 dBFS peak (unit-tested). To add one: register a
generator with category, description, default duration and gain.

## Music (`music.ts`)

`archive-tension`: original generative cue — D-minor pad with a tritone colour, a pulse that accelerates from
62 to 110 bpm with intensity, a riser into the climax, an FM bell motif, reverb, a hard cut at `musicCut` and a
low coda. Seeded (`spec.music.seed`).

## Narration & TTS

Providers implement `TtsProvider` (`tts/provider.ts`):

| Provider | Status | Notes |
|---|---|---|
| `flite` | working | CMU Flite through ffmpeg. Free and offline, **robotic — scratch only**. `production: false` |
| `file` | working | Recorded VO: `projects/<id>/voice/<lineId>.wav` (lineId = `S03-0`). `production: true` |
| `silent` | working | Silence of estimated length (timing work without audio tools) |
| `external` | stub | Throws unless `FAE_TTS_APPROVED=1` **and** a key are set. Implement only after the user approves a provider and its cost |

Each line is cached by a hash of the spoken text and the voice spec, gets the voice treatment (`documentary` or
`transmission`), silence-trimmed, then time-fitted: if it would overrun the gap before the next line it is sped
up with `atempo` (max ×1.3, logged). The QC `narration` check reports which provider produced the film and
**warns when narration is not production grade**.
