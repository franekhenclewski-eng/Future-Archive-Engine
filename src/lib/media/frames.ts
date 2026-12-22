/**
 * Kept frames: a shot's rendered frames as PNG files (`f0000.png` …) in one folder, with a manifest (`frames.json`) that
 * says which render configuration made them (the key), and per frame its SHA-256, size and the run that wrote it. Both
 * render backends use it: Cycles always keeps its frames (output/<id>/cycles/<quality>/<shot>/frames/), the Three.js
 * runtime keeps them when frame persistence is on (output/<id>/frames/<quality>/<shot>/). Decision record:
 * docs/production/adr/ADR-037-frame-persistence.md.
 *
 * The rules, in short:
 *   - the key is the authority: a folder made for another key (or size, or PNG layout) is discarded whole, and the
 *     difference of the recorded inputs (`facts`) is reported (KeyDiff); two configurations never meet in one shot;
 *   - a frame is reused only when it is recorded and its file still has the recorded hash and is a complete PNG of the
 *     set's size and layout; anything unrecorded in the folder is deleted (prepareFrames, under the run lock);
 *   - frames are written atomically (temporary file + rename) and recorded in memory; the manifest is written every
 *     FLUSH_EVERY_FRAMES frames or FLUSH_EVERY_MS, and at shot end, abort and error (flushManifest). A pending flush is
 *     also registered as a synchronous exit hook (src/core/exit-hooks.ts), so code that ends the process through
 *     runSyncExitHooks loses no recorded frame. The run's signal handler (src/pipeline/run-signals.ts) runs the hooks
 *     before it ends the process, so a SIGINT or SIGTERM loses none either. A SIGKILL or a power loss loses at most the
 *     frames recorded since the last flush, whose files are then unrecorded and deleted;
 *   - recordFrame names the key it rendered for (R2 guard): a frame is never recorded into a folder prepared for
 *     another key, and a flush that finds another writer's key on disk fails instead of overwriting it;
 *   - validateSequence re-hashes every frame before an encode; inspectFrames reports the same without changing anything.
 *
 * This module imports only core (src/lib may not import pipeline or engines): the quality is a plain string here, and
 * the caller verifies the encoded intermediate (encode-frames.ts).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { writeFileAtomic } from '../../core/atomic-write.js';
import { registerSyncExitHook } from '../../core/exit-hooks.js';
import { headAndTail } from '../../core/paths.js';

export const FRAME_MANIFEST = 'frames.json';
export const FRAME_SCHEMA = 'fae.frames/2';

export type FrameBackend = 'threejs' | 'cycles';
/** The PNG colour type of every frame of a set: RGB (Cycles) or RGBA (the Three.js canvas). Always 8 bits a channel. */
export type FrameChannels = 'rgb' | 'rgba';

/**
 * Whether a shot may resume from its kept frames (render only the missing frames in a fresh session) per backend and
 * quality tier. Cycles renders are seeded per frame from the scene contract, so a frame rendered alone is the frame a
 * whole render draws. A Three.js tier is switched on only once the seek-determinism gate
 * (tests/frame-seek-determinism.test.ts) has passed for it; on the other tiers a Three.js shot with an incomplete frame
 * set is rendered again from frame 0, as before frames were kept. The gate passed for two testbed shots at draft and
 * final on 2026-12-17 and at preview and high on 2026-12-22 (Chromium 158.0.8127.36, SwiftShader; ADR-037). Every
 * Three.js resume also runs the overlap canary (renderShotFrames), which falls back to frame 0 on a mismatch.
 */
export const FRAME_RESUME_CAPABLE: Readonly<Record<FrameBackend, Readonly<Record<string, boolean>>>> = Object.freeze({
  threejs: Object.freeze({ draft: true, preview: true, high: true, final: true }),
  cycles: Object.freeze({ draft: true, preview: true, high: true, final: true }),
});

/** FRAME_RESUME_CAPABLE for one backend and tier (an unknown tier is not capable). */
export function frameResumeCapable(backend: FrameBackend, quality: string, table: Readonly<Record<FrameBackend, Readonly<Record<string, boolean>>>> = FRAME_RESUME_CAPABLE): boolean {
  return table[backend]?.[quality] === true;
}

/** The file of frame `f` (from 0): `f0042.png`. */
export const frameName = (f: number) => `f${String(f).padStart(4, '0')}.png`;

/** The frame number of a frame file name, or null for any other name. */
export function frameIndex(name: string): number | null {
  const m = /^f(\d{4,})\.png$/.exec(name);
  return m ? Number(m[1]) : null;
}

/** How many of the files prepareFrames deleted (FramePrep.discarded) were frames, not temporary or other files. */
export const discardedFrames = (discarded: readonly string[]): number => discarded.filter((name) => frameIndex(name) !== null).length;

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/** Manifest writes are flushed after this many new records … */
export const FLUSH_EVERY_FRAMES = 8;
/** … or once this long has passed since the last flush (ms), whichever comes first. */
export const FLUSH_EVERY_MS = 2_000;

/** A recorded frame: the hash and size of its file, and the run that wrote it (`v1`: recorded before runs were named). */
export interface FrameRecord {
  sha256: string;
  bytes: number;
  runId: string;
  /** render time of the frame */
  ms?: number;
}

