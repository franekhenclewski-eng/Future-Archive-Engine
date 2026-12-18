/**
 * Local speech models (Kokoro, Whisper) are pinned like config/resources.json: one Hugging Face commit per model and a
 * size and SHA-256 per file, downloaded by FAE itself from that commit and verified before it is moved into the cache.
 * transformers.js is never allowed to download (it would read the mutable `main` branch). No test here uses the
 * network: downloads go through an injected fetch.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as models from '../src/integrations/models/models.js';
import { MODELS, modelCached, type ModelInfo } from '../src/integrations/models/models.js';

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/** Every file left under `dir`, relative to it. */
const listFiles = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
        .sort()
    : [];

/** A fetch that serves `files` (url → bytes) and records every url it is asked for. */
function fakeFetch(files: Record<string, Buffer | string>) {
  const urls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const body = files[url];
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(typeof body === 'string' ? body : new Uint8Array(body));
  }) as typeof fetch;
  return { fetch: f, urls };
}

let dir: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-models-'));
  for (const k of ['FAE_MODEL_CACHE', 'FAE_OFFLINE']) saved[k] = process.env[k];
  process.env.FAE_MODEL_CACHE = path.join(dir, 'cache');
  delete process.env.FAE_OFFLINE;
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const FILE_A = '{"model_type":"test"}\n';
const FILE_B = 'weights '.repeat(64);
/** A small model in the shape of MODELS, served by fakeFetch. */
const testModel = (): ModelInfo => ({
  id: 'test',
  repo: 'test-org/test-model',
  revision: 'a'.repeat(40),
  files: ['config.json', 'onnx/model.onnx'],
  pins: {
    'config.json': { sha256: sha(FILE_A), bytes: Buffer.byteLength(FILE_A) },
    'onnx/model.onnx': { sha256: sha(FILE_B), bytes: Buffer.byteLength(FILE_B) },
  },
  dtype: 'fp32',
  licence: 'test',
  purpose: 'test',
  approxMB: 0,
});
const servedFiles = (m: ModelInfo, over: Record<string, string> = {}) => ({
  [`https://huggingface.co/${m.repo}/resolve/${m.revision}/config.json`]: over['config.json'] ?? FILE_A,
  [`https://huggingface.co/${m.repo}/resolve/${m.revision}/onnx/model.onnx`]: over['onnx/model.onnx'] ?? FILE_B,
});

