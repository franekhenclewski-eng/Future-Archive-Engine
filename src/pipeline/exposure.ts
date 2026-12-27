/**
 * Exposure preview: render three stills per shot (25 / 50 / 75 % of its editorial frames, the same points QC
 * samples) at draft or preview quality and judge them exactly as QC judges the finished film — lighting intent,
 * subject readability, insert clipping. Minutes instead of a full render, and no film is produced, so it runs
 * without script approval. The stills are kept for a human to look at (output/<id>/lookdev/exposure/).
 * It judges the film to come, so it draws the figures that the film draws (threejs.cinematicIdentities), not the newest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths } from '../core/paths.js';
import { ffmpegBin } from '../lib/media/ffmpeg.js';
import { Logger } from '../core/logger.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { drawnCast, prepareIdentityModels, shotModels } from './identity-models.js';
import { centreClipped, exposureVerdict, intentionalUniformWindows, lumaStats, pickSubject, subjectWindow, type ShotExposure, type SubjectStats } from '../engines/qc/index.js';

const W = 108;
const H = 192;
export const EXPOSURE_POINTS = [0.25, 0.5, 0.75] as const;

/** Decode a PNG to an 8-bit luma image of W×H (the size QC samples the film at). */
export function pngToLuma(png: Buffer): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-nostdin', '-f', 'png_pipe', '-i', 'pipe:0', '-vf', `scale=${W}:${H},format=gray`, '-f', 'rawvideo', 'pipe:1']);
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < W * H) return reject(new Error(`ffmpeg png decode failed: ${err.slice(-300)}`));
      resolve(new Uint8Array(buf.subarray(0, W * H)));
    });
    // a decoder that exits before it has read the PNG fails this write (EPIPE): its exit, above, is the result, and
    // a stream error without a listener would end the Node process
    p.stdin.on('error', () => undefined);
    p.stdin.end(png);
  });
}

export interface ExposureReport {
  shots: ShotExposure[];
  files: string[];
  seconds: number;
}

export async function exposurePreview(spec: ProductionSpec, opts: { shots?: string[]; quality?: QualityName; log?: Logger } = {}): Promise<ExposureReport> {
  const t0 = Date.now();
  const { models } = await prepareIdentityModels(drawnCast(spec, opts.shots), opts.log ?? new Logger('exposure', { minLevel: 'warn' }));
  await ensureRuntimeBuilt(opts.log);
  const tl = buildTimeline(spec);
  const quality = QUALITY[opts.quality ?? 'draft'];
  const outDir = path.join(paths.output, spec.id, 'lookdev', 'exposure');
  fs.mkdirSync(outDir, { recursive: true });
  const session = await RuntimeSession.open(quality, opts.log);
  const shots: ShotExposure[] = [];
  const files: string[] = [];
  // flashes and fades are meant to be uniform: skipped here exactly as QC skips them in the film
  const windows = intentionalUniformWindows(spec, tl);
  const intentional = (t: number) => windows.some(([a, b]) => t >= a && t <= b);
  try {
    for (const shot of spec.shots) {
      if (opts.shots && !opts.shots.includes(shot.id)) continue;
      await session.load(buildPayload(spec, shot, quality, shotModels(spec, shot.id, models)));
      const ts = tl.shots.find((s) => s.id === shot.id)!;
      // drop this shot's stills from an earlier run so the folder shows only what was judged now
      for (const f of fs.readdirSync(outDir)) if (f.startsWith(`${shot.id}_f`) && f.endsWith('.png')) fs.rmSync(path.join(outDir, f));
      const luma = [];
      const subject: SubjectStats[] = [];
      const centre: number[] = [];
      for (const k of EXPOSURE_POINTS) {
        const frame = Math.min(ts.frames - 1, Math.round(ts.frames * k));
        if (intentional((ts.startFrame + frame) / tl.fps)) continue;
        const png = await session.renderPng(frame);
        const file = path.join(outDir, `${shot.id}_f${String(frame).padStart(4, '0')}.png`);
        fs.writeFileSync(file, png);
        files.push(file);
        const img = await pngToLuma(png);
        luma.push(lumaStats(img));
        if (shot.characters.length) {
          const subj = pickSubject(shot, await session.inspect(frame));
          if (subj?.headNdc) subject.push(subjectWindow(img, W, H, subj.headNdc, subj.height));
        }
        if (shot.camera.size === 'insert') centre.push(centreClipped(img, W, H));
      }
      shots.push(exposureVerdict(shot.id, luma, { intent: shot.lighting.intent, subject, centreClipped: centre.length ? centre : undefined }));
    }
  } finally {
    await session.close();
  }
  return { shots, files, seconds: (Date.now() - t0) / 1000 };
}
