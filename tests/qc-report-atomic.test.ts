/**
 * QC replaces its files, never rewrites them in place (src/engines/qc/report.ts, ADR-039): a delivered or registered copy
 * that shares an inode with an earlier QC file (a hard link) keeps its bytes when the next run writes its QC. Before,
 * writeReport rewrote report.json and report.md with fs.writeFileSync and makePreviews let ffmpeg overwrite the previews
 * (`-update 1`), both on the same inode, so such a copy changed under the delivery that held it.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { makePreviews, summarize, writeReport, type CheckResult } from '../src/engines/qc/index.js';
import { twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-qc-atomic-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const spec = twoShotSpec();
// two shots of 1.5 s: the thumbnail frame (second shot's start + 30) is inside the film
const timeline = buildTimeline({ ...spec, shots: spec.shots.map((s) => ({ ...s, duration: 1.5 })) });

/** A three-second 72x128 film of a test pattern, with a tone at `volume` (none when 0). */
function film(name: string, pattern: string, volume = 1): string {
  const file = path.join(tmp, name);
  const a = volume ? ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=3', '-af', `volume=${volume}`, '-c:a', 'aac', '-ar', '48000', '-ac', '2'] : ['-an'];
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `${pattern}=size=72x128:rate=30:duration=3`,
    ...a,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-shortest',
    file,
  ]);
  return file;
}

/** Hard links of `names` in `dir` (what a delivery or a registered version that links its files holds). */
function linkCopies(dir: string, names: string[], to: string) {
  fs.mkdirSync(to, { recursive: true });
  for (const n of names) fs.linkSync(path.join(dir, n), path.join(to, n));
  return Object.fromEntries(names.map((n) => [n, sha(path.join(to, n))]));
}

const checks = (status: CheckResult['status']): CheckResult[] => [{ id: 'format', title: 'Delivery format', status, detail: `a ${status} check` }];

describe('QC report and previews are replaced, not rewritten', () => {
  it('a hard-linked copy of report.json and report.md keeps its bytes after the next writeReport', () => {
    const dir = path.join(tmp, 'report', 'qc');
    const first = summarize(spec, 'film.mp4', checks('pass'), {}, { quality: 'draft', scriptApproved: false, narrationProvider: 'flite', narrationOverride: true });
    writeReport(first, dir);
    const kept = linkCopies(dir, ['report.json', 'report.md'], path.join(tmp, 'report', 'delivered'));
    const second = summarize(spec, 'film.mp4', checks('fail'), {}, { quality: 'draft', scriptApproved: false, narrationProvider: 'flite', narrationOverride: true });
    writeReport(second, dir);
    for (const [n, h] of Object.entries(kept)) expect(sha(path.join(tmp, 'report', 'delivered', n)), n).toBe(h);
    // the new report is in place, serialised exactly as before (no final newline), and no temporary file is left
    expect(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).toBe(JSON.stringify(second, null, 2));
    expect(fs.readFileSync(path.join(dir, 'report.md'), 'utf8')).toContain('**Technical QC: FAIL**');
    expect(fs.readdirSync(dir).sort()).toEqual(['report.json', 'report.md']);
  });

  it('hard-linked copies of the contact sheet, thumbnail and waveform keep their bytes after the next makePreviews', async () => {
    const dir = path.join(tmp, 'previews', 'qc');
    const names = ['contact-sheet.jpg', 'thumbnail.jpg', 'waveform.png'];
    const p1 = await makePreviews(film('a.mp4', 'testsrc2'), timeline, dir);
    expect(p1).toEqual(
      Object.fromEntries(
        [
          ['contactSheet', names[0]],
          ['thumbnail', names[1]],
          ['waveform', names[2]],
        ].map(([k, n]) => [k, path.join(dir, n)]),
      ),
    );
    const kept = linkCopies(dir, names, path.join(tmp, 'previews', 'delivered'));
    await makePreviews(film('b.mp4', 'smptebars', 4), timeline, dir);
    for (const [n, h] of Object.entries(kept)) {
      expect(sha(path.join(tmp, 'previews', 'delivered', n)), n).toBe(h);
      expect(sha(path.join(dir, n)), `${n} is the new film's`).not.toBe(h);
    }
    expect(fs.readdirSync(dir).sort()).toEqual(names.sort()); // no temporary directory left
  });

  it('makes no waveform for a film without audio, and removes the one an earlier run left', async () => {
    const dir = path.join(tmp, 'silent', 'qc');
    await makePreviews(film('loud.mp4', 'testsrc2'), timeline, dir);
    expect(fs.existsSync(path.join(dir, 'waveform.png'))).toBe(true);
    const p = await makePreviews(film('silent.mp4', 'testsrc2', 0), timeline, dir, { audio: false });
    expect(p).toEqual({ contactSheet: path.join(dir, 'contact-sheet.jpg'), thumbnail: path.join(dir, 'thumbnail.jpg') });
    expect(fs.readdirSync(dir).sort()).toEqual(['contact-sheet.jpg', 'thumbnail.jpg']);
  });

  it('states a film without a soundtrack in the report', () => {
    const dir = path.join(tmp, 'context', 'qc');
    const rep = summarize(
      spec,
      'film.mp4',
      checks('pass'),
      {},
      { quality: 'draft', scriptApproved: true, narrationProvider: 'none', narrationOverride: false, audio: { present: false, reason: 'requested with --audio none' } },
    );
    writeReport(rep, dir);
    expect(fs.readFileSync(path.join(dir, 'report.md'), 'utf8')).toContain('- Audio: **none** — requested with --audio none (a film without sound is never ready for review)');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).context.audio).toEqual({ present: false, reason: 'requested with --audio none' });
  });
});
