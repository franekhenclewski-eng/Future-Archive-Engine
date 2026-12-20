import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { alignSegments, recordedProvider } from '../src/engines/audio/tts/recorded.js';
import { voiceRecordings } from '../src/engines/audio/tts/voice-files.js';
import { findPauses, prepareNarration } from '../src/engines/audio/narration.js';
import { numberWords, normaliseWords, textSimilarity, wordErrorRate } from '../src/integrations/models/asr.js';
import { chunkTimes } from '../src/engines/editing/subtitles.js';
import { SR, StereoBuffer } from '../src/engines/audio/buffer.js';
import { MODELS, modelCached } from '../src/integrations/models/models.js';
import { Logger } from '../src/core/logger.js';
import type { ProductionSpec } from '../src/core/schema.js';
import type { Timeline } from '../src/core/timeline.js';
import { run } from '../src/lib/media/ffmpeg.js';
import { recordedTakes } from '../src/pipeline/preflight.js';

const lines = [
  { lineId: 'S01-0', text: 'In 1987, a dead station received a signal.', spoken: 'In nineteen eighty-seven, a dead station received a signal.' },
  { lineId: 'S02-0', text: 'Meridian Station had been abandoned for six years.', spoken: 'Meridian Station had been abandoned for six years.' },
  { lineId: 'S03-0', text: 'A recovery team was sent to shut it down.', spoken: 'A recovery team was sent to shut it down.' },
];

describe('narration text normalisation', () => {
  it('reads years like a narrator', () => {
    expect(numberWords(1987)).toEqual(['nineteen', 'eighty', 'seven']);
    expect(numberWords(2031)).toEqual(['twenty', 'thirty', 'one']);
    expect(numberWords(2004)).toEqual(['two', 'thousand', 'four']);
    expect(numberWords(1905)).toEqual(['nineteen', 'oh', 'five']);
  });
  it('treats digits and spelled numbers as equal', () => {
    expect(wordErrorRate('In nineteen eighty-seven, a dead station received a signal.', 'In 1987 a dead station received a signal')).toBe(0);
    expect(normaliseWords("The signal wasn't a message.")).toEqual(['the', 'signal', 'wasnt', 'a', 'message']);
  });
  it('word error rate counts substitutions, insertions and deletions', () => {
    expect(wordErrorRate('one two three four', 'one too three four')).toBeCloseTo(0.25);
    expect(wordErrorRate('one two three four', 'one two three four five')).toBeCloseTo(0.25);
    expect(textSimilarity('a b', 'x y z')).toBe(0);
  });
});

describe('recorded take alignment', () => {
  const seg = (start: number, end: number, text: string) => ({ start, end, text });

  it('groups split segments, skips false starts and noise', () => {
    const segs = [
      seg(0.5, 1.4, 'In 1987'),
      seg(1.6, 3.2, 'a dead station received a signal.'),
      seg(4.0, 4.6, 'Meridian, sorry'), // false start
      seg(5.0, 7.5, 'Meridian Station had been abandoned for six years.'),
      seg(8.0, 8.3, 'cough'),
      seg(9.0, 11.0, 'A recovery team was sent to shut it down.'),
    ];
    const a = alignSegments(lines, segs, textSimilarity);
    expect(a.map((x) => x.lineId)).toEqual(['S01-0', 'S02-0', 'S03-0']);
    expect([a[0].start, a[0].end]).toEqual([0.5, 3.2]);
    expect([a[1].start, a[1].end]).toEqual([5.0, 7.5]);
    expect([a[2].start, a[2].end]).toEqual([9.0, 11.0]);
    expect(Math.min(...a.map((x) => x.score))).toBeGreaterThan(0.9);
  });

  it('prefers the complete retake over an earlier broken take', () => {
    const segs = [
      seg(0, 2, 'In 1987 a dead station received a'),
      seg(3, 6, 'In 1987, a dead station received a signal.'),
      seg(7, 9, 'Meridian Station had been abandoned for six years.'),
      seg(10, 12, 'A recovery team was sent to shut it down.'),
    ];
    const a = alignSegments(lines, segs, textSimilarity);
    expect(a[0].start).toBe(3);
  });
});

