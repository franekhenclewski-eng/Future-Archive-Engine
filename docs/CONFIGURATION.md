# Configuration

Three layers, from most creative to most technical. Nothing secret is ever stored in the repository.

| Layer | File | Validated by | Examples |
|---|---|---|---|
| Film | `projects/<id>/project.json` | `ProductionSpec` (`src/core/schema.ts`) + `fae validate` | shots, narration, music cue, title |
| Series | `config/series.json` | `SeriesConfig` (`src/core/config.ts`) | narrator voice, archive label, which narration providers a final render accepts |
| Engines | `config/engines.json` | `EnginesConfig` | optional engines switched off |
| Machine | `FAE_*` environment variables | `ENV_VARS` in `src/core/config.ts`; see `.env.example` | output directory, offline mode, model cache |

`npm run fae -- config` prints the series and engine configuration and shows which `FAE_*` variables are set (it
never prints their values).

## Film format

`format` in `project.json` sets the delivered film's size, frame rate and length window (default 1080x1920, 30 fps,
30–45 s). `fae validate` refuses (an error, which blocks production):
- a `width`:`height` other than the aspect the renderers draw. Every quality tier renders at its own fixed size
  (`QUALITY` in `src/engines/render/profiles.ts`: final 1080x1920, high 810x1440, preview 540x960, draft 360x640,
  all 9:16), and compose scales the shots to `format` without keeping their aspect, so a film of another aspect
  would come out stretched. Another size of the same aspect (720x1280, say) is accepted: compose scales it. A width
  or height that is not positive is refused too, and so is an odd one (1089x1936 is 9:16): the delivery encode is
  4:2:0 (`yuv420p`), which libx264 refuses for an odd side, and only at compose, after every shot has rendered.
- an `fps` that is not a whole number from 24 to 60 (`DELIVERY_FPS` in `src/lib/media/encoding.ts`). 24 is the
  lowest of the common delivery rates (24, 25, 30, 48, 50, 60); 60 is the highest of them that the delivery
  encode's H.264 level 4.2 holds at 1080x1920, which allows 64 frames a second.

The QC format check names the spec's own size, frame rate and aspect in its title.

## Series narrator

All episodes use the narrator in `config/series.json` (Kokoro `af_heart`, documentary treatment):
- the story engine writes it into new specs;
- `fae validate` warns when an episode uses a different voice.

Changing the series voice is a creative decision for the user.

## Secrets

The engine needs **no** secret to run: local models, procedural audio, no paid APIs. If the user ever approves
an external service, its key goes into the cloud environment's secret store or a local, git-ignored `.env`, and the
adapter reads it from `process.env`. Never commit it, log it or print it.
