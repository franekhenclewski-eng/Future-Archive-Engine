/**
 * Soundtrack assembly: narration + music + ambience + SFX + auto footsteps,
 * all placed on the single timeline, then ducked, mixed, loudness-normalized
 * and limited. Writes stems, the final mix and a cue sheet (used by QC to
 * verify that every sound event is anchored to its shot).
 */
import { PRODUCTION_TIERS, type VoiceTier } from './tts/provider.js';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { hashString, prng } from '../../core/math.js';
import { mix as MIX } from '../../core/style.js';
import { environments } from '../render/library/catalog.js';
import { characters } from '../character/characters.js';
import { footstepTimes } from '../character/locomotion.js';
import { SR, StereoBuffer, dbToGain, readWav, writeWav } from './buffer.js';
import { limit, reverb } from './dsp.js';
import { SFX, renderSfx } from './sfx.js';
import { ACOUSTICS } from './sfx-v2.js';
import { MUSIC_CUES } from './music.js';
import { prepareNarration, type PlacedLine } from './narration.js';
import { run } from '../../lib/media/ffmpeg.js';

export interface Cue {
  kind: 'narration' | 'sfx' | 'ambience' | 'footstep' | 'music';
  id: string;
  shotId?: string;
  start: number;
  end: number;
  gainDb: number;
}

export interface SoundtrackResult {
  mixFile: string;
  stems: Record<string, string>;
  lines: PlacedLine[];
  cues: Cue[];
  loudness: { integrated: number; truePeak: number; appliedGainDb: number };
  /** Voice tiers used by the narration (see src/engines/audio/tts/provider.ts). */
  voiceTiers: VoiceTier[];
  narrationIsProduction: boolean;
}

/** Integrated loudness (LUFS) and true peak (dBTP) measured by FFmpeg's EBU R128 filter. */
export async function measureLoudness(file: string): Promise<{ integrated: number; truePeak: number }> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { allowFail: true });
  const summary = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const I = /I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary);
  const P = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary);
  return { integrated: I ? Number(I[1]) : -70, truePeak: P ? Number(P[1]) : -70 };
}

