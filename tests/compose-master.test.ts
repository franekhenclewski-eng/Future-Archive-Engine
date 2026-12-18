/**
 * The editing master (`master-prores@1.0.0`) as a second output of the film's own encode, and the film's opt-in `fae_*`
 * tags (src/engines/editing/compose.ts, src/pipeline/stages/compose.ts, ADR-042).
 *
 * The master is made from a `split` after the composed picture's last filter, so adding it must not change one byte of
 * the film: the film's SHA-256 is compared with and without the master (review and delivery encodes, with and
 * without a soundtrack). The master is validated against its own preset. Without either opt-in the arguments are the
 * ones every earlier film got. A master the encode cannot make is skipped: the film is made without it and the run
 * records the `master-skipped` downgrade.
 *
 * No renderer: the shots are test patterns (tests/film-fixtures.ts), so this runs wherever ffmpeg does.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { Logger, type LogLevel } from '../src/core/logger.js';
import { outDir } from '../src/core/paths.js';
import type { ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { probe } from '../src/lib/media/ffmpeg.js';
import { FILM_COMMENT, composeArgs, composeFilm, filmTags, masterPartialOf, type AudioSource } from '../src/engines/editing/compose.js';
import { buildSubtitles } from '../src/engines/editing/index.js';
import { mp4Atoms, validateVideo } from '../src/engines/qc/index.js';
import type { VideoProbeFormat } from '../src/engines/qc/video.js';
import { findTemps } from '../src/pipeline/clean.js';
import { openJournal } from '../src/pipeline/journal.js';
import { fileSha256, type HistoryEntry } from '../src/pipeline/production.js';
import { resolveRenderConfig } from '../src/pipeline/render-config.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { composeStage, masterFileOf } from '../src/pipeline/stages/compose.js';
import { encodeShot, makeMix, twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-compose-master-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const quiet = new Logger('test', { quiet: true });

/** The two-shot fixture's inputs: shot intermediates, the mix and the captions. */
function inputs(name: string, spec = twoShotSpec()) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const timeline = buildTimeline(spec);
  const shotFiles = timeline.shots.map((s) => encodeShot(path.join(dir, `${s.id}.mp4`), { width: 72, height: 128, fps: timeline.fps, frames: s.renderFrames }));
  const mix = makeMix(path.join(dir, 'mix.wav'), timeline.duration);
  const ass = path.join(dir, 'film.ass');
  fs.writeFileSync(ass, buildSubtitles(spec, timeline, []).ass);
  return { dir, spec, timeline, shotFiles, mix, ass };
}

