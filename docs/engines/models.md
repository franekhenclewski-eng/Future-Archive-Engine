# Local model integration

**Purpose.** Free local models only, with verifiable licences: download once, cache outside git, run on CPU.

| Model | Licence | Size | Used by |
|---|---|---|---|
| Kokoro-82M (onnx-community/Kokoro-82M-v1.0-ONNX) | Apache-2.0 | ~326 MB | audio (neural narration) |
| Whisper base.en (onnx-community/whisper-base.en) | Apache-2.0 weights, MIT code | ~290 MB | qc (intelligibility), audio (recorded-take alignment) |

Qwen2.5-1.5B-Instruct (Apache-2.0, ~1 GB at Q4) was evaluated for narration refinement and is **not installed**:
it needs the user's approval for the download and CPU time. The story engine talks to any loopback
OpenAI-compatible server instead (`FAE_LLM_URL`).

## Public interface (`src/integrations/models/index.ts`)

`MODELS`, `modelCached`, `modelCacheDir`, `configureTransformers`, `readAudio16k`, `transcribe*`,
`wordErrorRate`, `textSimilarity`, `normaliseWords`.

## Configuration

`FAE_MODEL_CACHE` (default `assets/cache/hf`), `FAE_OFFLINE=1`, or `"disabled": ["models"]` in
`config/engines.json` — no downloads; features that need an uncached model degrade with a reported WARN.

## Errors

A missing model with downloads off throws with the command that fixes it (`npm run fae -- models fetch`).
Behind a proxy Node needs `NODE_USE_ENV_PROXY=1` (the npm scripts set it).

## Tests

`tests/voice.test.ts` (WER, alignment; the ASR round-trip runs only when the model is cached).

## Changelog

- 1.0.0 — Kokoro and Whisper download/cache, ASR helpers (moved from `src/audio` in the reorganization).

## Versioning and rollback

- Implementation version and contract version live in `src/integrations/models/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/integrations/models/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/integrations/models` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
