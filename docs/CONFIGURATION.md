# Configuration

Three layers, from most creative to most technical. Nothing secret is ever stored in the repository.

| Layer | File | Validated by | Examples |
|---|---|---|---|
| Film | `projects/<id>/project.json` | `ProductionSpec` (`src/core/schema.ts`) + `fae validate` | shots, narration, music cue, title |
| Series | `config/series.json` | `SeriesConfig` (`src/core/config.ts`) | narrator voice, archive label, which narration providers a final render accepts |
| Engines | `config/engines.json` | `EnginesConfig` | optional engines switched off |
| Render | `config/render.json` | `RenderConfig` (`src/core/config.ts`) | render backends, Cycles feature flag, Blender, render profiles |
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
- a frame larger than the H.264 level the delivery encode declares allows: level 4.2, 8,704 macroblocks (16x16) a
  frame (`DELIVERY_LEVEL` in `src/lib/media/encoding.ts`). 1080x1920 is 8,160 and 1116x1984 8,680; 1134x2016 (8,946)
  and every larger 9:16 size are refused, because libx264 encodes them with only a warning into a stream labelled with
  a level it breaks. Inside that frame limit every allowed frame rate is inside the level's rate limit (8,704 × 60 =
  522,240 macroblocks a second).
- an `fps` that is not a whole number from 24 to 60 (`DELIVERY_FPS` in `src/lib/media/encoding.ts`). 24 is the
  lowest of the common delivery rates (24, 25, 30, 48, 50, 60); 60 is the highest of them that the delivery
  encode's H.264 level 4.2 holds at 1080x1920, which allows 64 frames a second.

The QC format check names the spec's own size, frame rate and aspect in its title.

## Render backends

`config/render.json` → `backends` decides which renderer draws a shot (`src/pipeline/backends.ts`):
- `backends.default` (`"threejs"` or `"cycles"`; committed: `"threejs"`) is the backend a shot asks for when its
  spec names none. A shot's own `render.backend` always wins over it.
- `backends.cycles.enabled` (committed: `false`) is the Cycles feature flag; `FAE_CYCLES=1` switches it on for one
  session.

A shot is planned once per run, before rendering (`planBackends`):
1. It asks for its `render.backend`, else for `backends.default`. A shot that asks for Three.js is drawn by
   Three.js.
2. A shot that asks for Cycles is drawn by Cycles only when the flag is on, the shot has no blockers
   (`cyclesBlockers`: a character without a cinematic build, an action or held prop the Blender side does not
   implement, more than one walk) and a Blender of at least `cycles.minVersion` is found. Otherwise it falls back
   to Three.js, and the run log and the shot's record in `output/<id>/state.json` say why.

With the committed default nothing changes for a shot without `render.backend`: it is drawn by Three.js and is
never reported as a fallback. With `"default": "cycles"`, every such shot asks for Cycles and falls back, with the
reason, wherever Cycles cannot draw it. The other readers follow the same rule:
- `fae validate` warns about each shot that asks for Cycles but has blockers, and names `render.backend` or
  `backends.default` as the source of the request (the flag and Blender belong to the session and are not checked
  there);
- `fae estimate` takes the same default when it picks the backend each shot is costed for;
- production shot QC judges a shot as Cycles or Three.js output by the backend that drew it, from the shot's record
  in `output/<id>/state.json`, so a shot that fell back is judged as Three.js output; the shot-qc CLI does the same,
  and judges a shot with no record by the backend it asks for.

The production-defaults rule F (`fae new`: physical falloff for dual-backend productions) looks only at an explicit
`render.backend`. Run profiles follow the run quality (`cycles.qualityToProfile`: draft → draft, preview → review,
high → high, final → production). See [engines/cycles.md](engines/cycles.md).

## Series narrator

All episodes use the narrator in `config/series.json` (Kokoro `af_heart`, documentary treatment):
- the story engine writes it into new specs;
- `fae validate` warns when an episode uses a different voice.

Changing the series voice is a creative decision for the user.

## Secrets

The engine needs **no** secret to run: local models, procedural audio, no paid APIs. If the user ever approves
an external service, its key goes into the cloud environment's secret store or a local, git-ignored `.env`, and the
adapter reads it from `process.env`. Never commit it, log it or print it.
