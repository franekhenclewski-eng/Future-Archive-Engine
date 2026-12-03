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

## Series narrator

All episodes use the narrator in `config/series.json` (Kokoro `af_heart`, documentary treatment):
- the story engine writes it into new specs;
- `fae validate` warns when an episode uses a different voice.

Changing the series voice is a creative decision for the user.

## Secrets

The engine needs **no** secret to run: local models, procedural audio, no paid APIs. If the user ever approves
an external service, its key goes into the cloud environment's secret store or a local, git-ignored `.env`, and the
adapter reads it from `process.env`. Never commit it, log it or print it.