export async function buildSoundtrack(spec: ProductionSpec, timeline: Timeline, opts: { dir: string; projectDir: string; log: Logger }): Promise<SoundtrackResult> {
  const log = opts.log;
  fs.mkdirSync(opts.dir, { recursive: true });
  const total = timeline.duration;
  const cues: Cue[] = [];
  const stem = () => StereoBuffer.seconds(total + 0.01);
  const narration = stem();
  const music = stem();
  const ambience = stem();
  const sfx = stem();

  // ---------------------------------------------------------------- narration
  const lines = await prepareNarration(spec, timeline, { dir: path.join(opts.dir, 'narration'), projectDir: opts.projectDir, log });
  for (const l of lines) {
    narration.mix(readWav(l.file), l.start, dbToGain(MIX.narrationDb));
    cues.push({ kind: 'narration', id: l.lineId, shotId: l.shotId, start: l.start, end: l.end, gainDb: MIX.narrationDb });
  }

  // ---------------------------------------------------------------- ambience, sfx, footsteps per shot
  for (const [i, shot] of spec.shots.entries()) {
    const ts = timeline.shots[i];
    const prev = timeline.shots[i - 1];
    const fadeIn = prev && prev.transitionOut.type !== 'cut' ? prev.transitionOut.duration : 0.06;
    const fadeOut = ts.handle > 0 ? ts.handle : 0.06;
    const ambIds = shot.audio.ambience.length ? shot.audio.ambience : environments[shot.environment.template].defaultAmbience;
    for (const id of ambIds) {
      const len = ts.duration + ts.handle;
      const b = renderSfx(id, len + 0.05, spec.seed + hashString(id) % 1000).slice(0, len).fade(fadeIn, fadeOut);
      const g = MIX.ambienceDb + SFX[id].gainDb;
      ambience.mix(b, ts.start, dbToGain(g));
      cues.push({ kind: 'ambience', id, shotId: shot.id, start: ts.start, end: ts.start + len, gainDb: g });
    }
    // shot bus: event SFX and footsteps share the room of the shot's set (acoustics), then go to the sfx stem
    const room = ACOUSTICS[shot.environment.template] ?? { wet: 0.1, room: 0.6, damp: 0.5 };
    const bus = StereoBuffer.seconds(ts.duration + ts.handle + 6);
    shot.audio.sfx.forEach((c, k) => {
      const b = renderSfx(c.id, c.duration, spec.seed * 31 + i * 101 + k);
      const g = MIX.sfxDb + SFX[c.id].gainDb + c.gain;
      bus.mix(b, c.at, dbToGain(g));
      cues.push({ kind: 'sfx', id: c.id, shotId: shot.id, start: ts.start + c.at, end: ts.start + c.at + b.duration, gainDb: g });
    });
    if (shot.audio.footsteps) {
      const surface = environments[shot.environment.template].footstepSurface;
      const id = SFX[`footstep-${surface}`] ? `footstep-${surface}` : 'footstep-concrete';
      for (const ch of shot.characters) {
        const def = characters[spec.cast.find((m) => m.id === ch.cast)!.character];
        const times = footstepTimes(shot.environment.template, ch, ts.duration + ts.handle, spec.format.fps, def.gait);
        const r = prng(hashString(shot.id + ch.cast));
        times.forEach((t, k) => {
          const b = renderSfx(id, undefined, spec.seed + i * 1000 + k + hashString(ch.cast));
          const g = MIX.sfxDb + SFX[id].gainDb + (r() - 0.5) * 3;
          bus.mix(b, t, dbToGain(g), (r() - 0.5) * 0.4);
          cues.push({ kind: 'footstep', id, shotId: shot.id, start: ts.start + t, end: ts.start + t + b.duration, gainDb: g });
        });
      }
    }
    sfx.mix(bus, ts.start, 1);
    if (room.wet > 0 && bus.peak() > 0) sfx.mix(reverb(bus, room.room, room.damp), ts.start, room.wet);
  }

  // ---------------------------------------------------------------- music
  const cueFn = MUSIC_CUES[spec.music.cue];
  if (!cueFn) throw new Error(`Unknown music cue ${spec.music.cue}`);
  const intensity: Array<[number, number]> = timeline.shots.map((ts, i) => [ts.start, spec.shots[i].audio.musicIntensity]);
  intensity.push([total, spec.shots[spec.shots.length - 1].audio.musicIntensity]);
  const cutShot = spec.shots.findIndex((s) => s.audio.musicCut !== undefined);
  const cutAt = cutShot >= 0 ? timeline.shots[cutShot].start + spec.shots[cutShot].audio.musicCut! : undefined;
  const lastShot = timeline.shots[timeline.shots.length - 1];
  const score = cueFn({ duration: total, intensity, cutAt, motifAt: [0.15, lastShot.start + 0.5], seed: spec.music.seed });
  music.mix(score, 0, dbToGain(MIX.musicDb));
  cues.push({ kind: 'music', id: spec.music.cue, start: 0, end: total, gainDb: MIX.musicDb });

  // ---------------------------------------------------------------- ducking (music & ambience under narration)
  const duck = dbToGain(MIX.musicDuckDb);
  const atk = Math.exp(-1 / (0.06 * SR));
  const rel = Math.exp(-1 / (0.45 * SR));
  let g = 1;
  const active = new Uint8Array(music.length);
  for (const l of lines) {
    const s = Math.max(0, Math.round((l.start - 0.12) * SR));
    const e = Math.min(active.length, Math.round((l.end + 0.2) * SR));
    active.fill(1, s, e);
  }
  for (let i = 0; i < music.length; i++) {
    const target = active[i] ? duck : 1;
    g = target < g ? target + (g - target) * atk : target + (g - target) * rel;
    music.L[i] *= g;
    music.R[i] *= g;
    const ga = 0.7 + 0.3 * g;
    ambience.L[i] *= ga;
    ambience.R[i] *= ga;
  }

  // ---------------------------------------------------------------- master
  const master = stem();
  for (const s of [narration, music, ambience, sfx]) master.mix(s, 0, 1);
  master.fade(0.02, 0.6);
  const prelim = path.join(opts.dir, 'mix.prelim.wav');
  writeWav(prelim, master);
  const before = await measureLoudness(prelim);
  // Normalize to the delivery loudness target. Limiting lowers integrated loudness a little,
  // so iterate: gain → limit → measure, at most 4 times, until within ±0.5 LU.
  let appliedGainDb = 0;
  let after = before;
  const mixFile = path.join(opts.dir, 'mix.wav');
  const unity = new StereoBuffer(master.length);
  unity.L.set(master.L);
  unity.R.set(master.R);
  for (let iter = 0; iter < 4; iter++) {
    appliedGainDb = Math.max(-20, Math.min(24, appliedGainDb + (MIX.targetLufs - after.integrated)));
    master.L.set(unity.L);
    master.R.set(unity.R);
    master.scale(dbToGain(appliedGainDb));
    limit(master, dbToGain(MIX.truePeakDb - 0.5));
    writeWav(mixFile, master);
    after = await measureLoudness(mixFile);
    if (Math.abs(after.integrated - MIX.targetLufs) <= 0.5) break;
  }
  fs.rmSync(prelim, { force: true });
  log.info('soundtrack mixed', { lufsBefore: before.integrated, appliedGainDb: Number(appliedGainDb.toFixed(2)), lufs: after.integrated, truePeak: after.truePeak });

  const stems: Record<string, string> = {};
  for (const [name, b] of Object.entries({ narration, music, ambience, sfx })) {
    stems[name] = path.join(opts.dir, `stem-${name}.wav`);
    writeWav(stems[name], b.scale(dbToGain(appliedGainDb)), 's16');
  }
  fs.writeFileSync(path.join(opts.dir, 'cues.json'), JSON.stringify({ duration: total, lines, cues }, null, 2));
  return { mixFile, stems, lines, cues, loudness: { ...after, appliedGainDb }, voiceTiers: [...new Set(lines.map((l) => l.tier))], narrationIsProduction: lines.length > 0 && lines.every((l) => PRODUCTION_TIERS.includes(l.tier)) };
}