/** A frame whose render failed: the last error, how often it failed, when it last failed. */
export interface FailedFrame {
  error: string;
  attempts: number;
  at: string;
}

/** The frames of a set were deleted on purpose once the shot's intermediate verified (frame retention). */
export interface FrameRelease {
  at: string;
  /** the retention rule that released them (config/render.json frames.retain) */
  reason: string;
  /** how many frames were deleted */
  frames: number;
  /** sha256 of frames.json just before the release (what ShotState.frameSet.manifestSha256 recorded at encode) */
  manifestSha256: string;
}

export interface FrameManifestV2 {
  schema: typeof FRAME_SCHEMA;
  /** the authority: a folder whose key differs from the current one is discarded whole */
  key: string;
  /** the inputs of the key, readable (diagnostics and KeyDiff only; never compared to decide reuse) */
  facts: Record<string, string>;
  backend: FrameBackend;
  shot: string;
  /** the run quality (a plain string: this module may import only core) */
  quality: string;
  width: number;
  height: number;
  fps: number;
  /** frames in the shot (0: unknown, a manifest written before Part VI) */
  total: number;
  format: 'png';
  /** 8 when the set declares its PNG layout (channels); absent: not declared, not checked */
  bitDepth?: 8;
  channels?: FrameChannels;
  colour: 'srgb-display';
  frames: Record<string, FrameRecord>;
  failed: Record<string, FailedFrame>;
  /** the runs that wrote into this set */
  runs: string[];
  released?: FrameRelease;
}

/** What a run wants of a frame folder: the set's key and inputs, its size and layout, and the run that writes. */
export interface FrameSetSpec {
  key: string;
  facts?: Record<string, string>;
  backend: FrameBackend;
  shot: string;
  quality: string;
  width: number;
  height: number;
  fps: number;
  total: number;
  /** the PNG layout every frame must have; absent: not checked (a writer that does not declare it) */
  channels?: FrameChannels;
  /** the writing run: letters, digits and `-` (it names the frames' temporary files) */
  runId: string;
}

/** Why two frame sets differ: the keys, and the recorded inputs that changed (`was`/`now` null: absent on that side). */
export interface KeyDiff {
  was: string;
  now: string;
  /** false when the earlier set recorded no inputs (a manifest written before Part VI) */
  recorded: boolean;
  changes: Array<{ fact: string; was: string | null; now: string | null }>;
}

/** The difference between an existing set and the one a run wants. */
export function keyDiff(old: Pick<FrameManifestV2, 'key' | 'facts' | 'width' | 'height' | 'channels'>, want: Pick<FrameSetSpec, 'key' | 'facts' | 'width' | 'height' | 'channels'>): KeyDiff {
  const recorded = Object.keys(old.facts).length > 0;
  const changes: KeyDiff['changes'] = [];
  if (recorded) {
    const now = want.facts ?? {};
    for (const fact of [...new Set([...Object.keys(old.facts), ...Object.keys(now)])].sort()) {
      const a = old.facts[fact] ?? null;
      const b = now[fact] ?? null;
      if (a !== b) changes.push({ fact, was: a, now: b });
    }
  }
  if (old.width !== want.width || old.height !== want.height) changes.push({ fact: 'size', was: `${old.width}x${old.height}`, now: `${want.width}x${want.height}` });
  if (old.channels && want.channels && old.channels !== want.channels) changes.push({ fact: 'channels', was: old.channels, now: want.channels });
  return { was: old.key, now: want.key, recorded, changes };
}

/** One line for a log or a report: `runtimeHash a1 → b2; size 360x640 → 540x960`. */
export function describeKeyDiff(d: KeyDiff): string {
  const parts = d.changes.map((c) => `${c.fact} ${c.was ?? '(none)'} → ${c.now ?? '(none)'}`);
  if (!d.recorded) parts.unshift(`key ${d.was.slice(0, 12)} → ${d.now.slice(0, 12)} (the earlier frames recorded no inputs)`);
  else if (!parts.length) parts.push(d.was === d.now ? 'no change' : `key ${d.was.slice(0, 12)} → ${d.now.slice(0, 12)} (no recorded input differs)`);
  return parts.join('; ');
}

// ── PNG structure ──────────────────────────────────────────────────────────────────────────────────────────────────

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG colour types (IHDR byte 9, file byte 25) */
const COLOUR_TYPE: Record<FrameChannels, number> = { rgb: 2, rgba: 6 };

/**
 * The chunks of a PNG in file order (each a length, a type, its data and a CRC, which is not checked), up to and
 * including the first IEND, and the offset after the last chunk read. null without the PNG signature or when a chunk
 * runs past the end of the buffer.
 */
function pngChunks(buf: Buffer): { chunks: Array<{ type: string; data: Buffer }>; end: number } | null {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let i = 8;
  while (i + 12 <= buf.length) {
    const n = buf.readUInt32BE(i);
    if (i + 12 + n > buf.length) return null;
    const type = buf.toString('latin1', i + 4, i + 8);
    chunks.push({ type, data: buf.subarray(i + 8, i + 8 + n) });
    i += 12 + n;
    if (type === 'IEND') break;
  }
  return { chunks, end: i };
}

