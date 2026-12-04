import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PermanentError, planWorkers, verifyShotFile, visualShotKey, withRetries } from '../src/pipeline/cache.js';
import { fileSha256 } from '../src/pipeline/production.js';
import { ffmpeg } from '../src/lib/media/ffmpeg.js';
import { deadAir, exposureVerdict, framingIssues, lumaStats } from '../src/engines/qc/analysis.js';
import { buildTimeline } from '../src/core/timeline.js';
import { clone, loadArchive001 } from './helpers.js';

describe('visual-only render cache keys', () => {
  const spec = loadArchive001();
  const keys = (s: typeof spec) => s.shots.map((sh) => visualShotKey(s, sh.id, 'rt', 'final'));

  it('narration, captions, overlays, sound and story metadata never invalidate rendered shots', () => {
    const s = clone(spec);
    s.shots[3].narration[0].text = 'A completely different line.';
    s.shots[3].narration[0].at += 0.2;
    s.shots[4].audio.sfx.push({ id: 'relay-click', at: 0.5, gain: 0 });
    s.shots[4].audio.musicIntensity = 0.9;
    s.shots[5].overlays = [];
    s.shots[6].description = 'Rewritten description of the shot.';
    s.shots[7].story = { role: 'escalation', intent: 'escalate', tension: 0.8 };
    s.voice.voice = 'bf_emma';
    s.title = 'Another Title';
    expect(keys(s)).toEqual(keys(spec));
  });

  it('a transition of the same length does not re-render; a different handle length does', () => {
    const i = spec.shots.findIndex((x, k) => k < spec.shots.length - 1 && x.transitionOut.type !== 'cut');
    expect(i).toBeGreaterThanOrEqual(0);
    const s = clone(spec);
    s.shots[i].transitionOut.type = s.shots[i].transitionOut.type === 'dissolve' ? 'dip-to-black' : 'dissolve';
    expect(keys(s)).toEqual(keys(spec));
    s.shots[i].transitionOut.duration += 0.2;
    const changed = keys(s)
      .map((k, j) => (k !== keys(spec)[j] ? spec.shots[j].id : null))
      .filter(Boolean);
    expect(changed).toEqual([spec.shots[i].id]);
  });

  it('pixels-relevant edits still invalidate: lighting, props, duration, seed', () => {
    const s = clone(spec);
    s.shots[2].lighting.exposure += 0.1;
    expect(visualShotKey(s, 'S03', 'rt', 'final')).not.toBe(visualShotKey(spec, 'S03', 'rt', 'final'));
    const d = clone(spec);
    d.shots[2].duration += 0.5;
    expect(visualShotKey(d, 'S03', 'rt', 'final')).not.toBe(visualShotKey(spec, 'S03', 'rt', 'final'));
    const e = clone(spec);
    e.seed += 1;
    expect(visualShotKey(e, 'S01', 'rt', 'final')).not.toBe(visualShotKey(spec, 'S01', 'rt', 'final'));
  });
});