describe('the ProRes master as a second output', () => {
  const cases: Array<{ encode: 'review' | 'delivery'; audio: 'mix' | 'none' }> = [
    { encode: 'review', audio: 'mix' },
    { encode: 'delivery', audio: 'mix' },
    { encode: 'review', audio: 'none' },
  ];
  for (const c of cases)
    it(`leaves the film byte for byte as it is without the master (${c.encode} encode, ${c.audio === 'mix' ? 'with the mix' : 'no soundtrack'})`, async () => {
      const i = inputs(`${c.encode}-${c.audio}`);
      const audio: AudioSource = c.audio === 'mix' ? { kind: 'mix', file: i.mix, sampleRate: 48000, channels: 2 } : { kind: 'none', reason: 'requested with --audio none' };
      const base = { timeline: i.timeline, shotFiles: i.shotFiles, audio, subtitlesFile: i.ass, size: { width: 72, height: 128 }, encode: c.encode, log: quiet };
      const alone = await composeFilm({ ...base, outFile: path.join(i.dir, 'alone.mp4') });
      const masterFile = path.join(i.dir, 'with.master.mov');
      const both = await composeFilm({ ...base, outFile: path.join(i.dir, 'with.mp4'), master: { file: masterFile } });
      expect(alone.master).toBeUndefined();
      expect(both.master).toBe(masterFile);
      expect(fileSha256(both.file)).toBe(fileSha256(alone.file));
      // the encoder arguments of the film are the same; the master's are its own preset's
      expect(both.encoding.encoderArgs).toEqual(alone.encoding.encoderArgs);
      expect(both.encoding.master?.preset).toBe('master-prores@1.0.0');
      expect(both.encoding.master?.encoderArgs).toEqual(expect.arrayContaining(['prores_ks', 'yuv422p10le', '-f', 'mov']));
      expect(fs.existsSync(masterPartialOf(masterFile))).toBe(false);

      const m = await validateVideo(
        masterFile,
        { preset: 'master-prores@1.0.0', width: 72, height: 128, fps: 30, duration: i.timeline.duration, frames: i.timeline.totalFrames, audio: c.audio },
        { decode: 'strict' },
      );
      expect(m.failed).toEqual([]);
      expect(mp4Atoms(masterFile).brand).toBe('qt  ');
      const p = await probe(masterFile);
      const video = p.streams.find((s) => s.codec_type === 'video')!;
      expect([video.codec_name, video.profile, video.pix_fmt]).toEqual(['prores', 'HQ', 'yuv422p10le']);
      expect(p.streams.filter((s) => s.codec_type === 'audio').map((s) => s.codec_name)).toEqual(c.audio === 'mix' ? ['pcm_s24le'] : []);
    }, 60_000);

  it("removes the master's partial file when the combined encode fails (it can be a gigabyte)", async () => {
    // Review fix: an encode that failed after it had begun the master left `<master>.partial.mp4` behind until the next
    // run's sweep. A stand-in for ffmpeg writes the master's partial file and fails when it is given the master's output
    const i = inputs('partial-left');
    const fake = path.join(i.dir, 'ffmpeg-fails-with-master.sh');
    fs.writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'master=',
        'for a in "$@"; do last="$a"; [ "$a" = "[vmaster]" ] && master=1; done',
        'if [ -n "$master" ]; then printf "half a master" > "$last"; echo "stand-in: the master encode failed" >&2; exit 1; fi',
        'exec ffmpeg "$@"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    vi.stubEnv('FAE_FFMPEG', fake);
    try {
      const masterFile = path.join(i.dir, 'film.master.mov');
      const base = {
        timeline: i.timeline,
        shotFiles: i.shotFiles,
        audio: { kind: 'mix', file: i.mix, sampleRate: 48000, channels: 2 } as AudioSource,
        subtitlesFile: i.ass,
        size: { width: 72, height: 128 },
      };
      await expect(composeFilm({ ...base, outFile: path.join(i.dir, 'film.mp4'), encode: 'review', log: quiet, master: { file: masterFile } })).rejects.toThrow(/stand-in: the master encode failed/);
      expect(fs.existsSync(masterPartialOf(masterFile))).toBe(false);
      expect(fs.existsSync(masterFile)).toBe(false);
      // the film alone still goes through the stand-in to the real ffmpeg
      const alone = await composeFilm({ ...base, outFile: path.join(i.dir, 'film.mp4'), encode: 'review', log: quiet });
      expect(fs.existsSync(alone.file)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('refuses the film itself as its master', async () => {
    const i = inputs('same');
    const film = path.join(i.dir, 'film.mp4');
    await expect(
      composeFilm({ timeline: i.timeline, shotFiles: i.shotFiles, audioFile: i.mix, outFile: film, size: { width: 72, height: 128 }, encode: 'review', log: quiet, master: { file: film } }),
    ).rejects.toThrow(/the master cannot be the film/);
  });
});

describe('composeArgs with the opt-ins', () => {
  const spec = twoShotSpec();
  const timeline = buildTimeline(spec);
  const base = {
    timeline,
    shotFiles: ['a.mp4', 'b.mp4'],
    encode: 'review' as const,
    audio: { kind: 'mix', file: 'mix.wav', sampleRate: 48000, channels: 2 } as AudioSource,
    graphFile: 'g.txt',
    graphOut: 'vout',
    partialFile: 'film.partial.mp4',
  };

  it('gives the arguments every earlier film got when neither is asked for', () => {
    const plain = composeArgs(base);
    expect(composeArgs({ ...base, metadata: {} })).toEqual(plain);
    expect(plain.args).not.toContain('+faststart+use_metadata_tags');
    expect(plain.args.slice(-3)).toEqual(['-metadata', FILM_COMMENT, 'film.partial.mp4']);
    expect(plain.args).toContain('[vout]');
    expect(plain.encoding).not.toHaveProperty('tags');
    expect(plain.encoding).not.toHaveProperty('master');
  });

  it('writes the tags in key order after the comment, naming faststart again', () => {
    const { args, encoding } = composeArgs({ ...base, metadata: { fae_run: 'r1', fae_project: 'p' } });
    const at = args.indexOf(FILM_COMMENT);
    expect(args.slice(at + 1, -1)).toEqual(['-movflags', '+faststart+use_metadata_tags', '-metadata', 'fae_project=p', '-metadata', 'fae_run=r1']);
    expect(encoding.tags).toEqual({ fae_project: 'p', fae_run: 'r1' });
    expect(() => filmTags({ comment: 'x' })).toThrow(/a tag key is fae_/);
    expect(() => filmTags({ FAE_X: 'x' })).toThrow(/a tag key is fae_/);
    expect(() => filmTags({ fae_x: 'two\nlines' })).toThrow(/one line/);
  });

  it('maps the split picture to the film and to the master, the master last, as MOV', () => {
    const { args } = composeArgs({ ...base, masterPartialFile: 'm.mov.partial.mp4' });
    const film = args.indexOf('film.partial.mp4');
    expect(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2)).toEqual(['-map', '[vfilm]']);
    const tail = args.slice(film + 1);
    expect(tail.slice(0, 4)).toEqual(['-map', '[vmaster]', '-map', '2:a']);
    expect(tail.slice(-3)).toEqual(['-f', 'mov', 'm.mov.partial.mp4']);
    expect(tail).toEqual(expect.arrayContaining(['prores_ks', 'pcm_s24le']));
  });
});

describe('the compose stage with the opt-ins', () => {
  const ID = 'testbed-temporal-reference';
  class Recorder extends Logger {
    records: Array<{ level: LogLevel; msg: string }> = [];
    constructor() {
      super('test', { quiet: true });
    }
    override log(level: LogLevel, msg: string) {
      this.records.push({ level, msg });
    }
  }
  let n = 0;
  function context(spec: ProductionSpec): RunContext & { log: Recorder } {
    const timeline = buildTimeline(spec);
    const dirs = outDir(ID);
    const runId = `run-${++n}`;
    fs.mkdirSync(dirs.edit, { recursive: true });
    const shotFiles = timeline.shots.map((s) => encodeShot(path.join(tmp, `${runId}-${s.id}.mp4`), { width: 72, height: 128, fps: 30, frames: s.renderFrames }));
    const assFile = path.join(dirs.edit, 'film.ass');
    fs.writeFileSync(assFile, buildSubtitles(spec, timeline, []).ass);
    fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), `1\n00:00:00,200 --> 00:00:00,700\ncaptions\n`);
    const opts = { quality: 'draft' } as RunOptions;
    const entry = {
      runId,
      startedAt: new Date().toISOString(),
      status: 'running',
      quality: 'draft',
      stages: {},
      specHash: 'spec-hash',
      engine: { engine: '0.0.0-test', git: 'abc', dirty: false, runtime: 'r', node: 'v' },
    } as HistoryEntry;
    return {
      projectId: ID,
      runId,
      spec,
      timeline,
      quality: {} as RunContext['quality'],
      opts,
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
      sound: { mixFile: makeMix(path.join(tmp, `${runId}-mix.wav`), timeline.duration) } as RunContext['sound'],
      renderConfig: resolveRenderConfig(spec, opts, { render: loadRenderConfig(), env: {} }),
    } as RunContext & { log: Recorder };
  }
  beforeEach(() => vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out')));
  afterEach(() => vi.unstubAllEnvs());

  it('makes the master beside the film, validated and recorded, and embeds the tags its validation expects', async () => {
    const ctx = context(twoShotSpec({}, { delivery: { metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'] } }));
    const film = await composeStage(ctx);
    const master = masterFileOf(film);
    expect(master).toBe(path.join(outDir(ID).final, `${ID}.draft.master.mov`));
    expect(ctx.composed!.master).toMatchObject({ file: master, preset: 'master-prores@1.0.0', sha256: fileSha256(master), bytes: fs.statSync(master).size, validation: { ok: true, failed: [] } });
    expect(ctx.composed!.sha256).toBe(fileSha256(film));
    expect(ctx.masterSkipped).toBeUndefined();
    const run = path.join(outDir(ID).runs, ctx.runId);
    expect(JSON.parse(fs.readFileSync(path.join(run, 'master.json'), 'utf8'))).toMatchObject({ file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.draft.master.mov`, sha256: fileSha256(master) });

    // the tags: in the film as recorded, faststart kept, and the validation expected them
    const tags = ctx.composed!.tags!;
    expect(tags).toMatchObject({ fae_project: ID, fae_run: ctx.runId, fae_quality: 'draft', fae_spec: 'spec-hash', fae_downgrades: 'quality-tier:final>draft', fae_audio: 'mix', fae_color: 'legacy' });
    expect(tags.fae_render_config).toBe(`${ctx.renderConfig!.version}#${ctx.renderConfig!.hash}`);
    const p = await probe(film);
    expect((p.format as VideoProbeFormat).tags).toMatchObject({ ...tags, comment: 'Produced with Future Archive Engine' });
    expect(mp4Atoms(film).atoms.map((a) => a.type)).toEqual(['ftyp', 'moov', 'free', 'mdat']);
    const validation = JSON.parse(fs.readFileSync(path.join(run, 'validation.json'), 'utf8'));
    expect(validation.checks.find((c: { id: string }) => c.id === 'metadata')).toMatchObject({ status: 'pass', detail: expect.stringContaining('10 opted-in tag(s) as recorded') });
    expect(JSON.parse(fs.readFileSync(path.join(run, 'encoding.json'), 'utf8'))).toMatchObject({ metadataTags: true });
    expect(ctx.entry.downgrades!.map((d) => d.kind)).toEqual(['quality-tier']);
  }, 60_000);

  it('without the opt-ins: no master, no master.json, no tags (the film as every earlier one)', async () => {
    const ctx = context(twoShotSpec());
    const film = await composeStage(ctx);
    expect(fs.existsSync(masterFileOf(film))).toBe(false);
    expect(ctx.composed).not.toHaveProperty('master');
    expect(ctx.composed).not.toHaveProperty('tags');
    expect(fs.existsSync(path.join(outDir(ID).runs, ctx.runId, 'master.json'))).toBe(false);
    expect(Object.keys(((await probe(film)).format as VideoProbeFormat).tags ?? {}).filter((k) => k.startsWith('fae_'))).toEqual([]);
  }, 60_000);

  it('a master the encode cannot make is skipped: the film is made without it and the run records master-skipped', async () => {
    const ctx = context(twoShotSpec({}, { delivery: { metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'] } }));
    // the master's partial file cannot be written (a directory is in its place): the encode with the master fails
    const blocker = masterPartialOf(masterFileOf(path.join(outDir(ID).final, `${ID}.draft.mp4`)));
    fs.mkdirSync(blocker, { recursive: true });
    try {
      const film = await composeStage(ctx);
      expect(fs.existsSync(film)).toBe(true);
      expect(ctx.composed).not.toHaveProperty('master');
      expect(ctx.masterSkipped).toMatch(/^the encode with the master failed: /);
      expect(fs.existsSync(masterFileOf(film))).toBe(false);
      expect(ctx.entry.downgrades!.map((d) => d.kind)).toEqual(['quality-tier', 'master-skipped']);
      // the film's tags were made after the master was skipped: they name it
      expect(ctx.composed!.tags!.fae_downgrades).toBe('quality-tier:final>draft;master-skipped:master-prores@1.0.0 master-prores@1.0.0>none');
      expect(JSON.parse(fs.readFileSync(path.join(outDir(ID).runs, ctx.runId, 'master.json'), 'utf8'))).toMatchObject({ made: false, reason: ctx.masterSkipped });
      expect(ctx.log.records.filter((r) => r.level === 'warn').map((r) => r.msg)).toContain('the editing master was not made (recorded as a downgrade)');
    } finally {
      fs.rmSync(blocker, { recursive: true, force: true });
    }
  }, 60_000);

  it("the master's partial file a killed encode leaves is one the next run's sweep of temporary files removes (ADR-042)", () => {
    const partial = masterPartialOf(masterFileOf(path.join(outDir(ID).final, `${ID}.draft.mp4`)));
    fs.mkdirSync(path.dirname(partial), { recursive: true });
    fs.writeFileSync(partial, 'half a master');
    try {
      const { removable } = findTemps(ID, { currentRun: '2026-12-18T10-00-00-000Z-abc123' });
      expect(removable.map((t) => t.path)).toContain(partial);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  });
});