/**
 * A complete PNG of `width`×`height`, by its chunk structure: the signature, IHDR first (13 bytes) with that size, at
 * least one IDAT with data, an empty IEND last that ends the file, and no chunk running past the end; with `depth`,
 * that bit depth (IHDR byte 8); with `channels`, that colour type (IHDR byte 9: 2 RGB, 6 RGBA). Without them only the
 * structure and the size are checked, as for frames recorded before the layout was declared. CRCs are not checked: a
 * recorded frame is checked against its SHA-256 as well.
 */
export function pngComplete(buf: Buffer, width: number, height: number, depth?: number, channels?: FrameChannels): boolean {
  const walk = pngChunks(buf);
  if (!walk || walk.end !== buf.length) return false;
  const [ihdr] = walk.chunks;
  const iend = walk.chunks[walk.chunks.length - 1];
  if (ihdr?.type !== 'IHDR' || ihdr.data.length !== 13 || iend.type !== 'IEND' || iend.data.length !== 0) return false;
  if (!walk.chunks.some((c) => c.type === 'IDAT' && c.data.length > 0)) return false;
  if (ihdr.data.readUInt32BE(0) !== width || ihdr.data.readUInt32BE(4) !== height) return false;
  if (depth !== undefined && ihdr.data[8] !== depth) return false;
  return channels === undefined || ihdr.data[9] === COLOUR_TYPE[channels];
}

/**
 * Hash of a PNG's picture: its header (IHDR) and its image data (the IDAT chunks, inflated), without the ancillary
 * chunks. Blender writes the render date and times into text chunks of every frame, so two renders of the same picture
 * differ as files; the same pixels written by the same encoder have the same picture hash, however the data is split
 * into chunks or compressed. null when the buffer is not a complete PNG.
 */
export function pngImageHash(buf: Buffer): string | null {
  const walk = pngChunks(buf);
  if (!walk || walk.chunks[walk.chunks.length - 1]?.type !== 'IEND') return null;
  const header = walk.chunks.filter((c) => c.type === 'IHDR').pop()?.data;
  const data = walk.chunks.filter((c) => c.type === 'IDAT').map((c) => c.data);
  if (!header || !data.length) return null;
  try {
    return crypto
      .createHash('sha256')
      .update(header)
      .update(zlib.inflateSync(Buffer.concat(data)))
      .digest('hex');
  } catch {
    return null;
  }
}

/** The layout check of a set: bit depth 8 and its colour type when it declares channels, else none. */
function layoutOk(buf: Buffer, set: { width: number; height: number; channels?: FrameChannels }): boolean {
  return pngComplete(buf, set.width, set.height, set.channels ? 8 : undefined, set.channels);
}

// ── Keys of input files (the Cycles frame key) ────────────────────────────────────────────────────────────────────

/**
 * Content hash of a binary glTF (GLB) that does not depend on the order of its buffer views. Three's GLTFExporter
 * encodes textures asynchronously and appends each to the binary buffer when its encoding finishes, so two exports of
 * the same set carry the same images in a different order and differ byte for byte (found end to end: every resume
 * of a Cycles shot discarded all frames). Every `bufferView` reference (accessors, images) is replaced by the hash of
 * the bytes it points at, and the layout (`bufferViews`, `buffers`) is left out; what remains is the content.
 */
export function glbContentHash(buf: Buffer): string {
  if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB file');
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)) as Record<string, unknown> & { bufferViews?: { byteOffset?: number; byteLength: number }[] };
  const binStart = 20 + jsonLen + 8;
  const bin = buf.length > binStart ? buf.subarray(binStart, binStart + buf.readUInt32LE(20 + jsonLen)) : Buffer.alloc(0);
  const views = json.bufferViews ?? [];
  const viewHash = (i: number) => sha(bin.subarray(views[i].byteOffset ?? 0, (views[i].byteOffset ?? 0) + views[i].byteLength));
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => [k, k === 'bufferView' && typeof x === 'number' ? viewHash(x) : canon(x)]),
      );
    return v;
  };
  const { bufferViews: _views, buffers: _buffers, ...rest } = json;
  return sha(JSON.stringify(canon(rest)));
}

/** Key of a render from its input files (contents; a GLB by glbContentHash) and the remaining facts (source hash, Blender). */
export function frameKey(files: string[], facts: Record<string, string>): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(path.basename(f));
    // a GLB by its content, not its byte layout (glbContentHash)
    h.update(f.endsWith('.glb') ? glbContentHash(fs.readFileSync(f)) : fs.readFileSync(f));
  }
  h.update(JSON.stringify(Object.entries(facts).sort()));
  return h.digest('hex').slice(0, 32);
}

// ── The manifest on disk ──────────────────────────────────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isRecord = (v: unknown): v is { sha256: string; bytes: number } => isObject(v) && typeof v.sha256 === 'string' && typeof v.bytes === 'number';
const isFailed = (v: unknown): v is FailedFrame => isObject(v) && typeof v.error === 'string' && Number.isSafeInteger(v.attempts) && typeof v.at === 'string';
const isRelease = (v: unknown): v is FrameRelease => isObject(v) && typeof v.at === 'string' && typeof v.reason === 'string' && Number.isSafeInteger(v.frames) && typeof v.manifestSha256 === 'string';
const nonNegativeInt = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);

