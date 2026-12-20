/**
 * Frame-level resumption of a Cycles shot: the names this module has always exported, now served by the shared frames
 * library (src/lib/media/frames.ts, docs/production/adr/ADR-037-frame-persistence.md), which both render backends use.
 *
 * The frame folder carries `frames.json`: the key of the render that wrote it and, per finished frame, its SHA-256 and
 * size. The key covers every input of the pixels: the scene contract (camera, lights, exposure, fog, characters and
 * their actions, profile, device, seed, size), the exported set (set.glb), the Blender-side sources that production
 * renders run, the pinned MakeHuman assets and the Blender version (fingerprint.ts). On the next attempt:
 *
 *   key differs (any input changed) → every frame is discarded; outputs of two configurations are never mixed
 *   key matches → each recorded frame is kept only if the file still has its recorded hash and is a complete PNG
 *                 of the expected size, by its chunk structure (frames.ts pngComplete); unrecorded or damaged files
 *                 are deleted
 *
 * and Blender renders only the missing frames (render_contract.py's frame list). Cycles renders are seeded from
 * the contract, so a frame rendered in a second attempt is the frame the first attempt would have rendered.
 *
 * `prepareFrames` and `recordFrame` keep their old signatures here as wrappers; production Cycles renders call the
 * library's versions, which take the set's description and the key the frame was rendered for.
 */
import { flushManifest, prepareFrames as prepareFrameSet, readManifest, recordFrameFile } from '../../lib/media/frames.js';

export { FRAME_MANIFEST, frameName, frameKey, glbContentHash, pngComplete, readManifest } from '../../lib/media/frames.js';

/** A frame folder's manifest as these wrappers read it (the library's version-2 manifest has these fields and more). */
export interface FrameManifest {
  key: string;
  width: number;
  height: number;
  frames: Record<string, { sha256: string; bytes: number }>;
}

/**
 * Prepare `dir` for a render of `total` frames with `key`: keep the valid frames of an earlier attempt with the same
 * key, delete everything else. Returns the frames still to render and the ones reused.
 */
export function prepareFrames(dir: string, key: string, total: number, width: number, height: number): { missing: number[]; reused: number[]; discarded: string[] } {
  const r = prepareFrameSet(dir, { key, backend: 'cycles', shot: '', quality: '', width, height, fps: 0, total, runId: 'v1' });
  return { missing: r.missing, reused: r.reused, discarded: r.discarded };
}

/** Record a finished frame (called when Blender reports it written). False if the file is not a complete PNG. */
export function recordFrame(dir: string, frame: number): boolean {
  const m = readManifest(dir);
  if (!m) return false;
  try {
    if (!recordFrameFile(dir, frame, m.key, 'v1')) return false;
    // these wrappers write the manifest at every frame, as they always did
    flushManifest(dir);
    return true;
  } catch {
    return false;
  }
}
