/**
 * The compose stage (src/pipeline/stages/compose.ts, ADR-039) and the `--audio none` path of the audio stage: the film
 * is validated after compose (evidence.video, the run's validation.json and encoding.json), a film that fails its
 * validation is encoded once more and then fails the run, the captions beside the film are replaced and not rewritten
 * in place, and a film without a soundtrack is made only when the run asks for one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { Logger, type LogLevel } from '../src/core/logger.js';
import { outDir } from '../src/core/paths.js';
import { probe } from '../src/lib/media/ffmpeg.js';
import { buildSubtitles } from '../src/engines/editing/index.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import type { HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { assertAudioOptionsAvailable, audioStage, captionsStage, noteNarration } from '../src/pipeline/stages/audio.js';
import { composeStage, composedOutput, invalidFileOf } from '../src/pipeline/stages/compose.js';
import { encodeShot, makeMix, twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-compose-stage-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ID = 'testbed-temporal-reference';

/** A logger that keeps what it is told (the stage's warnings say how often it composed); `onLog` sees each record. */
class Recorder extends Logger {
  records: Array<{ level: LogLevel; msg: string }> = [];
  onLog?: (level: LogLevel, msg: string) => void;
  constructor() {
    super('test', { quiet: true });
  }
  override log(level: LogLevel, msg: string) {
    this.records.push({ level, msg });
    this.onLog?.(level, msg);
  }
}

let n = 0;
/** A run context with the shots rendered and the captions built, ready for the compose stage. */
function context(opts: Partial<RunOptions> = {}, spec = twoShotSpec()): RunContext & { log: Recorder } {
  const timeline = buildTimeline(spec);
  const dirs = outDir(ID);
  const runId = `run-${++n}`;
  fs.mkdirSync(dirs.edit, { recursive: true });
  const shotFiles = timeline.shots.map((s) => encodeShot(path.join(tmp, `${runId}-${s.id}.mp4`), { width: 72, height: 128, fps: 30, frames: s.renderFrames }));
  const assFile = path.join(dirs.edit, 'film.ass');
  fs.writeFileSync(assFile, buildSubtitles(spec, timeline, []).ass);
  fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), `1\n00:00:00,200 --> 00:00:00,700\ncaptions of ${runId}\n`);
  const entry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} } as HistoryEntry;
  return {
    projectId: ID,
    runId,
    spec,
    timeline,
    quality: {} as RunContext['quality'],
    opts: { quality: 'draft', ...opts } as RunOptions,
    dirs,
    log: new Recorder(),
    logFile: path.join(tmp, 'log.jsonl'),
    entry,
    state: { project: ID, shots: {}, stages: {} },
    journal: openJournal(ID, runId),
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
    decision: { allowed: true, provider: 'flite', override: false, warnings: [], scriptApproved: false },
    shotFiles,
    subs: { assFile, boxes: [] },
    ...(opts.audio === 'none' ? {} : { sound: { mixFile: makeMix(path.join(tmp, `${runId}-mix.wav`), timeline.duration) } as RunContext['sound'] }),
  } as RunContext & { log: Recorder };
}

beforeEach(() => {
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out'));
});
afterEach(() => vi.unstubAllEnvs());

