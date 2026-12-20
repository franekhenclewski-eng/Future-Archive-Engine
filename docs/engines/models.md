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
- **How they were checked (2026-12-14, without credentials).** `/api/models/<repo>/revision/<commit>` answers for both
  commits, and `main` still points at them. For the three ONNX files the tree's LFS `oid` and size, and the
  `x-linked-etag` and `x-linked-size` headers of their `resolve/<commit>/…` URLs, equal the pins. The eight small files
  downloaded from `resolve/<commit>/…` have the pinned size and SHA-256, and their git blob ids equal the tree's
  `oid`. All eleven pins also equal the files of a local cache filled by the earlier, unpinned download on
  2026-12-03, so the models and the output do not change. With that cache, `models verify` passes and the Kokoro and
  Whisper round trip of `tests/voice.test.ts` runs with `FAE_OFFLINE=1` (allowed by the pins alone).
- **Fetch.** `npm run fae -- models fetch` (`fetchModel`) downloads each missing file from
  `https://huggingface.co/<repo>/resolve/<commit>/<file>` into `<cache>/<repo>/<file>`. The body is written to a
  temporary name next to the file (`<file>.<pid>-<random>.part`) and hashed on the way; a body longer than the pin is
  refused as soon as it passes the pinned size, a short body, a size or SHA-256 mismatch, an HTTP error or a broken
  stream deletes the temporary file and fails, and only a matching file is renamed into place. A file already in the
  cache is hashed again and kept when it matches; one that does not match, whose `stat` fails (a link loop, a link
  into a directory this process may not search) or that this process may not read, is replaced by a verified download renamed over it, never deleted
  first, so a refused download leaves the cache as it was and a good file another process has just put in place is
  never removed. A cache directory this process may not read or write fails the fetch with that error. A `.part` file
  left by a process that was killed mid-download is deleted on the next fetch (one whose process still runs and that
  was written within the last hour is left alone; an older one goes even when its pid runs, since the pid may now be
  another process); it is never read as a model file, since only the pinned names are loaded. `scripts/setup.sh` runs
  `models fetch` at every session start.
- **Load.** transformers.js only reads local files: `env.allowRemoteModels` is always `false`. It would otherwise
  download from the mutable `main` branch, and kokoro-js cannot pass a revision at all. Before each model load
  `configureTransformers` runs `fetchModel`: every cached file is hashed against its pin, a file that differs is
  replaced by a verified download from the pinned commit, and the load fails when downloads are off
  (`FAE_OFFLINE=1` or "models" disabled in `config/engines.json`). A missing model is fetched the same way (lazily, on
  first use). The loaders keep their model for the process, so this costs one hash per model and process: 0.73 s for
  Kokoro (326 MB) and 0.61 s for Whisper (291 MB), measured on 4 vCPU with a warm page cache. No flag skips it.
- **`modelCached`** checks that every pinned file is present at its pinned size, without hashing: it runs in provider
  availability, `models status`, the QC skip decision and test collection, many times per process. A file it cannot
  inspect (no permission on the cache, a link loop) counts as not cached, so these report the model missing instead
  of failing. The hash is checked when a file is written (the only writer is `fetchModel`, since transformers.js cannot
  download), before every model load, at every `models fetch`, and on demand with `npm run fae -- models verify`
  (re-hashes every cached file, no download, exit 1 on a missing or different file, or one it cannot inspect or read). A
  same-size file changed after it was fetched therefore shows as cached in `models status` but is refused or replaced
  at the next load.
- **What is outside the pins.** The voice packs are read from the kokoro-js npm package (`voices/*.bin`, locked by
  `package-lock.json`), not from Hugging Face. Only the pinned files are loaded: transformers.js 3.8.1 reads no other
  file for these two models (its optional reads, `generation_config.json` for Whisper, are pinned), and a file
  missing from the cache fails the load instead of being downloaded. A file swapped between the hash and the read by
  another process with write access to the cache is not caught; that process could change `node_modules` as well.
- **Changing a pin** is a model change: read the new commit, list the files the loader reads for the dtype in use,
  record each size and SHA-256 (LFS `oid`, cross-checked on the downloaded bytes), update the
  `kokoro-82m-onnx`/`whisper-base-en-onnx` records in `docs/resources/registry.json` (version, `download.url` at the
  commit, total size), and re-check narration and the intelligibility QC before using it. `tests/models-pinning.test.ts`
  checks the shape of the pins and that the registry names the pinned commit.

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
approval for the CPU time, and which model global stage 7 uses is an open owner decision
([GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md)). To try it: run a local server, set `FAE_LLM_URL`, and run the story
refinement on a draft. Treat each accepted proposal as a suggestion for the user's script review.

## Public interface (`src/integrations/models/index.ts`)

`MODELS`, `modelCached`, `modelCacheDir`, `modelFileUrl`, `fetchModel`, `verifyModel`, `configureTransformers`,
`readAudio16k`, `transcribe*`, `wordErrorRate`, `textSimilarity`, `normaliseWords`.

## Configuration

`FAE_MODEL_CACHE` (default `assets/cache/hf`), `FAE_OFFLINE=1`, or `"disabled": ["models"]` in
`config/engines.json` — no downloads; features that need an uncached model degrade with a reported WARN.

## Errors

A missing model with downloads off throws with the command that fixes it (`npm run fae -- models fetch`); so does a
cached file that differs from its pin (the file is kept as it was, and never loaded). Behind a proxy Node needs `NODE_USE_ENV_PROXY=1` (the
npm scripts set it). A downloaded file whose size or SHA-256 differs from its pin fails with `sha256 mismatch for
<url>` and is not kept (upstream changed, or the download was tampered with). A revision that is not a 40-hex commit,
a repository that is not an owner/name id, and a file with no pin of its own or a path that could leave
`<cache>/<repo>` are refused by `fetchModel`, `verifyModel` and the load before any download or read.

## Tests

`tests/voice.test.ts` (WER, alignment; the ASR round-trip runs only when the model is cached).
`tests/models-pinning.test.ts` (every model has a 40-hex commit and a 64-hex SHA-256 and positive size per file,
the file lists match what the loaders read, `modelCached` needs the pinned sizes, the download refuses a wrong hash, a
longer body, an HTTP error and a broken stream without leaving a partial file, `fetchModel` replaces a corrupted file
and never downloads with `FAE_OFFLINE=1`, a load re-hashes the cache and replaces or refuses a same-size file that
differs, an inherited pin and an escaping path are refused, a stale `.part` file is removed and never counts as cached,
the registry records name the pinned commit, transformers.js is never allowed to download; an injected fetch, no
network).

## Changelog

- 1.1.0 (contract 1.1.0, additive) — models pinned by Hugging Face commit and per-file size and SHA-256; FAE downloads
  and verifies the files itself (`fetchModel`, `verifyModel`, `modelFileUrl`, `ModelInfo.revision` and `pins`);
  transformers.js never downloads; every model load re-hashes the cached files first; Whisper lists all seven files it
  reads (was four); `modelCached` checks sizes; stale `.part` files of killed downloads are removed; `models fetch` no
  longer loads the models after downloading them; new `models verify`. Same files, no output change.
- 1.0.0 — Kokoro and Whisper download/cache, ASR helpers (reorganization: `src/audio/models.ts` and `src/audio/asr.ts` → `src/integrations/models`).

## Versioning and rollback

- Implementation version and contract version live in `src/integrations/models/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/integrations/models/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/integrations/models` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
