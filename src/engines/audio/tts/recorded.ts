/**
 * Recorded narration from projects/<id>/voice/.
 *
 * Two ways to deliver a recording:
 *   1. one file per line:  voice/S03-0.wav  (lineId = shot id + line index)
 *   2. one continuous take: voice/take.wav (or narration.wav, or any single file not named like a line).
 *      The take is split automatically: speech segments are found by silence detection, each segment is
 *      transcribed locally (Whisper), and a dynamic-programming alignment assigns runs of segments to the script
 *      lines that have no file of their own, in order, skipping false starts / retakes / noise (a line with its own
 *      file is never cut from the take). The alignment report is written next to the audio cache and every aligned
 *      line's match score is checked (a line that cannot be found fails the stage), also when a later run reads the
 *      report instead of aligning the take again.
 *
 * Every recorded line is cleaned: high-pass (rumble), FFT denoise, de-esser, gentle compression and
 * per-line loudness normalisation, so lines from different sessions sit at the same level.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ffmpeg, run } from '../../../lib/media/ffmpeg.js';
import type { Logger } from '../../../core/logger.js';
import type { ScriptLine, TtsProvider } from './types.js';
import { voiceDir, voiceRecordings } from './voice-files.js';

export const RECORDED_CLEANUP = 'highpass=f=75,afftdn=nf=-28:nr=12,deesser=i=0.35,acompressor=threshold=-22dB:ratio=2.5:attack=8:release=120:makeup=1.5,loudnorm=I=-20:TP=-3:LRA=9';

export interface Segment {
  start: number;
  end: number;
}

/** Speech segments of a recording, from ffmpeg silencedetect. */
export async function speechSegments(file: string, noiseDb = -38, minSilence = 0.32): Promise<Segment[]> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilence}`, '-f', 'null', '-'], { allowFail: true });
  const dur = Number(
    /Duration: (\d+):(\d+):([\d.]+)/
      .exec(r.stderr)
      ?.slice(1)
      .reduce((a, x, i) => a + Number(x) * [3600, 60, 1][i], 0) ?? 0,
  );
  const starts = [...r.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...r.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const segs: Segment[] = [];
  let cursor = 0;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] - cursor > 0.15) segs.push({ start: Math.max(0, cursor - 0.05), end: starts[i] + 0.05 });
    cursor = ends[i] ?? dur;
  }
  if (dur - cursor > 0.15) segs.push({ start: Math.max(0, cursor - 0.05), end: dur });
  return segs;
}

export interface Alignment {
  lineId: string;
  start: number;
  end: number;
  score: number;
  heard: string;
}

/**
 * Assign contiguous runs of transcribed segments to script lines (in order), allowing skipped segments.
 * Pure function — unit-tested. `similarity` returns 0..1.
 */
export function alignSegments(lines: ScriptLine[], segs: Array<Segment & { text: string }>, similarity: (a: string, b: string) => number, maxGroup = 4): Alignment[] {
  const L = lines.length;
  const S = segs.length;
  const NEG = -1e9;
  const SKIP = -0.05;
  const best = Array.from({ length: L + 1 }, () => new Array(S + 1).fill(NEG));
  const from: Array<Array<[number, number] | null>> = Array.from({ length: L + 1 }, () => new Array(S + 1).fill(null));
  best[0][0] = 0;
  for (let i = 0; i <= L; i++)
    for (let j = 0; j <= S; j++) {
      if (best[i][j] === NEG) continue;
      if (j < S && best[i][j] + SKIP > best[i][j + 1]) ((best[i][j + 1] = best[i][j] + SKIP), (from[i][j + 1] = [i, j]));
      if (i < L)
        for (let k = j + 1; k <= Math.min(S, j + maxGroup); k++) {
          const heard = segs
            .slice(j, k)
            .map((s) => s.text)
            .join(' ');
          const line = lines[i];
          const sc = Math.max(similarity(line.spoken, heard), similarity(line.text, heard));
          if (best[i][j] + sc > best[i + 1][k]) ((best[i + 1][k] = best[i][j] + sc), (from[i + 1][k] = [i, j]));
        }
    }
  // walk back
  const out: Alignment[] = [];
  let i = L;
  let j = S;
  while (i > 0) {
    const f = from[i][j];
    if (!f) throw new Error('alignment failed');
    const [pi, pj] = f;
    if (pi === i - 1) {
      const heard = segs
        .slice(pj, j)
        .map((s) => s.text)
        .join(' ');
      const line = lines[i - 1];
      out.unshift({ lineId: line.lineId, start: segs[pj].start, end: segs[j - 1].end, score: Math.max(similarity(line.spoken, heard), similarity(line.text, heard)), heard });
    }
    i = pi;
    j = pj;
  }
  return out;
}

/** A line the take alignment did not find reliably fails the audio stage, whether it was aligned now or read from a report. */
function foundReliably(a: Alignment) {
  if (a.score < 0.5) throw new Error(`recorded take: line ${a.lineId} not found reliably (score ${a.score.toFixed(2)}, heard "${a.heard}") — re-record or provide voice/${a.lineId}.wav`);
}

export function recordedProvider(projectDir: string): TtsProvider {
  const dir = voiceDir(projectDir);
  // voiceRecordings is what the preflight reads too (src/pipeline/preflight.ts, recordedTakes)
  const inVoice = (f: string | undefined) => (f ? path.join(dir, f) : undefined);
  const lineFile = (lineId: string) => inVoice(voiceRecordings(projectDir)?.lineFile(lineId));
  const takeFile = () => inVoice(voiceRecordings(projectDir)?.takes[0]);
  let aligned: Map<string, Alignment> | undefined;
  let take: string | undefined;
  return {
    id: 'file',
    tier: 'recorded',
    async available() {
      // a voice/ folder, as the preflight sees it (a `voice` that is a file is none)
      return voiceRecordings(projectDir) !== undefined;
    },
    async prepare(lines: ScriptLine[], workDir: string, log: Logger) {
      // a line with a file of its own is never cut from the take, so only the others are aligned with it
      const pending = lines.filter((l) => !lineFile(l.lineId));
      if (!pending.length) return; // per-line files: nothing to align
      take = takeFile();
      if (!take) return; // synthesize() will report the missing lines
      const key = crypto.createHash('sha1').update(fs.readFileSync(take)).update(JSON.stringify(pending)).digest('hex').slice(0, 12);
      const report = path.join(workDir, `take-alignment-${key}.json`);
      if (fs.existsSync(report)) {
        // the report is written before its scores are checked, so one left by a failed run fails this run too
        const cached = JSON.parse(fs.readFileSync(report, 'utf8')) as Alignment[];
        cached.forEach(foundReliably);
        aligned = new Map(cached.map((a) => [a.lineId, a]));
        return;
      }
      const { transcribeFile, textSimilarity } = await import('../../../integrations/models/index.js');
      const segs = await speechSegments(take);
      log.info('recorded take: speech segments found', { take: path.basename(take), segments: segs.length });
      const withText = [];
      for (const s of segs) withText.push({ ...s, text: await transcribeFile(take, s.start, s.end) });
      const result = alignSegments(pending, withText, textSimilarity);
      fs.writeFileSync(report, JSON.stringify(result, null, 2));
      for (const a of result) {
        log.info('recorded take: line aligned', { lineId: a.lineId, start: Number(a.start.toFixed(2)), end: Number(a.end.toFixed(2)), score: Number(a.score.toFixed(2)) });
        foundReliably(a);
      }
      aligned = new Map(result.map((a) => [a.lineId, a]));
    },
    async synthesize(req, outFile) {
      const single = lineFile(req.lineId);
      if (single) {
        await ffmpeg(['-i', single, '-af', RECORDED_CLEANUP, '-ac', '1', '-ar', '48000', outFile]);
        return { file: outFile, provider: 'file', tier: 'recorded', production: true, note: `recorded line ${path.basename(single)} (cleaned)` };
      }
      const a = aligned?.get(req.lineId);
      if (take && a) {
        await ffmpeg(['-ss', a.start.toFixed(3), '-to', a.end.toFixed(3), '-i', take, '-af', RECORDED_CLEANUP, '-ac', '1', '-ar', '48000', outFile]);
        return {
          file: outFile,
          provider: 'file',
          tier: 'recorded',
          production: true,
          note: `recorded take ${path.basename(take)} ${a.start.toFixed(2)}–${a.end.toFixed(2)} s (match ${a.score.toFixed(2)}, cleaned)`,
        };
      }
      throw new Error(`No recorded voice for line ${req.lineId}: add ${path.join(dir, req.lineId + '.wav')} or a continuous take (e.g. voice/take.wav)`);
    },
  };
}
