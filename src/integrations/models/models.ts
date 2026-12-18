/**
 * Local ML models (free, licence-checked, CPU-only) and their on-disk cache.
 *
 * Models are downloaded once from Hugging Face into assets/cache/hf (git-ignored)
 * and loaded offline afterwards, so production runs do not depend on the network
 * (and do not hit Hugging Face rate limits). `npm run fae -- models fetch` warms
 * the cache explicitly; it is also done lazily on first use.
 *
 * Pinning (Dec 2026), like config/resources.json: every model is pinned to one Hugging Face commit (`revision`) and
 * every file the loader reads to its size and SHA-256 at that commit (`pins`). FAE downloads the files itself from
 * https://huggingface.co/<repo>/resolve/<commit>/<file> (`fetchModel`): each is written to a temporary name, hashed,
 * deleted on a mismatch and renamed into place only when it matches. Every model load re-hashes the cached files
 * first (`configureTransformers`), so a file that changed after it was fetched is never read. transformers.js is never
 * allowed to download (`env.allowRemoteModels = false`): it would read the mutable `main` branch, and kokoro-js cannot
 * pass a revision.
 * Hashes come from the Hugging Face LFS metadata of the commit (LFS files) or from the downloaded bytes whose git blob
 * id matches the commit's tree (small files); see docs/engines/models.md. Changing a pin is a model change: record
 * the new commit, sizes and hashes, and re-check the output.
 *
 * Licence review (Dec 2026) — see docs/TECH_STACK.md:
 *   kokoro   onnx-community/Kokoro-82M-v1.0-ONNX  Apache-2.0 weights & code; trained on permissive /
 *            non-copyrighted audio; commercial use allowed. Voice packs ship inside the kokoro-js npm package.
 *   whisper  onnx-community/whisper-base.en (ONNX export of openai/whisper-base.en)  Apache-2.0 (weights),
 *            MIT (reference code). Used only for verification (QC) and aligning recorded takes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { ROOT } from '../../core/paths.js';
import { offline } from '../../core/config.js';

/** Size and SHA-256 of one model file at the pinned commit. */
export interface ModelFilePin {
  sha256: string;
  bytes: number;
}

export interface ModelInfo {
  id: string;
  repo: string;
  /** Hugging Face commit every file is downloaded from (40 hex digits, never a branch). */
  revision: string;
  /** Every file the loader reads for `dtype`; all must be in the cache, at their pinned size, for offline loading. */
  files: string[];
  /** Size and SHA-256 of each entry of `files` at `revision`. */
  pins: Record<string, ModelFilePin>;
  dtype: 'fp32' | 'q8' | 'fp16';
  licence: string;
  purpose: string;
  approxMB: number;
}

