/**
 * The audio boundary of the composition (src/engines/editing/compose.ts, ADR-039): a film with the mix is composed
 * with exactly the arguments every earlier film had; a film without audio (`--audio none`) gets no audio input, map,
 * filter or encoder, and `-an`, and its file has no audio stream.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { Logger } from '../src/core/logger.js';
import { probe } from '../src/lib/media/ffmpeg.js';
import { audioSourceOf, composeArgs, composeFilm, mixSource } from '../src/engines/editing/index.js';
import { encodeShot, makeMix, twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-compose-audio-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const spec = twoShotSpec();
const timeline = buildTimeline(spec);
const shots = ['/x/S01.mp4', '/x/S03.mp4'];
const base = { timeline, shotFiles: shots, graphFile: '/x/f.filtergraph.txt', graphOut: 'vout', partialFile: '/x/f.partial.mp4' };

describe('composition audio', () => {
  it('composes a film with the mix with exactly the arguments of every earlier film', () => {
    const { args, encoding } = composeArgs({ ...base, encode: 'review', audio: mixSource('/x/mix.wav') });
    // the argument list composeFilm built before AudioSource (src/engines/editing/compose.ts at 9a29626), review encode
    // prettier-ignore
    expect(args).toEqual([
      '-i', '/x/S01.mp4', '-i', '/x/S03.mp4', '-i', '/x/mix.wav', '-filter_complex_script', '/x/f.filtergraph.txt',
      '-map', '[vout]', '-map', '2:a', '-af', 'atrim=0:2.000000,asetpts=PTS-STARTPTS',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-tune', 'film',
      '-movflags', '+faststart', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-r', '30', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2', '-t', '2.000000',
      '-metadata', 'comment=Produced with Future Archive Engine', '/x/f.partial.mp4',
    ]);
    expect(encoding).toEqual({ video: 'review-h264@1.0.0', audio: 'audio-aac@1.0.0', encoderArgs: args.slice(args.indexOf('-af'), -1) });
    const delivery = composeArgs({ ...base, encode: 'delivery', audio: mixSource('/x/mix.wav') });
    expect(delivery.encoding.video).toBe('delivery-h264@1.0.0');
    expect(delivery.args.slice(delivery.args.indexOf('-preset'), delivery.args.indexOf('-preset') + 4)).toEqual(['-preset', 'slow', '-crf', '22']);
  });

  it('composes a film without audio: no audio input, map, filter or encoder, and -an', () => {
    const { args, encoding } = composeArgs({ ...base, encode: 'review', audio: { kind: 'none', reason: 'requested with --audio none' } });
    // prettier-ignore
    expect(args).toEqual([
      '-i', '/x/S01.mp4', '-i', '/x/S03.mp4', '-filter_complex_script', '/x/f.filtergraph.txt', '-map', '[vout]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-tune', 'film',
      '-movflags', '+faststart', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-r', '30', '-an', '-t', '2.000000', '-metadata', 'comment=Produced with Future Archive Engine', '/x/f.partial.mp4',
    ]);
    expect(encoding).toEqual({ video: 'review-h264@1.0.0', audio: null, encoderArgs: args.slice(args.indexOf('-c:v'), -1) });
  });

  it('takes the soundtrack as audio or as the audioFile shorthand, never both or neither', () => {
    expect(audioSourceOf({ audioFile: '/x/mix.wav' })).toEqual({ kind: 'mix', file: '/x/mix.wav', sampleRate: 48000, channels: 2 });
    expect(audioSourceOf({ audio: { kind: 'none', reason: 'r' } })).toEqual({ kind: 'none', reason: 'r' });
    expect(() => audioSourceOf({})).toThrow(/no soundtrack given/);
    expect(() => audioSourceOf({ audio: mixSource('/a.wav'), audioFile: '/b.wav' })).toThrow(/not both/);
  });

  it('writes a film without an audio stream, and with one AAC stream from the mix', async () => {
    const shotFiles = timeline.shots.map((s) => encodeShot(path.join(tmp, `${s.id}.mp4`), { width: 72, height: 128, fps: 30, frames: s.renderFrames }));
    const log = new Logger('test', { quiet: true });
    const size = { width: 72, height: 128 };
    const silent = await composeFilm({ timeline, shotFiles, audio: { kind: 'none', reason: 'requested with --audio none' }, outFile: path.join(tmp, 'silent.mp4'), size, encode: 'review', log });
    expect(silent.encoding.audio).toBeNull();
    const s = await probe(silent.file);
    expect(s.streams.map((x) => x.codec_type)).toEqual(['video']);
    expect(Number(s.format.duration)).toBeCloseTo(timeline.duration, 2);
    const mix = makeMix(path.join(tmp, 'mix.wav'), timeline.duration);
    const loud = await composeFilm({ timeline, shotFiles, audioFile: mix, outFile: path.join(tmp, 'loud.mp4'), size, encode: 'review', log });
    const l = await probe(loud.file);
    expect(l.streams.map((x) => `${x.codec_type}:${x.codec_name}`)).toEqual(['video:h264', 'audio:aac']);
    expect(fs.existsSync(path.join(tmp, 'loud.partial.mp4'))).toBe(false);
  });
});