/**
 * A manifest as stored, made current: a version-2 manifest with every field of the wrong type dropped (a frame or
 * failure record, a recorded input, a release: a malformed entry counts as absent, never as data); a version-1
 * manifest (`{key, width, height, frames}`, written by the Cycles backend before Part VI) upgraded in memory with its
 * records kept (run `v1`), no declared layout and no recorded inputs. null for anything else (another schema, not a
 * manifest): nothing in such a folder is trusted.
 */
export function upgradeManifest(raw: unknown): FrameManifestV2 | null {
  if (!isObject(raw) || typeof raw.key !== 'string' || typeof raw.width !== 'number' || typeof raw.height !== 'number' || !isObject(raw.frames)) return null;
  if (raw.schema === FRAME_SCHEMA) {
    const m = raw as unknown as FrameManifestV2;
    const frames = Object.fromEntries(Object.entries(m.frames).filter(([n, r]) => frameIndex(n) !== null && isRecord(r)));
    const { released, ...rest } = m;
    return {
      ...rest,
      facts: isObject(m.facts) ? Object.fromEntries(Object.entries(m.facts).filter(([, v]) => typeof v === 'string')) : {},
      frames,
      failed: isObject(m.failed) ? Object.fromEntries(Object.entries(m.failed).filter(([n, r]) => frameIndex(n) !== null && isFailed(r))) : {},
      runs: Array.isArray(m.runs) ? m.runs.filter((r) => typeof r === 'string') : [],
      total: nonNegativeInt(m.total),
      fps: typeof m.fps === 'number' ? m.fps : 0,
      ...(isRelease(released) ? { released } : {}),
    };
  }
  if (raw.schema !== undefined) return null;
  const frames: Record<string, FrameRecord> = {};
  for (const [name, r] of Object.entries(raw.frames)) if (frameIndex(name) !== null && isRecord(r)) frames[name] = { sha256: r.sha256, bytes: r.bytes, runId: 'v1' };
  return {
    schema: FRAME_SCHEMA,
    key: raw.key,
    facts: {},
    backend: 'cycles',
    shot: '',
    quality: '',
    width: raw.width,
    height: raw.height,
    fps: 0,
    total: 0,
    format: 'png',
    colour: 'srgb-display',
    frames,
    failed: {},
    runs: Object.keys(frames).length ? ['v1'] : [],
  };
}

/** The manifest of `dir` on disk (a version-1 file upgraded in memory), or null when there is none or it is unreadable. */
export function readManifest(dir: string): FrameManifestV2 | null {
  try {
    return upgradeManifest(JSON.parse(fs.readFileSync(path.join(dir, FRAME_MANIFEST), 'utf8')));
  } catch {
    return null;
  }
}

/** The key the manifest on disk names, or null (none, unreadable). */
function keyOnDisk(dir: string): string | null {
  return readManifest(dir)?.key ?? null;
}

function writeManifestFile(dir: string, m: FrameManifestV2): void {
  // fsync the manifest only: a frame file torn by a power loss fails its hash at the next check and is rendered again
  writeFileAtomic(path.join(dir, FRAME_MANIFEST), JSON.stringify(m), { fsync: true });
}

/** sha256 of frames.json as it is on disk now (null: none). */
export function manifestSha256(dir: string): string | null {
  try {
    return sha(fs.readFileSync(path.join(dir, FRAME_MANIFEST)));
  } catch {
    return null;
  }
}

// ── Errors ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A frame was to be recorded into a folder made for another key: another writer touched the folder (R2). Not retried. */
export class FrameKeyMismatchError extends Error {
  constructor(
    readonly dir: string,
    readonly expected: string,
    readonly found: string | null,
  ) {
    super(`frame folder ${dir} belongs to key ${found ?? '(none)'}, not to ${expected}: another writer prepared it; the frames rendered for ${expected} are not recorded there`);
    this.name = 'FrameKeyMismatchError';
  }
}

/** A selected-frame re-render that cannot be honoured (stale or incomplete frames, a range outside the shot). Not retried. */
export class FrameRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameRangeError';
  }
}

/** A frame is rendered at most this many times (failures counted in the manifest, across attempts and runs). */
export const FRAME_ATTEMPTS = 3;

/** A frame failed FRAME_ATTEMPTS times: the job fails naming it, and is not retried. */
export class FrameFailedError extends Error {
  constructor(
    readonly shot: string,
    readonly frame: number,
    readonly attempts: number,
    readonly lastError: string,
  ) {
    super(`frame ${shot}/${frameName(frame).slice(0, -4)} failed ${attempts} times (last: ${lastError})`);
    this.name = 'FrameFailedError';
  }
}

// ── Writers (in memory, flushed in batches) ───────────────────────────────────────────────────────────────────────

