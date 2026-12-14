// The QC format check (src/engines/qc/checks.ts) names the format of the film's spec in its title, never a fixed one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { runChecks } from '../src/engines/qc/index.js';

const raw = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'testbeds', 'testbed-hybrid-control', 'project.json'), 'utf8'));
const withFormat = (f: Partial<ProductionSpec['format']>): ProductionSpec => parseProductionSpec({ ...raw, format: { ...raw.format, ...f } });

let dir: string;
let film: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-qc-format-'));
  film = path.join(dir, 'final.mp4');
  // one second of a small 9:16 film at 25 fps with stereo AAC at 48 kHz
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=72x128:r=25:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1:sample_rate=48000'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-shortest', film],
  ]);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const formatCheck = async (spec: ProductionSpec) => {
  const timeline = buildTimeline(spec);
  const results = await runChecks({ spec, timeline, finalFile: film, shotFiles: [], layout: [], cueSheet: { duration: timeline.duration, lines: [], cues: [] }, logFiles: [] });
  return results.find((r) => r.id === 'format')!;
};

describe('QC format check', () => {
  it('titles the check with the width, height, frame rate and aspect of the spec', async () => {
    const check = await formatCheck(withFormat({ width: 72, height: 128, fps: 25 }));
    expect(check).toMatchObject({ status: 'pass', title: 'Delivery format (H.264/AAC, 72x128, 25 fps, 9:16)' });
  });

  it('keeps the title of the default format, and fails a film that is not that format', async () => {
    const check = await formatCheck(withFormat({ width: 1080, height: 1920, fps: 30 }));
    expect(check.title).toBe('Delivery format (H.264/AAC, 1080x1920, 30 fps, 9:16)');
    expect(check.status).toBe('fail');
    expect(check.detail).toMatch(/resolution 72x128/);
  });
});