describe('model pins (src/integrations/models/models.ts)', () => {
  it('pins every model to a commit and every file by sha256 and size', () => {
    for (const m of Object.values(MODELS)) {
      expect(m.repo, m.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(m.revision, m.id).toMatch(/^[0-9a-f]{40}$/);
      expect(m.files.length, m.id).toBeGreaterThan(0);
      expect(new Set(m.files).size, m.id).toBe(m.files.length);
      expect(Object.keys(m.pins).sort(), m.id).toEqual([...m.files].sort());
      for (const f of m.files) {
        expect(f, `${m.id}/${f}`).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/);
        expect(m.pins[f].sha256, `${m.id}/${f}`).toMatch(/^[0-9a-f]{64}$/);
        expect(Number.isInteger(m.pins[f].bytes) && m.pins[f].bytes > 0, `${m.id}/${f}`).toBe(true);
        expect(models.modelFileUrl(m, f)).toBe(`https://huggingface.co/${m.repo}/resolve/${m.revision}/${f}`);
      }
      const mb = m.files.reduce((s, f) => s + m.pins[f].bytes, 0) / 1e6;
      expect(Math.abs(mb - m.approxMB), `${m.id}: approxMB ${m.approxMB} vs pinned ${mb.toFixed(1)} MB`).toBeLessThan(5);
    }
  });

  it('lists every file transformers.js and kokoro-js read for the dtype in use', () => {
    // Kokoro (kokoro-js): StyleTextToSpeech2Model (config.json, onnx/model.onnx for fp32) + AutoTokenizer; voices ship in the npm package.
    expect([...MODELS.kokoro.files].sort()).toEqual(['config.json', 'onnx/model.onnx', 'tokenizer.json', 'tokenizer_config.json']);
    // Whisper (ASR pipeline): config, generation config, WhisperProcessor (preprocessor_config.json + tokenizer) and both fp32 sessions.
    expect([...MODELS.whisper.files].sort()).toEqual([
      'config.json',
      'generation_config.json',
      'onnx/decoder_model_merged.onnx',
      'onnx/encoder_model.onnx',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
    ]);
    for (const m of Object.values(MODELS)) expect(m.dtype, m.id).toBe('fp32');
  });

  it('modelCached requires every pinned file at its pinned size', () => {
    const m = testModel();
    const root = path.join(process.env.FAE_MODEL_CACHE!, m.repo);
    expect(modelCached(m)).toBe(false);
    fs.mkdirSync(path.join(root, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config.json'), FILE_A);
    expect(modelCached(m)).toBe(false);
    fs.writeFileSync(path.join(root, 'onnx/model.onnx'), FILE_B);
    expect(modelCached(m)).toBe(true);
    fs.writeFileSync(path.join(root, 'onnx/model.onnx'), FILE_B.slice(1));
    expect(modelCached(m)).toBe(false);
  });

  // Graphify review of pull request 7 (81dd6bd, S11-4): a cache this process cannot inspect made modelCached throw
  // (ELOOP, EACCES), and with it kokoroProvider.available(), `fae models status` and the QC intelligibility check.
  it('modelCached reports a model it cannot inspect in the cache as not cached, and so does the Kokoro provider', async () => {
    const m = testModel();
    const loop = path.join(dir, 'loop');
    fs.mkdirSync(loop);
    fs.symlinkSync('b', path.join(loop, 'a'));
    fs.symlinkSync('a', path.join(loop, 'b'));
    process.env.FAE_MODEL_CACHE = path.join(loop, 'a'); // every stat under it fails with ELOOP
    expect(modelCached(m)).toBe(false);
    expect(modelCached(MODELS.kokoro)).toBe(false);
    process.env.FAE_OFFLINE = '1';
    const { kokoroProvider } = await import('../src/engines/audio/tts/kokoro.js');
    await expect(kokoroProvider.available()).resolves.toBe(false);
    // no permission to search the cache (EACCES); root's permission override makes this case untestable as root
    if (process.getuid?.() !== 0) {
      const closed = path.join(dir, 'closed');
      fs.mkdirSync(path.join(closed, 'cache'), { recursive: true });
      fs.chmodSync(closed, 0o000);
      try {
        process.env.FAE_MODEL_CACHE = path.join(closed, 'cache');
        expect(modelCached(m)).toBe(false);
      } finally {
        fs.chmodSync(closed, 0o700);
      }
    }
  });
});

describe('downloadVerified', () => {
  const url = 'https://huggingface.co/test-org/test-model/resolve/' + 'a'.repeat(40) + '/onnx/model.onnx';
  const pin = { sha256: sha(FILE_B), bytes: Buffer.byteLength(FILE_B) };

  it('moves the file into place only when its sha256 and size match the pin', async () => {
    const dest = path.join(dir, 'out', 'onnx', 'model.onnx');
    await models.downloadVerified(url, dest, pin, fakeFetch({ [url]: FILE_B }).fetch);
    expect(fs.readFileSync(dest, 'utf8')).toBe(FILE_B);
    expect(listFiles(path.join(dir, 'out'))).toEqual([path.join('onnx', 'model.onnx')]);
  });

  it('rejects a wrong hash and leaves no partial file', async () => {
    const dest = path.join(dir, 'out', 'onnx', 'model.onnx');
    const tampered = 'W' + FILE_B.slice(1); // same size, different bytes
    await expect(models.downloadVerified(url, dest, pin, fakeFetch({ [url]: tampered }).fetch)).rejects.toThrow(/sha256 mismatch/);
    expect(listFiles(path.join(dir, 'out'))).toEqual([]);
  });

  it('keeps a file already at the destination when the new download is refused', async () => {
    const dest = path.join(dir, 'out', 'model.onnx');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, 'previous');
    await expect(models.downloadVerified(url, dest, pin, fakeFetch({ [url]: 'W' + FILE_B.slice(1) }).fetch)).rejects.toThrow(/sha256 mismatch/);
    expect(listFiles(path.join(dir, 'out'))).toEqual(['model.onnx']);
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous');
  });

  it('rejects a longer body, an HTTP error and a broken stream, leaving no partial file', async () => {
    const dest = path.join(dir, 'out', 'model.onnx');
    await expect(models.downloadVerified(url, dest, pin, fakeFetch({ [url]: FILE_B + 'extra' }).fetch)).rejects.toThrow(/more than the pinned/);
    await expect(models.downloadVerified(url, dest, pin, fakeFetch({}).fetch)).rejects.toThrow(/HTTP 404/);
    const broken = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(FILE_B.slice(0, 100)));
            c.error(new Error('connection reset'));
          },
        }),
      )) as typeof fetch;
    await expect(models.downloadVerified(url, dest, pin, broken)).rejects.toThrow(/connection reset/);
    expect(listFiles(path.join(dir, 'out'))).toEqual([]);
  });
});