interface Writer {
  manifest: FrameManifestV2;
  /** records since the last flush */
  dirty: number;
  lastFlush: number;
  /** unregisters the exit hook that flushes this writer (registered while dirty) */
  unhook?: () => void;
}

const writers = new Map<string, Writer>();
const keyOf = (dir: string) => path.resolve(dir);

function writerOf(dir: string): Writer | null {
  const k = keyOf(dir);
  let w = writers.get(k);
  if (!w) {
    const m = readManifest(dir);
    if (!m) return null;
    w = { manifest: m, dirty: 0, lastFlush: Date.now() };
    writers.set(k, w);
  }
  return w;
}

function markDirty(dir: string, w: Writer): void {
  w.dirty++;
  w.unhook ??= registerSyncExitHook(() => flushManifest(dir));
  if (w.dirty >= FLUSH_EVERY_FRAMES || Date.now() - w.lastFlush >= FLUSH_EVERY_MS) flushManifest(dir);
}

/**
 * Write the records made in this process to `dir`'s manifest now (atomically, fsynced). A no-op when nothing is
 * pending. Throws FrameKeyMismatchError, and forgets its records, when the manifest on disk names another key: another
 * writer re-prepared the folder, and its manifest is not overwritten.
 */
export function flushManifest(dir: string): void {
  const k = keyOf(dir);
  const w = writers.get(k);
  if (!w || w.dirty === 0) return;
  w.unhook?.();
  w.unhook = undefined;
  const onDisk = keyOnDisk(dir);
  if (onDisk !== null && onDisk !== w.manifest.key) {
    writers.delete(k);
    throw new FrameKeyMismatchError(dir, w.manifest.key, onDisk);
  }
  writeManifestFile(dir, w.manifest);
  w.dirty = 0;
  w.lastFlush = Date.now();
}

/** Flush `dir`'s pending records and forget its writer (end of a shot render; a later call reads the manifest again). */
export function closeFrames(dir: string): void {
  try {
    flushManifest(dir);
  } finally {
    const w = writers.get(keyOf(dir));
    w?.unhook?.();
    writers.delete(keyOf(dir));
  }
}

function checkKey(dir: string, w: Writer | null, expectedKey: string): Writer {
  if (!w) throw new FrameKeyMismatchError(dir, expectedKey, null);
  if (w.manifest.key !== expectedKey) throw new FrameKeyMismatchError(dir, expectedKey, w.manifest.key);
  return w;
}

function checkFrame(w: Writer, f: number): string {
  if (!Number.isInteger(f) || f < 0 || (w.manifest.total > 0 && f >= w.manifest.total)) throw new RangeError(`frame ${f} is outside the shot (0–${w.manifest.total - 1})`);
  return frameName(f);
}

/**
 * Record frame `f` of `dir` as rendered for `expectedKey`, with its file's hash and size. Throws FrameKeyMismatchError
 * when the folder was prepared for another key (or not at all). The record reaches the disk at the next flush.
 */
export function recordFrame(dir: string, f: number, expectedKey: string, rec: FrameRecord): void {
  const w = checkKey(dir, writerOf(dir), expectedKey);
  const name = checkFrame(w, f);
  w.manifest.frames[name] = { ...rec };
  delete w.manifest.failed[name];
  if (!w.manifest.runs.includes(rec.runId)) w.manifest.runs.push(rec.runId);
  markDirty(dir, w);
}

/**
 * Record frame `f` from its file (written by another process, e.g. Blender): false when the file is missing or is not
 * a complete PNG of the set's size and layout (nothing is recorded then).
 */
export function recordFrameFile(dir: string, f: number, expectedKey: string, runId: string, ms?: number): boolean {
  const w = checkKey(dir, writerOf(dir), expectedKey);
  const file = path.join(dir, checkFrame(w, f));
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return false;
  }
  if (!layoutOk(buf, w.manifest)) return false;
  recordFrame(dir, f, expectedKey, { sha256: sha(buf), bytes: buf.length, runId, ...(ms !== undefined ? { ms } : {}) });
  return true;
}

/**
 * Record that frame `f` failed to render (its record, if any, is removed: its file is not trusted). Counts the
 * attempts and keeps the last error; flushed at once (an error path).
 */
export function recordFailedFrame(dir: string, f: number, expectedKey: string, error: string): FailedFrame {
  const w = checkKey(dir, writerOf(dir), expectedKey);
  const name = checkFrame(w, f);
  const failed: FailedFrame = { error: headAndTail(error, 500), attempts: (w.manifest.failed[name]?.attempts ?? 0) + 1, at: new Date().toISOString() };
  w.manifest.failed[name] = failed;
  delete w.manifest.frames[name];
  w.dirty++;
  flushManifest(dir);
  return failed;
}

/**
 * Write frame `f`'s PNG into `dir` atomically (`.f0042.png.<runId>.fae-tmp`, then a rename); no fsync (a frame torn by
 * a power loss fails its hash later and is rendered again). Returns its record.
 */
export function writeFrame(dir: string, f: number, png: Buffer, runId: string, ms?: number): FrameRecord {
  writeFileAtomic(path.join(dir, frameName(f)), png, { tag: runId });
  return { sha256: sha(png), bytes: png.length, runId, ...(ms !== undefined ? { ms } : {}) };
}