describe('compose stage', () => {
  it('validates the film and keeps the evidence, the validation and the encoding record', async () => {
    const ctx = context();
    const film = await composeStage(ctx);
    expect(film).toBe(path.join(outDir(ID).final, `${ID}.draft.mp4`));
    expect(ctx.entry.evidence?.video).toEqual({ ok: true, at: expect.any(String) });
    const run = path.join(outDir(ID).runs, ctx.runId);
    const validation = JSON.parse(fs.readFileSync(path.join(run, 'validation.json'), 'utf8'));
    expect(validation).toMatchObject({ ok: true, preset: 'review-h264@1.0.0', version: 'video-validation@1.0.0', failed: [], file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.draft.mp4` });
    // every check passes but integrity, which has no recorded hash to compare with yet (the hash is in the facts)
    expect(validation.checks.filter((c: { status: string }) => c.status !== 'pass').map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([['integrity', 'skipped']]);
    expect(validation.facts.sha256).toMatch(/^[0-9a-f]{64}$/);
    const encoding = JSON.parse(fs.readFileSync(path.join(run, 'encoding.json'), 'utf8'));
    expect(encoding).toMatchObject({ video: 'review-h264@1.0.0', audio: 'audio-aac@1.0.0', color: 'legacy', metadataTags: false, license: expect.stringMatching(/^(GPL|LGPL)/) });
    expect(JSON.stringify(encoding)).not.toContain(tmp); // the record names no local path
    expect(encoding.args).toEqual(expect.arrayContaining(['-preset', 'veryfast', '-c:a', 'aac']));
    // what register puts into the run's output record
    expect(composedOutput(ctx)).toEqual({ encoding, validation: { ok: true, at: validation.at, version: 'video-validation@1.0.0', failed: [] } });
    expect(composedOutput({})).toEqual({});
    expect(ctx.log.records.filter((r) => r.msg === 'film composed')).toHaveLength(1);
  });

  it('replaces the captions beside the film: a hard-linked copy of the earlier ones keeps its bytes', async () => {
    const first = context();
    const film = await composeStage(first);
    const srt = film.replace(/\.mp4$/, '.srt');
    const delivered = path.join(tmp, 'delivered.srt');
    fs.rmSync(delivered, { force: true });
    fs.linkSync(srt, delivered);
    const before = fs.readFileSync(delivered, 'utf8');
    expect(before).toContain(`captions of ${first.runId}`);
    const second = context();
    await composeStage(second);
    expect(fs.readFileSync(srt, 'utf8')).toContain(`captions of ${second.runId}`);
    expect(fs.readFileSync(delivered, 'utf8')).toBe(before);
  });

  it('encodes a film that fails its validation once more, then fails the run and moves the film aside', async () => {
    // a spec whose allowed length the film cannot have (the story validator refuses it before any run; here it is forced)
    const spec = twoShotSpec();
    const ctx = context({}, { ...spec, format: { ...spec.format, minDuration: 5 } });
    const err = await composeStage(ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as Error).message).toMatch(/^the composed film failed its validation twice \(kept as testbed-temporal-reference\.draft\.invalid\.mp4\): duration: 2\.000 s outside 5–45 s$/);
    expect(ctx.log.records.filter((r) => r.msg === 'film composed')).toHaveLength(2);
    expect(ctx.log.records.filter((r) => r.level === 'warn' && /encoding it once more/.test(r.msg))).toHaveLength(1);
    expect(ctx.entry.evidence?.video?.ok).toBe(false);
    expect(fs.existsSync(path.join(outDir(ID).final, `${ID}.draft.mp4`))).toBe(false);
    expect(fs.existsSync(path.join(outDir(ID).final, `${ID}.draft.invalid.mp4`))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(outDir(ID).runs, ctx.runId, 'validation.json'), 'utf8'))).toMatchObject({ ok: false, failed: ['duration'] });
    expect(composedOutput(ctx).validation).toMatchObject({ ok: false, failed: ['duration'] });
  });

  // Review fix: a film path without the ".mp4" suffix was its own "invalid" file, so removing the first encode's file
  // after a valid second encode would have removed the film itself
  it('keeps a failed film under a name that is never the film', () => {
    const final = path.join('out', 'final');
    expect(invalidFileOf(path.join(final, `${ID}.draft.mp4`))).toBe(path.join(final, `${ID}.draft.invalid.mp4`));
    expect(invalidFileOf(path.join(final, `${ID}.mp4`))).toBe(path.join(final, `${ID}.invalid.mp4`));
    for (const film of [`${ID}.mov`, `${ID}.MP4`, ID].map((name) => path.join(final, name))) expect(invalidFileOf(film)).not.toBe(film);
  });

  it('keeps the second encode when it is valid, and no file of the failed first one', async () => {
    const ctx = context();
    const film = path.join(outDir(ID).final, `${ID}.draft.mp4`);
    const invalid = path.join(outDir(ID).final, `${ID}.draft.invalid.mp4`);
    fs.rmSync(invalid, { force: true });
    let composed = 0;
    // the first encode is cut off on disk before it is validated (a transient failure); the second is left alone
    ctx.log.onLog = (_level, msg) => {
      if (msg === 'film composed' && ++composed === 1) fs.truncateSync(film, Math.floor(fs.statSync(film).size / 2));
    };
    expect(await composeStage(ctx)).toBe(film);
    expect(composed).toBe(2);
    expect(ctx.log.records.filter((r) => r.level === 'warn' && /encoding it once more/.test(r.msg))).toHaveLength(1);
    expect(ctx.entry.evidence?.video?.ok).toBe(true);
    expect(fs.existsSync(invalid)).toBe(false);
    expect((await probe(film)).streams.map((s) => s.codec_type)).toEqual(['video', 'audio']);
  });

  // Review fix: the film that failed its validation stayed the film while it was encoded again, so a run stopped during
  // the second encode (killed, or the encode failing) left the failed film in final/ as the film
  it('moves a film that failed its validation aside before encoding it again', async () => {
    const spec = twoShotSpec();
    const ctx = context({}, { ...spec, format: { ...spec.format, minDuration: 5 } });
    const film = path.join(outDir(ID).final, `${ID}.draft.mp4`);
    const invalid = path.join(outDir(ID).final, `${ID}.draft.invalid.mp4`);
    fs.rmSync(invalid, { force: true });
    let filmDuringSecondEncode: boolean | undefined;
    ctx.log.onLog = (level, msg) => {
      if (level !== 'warn' || !/encoding it once more/.test(msg)) return;
      // the second encode cannot start (an input is gone): the run stops in the middle of the re-encode
      fs.rmSync(ctx.shotFiles![0]);
      queueMicrotask(() => (filmDuringSecondEncode = fs.existsSync(film)));
    };
    const err = await composeStage(ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentError); // a failed encode is retried by the runner, as before
    expect((err as Error).message).toMatch(/^missing input /);
    expect(filmDuringSecondEncode).toBe(false);
    expect(fs.existsSync(film)).toBe(false);
    expect(fs.existsSync(invalid)).toBe(true);
  });

  it('keeps a validated film when the run journal cannot take its files (the journal is evidence only)', async () => {
    const ctx = context();
    // a file where the run's journal directory should be: every journal write fails
    fs.mkdirSync(path.dirname(ctx.journal.dir), { recursive: true });
    fs.writeFileSync(ctx.journal.dir, 'not a directory');
    const film = await composeStage(ctx);
    expect(film).toBe(path.join(outDir(ID).final, `${ID}.draft.mp4`));
    expect(ctx.entry.evidence?.video).toEqual({ ok: true, at: expect.any(String) });
    expect(ctx.composed?.validation.ok).toBe(true);
    expect(ctx.log.records.filter((r) => r.level === 'warn' && /could not write the run journal/.test(r.msg))).toHaveLength(2);
    expect(ctx.log.records.filter((r) => r.msg === 'film composed')).toHaveLength(1);
  });
});

describe('--audio none', () => {
  it('is an audio mode the run accepts (mix too); any other value is refused before any work', () => {
    expect(() => assertAudioOptionsAvailable({ audio: 'none' })).not.toThrow();
    expect(() => assertAudioOptionsAvailable({ audio: 'mix' })).not.toThrow();
    expect(() => assertAudioOptionsAvailable({})).not.toThrow();
    expect(() => assertAudioOptionsAvailable({ audio: 'stereo' as RunOptions['audio'] })).toThrow(PermanentError);
    expect(() => assertAudioOptionsAvailable({ audio: 'stereo' as RunOptions['audio'] })).toThrow('--audio takes mix or none, not "stereo"');
  });

  it('builds no soundtrack, records the absence, captions no narration and composes a validated film without audio', async () => {
    const ctx = context({ audio: 'none' });
    fs.mkdirSync(ctx.dirs.audio, { recursive: true });
    fs.writeFileSync(path.join(ctx.dirs.audio, 'cues.json'), JSON.stringify({ duration: 9, lines: [{ lineId: 'old' }], cues: [{ id: 'old' }] }));
    expect(await audioStage(ctx)).toBeUndefined();
    expect(ctx.sound).toBeUndefined();
    expect(ctx.entry.audio).toEqual({ present: false, reason: 'requested with --audio none' });
    // the cue sheet QC and the delivery read names no sound of an earlier run
    expect(JSON.parse(fs.readFileSync(path.join(ctx.dirs.audio, 'cues.json'), 'utf8'))).toEqual({ duration: ctx.timeline.duration, lines: [], cues: [] });
    noteNarration(ctx);
    expect(ctx.entry.narration).toEqual({ provider: 'none', override: false, tiers: [], production: false });
    const subs = await captionsStage(ctx);
    expect(subs.boxes.filter((b) => b.kind === 'caption')).toEqual([]);
    const film = await composeStage(ctx);
    expect((await probe(film)).streams.map((s) => s.codec_type)).toEqual(['video']);
    expect(ctx.entry.evidence?.video?.ok).toBe(true);
    expect(ctx.composed?.encoding).toMatchObject({ audio: null, args: expect.arrayContaining(['-an']) });
    expect(ctx.log.records.some((r) => r.level === 'warn' && /no soundtrack \(--audio none\)/.test(r.msg))).toBe(true);
  });
});

describe('noteNarration', () => {
  /** What noteNarration reads of a run: its decision, its soundtrack's voices, the entry it records in and its log. */
  const narrationRun = (sound: Pick<NonNullable<RunContext['sound']>, 'voiceTiers' | 'narrationIsProduction' | 'lines'>) =>
    ({
      opts: { quality: 'draft' } as RunOptions,
      decision: { allowed: true, provider: 'flite', override: true, warnings: [], scriptApproved: false },
      sound: { mixFile: '', stems: {}, cues: [], loudness: { integrated: -14, truePeak: -1, appliedGainDb: 0 }, ...sound },
      entry: { runId: 'run-narration', startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} } as HistoryEntry,
      log: new Recorder(),
    }) as unknown as RunContext & { log: Recorder };

  // Regression (review of 34f0d8e): a spec with no narration line, produced with --narration flite, made no voice at
  // all, and the audio stage warned that its narration was a scratch/placeholder voice
  it('says a film with no narration line has none, never that its narration is a scratch voice', () => {
    const ctx = narrationRun({ voiceTiers: [], narrationIsProduction: false, lines: [] });
    noteNarration(ctx);
    expect(ctx.entry.narration).toEqual({ provider: 'flite', override: true, tiers: [], production: false });
    const warns = ctx.log.records.filter((r) => r.level === 'warn').map((r) => r.msg);
    expect(warns).toEqual([expect.stringMatching(/^the film has no narration: the spec has no narration line \(voice provider "flite" made no voice\)/)]);
    expect(ctx.log.records.some((r) => /NOT production audio|scratch/.test(r.msg))).toBe(false);
  });

  it('still says a scratch voice is not production audio when the film has narration lines', () => {
    const line = { lineId: 'L1', provider: 'flite', tier: 'scratch', production: false } as NonNullable<RunContext['sound']>['lines'][number];
    const ctx = narrationRun({ voiceTiers: ['scratch'], narrationIsProduction: false, lines: [line] });
    noteNarration(ctx);
    expect(ctx.entry.narration).toEqual({ provider: 'flite', override: true, tiers: ['scratch'], production: false });
    const warns = ctx.log.records.filter((r) => r.level === 'warn').map((r) => r.msg);
    expect(warns).toEqual([expect.stringMatching(/^narration is NOT production audio \(scratch\/placeholder voice\)/)]);
  });
});
