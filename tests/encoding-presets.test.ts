/**
 * Encode presets (src/lib/media/encoding.ts, ADR-039): unique, versioned ids; the argument arrays of the presets in use
 * are byte for byte the arrays every film was encoded with before presets had names; HEVC is refused and the ProRes
 * master is opt-in, so neither is ever a default; the encoding record names no local path.
 */
import { describe, expect, it } from 'vitest';
import {
  DELIVERY_AUDIO_ARGS,
  DELIVERY_VIDEO_ARGS,
  ENCODE_PRESETS,
  INTERMEDIATE_ARGS,
  REVIEW_VIDEO_ARGS,
  distinctEncoders,
  encodePreset,
  encodingRecord,
  filmPresetId,
  type EncodingRecord,
} from '../src/lib/media/encoding.js';
import type { EncoderInfo } from '../src/lib/media/ffmpeg.js';
import type { HistoryEntry } from '../src/pipeline/production.js';
import { VIDEO_EXPECTATIONS } from '../src/engines/qc/index.js';

// the arrays as they were written out before the presets were named (src/lib/media/encoding.ts at 9a29626)
// prettier-ignore
const TODAY = {
  intermediate: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-tune', 'grain'],
  delivery: [
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '22', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-tune', 'film',
    '-movflags', '+faststart', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  ],
  review: [
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-tune', 'film',
    '-movflags', '+faststart', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  ],
  audio: ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'],
};

const ENCODER: EncoderInfo = { path: 'ffmpeg', version: 'ffmpeg version 6.1.1-3ubuntu5', buildconfHash: '0123456789abcdef', gpl: true, nonfree: false, license: 'GPL-2.0-or-later' };