describe('fetchModel', () => {
  it('downloads each pinned file from its commit, skips verified files and replaces a corrupted one', async () => {
    const m = testModel();
    const served = fakeFetch(servedFiles(m));
    const first = await models.fetchModel(m, { fetch: served.fetch });
    expect(first.downloaded).toEqual(m.files);
    expect(served.urls).toEqual(m.files.map((f) => `https://huggingface.co/${m.repo}/resolve/${'a'.repeat(40)}/${f}`));
    expect(modelCached(m)).toBe(true);
    expect(await models.verifyModel(m)).toEqual([]);

    const second = await models.fetchModel(m, { fetch: served.fetch });
    expect(second).toEqual({ downloaded: [], present: m.files });
    expect(served.urls.length).toBe(2);

    const weights = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'onnx/model.onnx');
    fs.writeFileSync(weights, 'X' + FILE_B.slice(1)); // same size: modelCached cannot see it, verify and fetch do
    expect(modelCached(m)).toBe(true);
    expect(await models.verifyModel(m)).toEqual([expect.stringMatching(/^onnx\/model\.onnx: sha256 [0-9a-f]{64}, pinned /)]);
    const third = await models.fetchModel(m, { fetch: served.fetch });
    expect(third.downloaded).toEqual(['onnx/model.onnx']);
    expect(fs.readFileSync(weights, 'utf8')).toBe(FILE_B);
    expect(listFiles(process.env.FAE_MODEL_CACHE!)).toEqual(m.files.map((f) => path.join(m.repo, f)).sort());
  });

  it('fails on an upstream file that differs from the pin and leaves the model uncached', async () => {
    const m = testModel();
    const changed = fakeFetch(servedFiles(m, { 'onnx/model.onnx': 'Z' + FILE_B.slice(1) }));
    await expect(models.fetchModel(m, { fetch: changed.fetch })).rejects.toThrow(/sha256 mismatch .*onnx\/model\.onnx/);
    expect(modelCached(m)).toBe(false);
    expect(listFiles(process.env.FAE_MODEL_CACHE!)).toEqual([path.join(m.repo, 'config.json')]);
  });

  // Graphify review of pull request 7 (46cbd1e, R14-8): pinProblem let a stat error escape (only a missing file was
  // handled), so fetchModel and verifyModel stopped with ELOOP (EACCES for a user other than root) for a cached file
  // that modelCached reports as not cached, instead of replacing it with a verified download or reporting it.
  it('replaces a cached file it cannot inspect (a link loop) with a verified download, and verifyModel reports it', async () => {
    const m = testModel();
    const served = fakeFetch(servedFiles(m));
    await models.fetchModel(m, { fetch: served.fetch });
    const config = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'config.json');
    fs.rmSync(config);
    fs.symlinkSync('config.json', config); // a link to itself: every stat of it fails with ELOOP
    expect(modelCached(m)).toBe(false);
    expect(await models.verifyModel(m)).toEqual(['config.json: cannot be inspected (ELOOP)']);
    // with downloads off the link stays as it was, and the refusal names it
    process.env.FAE_OFFLINE = '1';
    await expect(models.fetchModel(m, { fetch: served.fetch })).rejects.toThrow(/config\.json that does not match its pin \(cannot be inspected \(ELOOP\)\) and downloads are off/);
    expect(fs.lstatSync(config).isSymbolicLink()).toBe(true);
    delete process.env.FAE_OFFLINE;
    const log: string[] = [];
    const fetched = await models.fetchModel(m, { fetch: served.fetch, log: (line) => log.push(line) });
    expect(fetched).toEqual({ downloaded: ['config.json'], present: ['onnx/model.onnx'] });
    expect(log).toContain(`! ${m.repo}/config.json in the cache does not match its pin (cannot be inspected (ELOOP)): replacing it with a verified download`);
    expect(fs.lstatSync(config).isFile()).toBe(true);
    expect(fs.readFileSync(config, 'utf8')).toBe(FILE_A);
    expect(modelCached(m)).toBe(true);
    expect(await models.verifyModel(m)).toEqual([]);
  });

  // The same review: a cached file that stat can read but this process may not read (right size, mode 000, for a user
  // other than root) made the hash reject with EACCES, so fetchModel and verifyModel stopped there. Root reads a mode
  // 000 file, so the read error is made here by the stream that hashes it.
  it('replaces a cached file it cannot read with a verified download, and verifyModel reports it', async () => {
    const m = testModel();
    const served = fakeFetch(servedFiles(m));
    await models.fetchModel(m, { fetch: served.fetch });
    const config = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'config.json');
    fs.writeFileSync(config, 'Z' + FILE_A.slice(1)); // the pinned size, other bytes: only a replacement can make it match
    const createReadStream = fs.createReadStream;
    const unreadable = vi.spyOn(fs, 'createReadStream').mockImplementation(((file: fs.PathLike, opts?: Parameters<typeof fs.createReadStream>[1]) => {
      if (String(file) !== config) return createReadStream(file, opts);
      const stream = new PassThrough();
      setImmediate(() => stream.destroy(Object.assign(new Error(`EACCES: permission denied, open '${config}'`), { code: 'EACCES' })));
      return stream as unknown as fs.ReadStream;
    }) as typeof fs.createReadStream);
    try {
      expect(modelCached(m)).toBe(true); // the size matches, and modelCached does not hash
      expect(await models.verifyModel(m)).toEqual(['config.json: cannot be read (EACCES)']);
      const log: string[] = [];
      const fetched = await models.fetchModel(m, { fetch: served.fetch, log: (line) => log.push(line) });
      expect(fetched).toEqual({ downloaded: ['config.json'], present: ['onnx/model.onnx'] });
      expect(log).toContain(`! ${m.repo}/config.json in the cache does not match its pin (cannot be read (EACCES)): replacing it with a verified download`);
    } finally {
      unreadable.mockRestore();
    }
    expect(fs.readFileSync(config, 'utf8')).toBe(FILE_A);
    expect(await models.verifyModel(m)).toEqual([]);
  });

  it('never downloads with FAE_OFFLINE=1', async () => {
    const m = testModel();
    process.env.FAE_OFFLINE = '1';
    const served = fakeFetch(servedFiles(m));
    await expect(models.fetchModel(m, { fetch: served.fetch })).rejects.toThrow(/downloads are off/);
    expect(served.urls).toEqual([]);
  });

  // Regression (Graphify review of pull request 7, PR7-2): the line saying a cached file that differs from its pin is
  // being replaced came before the offline and proxy refusals, so a fetch that downloads nothing announced a
  // replacement and then threw, leaving the file as it was.
  it('says it replaces a cached file that differs from its pin only when the download will run', async () => {
    const m = testModel();
    await models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch });
    const config = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'config.json');
    fs.writeFileSync(config, 'T' + FILE_A.slice(1));
    const replacing = `! ${m.repo}/config.json in the cache does not match its pin (sha256 ${sha('T' + FILE_A.slice(1))}, pinned ${sha(FILE_A)}): replacing it with a verified download`;
    // downloads off
    process.env.FAE_OFFLINE = '1';
    const offlineLog: string[] = [];
    await expect(models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch, log: (line) => offlineLog.push(line) })).rejects.toThrow(/downloads are off/);
    expect(offlineLog).toEqual([]);
    delete process.env.FAE_OFFLINE;
    // behind a proxy that Node's own fetch would not use
    const env = { HTTPS_PROXY: process.env.HTTPS_PROXY, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY };
    process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
    delete process.env.NODE_USE_ENV_PROXY;
    const proxyLog: string[] = [];
    try {
      await expect(models.fetchModel(m, { log: (line) => proxyLog.push(line) })).rejects.toThrow(/NODE_USE_ENV_PROXY=1/);
    } finally {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    expect(proxyLog).toEqual([]);
    expect(fs.readFileSync(config, 'utf8')).toBe('T' + FILE_A.slice(1));
    // a download that runs is announced
    const log: string[] = [];
    expect((await models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch, log: (line) => log.push(line) })).downloaded).toEqual(['config.json']);
    expect(log).toEqual([replacing, expect.stringMatching(/^· downloading test-org\/test-model\/config\.json @ a{12} /)]);
    expect(fs.readFileSync(config, 'utf8')).toBe(FILE_A);
  });

  it('refuses a model whose revision is not a commit, or whose repository or file would leave the cache', async () => {
    const served = fakeFetch(servedFiles(testModel()));
    await expect(models.fetchModel({ ...testModel(), revision: 'main' }, { fetch: served.fetch })).rejects.toThrow(/40-hex commit/);
    await expect(models.fetchModel({ ...testModel(), repo: '../outside' }, { fetch: served.fetch })).rejects.toThrow(/not an owner\/name id/);
    const m = testModel();
    await expect(models.fetchModel({ ...m, files: ['../config.json'], pins: { '../config.json': m.pins['config.json'] } }, { fetch: served.fetch })).rejects.toThrow(/unsafe path/);
    expect(served.urls).toEqual([]);
    expect(listFiles(dir)).toEqual([]);
  });
});

