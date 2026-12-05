/**
 * Frame-level resumption of a Cycles shot. A final-quality Cycles shot takes 20–25 min; before this an interrupted
 * shot (container reclaimed, worker killed) restarted at frame 0 because the frame folder was cleared.
 *
 * The frame folder now carries `frames.json`: the key of the render that wrote it and, per finished frame, its
 * SHA-256 and size. The key covers every input of the pixels: the scene contract (camera, lights, exposure, fog,
 * characters and their actions, profile, device, seed, size), the exported set (set.glb), the Blender-side sources
 * that production renders run (cyclesSourceHash) and the Blender version. On the next attempt:
 *
 *   key differs (any input changed) → every frame is discarded; outputs of two configurations are never mixed
 *   key matches → each recorded frame is kept only if the file still has its recorded hash and is a complete PNG
 *                 of the expected size (signature, IHDR size, IEND); unrecorded or damaged files are deleted
 *
 * and Blender renders only the missing frames (render_contract.py's frame list). Cycles renders are seeded from
 * the contract, so a frame rendered in a second attempt is the frame the first attempt would have rendered.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const FRAME_MANIFEST = 'frames.json';

export interface FrameManifest {
  key: string;
  width: number;
  height: number;
  frames: Record<string, { sha256: string; bytes: number }>;
}

export const frameName = (f: number) => `f${String(f).padStart(4, '0')}.png`;

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/** Key of a Cycles shot render from its input files (contents) and the remaining facts (source hash, Blender). */
export function frameKey(files: string[], facts: Record<string, string>): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(path.basename(f));
    h.update(fs.readFileSync(f));
  }
  h.update(JSON.stringify(Object.entries(facts).sort()));
  return h.digest('hex').slice(0, 32);
}

/** A complete PNG of `width`×`height`: signature, IHDR first with that size, IEND last. */
export function pngComplete(buf: Buffer, width: number, height: number): boolean {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 + 25 + 12 || !buf.subarray(0, 8).equals(SIG)) return false;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return false;
  if (buf.readUInt32BE(16) !== width || buf.readUInt32BE(20) !== height) return false;
  return buf.toString('latin1', buf.length - 8, buf.length - 4) === 'IEND';
}

export function readManifest(dir: string): FrameManifest | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, FRAME_MANIFEST), 'utf8')) as FrameManifest;
  } catch {
    return null;
  }
}

function writeManifest(dir: string, m: FrameManifest) {
  const file = path.join(dir, FRAME_MANIFEST);
  fs.writeFileSync(file + '.tmp', JSON.stringify(m));
  fs.renameSync(file + '.tmp', file);
}

/**
 * Prepare `dir` for a render of `total` frames with `key`: keep the valid frames of an earlier attempt with the same
 * key, delete everything else. Returns the frames still to render and the ones reused.
 */
export function prepareFrames(dir: string, key: string, total: number, width: number, height: number): { missing: number[]; reused: number[]; discarded: string[] } {
  fs.mkdirSync(dir, { recursive: true });
  const old = readManifest(dir);
  const same = old?.key === key && old.width === width && old.height === height;
  const manifest: FrameManifest = { key, width, height, frames: {} };
  const reused: number[] = [];
  const missing: number[] = [];
  const discarded: string[] = [];
  const keep = new Set<string>();
  for (let f = 0; f < total; f++) {
    const name = frameName(f);
    const rec = same ? old!.frames[name] : undefined;
    const file = path.join(dir, name);
    if (rec && fs.existsSync(file)) {
      const buf = fs.readFileSync(file);
      if (buf.length === rec.bytes && sha(buf) === rec.sha256 && pngComplete(buf, width, height)) {
        manifest.frames[name] = rec;
        reused.push(f);
        keep.add(name);
        continue;
      }
    }
    missing.push(f);
  }
  for (const f of fs.readdirSync(dir)) {
    if (f === FRAME_MANIFEST || keep.has(f)) continue;
    fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    discarded.push(f);
  }
  writeManifest(dir, manifest);
  return { missing, reused, discarded };
}

/** Record a finished frame (called when Blender reports it written). False if the file is not a complete PNG. */
export function recordFrame(dir: string, frame: number): boolean {
  const m = readManifest(dir);
  if (!m) return false;
  const name = frameName(frame);
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return false;
  const buf = fs.readFileSync(file);
  if (!pngComplete(buf, m.width, m.height)) return false;
  m.frames[name] = { sha256: sha(buf), bytes: buf.length };
  writeManifest(dir, m);
  return true;
}