export const MODELS: Record<'kokoro' | 'whisper', ModelInfo> = {
  kokoro: {
    id: 'kokoro',
    repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    revision: '1939ad2a8e416c0acfeecc08a694d14ef25f2231',
    files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model.onnx'],
    pins: {
      'config.json': { bytes: 44, sha256: 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f' },
      'tokenizer.json': { bytes: 3497, sha256: '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34' },
      'tokenizer_config.json': { bytes: 113, sha256: 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20' },
      'onnx/model.onnx': { bytes: 325532232, sha256: '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb' },
    },
    dtype: 'fp32',
    licence: 'Apache-2.0 (weights and code), commercial use permitted',
    purpose: 'neural narration (production TTS)',
    approxMB: 326,
  },
  whisper: {
    id: 'whisper',
    repo: 'onnx-community/whisper-base.en',
    revision: '51eefc0af78b103839eda9e7e4f4186acc6517fe',
    files: ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model.onnx', 'onnx/decoder_model_merged.onnx'],
    pins: {
      'config.json': { bytes: 2197, sha256: 'c8a0de5ed8a083565a4319db29d0c210fda35b4d6076c2d711cae53ae00f3cb1' },
      'generation_config.json': { bytes: 1556, sha256: '3479b1f44a07e41db799e22599222fee5816738036def94a39841cb9cdbb4120' },
      'preprocessor_config.json': { bytes: 339, sha256: 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d' },
      'tokenizer.json': { bytes: 2405679, sha256: '5eb60cec1e77aeeb6869a2bb5a8e01a84c3fe5d072d75369343021fe6f5310d0' },
      'tokenizer_config.json': { bytes: 282662, sha256: '93879c3dccdd4b976f709acd85b44778873f30c275e67026f30ca1e4c975230c' },
      'onnx/encoder_model.onnx': { bytes: 82468078, sha256: '1cc86302d480b061452d348638064383ab41b6f3333ddd0e423532d14edaf535' },
      'onnx/decoder_model_merged.onnx': { bytes: 208519480, sha256: 'e98d168e2d82e7fb4fabcceabc4ec8ef986c864ddd5fc66ff3ef1410cd2c5cff' },
    },
    dtype: 'fp32',
    licence: 'Apache-2.0 (openai/whisper-base.en weights), MIT code',
    purpose: 'speech recognition for narration QC and recorded-take alignment',
    approxMB: 290,
  },
};

export const modelCacheDir = () => process.env.FAE_MODEL_CACHE ?? path.join(ROOT, 'assets', 'cache', 'hf');

/** Where transformers.js looks for a file of `m` (its cache key and local path are both <cache>/<repo>/<file>). */
const modelFilePath = (m: ModelInfo, file: string) => path.join(modelCacheDir(), m.repo, file);

/** Download URL of a pinned file: the commit, never a branch. */
export const modelFileUrl = (m: ModelInfo, file: string) => `https://huggingface.co/${m.repo}/resolve/${m.revision}/${file}`;

const SAFE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A relative path whose every segment starts with a letter or digit: no "..", no absolute path, no backslash. */
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

/** The pin of `file`, only when `m.pins` has it as its own key (never one inherited from Object.prototype). */
const pinOf = (m: ModelInfo, file: string): ModelFilePin | undefined => (Object.hasOwn(m.pins, file) ? m.pins[file] : undefined);

/**
 * Why `m` cannot be used: a repository that is not an owner/name id, a revision that is not a commit, or a file with
 * no pin of its own or a path that could leave <cache>/<repo>. null when it is usable.
 */
function modelInfoProblem(m: ModelInfo): string | null {
  if (!SAFE_REPO.test(m.repo)) return `model repository "${m.repo}" is not an owner/name id`;
  if (!/^[0-9a-f]{40}$/.test(m.revision)) return `model ${m.repo}: revision must be a 40-hex commit, not "${m.revision}"`;
  for (const f of m.files) if (!SAFE_FILE.test(f) || !pinOf(m, f)) return `model ${m.repo}: file "${f}" has no pin or an unsafe path`;
  return null;
}

function assertUsableModel(m: ModelInfo): void {
  const problem = modelInfoProblem(m);
  if (problem) throw new Error(problem);
}

/**
 * Every pinned file is in the cache at its pinned size. Hashes are not re-read here: this runs in provider
 * availability, `models status` and test collection, many times per process. They are checked when a file is written
 * (`downloadVerified`), once per model load before transformers.js reads the files (`configureTransformers`), on
 * every `models fetch` (scripts/setup.sh runs it at each session start) and by `models verify`. A file this process
 * cannot inspect (no permission on the cache, a link loop) is not cached either: it could not be loaded.
 */
export function modelCached(m: ModelInfo): boolean {
  if (modelInfoProblem(m)) return false;
  return m.files.every((f) => {
    let st: fs.Stats | undefined;
    try {
      st = fs.statSync(modelFilePath(m, f), { throwIfNoEntry: false });
    } catch {
      return false;
    }
    return st !== undefined && st.isFile() && st.size === pinOf(m, f)?.bytes;
  });
}

/** SHA-256 of a file, streamed (the model files are up to 326 MB). */
async function sha256OfFile(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

/**
 * Why a cached file does not match its pin, or null when it does (size first, then SHA-256). A file whose `stat` fails
 * (a link loop, no permission on the cache) does not match either, as in `modelCached`, and neither does one that
 * cannot be read for its hash (no read permission): `verifyModel` reports it, and `fetchModel` replaces it with a
 * verified download, or fails with the fs error when the cache directory itself cannot be read or written.
 */
async function pinProblem(file: string, pin: ModelFilePin): Promise<string | null> {
  let st: fs.Stats | undefined;
  try {
    st = fs.statSync(file, { throwIfNoEntry: false });
  } catch (e) {
    return `cannot be inspected (${(e as NodeJS.ErrnoException).code ?? String(e)})`;
  }
  if (!st?.isFile()) return 'missing';
  if (st.size !== pin.bytes) return `${st.size} bytes, pinned ${pin.bytes}`;
  let sha256: string;
  try {
    sha256 = await sha256OfFile(file);
  } catch (e) {
    return `cannot be read (${(e as NodeJS.ErrnoException).code ?? String(e)})`;
  }
  return sha256 === pin.sha256 ? null : `sha256 ${sha256}, pinned ${pin.sha256}`;
}

/**
 * Download `url` to `dest` only if its bytes match `pin`: the body is streamed to a temporary file next to `dest` and
 * hashed on the way, and renamed into place only when size and SHA-256 match. A body longer than the pin is refused
 * as soon as it passes the pinned size. On a mismatch or any error the temporary file is deleted and `dest` is left
 * as it was.
 */
export async function downloadVerified(url: string, dest: string, pin: ModelFilePin, fetchImpl: typeof fetch = fetch): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.part`;
  try {
    const res = await fetchImpl(url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`download of ${url} failed: HTTP ${res.status}`);
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        bytes += chunk.length;
        if (bytes > pin.bytes) return done(new Error(`download of ${url} sent more than the pinned ${pin.bytes} bytes: refusing it`));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), meter, fs.createWriteStream(tmp, { flags: 'wx' }));
    const sha256 = hash.digest('hex');
    if (bytes !== pin.bytes || sha256 !== pin.sha256)
      throw new Error(`sha256 mismatch for ${url}: got ${sha256} (${bytes} bytes), pinned ${pin.sha256} (${pin.bytes} bytes); refusing it (upstream changed?)`);
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export interface FetchModelOptions {
  /** Injected fetch (tests); the default is Node's global fetch. */
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

/** Is a process with this pid running? (EPERM: it runs under another user.) */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A partial download not written for this long has no download behind it, whatever runs under its pid now. */
export const STALE_PARTIAL_MS = 60 * 60_000;

/**
 * Delete the temporary files (`<file>.<pid>-<hex>.part`) that `downloadVerified` left next to `dest` when its process
 * was killed mid-download (up to 326 MB each). A file whose process still runs and that was written within
 * STALE_PARTIAL_MS is another download in progress and is kept; one not written for longer is removed even when its
 * pid runs, since that pid may now be another process. Partial files are never read as model files: they are not
 * renamed into place and `modelCached` ignores them.
 */
function removeStalePartials(dest: string, log?: (line: string) => void): void {
  const dir = path.dirname(dest);
  const base = path.basename(dest);
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  for (const name of entries) {
    if (!name.startsWith(`${base}.`)) continue;
    const pid = /^\.(\d+)-[0-9a-f]{8}\.part$/.exec(name.slice(base.length))?.[1];
    if (pid === undefined) continue;
    const written = fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
    if (written === undefined) continue;
    if (processAlive(Number(pid)) && Date.now() - written < STALE_PARTIAL_MS) continue;
    log?.(`! removing an interrupted download: ${path.join(dir, name)}`);
    fs.rmSync(path.join(dir, name), { force: true });
  }
}

/**
 * Make every pinned file of `m` present and verified in the cache. A file already there is re-hashed and kept when
 * it matches its pin. A missing file, or one that does not match or cannot be inspected (`pinProblem`), is downloaded
 * from the pinned commit through `downloadVerified`, unless downloads are off (FAE_OFFLINE=1 or "models" disabled in
 * config/engines.json): a file that does not match is replaced only by a verified download renamed over it, never
 * deleted first, so a refused or failed download leaves the cache as it was and a good file another process has just
 * put in place is never removed. Either way this throws unless every file matches its pin, so a file that does not is
 * never loaded.
 */
export async function fetchModel(m: ModelInfo, o: FetchModelOptions = {}): Promise<{ downloaded: string[]; present: string[] }> {
  assertUsableModel(m);
  const out = { downloaded: [] as string[], present: [] as string[] };
  for (const f of m.files) {
    const dest = modelFilePath(m, f);
    const pin = pinOf(m, f)!;
    removeStalePartials(dest, o.log);
    const problem = await pinProblem(dest, pin);
    if (!problem) {
      out.present.push(f);
      continue;
    }
    const state = problem === 'missing' ? 'is not cached' : `has a cached ${f} that does not match its pin (${problem})`;
    if (offline()) throw new Error(`model ${m.repo} ${state} and downloads are off (FAE_OFFLINE=1 or "models" disabled in config/engines.json) — run: npm run fae -- models fetch`);
    if (!o.fetch && (process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== '1')
      throw new Error(`model ${m.repo} must be downloaded; behind a proxy Node's fetch needs NODE_USE_ENV_PROXY=1 (the npm scripts set it)`);
    if (problem !== 'missing') o.log?.(`! ${m.repo}/${f} in the cache does not match its pin (${problem}): replacing it with a verified download`);
    o.log?.(`· downloading ${m.repo}/${f} @ ${m.revision.slice(0, 12)} (${(pin.bytes / 1e6).toFixed(1)} MB)`);
    await downloadVerified(modelFileUrl(m, f), dest, pin, o.fetch);
    out.downloaded.push(f);
  }
  return out;
}

/** Re-hash every cached file of `m` against its pin, without any download. One line per problem; [] = verified. */
export async function verifyModel(m: ModelInfo): Promise<string[]> {
  assertUsableModel(m);
  const problems: string[] = [];
  for (const f of m.files) {
    const p = await pinProblem(modelFilePath(m, f), pinOf(m, f)!);
    if (p) problems.push(`${f}: ${p}`);
  }
  return problems;
}

/**
 * Configure transformers.js for this model: it only ever loads local files from the cache, and only after every file
 * has been hashed against its pin in this process (`fetchModel`: a file that differs is replaced by a verified download
 * from the pinned commit, or the load fails when downloads are off). Called once per model load (the loaders keep
 * their model for the process); the hash takes 0.73 s for Kokoro (326 MB) and 0.61 s for Whisper (291 MB) with a warm
 * page cache, measured on 4 vCPU.
 */
export async function configureTransformers(m: ModelInfo, o: FetchModelOptions = {}) {
  const { env } = await import('@huggingface/transformers');
  env.cacheDir = modelCacheDir();
  env.localModelPath = modelCacheDir();
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  await fetchModel(m, o);
  return env;
}

/** Decode any audio file to 16 kHz mono float32 (for ASR) via ffmpeg. */
export async function readAudio16k(file: string): Promise<Float32Array> {
  const { run } = await import('../../lib/media/ffmpeg.js');
  const tmp = `${file}.16k.f32`;
  await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 'f32le', tmp]);
  const b = fs.readFileSync(tmp);
  fs.rmSync(tmp);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}