describe('cached shot integrity', () => {
  it('accepts an intact file and detects wrong frame counts, truncation and checksum changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-'));
    const f = path.join(dir, 'S01.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=64x112:rate=30', '-frames:v', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
    const sha = fileSha256(f);
    expect(await verifyShotFile(f, { frames: 12, width: 64, height: 112, sha256: sha })).toBeNull();
    expect(await verifyShotFile(f, { frames: 13, width: 64, height: 112 })).toMatch(/12 frames, expected 13/);
    expect(await verifyShotFile(f, { frames: 12, width: 1080, height: 1920 })).toMatch(/size/);
    expect(await verifyShotFile(path.join(dir, 'nope.mp4'), { frames: 12, width: 64, height: 112 })).toBe('missing');
    const bytes = fs.readFileSync(f);
    fs.writeFileSync(f, bytes.subarray(0, Math.floor(bytes.length / 2)));
    expect(await verifyShotFile(f, { frames: 12, width: 64, height: 112, sha256: sha })).toBe('checksum mismatch');
    expect(await verifyShotFile(f, { frames: 12, width: 64, height: 112 })).not.toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('resource control', () => {
  it('caps workers by memory, CPU, request and pending shots, never below one', () => {
    expect(planWorkers({ cpus: 8, availableMB: 16000, perWorkerMB: 1450, pending: 11 })).toMatchObject({ workers: 7, limitedBy: 'cpu' });
    expect(planWorkers({ cpus: 8, availableMB: 4000, perWorkerMB: 1450, pending: 11 })).toMatchObject({ workers: 2, limitedBy: 'memory' });
    expect(planWorkers({ cpus: 8, availableMB: 800, perWorkerMB: 1450, pending: 11 }).workers).toBe(1);
    expect(planWorkers({ cpus: 8, availableMB: 16000, perWorkerMB: 1450, pending: 2 })).toMatchObject({ workers: 2, limitedBy: 'pending' });
    expect(planWorkers({ requested: 6, cpus: 2, availableMB: 4000, perWorkerMB: 1450, pending: 11 })).toMatchObject({ workers: 2, limitedBy: 'memory' });
    expect(planWorkers({ requested: 1, cpus: 8, availableMB: 16000, perWorkerMB: 1450, pending: 11 })).toMatchObject({ workers: 1, limitedBy: 'request' });
  });

  it('retries transient failures but not permanent ones', async () => {
    let n = 0;
    expect(await withRetries(async () => (++n < 2 ? Promise.reject(new Error('flaky')) : 'ok'), { attempts: 2, backoffMs: 1 })).toBe('ok');
    let m = 0;
    await expect(
      withRetries(
        async () => {
          m++;
          throw new PermanentError('no approval');
        },
        { attempts: 3, backoffMs: 1 },
      ),
    ).rejects.toThrow('no approval');
    expect(m).toBe(1);
  });
});

describe('image QC', () => {
  const img = (f: (i: number) => number, n = 1000) => Uint8Array.from({ length: n }, (_, i) => f(i));

  it('separates black, dark, blown and flat shots from a low-key but readable one', () => {
    expect(exposureVerdict('S', [lumaStats(img(() => 1))]).verdict).toBe('black');
    // a dark screen insert: mostly black with bright traces
    expect(exposureVerdict('S', [lumaStats(img((i) => (i % 40 === 0 ? 200 : 2)))]).verdict).not.toBe('black');
    expect(exposureVerdict('S', [lumaStats(img((i) => (i % 3 === 0 ? 25 : 2)))]).verdict).toBe('dark');
    expect(exposureVerdict('S', [lumaStats(img((i) => (i % 5 === 0 ? 255 : 120)))]).verdict).toBe('blown');
    expect(exposureVerdict('S', [lumaStats(img(() => 90))]).verdict).toBe('flat');
    // ARCHIVE 001-like low-key frame: deep shadows, a lit subject, a practical
    expect(exposureVerdict('S', [lumaStats(img((i) => (i < 550 ? 1 : i < 950 ? 30 : 180)))]).verdict).toBe('ok');
    expect(exposureVerdict('S', []).verdict).toBe('ok');
  });
});

describe('framing QC', () => {
  const spec = loadArchive001();
  const shot = spec.shots.find((s) => s.characters.length > 0)!;
  const cast = shot.characters[0].cast;
  const view = (o: Partial<{ head: boolean; chest: boolean; feet: boolean; headOccluded: boolean }>) => ({ cast, head: true, chest: true, feet: true, headOccluded: false, height: 0.5, ...o });

  it('blocks a reaction shot with no visible face, warns for off-frame and hidden characters', () => {
    const s = clone(spec);
    const sh = s.shots.find((x) => x.id === shot.id)!;
    sh.story = { role: 'revelation', intent: 'reaction', tension: 0.6 };
    sh.camera.size = 'close';
    const hidden = [0, 1, 2].map((k) => ({ frame: k, views: [view({ headOccluded: true })] }));
    const issues = framingIssues(s, { [shot.id]: hidden });
    expect(issues.find((i) => i.kind === 'subject-not-visible')?.blocking).toBe(true);
    expect(issues.some((i) => i.kind === 'face-hidden')).toBe(true);
    const off = [0, 1, 2].map((k) => ({ frame: k, views: [view({ head: false, chest: false, feet: false })] }));
    sh.story.intent = 'survey';
    sh.camera.size = 'wide';
    // a required character that never enters the frame blocks (the ARCHIVE 001 S08 failure)
    expect(framingIssues(s, { [shot.id]: off })).toEqual([expect.objectContaining({ kind: 'character-off-frame', blocking: true })]);
    expect(framingIssues(s, { [shot.id]: [0, 1, 2].map((k) => ({ frame: k, views: [view({})] })) })).toEqual([]);
    // optional: out of frame is fine; offscreen: being in frame is the problem
    sh.characters[0].framing = 'optional';
    expect(framingIssues(s, { [shot.id]: off })).toEqual([]);
    sh.characters[0].framing = 'offscreen';
    expect(framingIssues(s, { [shot.id]: off })).toEqual([]);
    expect(framingIssues(s, { [shot.id]: [0, 1, 2].map((k) => ({ frame: k, views: [view({})] })) })).toEqual([expect.objectContaining({ kind: 'offscreen-visible', blocking: false })]);
    // required but visible in only one of five samples
    sh.characters[0].framing = 'required';
    const rare = [0, 1, 2, 3, 4].map((k) => ({ frame: k, views: [k === 0 ? view({}) : view({ head: false, chest: false, feet: false })] }));
    expect(framingIssues(s, { [shot.id]: rare })).toEqual([expect.objectContaining({ kind: 'character-rarely-visible' })]);
  });
});

describe('audio continuity QC', () => {
  const spec = loadArchive001();
  const tl = buildTimeline(spec);
  const env = (quiet: (t: number) => boolean) => Array.from({ length: tl.totalFrames }, (_, f) => ({ t: f / 30, rms: quiet(f / 30) ? -90 : -30 }));

  it('flags silence outside the climax, allows the climax breath', () => {
    expect(
      deadAir(
        env(() => false),
        spec,
        tl,
      ),
    ).toEqual([]);
    expect(
      deadAir(
        env((t) => t > 5 && t < 7),
        spec,
        tl,
      ),
    ).toEqual([[expect.closeTo(5.03, 1), 7]]);
    const climax = tl.shots[spec.shots.findIndex((s) => s.beat === 'climax')];
    expect(
      deadAir(
        env((t) => t > climax.start + 0.2 && t < climax.start + 2.5),
        spec,
        tl,
      ),
    ).toEqual([]);
  });
});
