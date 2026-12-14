# Local model integration

**Purpose.** Free local models only, with verifiable licences: download once, cache outside git, run on CPU.

| Model | Licence | Size | Used by |
|---|---|---|---|
| Kokoro-82M (onnx-community/Kokoro-82M-v1.0-ONNX) | Apache-2.0 | ~326 MB | audio (neural narration) |
| Whisper base.en (onnx-community/whisper-base.en) | Apache-2.0 weights, MIT code | ~290 MB | qc (intelligibility), audio (recorded-take alignment) |

### Evaluation: Qwen2.5-1.5B-Instruct for narration refinement (downloaded to the resource cache, not integrated)

Evaluated from its published model card and from this repository's code only. When this evaluation was written,
nothing was downloaded or run, so **the table below has no figure measured here**; the speed is an estimate. Since
then the q4_k_m GGUF (1 117 320 736 bytes) and llama.cpp b13171 were downloaded into the git-ignored resource cache
and run (registry entries `qwen2-5-1-5b-instruct-gguf` and `llama-cpp` in
[registry.json](../resources/registry.json)): 15.8 tokens/s generation on 4 threads, and in its one test the model
did not follow a format instruction. No FAE command loads it, and its quality for FAE tasks is not measured.

| Question | Finding |
|---|---|
| Licence | Apache-2.0 for the 1.5B size (the 3B and 72B sizes use other Qwen licences: check the exact repository before downloading) |
| Size | ~1 GB as a 4-bit GGUF; ~1.5–2 GB RAM while running |
| Speed on 4 vCPU (estimate) | on the order of 10–20 tokens/s with llama.cpp at 4 bits; one line (≤ 25 words) in a few seconds, a film's 10–11 lines in under a minute |
| Role | rewording narration lines only. It does not write stories, choose shots or speak: TTS stays Kokoro |
| Integration | no new dependency: an operator-run loopback server (llama.cpp `llama-server`, MIT; or Ollama, MIT) at `FAE_LLM_URL`. Non-loopback URLs are refused (`isLocalUrl`) |
| Guardrails already in code (`src/engines/story/llm.ts`) | a proposal is rejected if it is over the shot's word budget, adds numbers or dates, duplicates another line, or lowers the critique score. Every proposal is reported, nothing applied silently |
| Risks | small models flatten tone and drift into cliché; they can change facts without using digits (names, places), which the guardrails do not catch — a human still reads the script before approving |
| Need | none for production: the rule-based composer, validator and critique produce complete scripts, and every script is approved by the user anyway |

**Verdict:** optional. Worth a trial only if the user wants alternative wordings to choose from. The ~1.1 GB file is
pinned in `config/resources.json`; the cache does not survive a cloud container, and
`scripts/fetch-resources.sh qwen2-5-1-5b-instruct-gguf llama-cpp` restores it. The trial still needs the user's
approval for the CPU time, and which model Stage 7 uses is an open owner decision
([GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md)). To try it: run a local server, set `FAE_LLM_URL`, and run the story
refinement on a draft. Treat each accepted proposal as a suggestion for the user's script review.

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

- 1.0.0 — Kokoro and Whisper download/cache, ASR helpers (reorganization: `src/audio/models.ts` and `src/audio/asr.ts` → `src/integrations/models`).

## Versioning and rollback

- Implementation version and contract version live in `src/integrations/models/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/integrations/models/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/integrations/models` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