// ── Preparing, inspecting and validating a folder ────────────────────────────────────────────────────────────────

/** What prepareFrames made of a folder. */
export interface FramePrep {
  /** frames to render: no usable record */
  missing: number[];
  /** frames kept: recorded and their file verified */
  reused: number[];
  /** frames with a failure record (also in `missing`) */
  failed: number[];
  /** files deleted from the folder (unrecorded, damaged, stale, temporary) */
  discarded: string[];
  /** the folder was made for another key, size or PNG layout: every frame was discarded */
  stale: boolean;
  keyDiff?: KeyDiff;
}

const RUN_ID = /^[A-Za-z0-9-]+$/;

function verifyRecorded(dir: string, name: string, rec: FrameRecord, set: { width: number; height: number; channels?: FrameChannels }, hash = true): boolean {
  const file = path.join(dir, name);
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return false;
  }
  if (!st.isFile() || st.size !== rec.bytes) return false;
  if (!hash) return true;
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    // gone since the stat (a render released or replaced it meanwhile: inspectFrames holds no lock), or unreadable
    return false;
  }
  return sha(buf) === rec.sha256 && layoutOk(buf, set);
}

/** Same key, size and (where both declare one) PNG layout: the frames of `old` may serve `want`. */
function sameSet(old: Pick<FrameManifestV2, 'key' | 'width' | 'height' | 'channels'>, want: Pick<FrameSetSpec, 'key' | 'width' | 'height' | 'channels'>): boolean {
  return old.key === want.key && old.width === want.width && old.height === want.height && !(old.channels && want.channels && old.channels !== want.channels);
}

/**
 * Prepare `dir` for a render of `want`: keep the verified frames of an earlier attempt with the same key, size and
 * layout, delete everything else in the folder, and write the manifest (version 2) of the set. Destructive: the
 * caller holds the project's run lock. Pending records of this process for `dir` are flushed first.
 *
 * `discard` drops every frame (a fresh render); `rerender` drops those frames only (a selected-frame re-render). The
 * failure records of a set with the same key stay either way: a shot rendered again from frame 0 (a tier that cannot
 * seek, an overlap canary that did not match) still counts each frame's failures towards FRAME_ATTEMPTS.
 */
export function prepareFrames(dir: string, want: FrameSetSpec, opts: { discard?: boolean; rerender?: readonly number[] } = {}): FramePrep {
  if (!RUN_ID.test(want.runId)) throw new Error(`frames: run id "${want.runId}" may hold letters, digits and "-" only`);
  if (!Number.isInteger(want.total) || want.total < 0) throw new Error(`frames: a set of ${want.total} frames`);
  try {
    closeFrames(dir);
  } catch {
    // another writer's key on disk: its folder is judged below like any other
  }
  fs.mkdirSync(dir, { recursive: true });
  const old = readManifest(dir);
  const same = !!old && sameSet(old, want);
  const drop = new Set(opts.rerender ?? []);
  const manifest: FrameManifestV2 = {
    schema: FRAME_SCHEMA,
    key: want.key,
    facts: { ...(want.facts ?? {}) },
    backend: want.backend,
    shot: want.shot,
    quality: want.quality,
    width: want.width,
    height: want.height,
    fps: want.fps,
    total: want.total,
    format: 'png',
    ...(want.channels ? { bitDepth: 8 as const, channels: want.channels } : {}),
    colour: 'srgb-display',
    frames: {},
    failed: {},
    runs: same && !opts.discard ? [...old.runs] : [],
  };
  const missing: number[] = [];
  const reused: number[] = [];
  const failed: number[] = [];
  const keep = new Set<string>();
  for (let f = 0; f < want.total; f++) {
    const name = frameName(f);
    const rec = same && !opts.discard && !drop.has(f) ? old.frames[name] : undefined;
    if (rec && verifyRecorded(dir, name, rec, want)) {
      manifest.frames[name] = rec;
      reused.push(f);
      keep.add(name);
      continue;
    }
    missing.push(f);
    const fail = same ? old.failed[name] : undefined;
    if (fail) {
      manifest.failed[name] = fail;
      failed.push(f);
    }
  }
  const discarded: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (f === FRAME_MANIFEST || keep.has(f)) continue;
    fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    discarded.push(f);
  }
  writeManifestFile(dir, manifest);
  const stale = !!old && !same;
  return { missing, reused, failed, discarded, stale, ...(stale ? { keyDiff: keyDiff(old, want) } : {}) };
}

/** A frame dropped for a re-render: its record, and the picture hash of its file (pngImageHash) when it was readable. */
export interface ForgottenFrame extends FrameRecord {
  image?: string;
}

/**
 * Drop frames `frames` of a set prepared for `expectedKey` (records and files) and return the records they had, with
 * the picture hash of each file, for a re-render that compares the new frames with the old ones (the determinism
 * canary compares pictures, not files: a file can differ by its metadata alone). Destructive: run lock held.
 */
