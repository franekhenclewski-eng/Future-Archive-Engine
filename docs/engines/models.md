# Local model integration

**Purpose.** Free local models only, with verifiable licences: download once, cache outside git, run on CPU.

| Model | Licence | Size | Pinned commit | Used by |
|---|---|---|---|---|
| Kokoro-82M (onnx-community/Kokoro-82M-v1.0-ONNX) | Apache-2.0 | ~326 MB | `1939ad2a8e416c0acfeecc08a694d14ef25f2231` | audio (neural narration) |
| Whisper base.en (onnx-community/whisper-base.en) | Apache-2.0 weights, MIT code | ~290 MB | `51eefc0af78b103839eda9e7e4f4186acc6517fe` | qc (intelligibility), audio (recorded-take alignment) |

### Pinned downloads

The models are pinned like `config/resources.json`: one Hugging Face commit per model (`revision` in
`src/integrations/models/models.ts`) and, for every file the loader reads, its size and SHA-256 at that commit
(`pins`). Nothing is downloaded from a branch.

| Model | Files (all read at run time, `dtype` fp32) |
|---|---|
| Kokoro | `config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model.onnx` (kokoro-js: `StyleTextToSpeech2Model` and `AutoTokenizer`; the voice packs ship in the kokoro-js npm package and are read from there) |
| Whisper | `config.json`, `generation_config.json`, `preprocessor_config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/encoder_model.onnx`, `onnx/decoder_model_merged.onnx` (transformers.js ASR pipeline: model config, generation config, `WhisperProcessor` and the two fp32 sessions) |

- **Where the pins come from.** The commit is what `https://huggingface.co/api/models/<repo>/revision/main` returned on
  2026-12-14 (both repositories were last changed in 2025-02 and 2024-10). The SHA-256 of the three ONNX files is the
  LFS `oid` that the commit's tree (`/api/models/<repo>/tree/<commit>`) lists; the small files are not in LFS, so
  their SHA-256 was computed from the bytes downloaded at the commit, whose git blob id matches the tree's `oid`.
  All eleven hashes were checked again on the files downloaded by `models fetch`, and they equal those of a local
  cache filled by the earlier, unpinned download on 2026-12-03: the models and the output do not change.
- **Fetch.** `npm run fae -- models fetch` (`fetchModel`) downloads each missing file from
  `https://huggingface.co/<repo>/resolve/<commit>/<file>` into `<cache>/<repo>/<file>`. The body is written to a
  temporary name next to the file and hashed on the way; a body longer than the pin is refused as soon as it passes
  the pinned size, a size or SHA-256 mismatch deletes the temporary file and fails, and only a matching file is renamed
  into place. A file
  already in the cache is hashed again and kept when it matches; one that does not match is deleted and downloaded
  again. `scripts/setup.sh` runs `models fetch` at every session start, so every session re-checks the whole cache
  (about 1 s of hashing for ~620 MB measured here with a warm page cache, 4–6 s for the whole command).
- **Load.** transformers.js only reads local files: `env.allowRemoteModels` is always `false`. It would otherwise
  download from the mutable `main` branch, and kokoro-js cannot pass a revision at all. A model that is not cached is
  first fetched through `fetchModel` (lazily, on first use) unless downloads are off.
- **`modelCached`** checks that every pinned file is present at its pinned size, without hashing: it runs before
  every model load, in provider availability and in test collection, and hashing ~620 MB there is too slow for that.
  The hash is checked when a file is written (the only writer is `fetchModel`, since transformers.js cannot
  download), at every `models fetch`, and on demand with `npm run fae -- models verify` (re-hashes every cached file,
  no download, exit 1 on a missing or different file). A same-size file changed in place after it was fetched is
  therefore seen by `verify` and the next `fetch`, not by `models status`.
- **Changing a pin** is a model change: read the new commit, list the files the loader reads for the dtype in use,
  record each size and SHA-256 (LFS `oid`, cross-checked on the downloaded bytes), and re-check narration and the
  intelligibility QC before using it. `tests/models-pinning.test.ts` checks the shape of the pins.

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

`MODELS`, `modelCached`, `modelCacheDir`, `modelFileUrl`, `fetchModel`, `verifyModel`, `configureTransformers`,
`readAudio16k`, `transcribe*`, `wordErrorRate`, `textSimilarity`, `normaliseWords`.

## Configuration

`FAE_MODEL_CACHE` (default `assets/cache/hf`), `FAE_OFFLINE=1`, or `"disabled": ["models"]` in
`config/engines.json` — no downloads; features that need an uncached model degrade with a reported WARN.

## Errors

A missing model with downloads off throws with the command that fixes it (`npm run fae -- models fetch`).
Behind a proxy Node needs `NODE_USE_ENV_PROXY=1` (the npm scripts set it). A downloaded file whose size or SHA-256
differs from its pin fails with `sha256 mismatch for <url>` and is not kept (upstream changed, or the download was
tampered with); a revision that is not a 40-hex commit is refused before any download.

## Tests

`tests/voice.test.ts` (WER, alignment; the ASR round-trip runs only when the model is cached).
`tests/models-pinning.test.ts` (every model has a 40-hex commit and a 64-hex SHA-256 and positive size per file,
the file lists match what the loaders read, `modelCached` needs the pinned sizes, the download refuses a wrong hash, a
longer body, an HTTP error and a broken stream without leaving a partial file, `fetchModel` replaces a corrupted file
and never downloads with `FAE_OFFLINE=1`, transformers.js is never allowed to download; an injected fetch, no
network).

## Changelog

- 1.1.0 (contract 1.1.0, additive) — models pinned by Hugging Face commit and per-file size and SHA-256; FAE downloads
  and verifies the files itself (`fetchModel`, `verifyModel`, `modelFileUrl`, `ModelInfo.revision` and `pins`);
  transformers.js never downloads; Whisper lists all seven files it reads (was four); `modelCached` checks sizes;
  `models fetch` no longer loads the models after downloading them; new `models verify`. Same files, no output change.
- 1.0.0 — Kokoro and Whisper download/cache, ASR helpers (reorganization: `src/audio/models.ts` and `src/audio/asr.ts` → `src/integrations/models`).

## Versioning and rollback

- Implementation version and contract version live in `src/integrations/models/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/integrations/models/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/integrations/models` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