describe('configureTransformers', () => {
  it('fetches a missing model through the pinned path and never lets transformers.js download', async () => {
    const m = testModel();
    const served = fakeFetch(servedFiles(m));
    const env = await models.configureTransformers(m, { fetch: served.fetch });
    expect(env.allowRemoteModels).toBe(false);
    expect(env.localModelPath).toBe(process.env.FAE_MODEL_CACHE);
    expect(served.urls.length).toBe(2);
    expect(modelCached(m)).toBe(true);
  }, 60_000);

  it('keeps refusing an uncached model with FAE_OFFLINE=1, as before', async () => {
    process.env.FAE_OFFLINE = '1';
    await expect(models.configureTransformers(testModel())).rejects.toThrow(/is not cached and downloads are off .*npm run fae -- models fetch/);
  }, 60_000);

  /** A cached copy of the test model whose weights have the pinned size but other bytes (modelCached cannot see it). */
  const cacheWithSameSizeTamperedWeights = (m: ModelInfo) => {
    const root = path.join(process.env.FAE_MODEL_CACHE!, m.repo);
    fs.mkdirSync(path.join(root, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config.json'), FILE_A);
    fs.writeFileSync(path.join(root, 'onnx/model.onnx'), 'T' + FILE_B.slice(1));
    expect(modelCached(m)).toBe(true);
    return path.join(root, 'onnx/model.onnx');
  };

  it('re-hashes a cached model before transformers.js may read it and replaces a same-size file that differs', async () => {
    const m = testModel();
    const weights = cacheWithSameSizeTamperedWeights(m);
    const served = fakeFetch(servedFiles(m));
    await models.configureTransformers(m, { fetch: served.fetch });
    expect(fs.readFileSync(weights, 'utf8')).toBe(FILE_B);
    expect(served.urls).toEqual([models.modelFileUrl(m, 'onnx/model.onnx')]);
  }, 60_000);

  // Regression (Graphify review of pull request 7): with downloads off, the file that differed was deleted before the
  // refusal, so the cache lost it with nothing to replace it. It is refused, never loaded, and kept as it was.
  it('refuses a cached model whose file differs from its pin when downloads are off, instead of loading it, and keeps the file', async () => {
    const m = testModel();
    const weights = cacheWithSameSizeTamperedWeights(m);
    process.env.FAE_OFFLINE = '1';
    await expect(models.configureTransformers(m)).rejects.toThrow(/has a cached onnx\/model\.onnx that does not match its pin \(sha256 [0-9a-f]{64}, pinned [0-9a-f]{64}\) and downloads are off/);
    expect(fs.readFileSync(weights, 'utf8')).toBe('T' + FILE_B.slice(1));
  }, 60_000);

  // Regression (Graphify review of pull request 7): fetchModel deleted a file that did not match before downloading,
  // so a good file another process renamed into place between the hash and the delete was removed. The cached file now
  // stays until a verified download is renamed over it.
  it('keeps a cached file that differs from its pin in place until a verified download replaces it', async () => {
    const m = testModel();
    const weights = cacheWithSameSizeTamperedWeights(m);
    const served = fakeFetch(servedFiles(m));
    const seen: string[] = [];
    const watching = (async (input: string | URL | Request) => {
      seen.push(fs.existsSync(weights) ? fs.readFileSync(weights, 'utf8') : 'deleted');
      return served.fetch(input);
    }) as typeof fetch;
    expect((await models.fetchModel(m, { fetch: watching })).downloaded).toEqual(['onnx/model.onnx']);
    expect(seen).toEqual(['T' + FILE_B.slice(1)]);
    expect(fs.readFileSync(weights, 'utf8')).toBe(FILE_B);
    // a refused download (upstream changed) leaves the cached file as it was, too
    fs.writeFileSync(weights, 'T' + FILE_B.slice(1));
    const changed = fakeFetch(servedFiles(m, { 'onnx/model.onnx': 'Z' + FILE_B.slice(1) }));
    await expect(models.fetchModel(m, { fetch: changed.fetch })).rejects.toThrow(/sha256 mismatch/);
    expect(fs.readFileSync(weights, 'utf8')).toBe('T' + FILE_B.slice(1));
    expect(listFiles(process.env.FAE_MODEL_CACHE!)).toEqual(m.files.map((f) => path.join(m.repo, f)).sort());
  }, 60_000);

  it('loads a cached model whose files match their pins with downloads off, without any request', async () => {
    const m = testModel();
    await models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch });
    process.env.FAE_OFFLINE = '1';
    const served = fakeFetch(servedFiles(m));
    const env = await models.configureTransformers(m, { fetch: served.fetch });
    expect(env.allowRemoteModels).toBe(false);
    expect(served.urls).toEqual([]);
  }, 60_000);
});