export function forgetFrames(dir: string, frames: readonly number[], expectedKey: string): Map<number, ForgottenFrame> {
  const w = checkKey(dir, writerOf(dir), expectedKey);
  const old = new Map<number, ForgottenFrame>();
  for (const f of frames) {
    const name = checkFrame(w, f);
    const rec = w.manifest.frames[name];
    if (rec) {
      let image: string | null = null;
      try {
        image = pngImageHash(fs.readFileSync(path.join(dir, name)));
      } catch {
        // the file is gone: the record alone is compared
      }
      old.set(f, { ...rec, ...(image ? { image } : {}) });
    }
    delete w.manifest.frames[name];
    fs.rmSync(path.join(dir, name), { force: true });
  }
  w.dirty++;
  flushManifest(dir);
  return old;
}

/**
 * Whether a frame rendered again shows the picture it replaced (the determinism canary): by picture hash when the old
 * file's is known (the files of one picture can differ by metadata, such as the render date Blender writes), else by the
 * file hash.
 */
export function samePicture(old: ForgottenFrame, png: Buffer): boolean {
  return old.image !== undefined ? pngImageHash(png) === old.image : sha(png) === old.sha256;
}

/** A folder as inspectFrames sees it, without changing it. */
export interface FrameInspection {
  dir: string;
  /** the manifest (a version-1 file upgraded in memory); null: no readable manifest */
  manifest: FrameManifestV2 | null;
  /** the folder was made for another key, size or PNG layout than the one asked about */
  stale: boolean;
  keyDiff?: KeyDiff;
  /** frames in the shot */
  total: number;
  /** records in the manifest */
  recorded: number;
  /** recorded frames whose file verifies (0 when stale) */
  reusable: number;
  /** frames to render: no usable record (every frame when stale) */
  missing: number[];
  /** frames with a failure record */
  failed: number[];
  /** recorded frames whose file is gone, changed or incomplete */
  corrupt: number[];
  /** files no record covers (prepareFrames would delete them) */
  unrecorded: string[];
  /** bytes of every file in the folder */
  bytes: number;
  /** the frames were deleted after the shot's intermediate verified */
  released?: FrameRelease;
}

/**
 * Inspect `dir` against `want` (or against its own manifest when `want` is omitted) without changing anything:
 * preflight, status and `fae frames` use it. `hash: false` checks file sizes only (cheaper, less certain).
 */
export function inspectFrames(dir: string, want?: Pick<FrameSetSpec, 'key' | 'facts' | 'width' | 'height' | 'total' | 'channels'>, opts: { hash?: boolean } = {}): FrameInspection {
  const m = readManifest(dir);
  let files: string[] = [];
  let bytes = 0;
  try {
    files = fs.readdirSync(dir);
    for (const f of files) {
      try {
        bytes += fs.statSync(path.join(dir, f)).size;
      } catch {
        // gone meanwhile
      }
    }
  } catch {
    // no folder
  }
  const total = want?.total || m?.total || 0;
  const stale = !!m && !!want && !sameSet(m, want);
  const missing: number[] = [];
  const corrupt: number[] = [];
  let reusable = 0;
  const recordedNames = new Set(m ? Object.keys(m.frames) : []);
  for (let f = 0; f < total; f++) {
    const name = frameName(f);
    const rec = m?.frames[name];
    if (!rec || stale) {
      missing.push(f);
      continue;
    }
    if (verifyRecorded(dir, name, rec, { width: m!.width, height: m!.height, channels: m!.channels }, opts.hash !== false)) reusable++;
    else {
      corrupt.push(f);
      missing.push(f);
    }
  }
  const failed = m
    ? Object.keys(m.failed)
        .map(frameIndex)
        .filter((f): f is number => f !== null)
        .sort((a, b) => a - b)
    : [];
  const unrecorded = files.filter((f) => f !== FRAME_MANIFEST && !recordedNames.has(f)).sort();
  return {
    dir,
    manifest: m,
    stale,
    ...(stale && want ? { keyDiff: keyDiff(m!, want) } : {}),
    total,
    recorded: recordedNames.size,
    reusable,
    missing,
    failed,
    corrupt,
    unrecorded,
    bytes,
    ...(m?.released ? { released: m.released } : {}),
  };
}

/** Frame numbers for a message: `f0003, f0007 … (12)`. */
function listFrames(frames: readonly number[], max = 6): string {
  const shown = frames.slice(0, max).map((f) => frameName(f).slice(0, -4));
  return frames.length > max ? `${shown.join(', ')} … (${frames.length})` : shown.join(', ');
}

/**
 * Why a selected-frame re-render of frames `first`…`last` of `shot` cannot run on the folder `insp` describes (inspected
 * against the current set), or null when it can: the frames must exist, belong to the current key, not have been released
 * by the retention rule, and be complete outside the range (else the encode after the re-render would fail).
 */
