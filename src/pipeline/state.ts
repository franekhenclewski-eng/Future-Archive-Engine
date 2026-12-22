/**
 * output/<id>/state.json: the working state of a project's runs in this container (never committed). Which shots are
 * rendered at which quality, with the key they were rendered for (a cached shot is reused only when its key matches
 * and its file verifies; cache.ts), and the last status of every stage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../core/paths.js';
import { writeFileAtomic } from '../core/atomic-write.js';
import type { RenderBackendName } from '../core/config.js';
import type { RenderShotResult } from '../engines/render/host/index.js';
import type { FootContactSummary } from '../engines/character/index.js';
import type { EncoderInfo } from '../lib/media/ffmpeg.js';

/**
 * A shot rendered through kept frames (frames/<quality>/<shot>/): the frame set's key, its manifest's hash at encode
 * and how many frames were reused or rendered. Absent: the frames were streamed into the encoder and not kept.
 */
export interface ShotFrameSet {
  mode: 'png' | 'none';
  key: string;
  manifestSha256?: string;
  count: number;
  reused: number;
  rendered: number;
  /**
   * frame files the backend deleted when it prepared the set (unrecorded, damaged, or of other inputs), as the
   * render report's framesDiscarded; absent in a state written before it was counted
   */
  discarded?: number;
  /**
   * selected frames that drew differently from their records (Three.js then renders the whole shot again, M4); QC warns
   * about them (frames-deterministic). Absent: none
   */
  nondeterministic?: number[];
  /** the ffmpeg that encoded the shot from its frames */
  encoder?: EncoderInfo;
}

export interface ShotState {
  key: string;
  file: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  errors: number;
  renderedAt: string;
  sha256?: string;
  width?: number;
  height?: number;
  /** scene diagnostics from the runtime */
  scene?: { meshes: number; triangles: number; lights: number; unknownTracks: string[]; runtimeErrors: string[] };
  /** character framing samples (QC) */
  framing?: RenderShotResult['framing'];
  /** which backend drew the shot, by its registered name (render-backends/); absent = threejs (records before the hybrid pipeline) */
  backend?: RenderBackendName;
  /**
   * Cycles only (the Cycles backend's own record): profile, device, Blender and the adapter's report (timings, identity
   * hashes, contact, warnings)
   */
  cycles?: {
    profile: string;
    device: string;
    blender: string;
    samples: number;
    renderSize: [number, number];
    buildSeconds: number;
    secondsPerFrame: number;
    identities: Record<string, string>;
    contactMaxMm: number | null;
    warnings: string[];
  };
  /**
   * how the feet of the shot's characters held on the ground, measured on the drawn body by the backend that drew the
   * shot (docs/FOOT_CONTACT.md; QC `foot-contact` reads it, the full report is the file it names); absent: not
   * measured, or a shot without characters
   */
  footContact?: FootContactSummary;
  /** set when the spec asked for another backend and the shot was drawn by Three.js instead */
  fallback?: string;
  /** the kept frames the shot was encoded from (absent: streamed) */
  frameSet?: ShotFrameSet;
}

export interface PipelineState {
  /** 2 once a state carries kept-frame records; absent: version 1 (same fields otherwise) */
  schema?: 2;
  project: string;
  shots: Record<string, Record<string, ShotState>>; // quality → shot → state
  /**
   * `<quality>/<shot>` → the frames that a render of the shot (of this shot key) found to draw differently before it ended
   * unfinished (render-backends/open-nondeterminism.ts)
   */
  unfinishedDifferences?: Record<string, { key: string; frames: number[] }>;
  stages: Record<string, { status: string; key?: string; at: string; detail?: string }>;
}

/**
 * The working state of `id`, under the id it is read by: the file of a production renamed since (`retitle --rename`)
 * still names the old one, and saveState would write there.
 */
export function loadState(id: string): PipelineState {
  const f = outDir(id).state;
  if (!fs.existsSync(f)) return { project: id, shots: {}, stages: {} };
  try {
    return { ...JSON.parse(fs.readFileSync(f, 'utf8')), project: id };
  } catch (e) {
    // a damaged state names its file (JSON.parse alone says only "Unexpected end of JSON input")
    throw new Error(`${f}: ${(e as Error).message}`, { cause: e });
  }
}

/** Write the state whole (atomically: a crash leaves the old state or the new one, never a part). */
export function saveState(s: PipelineState) {
  const f = outDir(s.project).state;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  writeFileAtomic(f, JSON.stringify(s, null, 2));
}

/** Where a rendered shot lives: output/<id>/shots/<quality>/<shot>.mp4 (one file per shot id and quality). */
export function shotFile(shotsDir: string, quality: string, shotId: string): string {
  return path.join(shotsDir, quality, `${shotId}.mp4`);
}