describe('recorded lines (the `file` provider)', () => {
  it('uses a line recorded with an upper-case extension, and the preflight agrees on every name', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-voice-lines-'));
    try {
      const wav = path.join(root, 'tone.wav');
      await run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=0.3', '-ac', '1', wav]);
      const spec = { shots: [{ id: 'S01', narration: [{ text: 'A dead station.' }] }] } as unknown as ProductionSpec;
      const line = { lineId: 'S01-0', text: 'A dead station.', spoken: 'A dead station.' };
      const log = new Logger('test', { quiet: true });
      // name in voice/ → used as the recording of line S01-0
      const cases: Array<[string, boolean]> = [
        ['S01-0.wav', true],
        ['S01-0.WAV', true],
        ['S01-0.Wav', true],
        ['s01-0.wav', true],
        ['S01-0.txt', false],
      ];
      for (const [i, [name, used]] of cases.entries()) {
        const project = path.join(root, `p${i}`);
        fs.mkdirSync(path.join(project, 'voice'), { recursive: true });
        fs.copyFileSync(wav, path.join(project, 'voice', name));
        const provider = recordedProvider(project);
        await provider.prepare!([line], project, log);
        const note = await provider.synthesize({ text: line.text, voice: 'narrator', rate: 1, lineId: line.lineId, projectId: 'p' }, path.join(project, 'out.wav')).then(
          (r) => r.note,
          (e: Error) => `refused: ${e.message}`,
        );
        expect(note, name).toEqual(used ? `recorded line ${name} (cleaned)` : expect.stringMatching(/^refused: No recorded voice for line S01-0/));
        expect(recordedTakes(project, spec, () => true).available, name).toBe(used);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('uses a line recorded with a lower-case line id (s01-0.wav) next to a continuous take, and the preflight agrees', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-voice-lower-'));
    try {
      const wav = path.join(root, 'tone.wav');
      await run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=0.3', '-ac', '1', wav]);
      const spec = { shots: [{ id: 'S01', narration: [{ text: 'A dead station.' }] }] } as unknown as ProductionSpec;
      const line = { lineId: 'S01-0', text: 'A dead station.', spoken: 'A dead station.' };
      const project = path.join(root, 'p');
      fs.mkdirSync(path.join(project, 'voice'), { recursive: true });
      for (const name of ['s01-0.wav', 'take.wav']) fs.copyFileSync(wav, path.join(project, 'voice', name));
      // the line's own file, not the take: nothing to align
      expect(recordedTakes(project, spec, () => true)).toEqual({ available: true, detail: 'a recording for each of the 1 line(s)' });
      const provider = recordedProvider(project);
      await provider.prepare!([line], project, new Logger('test', { quiet: true }));
      const r = await provider.synthesize({ text: line.text, voice: 'narrator', rate: 1, lineId: line.lineId, projectId: 'p' }, path.join(project, 'out.wav'));
      expect(r.note).toBe('recorded line s01-0.wav (cleaned)');
      // with the exact name and another letter case for one extension, the exact name; without it, sorted order
      fs.copyFileSync(wav, path.join(project, 'voice', 'S01-0.WAV'));
      expect(voiceRecordings(project)!.lineFile('S01-0')).toBe('S01-0.WAV');
      fs.copyFileSync(wav, path.join(project, 'voice', 'S01-0.wav'));
      expect(voiceRecordings(project)!.lineFile('S01-0')).toBe('S01-0.wav');
      expect(voiceRecordings(project)!.takes).toEqual(['take.wav']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('caption timing follows the voice', () => {
  it('finds pauses inside a line', () => {
    const b = new StereoBuffer(SR * 2);
    for (let i = 0; i < b.length; i++) {
      const t = i / SR;
      const speech = t < 0.8 || t > 1.1;
      b.L[i] = b.R[i] = speech ? Math.sin(i * 0.05) * 0.3 : 0;
    }
    const p = findPauses(b);
    expect(p).toHaveLength(1);
    expect(p[0][0]).toBeCloseTo(0.8, 1);
    expect(p[0][1]).toBeCloseTo(1.1, 1);
  });
  it('snaps chunk boundaries to the nearest pause', () => {
    const t = chunkTimes(10, 13, [20, 20], [[1.7, 1.95]]);
    expect(t[0]).toBe(10);
    expect(t[1]).toBeCloseTo(11.92, 2);
    const noPause = chunkTimes(10, 13, [20, 20], []);
    expect(noPause[1]).toBeCloseTo(11.5, 6);
  });
});

// Real models: Kokoro speaks a script with a false start, Whisper + silence detection split it back.
describe.skipIf(!modelCached(MODELS.kokoro) || !modelCached(MODELS.whisper))('neural TTS + recorded-take alignment (local models)', () => {
  it('synthesises lines with Kokoro and recovers them from one continuous take', async () => {
    const { kokoroProvider } = await import('../src/engines/audio/tts/kokoro.js');
    const { speechSegments } = await import('../src/engines/audio/tts/recorded.js');
    const { transcribeFile } = await import('../src/integrations/models/asr.js');
    const { ffmpeg } = await import('../src/lib/media/ffmpeg.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-voice-'));
    const parts = ['In nineteen eighty-seven, a dead station received a signal.', 'Meridian.', 'Meridian Station had been abandoned for six years.', 'A recovery team was sent to shut it down.'];
    const files: string[] = [];
    for (const [i, text] of parts.entries()) {
      const f = path.join(dir, `p${i}.wav`);
      const r = await kokoroProvider.synthesize({ text, voice: 'af_heart', rate: 1, lineId: `x${i}`, projectId: 't' }, f);
      expect(r.tier).toBe('neural');
      files.push(f);
    }
    const take = path.join(dir, 'take.wav');
    const inputs = files.flatMap((f) => ['-i', f]);
    const graph = files.map((_, i) => `[${i}:a]aresample=48000,apad=pad_dur=0.8[a${i}]`).join(';') + ';' + files.map((_, i) => `[a${i}]`).join('') + `concat=n=${files.length}:v=0:a=1[out]`;
    await ffmpeg([...inputs, '-filter_complex', graph, '-map', '[out]', '-ac', '1', take]);
    const segs = await speechSegments(take);
    const withText = [];
    for (const s of segs) withText.push({ ...s, text: await transcribeFile(take, s.start, s.end) });
    const a = alignSegments(lines, withText, textSimilarity);
    expect(a.map((x) => x.lineId)).toEqual(['S01-0', 'S02-0', 'S03-0']);
    for (const x of a) expect(x.score).toBeGreaterThan(0.8);
    expect(a[1].heard.toLowerCase()).toContain('abandoned');
    fs.rmSync(dir, { recursive: true });
  }, 240_000);
});

describe('production readiness', () => {
  it('scratch narration blocks readiness even when nothing fails; fails always block', async () => {
    const { productionBlockers } = await import('../src/engines/qc/checks.js');
    const pass = { id: 'a', title: 'A', status: 'pass' as const, detail: '' };
    const softWarn = { id: 'b', title: 'Loudness', status: 'warn' as const, detail: '' };
    const scratch = { id: 'narration', title: 'Narration source', status: 'warn' as const, detail: '', blocksProduction: true };
    expect(productionBlockers([pass, softWarn])).toEqual([]);
    expect(productionBlockers([pass, scratch])).toEqual(['WARN Narration source']);
    expect(productionBlockers([{ ...pass, status: 'fail' as const }])).toEqual(['FAIL A']);
  });
});

describe('the recordings in voice/: only files count', () => {
  const spec = { shots: [{ id: 'S01', narration: [{ text: 'A dead station.' }] }] } as unknown as ProductionSpec;
  const withProject = async (body: (project: string) => Promise<void> | void) => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-voice-kinds-'));
    try {
      await body(project);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  };

  it('a voice path that is a file, not a folder, holds no recordings: the preflight and the recorded provider say so instead of throwing', () =>
    withProject(async (project) => {
      fs.writeFileSync(path.join(project, 'voice'), 'x');
      expect(voiceRecordings(project)).toBeUndefined();
      expect(recordedTakes(project, spec, () => true)).toMatchObject({ available: false, detail: 'the project has no voice/ folder' });
      expect(await recordedProvider(project).available()).toBe(false);
    }));

  it('a folder named like a recording is neither a line file nor a take; a link to a file is a recording, a broken link is not', () =>
    withProject(async (project) => {
      const voice = path.join(project, 'voice');
      for (const d of ['S01-0.wav', 'take.wav']) fs.mkdirSync(path.join(voice, d), { recursive: true });
      expect(voiceRecordings(project)!.lineFile('S01-0')).toBeUndefined();
      expect(voiceRecordings(project)!.takes).toEqual([]);
      expect(recordedTakes(project, spec, () => true)).toMatchObject({ available: false, detail: 'no recording for 1 of 1 line(s) (S01-0) and no continuous take' });
      fs.writeFileSync(path.join(project, 'recorded.flac'), 'x');
      fs.symlinkSync(path.join('..', 'recorded.flac'), path.join(voice, 'S01-0.flac'));
      fs.symlinkSync(path.join('..', 'missing.wav'), path.join(voice, 'other.wav'));
      expect(voiceRecordings(project)!.lineFile('S01-0')).toBe('S01-0.flac');
      expect(voiceRecordings(project)!.takes).toEqual([]);
      expect(recordedTakes(project, spec, () => true)).toEqual({ available: true, detail: 'a recording for each of the 1 line(s)' });
    }));

  it(
    'a broken link in voice/ is no recording: the audio stage skips it, as the preflight does',
    () =>
      withProject(async (project) => {
        const voice = path.join(project, 'voice');
        fs.mkdirSync(voice);
        await run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=0.3', '-ac', '1', path.join(voice, 'S01-0.wav')]);
        fs.symlinkSync(path.join('..', 'missing.wav'), path.join(voice, 'other.wav'));
        fs.symlinkSync(path.join('..', 'missing.txt'), path.join(voice, 'notes.txt'));
        expect(recordedTakes(project, spec, () => true)).toEqual({ available: true, detail: 'a recording for each of the 1 line(s)' });
        const narrated = {
          id: 'p',
          voice: { provider: 'file', voice: 'narrator', rate: 1, treatment: 'none' },
          shots: [{ id: 'S01', narration: [{ text: 'A dead station.', at: 0 }] }],
        } as unknown as ProductionSpec;
        const timeline = { duration: 5, shots: [{ id: 'S01', start: 0 }] } as unknown as Timeline;
        const placed = await prepareNarration(narrated, timeline, { dir: path.join(project, 'out'), projectDir: project, log: new Logger('test', { quiet: true }) });
        expect(placed.map((l) => [l.lineId, l.note])).toEqual([['S01-0', 'recorded line S01-0.wav (cleaned)']]);
      }),
    60_000,
  );

  it('an empty voice folder is a folder without recordings: no line file and no take, and the preflight names the missing lines', () =>
    withProject(async (project) => {
      fs.mkdirSync(path.join(project, 'voice'));
      const recordings = voiceRecordings(project);
      expect(recordings).toBeDefined();
      expect(recordings!.lineFile('S01-0')).toBeUndefined();
      expect(recordings!.takes).toEqual([]);
      expect(recordedTakes(project, spec, () => true)).toMatchObject({ available: false, detail: 'no recording for 1 of 1 line(s) (S01-0) and no continuous take' });
      expect(await recordedProvider(project).available()).toBe(true);
    }));
});