describe('encode presets', () => {
  it('ids are unique, versioned and the key they are stored under', () => {
    const ids = Object.keys(ENCODE_PRESETS);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [key, p] of Object.entries(ENCODE_PRESETS)) {
      expect(p.id).toBe(key);
      expect(key).toMatch(/^[a-z0-9-]+@\d+\.\d+\.\d+$/);
    }
    expect(ids).toEqual(['intermediate@1.0.0', 'delivery-h264@1.0.0', 'review-h264@1.0.0', 'audio-aac@1.0.0', 'preview-h264@1.0.0', 'poster@1.0.0', 'master-prores@1.0.0', 'hevc@1.0.0']);
  });

  it('the delivery, review, intermediate and audio arguments are byte-equal to the ones every film was made with', () => {
    expect(JSON.stringify(DELIVERY_VIDEO_ARGS)).toBe(JSON.stringify(TODAY.delivery));
    expect(JSON.stringify(REVIEW_VIDEO_ARGS)).toBe(JSON.stringify(TODAY.review));
    expect(JSON.stringify(INTERMEDIATE_ARGS)).toBe(JSON.stringify(TODAY.intermediate));
    expect(JSON.stringify(DELIVERY_AUDIO_ARGS)).toBe(JSON.stringify(TODAY.audio));
    expect(JSON.stringify(ENCODE_PRESETS['delivery-h264@1.0.0'].args)).toBe(JSON.stringify(TODAY.delivery));
    expect(JSON.stringify(ENCODE_PRESETS['review-h264@1.0.0'].args)).toBe(JSON.stringify(TODAY.review));
    expect(JSON.stringify(ENCODE_PRESETS['intermediate@1.0.0'].args)).toBe(JSON.stringify(TODAY.intermediate));
    expect(JSON.stringify(ENCODE_PRESETS['audio-aac@1.0.0'].args)).toBe(JSON.stringify(TODAY.audio));
    expect(JSON.stringify(ENCODE_PRESETS['delivery-h264@1.0.0'].audioArgs)).toBe(JSON.stringify(TODAY.audio));
  });

  it('a preset cannot be changed in place (a change is a new version)', () => {
    const p = ENCODE_PRESETS['delivery-h264@1.0.0'];
    expect(Object.isFrozen(ENCODE_PRESETS)).toBe(true);
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.args)).toBe(true);
    expect(() => (p.args as string[]).push('-x')).toThrow();
  });

  it('films use delivery (final) or review (every other quality); HEVC is refused and the ProRes master is opt-in', () => {
    expect(filmPresetId('delivery')).toBe('delivery-h264@1.0.0');
    expect(filmPresetId('review')).toBe('review-h264@1.0.0');
    expect(() => encodePreset('hevc@1.0.0')).toThrow(/refused.*P6-O1/);
    expect(encodePreset('hevc@1.0.0', { allowRefused: true }).args).toContain('hvc1');
    expect(encodePreset('master-prores@1.0.0').use).toBe('opt-in');
    expect(() => encodePreset('delivery-h264@2.0.0')).toThrow(/unknown encode preset/);
    const defaults = Object.values(ENCODE_PRESETS)
      .filter((p) => p.use === 'default')
      .map((p) => p.id);
    expect(defaults).toEqual(['intermediate@1.0.0', 'delivery-h264@1.0.0', 'review-h264@1.0.0', 'audio-aac@1.0.0']);
  });

  it('the derived and opt-in presets carry the arguments of the design', () => {
    expect(ENCODE_PRESETS['preview-h264@1.0.0'].filter).toBe('scale=trunc(iw/4)*2:trunc(ih/4)*2:flags=lanczos');
    expect(ENCODE_PRESETS['preview-h264@1.0.0'].args).toEqual(expect.arrayContaining(['-crf', '28', '-level:v', '3.1', '+faststart']));
    expect(ENCODE_PRESETS['poster@1.0.0'].args).toEqual(['-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgb24', '-update', '1']);
    expect(ENCODE_PRESETS['master-prores@1.0.0'].args.slice(0, 8)).toEqual(['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le']);
    expect(ENCODE_PRESETS['master-prores@1.0.0'].audioArgs).toEqual(['-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2']);
    expect(ENCODE_PRESETS['hevc@1.0.0'].args.slice(0, 8)).toEqual(['-c:v', 'libx265', '-crf', '24', '-tag:v', 'hvc1', '-profile:v', 'main']);
  });

  it('every preset that makes a file has a validation expectation', () => {
    const files = Object.values(ENCODE_PRESETS)
      .filter((p) => p.container !== null)
      .map((p) => p.id);
    expect(Object.keys(VIDEO_EXPECTATIONS).sort()).toEqual(files.sort());
    for (const p of Object.values(ENCODE_PRESETS)) if (p.container) expect(VIDEO_EXPECTATIONS[p.id as keyof typeof VIDEO_EXPECTATIONS].faststart).toBe(p.args.includes('+faststart'));
  });

  it('the encoding record keeps the build, presets and arguments, each intermediate encoder once, and fits HistoryEntry.output', () => {
    const older = { ...ENCODER, version: 'ffmpeg version 6.0', buildconfHash: 'fedcba9876543210' };
    const r = encodingRecord(ENCODER, { video: 'review-h264@1.0.0', audio: 'audio-aac@1.0.0', args: ['-c:v', 'libx264'], intermediates: [ENCODER, undefined, older, { ...ENCODER }] });
    expect(r).toEqual({
      ffmpeg: 'ffmpeg version 6.1.1-3ubuntu5',
      buildconfHash: '0123456789abcdef',
      license: 'GPL-2.0-or-later',
      path: 'ffmpeg',
      video: 'review-h264@1.0.0',
      args: ['-c:v', 'libx264'],
      audio: 'audio-aac@1.0.0',
      color: 'legacy',
      metadataTags: false,
      intermediates: [ENCODER, older],
    });
    expect(encodingRecord(ENCODER, { video: 'delivery-h264@1.0.0', audio: null, args: [] })).not.toHaveProperty('intermediates');
    expect(distinctEncoders([undefined, undefined])).toEqual([]);
    // the record a run keeps is the one HistoryEntry.output.encoding declares (src/pipeline/production.ts)
    const kept: NonNullable<NonNullable<HistoryEntry['output']>['encoding']> = r;
    const back: EncodingRecord = kept;
    expect(back).toBe(r);
  });
});