describe('model descriptions that could leave the cache or skip a pin', () => {
  it('refuses a file whose only pin is inherited from Object.prototype, before any request', async () => {
    const m = testModel();
    const served = fakeFetch(servedFiles(m));
    const inherited = { ...m, files: ['config.json', 'constructor'] };
    await expect(models.fetchModel(inherited, { fetch: served.fetch })).rejects.toThrow(/"constructor" has no pin/);
    expect(served.urls).toEqual([]);
    expect(modelCached(inherited)).toBe(false);
  });

  it('verifyModel refuses a repository or file path that would leave the cache instead of hashing outside it', async () => {
    const m = testModel();
    await expect(models.verifyModel({ ...m, repo: '../outside' })).rejects.toThrow(/not an owner\/name id/);
    await expect(models.verifyModel({ ...m, files: ['../../escape.json'], pins: { '../../escape.json': m.pins['config.json'] } })).rejects.toThrow(/unsafe path/);
    expect(modelCached({ ...m, repo: '../outside' })).toBe(false);
  });
});

describe('interrupted downloads', () => {
  it('removes a partial download left by a process that no longer runs, and keeps one that is still being written', async () => {
    const m = testModel();
    const onnxDir = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    // pid 2^22 + 1 is above Linux's largest pid_max, so no process has it; this process is alive.
    const stale = path.join(onnxDir, `model.onnx.${2 ** 22 + 1}-0badf00d.part`);
    const live = path.join(onnxDir, `model.onnx.${process.pid}-cafe0001.part`);
    fs.writeFileSync(stale, FILE_B.slice(0, 10));
    fs.writeFileSync(live, FILE_B.slice(0, 10));
    await models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch });
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
    expect(await models.verifyModel(m)).toEqual([]);
  });

  // Regression (Graphify review of pull request 7): a partial was kept whenever its pid ran, so a pid reused by an
  // unrelated process kept a dead download's partial (up to 326 MB) for as long as that process lived.
  it('removes a partial not written for STALE_PARTIAL_MS even when its pid runs (a reused pid)', async () => {
    const m = testModel();
    const onnxDir = path.join(process.env.FAE_MODEL_CACHE!, m.repo, 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    const reused = path.join(onnxDir, `model.onnx.${process.pid}-0dead001.part`);
    const fresh = path.join(onnxDir, `model.onnx.${process.pid}-cafe0002.part`);
    fs.writeFileSync(reused, FILE_B.slice(0, 10));
    fs.writeFileSync(fresh, FILE_B.slice(0, 10));
    const old = new Date(Date.now() - models.STALE_PARTIAL_MS - 60_000);
    fs.utimesSync(reused, old, old);
    await models.fetchModel(m, { fetch: fakeFetch(servedFiles(m)).fetch });
    expect(fs.existsSync(reused)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('never treats a partial download as a cached file', () => {
    const m = testModel();
    const root = path.join(process.env.FAE_MODEL_CACHE!, m.repo);
    fs.mkdirSync(path.join(root, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config.json'), FILE_A);
    fs.writeFileSync(path.join(root, `onnx/model.onnx.${2 ** 22 + 1}-0badf00d.part`), FILE_B);
    expect(modelCached(m)).toBe(false);
  });
});

describe('resource registry records of the pinned models (docs/resources/registry.json)', () => {
  const registry = JSON.parse(fs.readFileSync('docs/resources/registry.json', 'utf8')) as {
    resources: { id: string; version: string; source: string; download: { url: string; sizeBytes: number | null } }[];
  };
  const entry = { kokoro: 'kokoro-82m-onnx', whisper: 'whisper-base-en-onnx' } as const;

  it('names the pinned commit and downloads from it, never from a branch', () => {
    for (const [id, m] of Object.entries(MODELS) as ['kokoro' | 'whisper', ModelInfo][]) {
      const r = registry.resources.find((x) => x.id === entry[id]);
      expect(r, entry[id]).toBeDefined();
      expect(r!.source, id).toBe(`https://huggingface.co/${m.repo}`);
      expect(r!.version, id).toContain(`rev ${m.revision.slice(0, 8)}`);
      expect(r!.download.url, id).toContain(`/${m.revision}`);
      expect(r!.download.url, id).not.toMatch(/\/(resolve|tree|blob)\/main\b/);
      expect(r!.download.sizeBytes, id).toBe(m.files.reduce((s, f) => s + m.pins[f].bytes, 0));
    }
  });
});