export function frameRangeRefusal(insp: FrameInspection, shot: string, range: { first: number; last: number }): string | null {
  const { first, last } = range;
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || first > last || last >= insp.total)
    return `--frames ${first}-${last} is outside ${shot} (frames 0-${Math.max(0, insp.total - 1)})`;
  if (insp.released) return `frames of ${shot} were deleted after verification (retain: ${insp.released.reason}); re-render the shot`;
  if (!insp.manifest) return `${shot} has no kept frames; render the shot whole (with --frames png for the Three.js backend)`;
  if (insp.stale) return `the kept frames of ${shot} are stale (${insp.keyDiff ? describeKeyDiff(insp.keyDiff) : 'another render configuration'}); render it whole`;
  const outside = insp.missing.filter((f) => f < first || f > last);
  if (outside.length) return `frames of ${shot} are incomplete outside ${first}-${last} (missing ${listFrames(outside)}); re-render the shot`;
  return null;
}

/** The verdict on a folder before an encode. */
export interface SequenceValidation {
  /** every frame 0…total−1 is recorded and verified: the folder may be encoded */
  ok: boolean;
  /** frames verified */
  count: number;
  missing: number[];
  /** recorded frames whose file was gone, changed or incomplete (their records and files were deleted) */
  corrupt: number[];
  /** unrecorded frame files (deleted) */
  extra: string[];
  /** the folder belongs to another key, size or layout (nothing was changed) */
  stale: boolean;
  keyDiff?: KeyDiff;
  /** sha256 of frames.json after the check (what the intermediate is encoded from) */
  manifestSha256: string | null;
}

/**
 * Check `dir` before an encode: contiguous frames f0000…f(total−1), every one recorded with an equal hash and size, a
 * complete PNG of the set's size and layout. Damaged frames lose their record and file (rendered again next time);
 * unrecorded frame files are deleted and reported. Destructive: run lock held. Pending records are flushed first.
 */
export function validateSequence(dir: string, want: Pick<FrameSetSpec, 'key' | 'facts' | 'width' | 'height' | 'total' | 'channels'>): SequenceValidation {
  // pending records go to disk first, and the in-memory writer is forgotten: the manifest is read and changed below
  closeFrames(dir);
  const m = readManifest(dir);
  if (!m) return { ok: false, count: 0, missing: Array.from({ length: want.total }, (_, f) => f), corrupt: [], extra: [], stale: false, manifestSha256: null };
  if (!sameSet(m, want)) return { ok: false, count: 0, missing: [], corrupt: [], extra: [], stale: true, keyDiff: keyDiff(m, want), manifestSha256: manifestSha256(dir) };
  const missing: number[] = [];
  const corrupt: number[] = [];
  let count = 0;
  let changed = false;
  for (let f = 0; f < want.total; f++) {
    const name = frameName(f);
    const rec = m.frames[name];
    if (!rec) {
      missing.push(f);
      continue;
    }
    if (verifyRecorded(dir, name, rec, m)) {
      count++;
      continue;
    }
    corrupt.push(f);
    delete m.frames[name];
    fs.rmSync(path.join(dir, name), { force: true });
    changed = true;
  }
  const extra: string[] = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const i = frameIndex(f);
    if (i === null || (i < want.total && m.frames[f])) continue;
    fs.rmSync(path.join(dir, f), { force: true });
    if (m.frames[f]) {
      delete m.frames[f];
      changed = true;
    }
    extra.push(f);
  }
  if (changed) writeManifestFile(dir, m);
  return { ok: missing.length === 0 && corrupt.length === 0, count, missing, corrupt, extra, stale: false, manifestSha256: manifestSha256(dir) };
}

/** One line for an error or a log: what validateSequence found wrong. */
export function describeSequence(v: SequenceValidation): string {
  if (v.stale) return `the frames belong to another render configuration (${v.keyDiff ? describeKeyDiff(v.keyDiff) : 'key differs'})`;
  const parts: string[] = [];
  if (v.missing.length) parts.push(`missing ${listFrames(v.missing)}`);
  if (v.corrupt.length) parts.push(`damaged ${listFrames(v.corrupt)} (deleted; rendered again next time)`);
  if (v.extra.length) parts.push(`unrecorded files deleted: ${v.extra.slice(0, 6).join(', ')}${v.extra.length > 6 ? ' …' : ''}`);
  return parts.length ? parts.join('; ') : `${v.count} frames verified`;
}

/**
 * Delete the frames of a set whose intermediate has verified (frame retention): the files go, the manifest stays as a
 * record that they were released on purpose (frames and failures emptied, `released` set), so a later selected-frame
 * re-render can say why the frames are gone. Returns the bytes freed. Destructive: run lock held.
 */
export function releaseFrames(dir: string, expectedKey: string, reason: string): number {
  closeFrames(dir);
  const m = readManifest(dir);
  if (!m) return 0;
  if (m.key !== expectedKey) throw new FrameKeyMismatchError(dir, expectedKey, m.key);
  const before = manifestSha256(dir) ?? '';
  let freed = 0;
  let frames = 0;
  for (const f of fs.readdirSync(dir)) {
    if (f === FRAME_MANIFEST) continue;
    const file = path.join(dir, f);
    try {
      freed += fs.statSync(file).size;
    } catch {
      // gone meanwhile
    }
    fs.rmSync(file, { recursive: true, force: true });
    if (frameIndex(f) !== null) frames++;
  }
  writeManifestFile(dir, { ...m, frames: {}, failed: {}, released: { at: new Date().toISOString(), reason, frames, manifestSha256: before } });
  return freed;
}
