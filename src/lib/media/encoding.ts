/**
 * Encode presets: every ffmpeg argument set the engine encodes with, named and versioned (ENCODE_PRESETS), and the
 * delivery colour filter. A preset's arguments are data: changing them changes the bytes of every film made with it,
 * so a change is a new preset version, never an edit (tests/encoding-presets.test.ts pins the arrays in use).
 *
 * Licence position (docs/production/adr/ADR-039-encode-validate-audio.md): the system ffmpeg is a separate executable
 * (src/lib/media/ffmpeg.ts ffmpegBin), never bundled or linked; the GPL encoders inside it (libx264, libx265) are used
 * only through that process. HEVC stays refused until the owner decides (P6-O1).
 */
import type { DeliveryColor } from '../../core/delivery.js';
import type { EncoderInfo } from './ffmpeg.js';

export type { DeliveryColor };

/** Intermediate (per-shot) encode: visually lossless, fast to decode for the editor. */
export const INTERMEDIATE_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-tune', 'grain'];

/** The colour tags of every delivered MP4 (and of the opt-in master and HEVC presets): BT.709, limited range. */
const BT709_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

/** Delivery encode for Shorts / Reels. */
export const DELIVERY_VIDEO_ARGS = [
  '-c:v',
  'libx264',
  '-preset',
  'slow',
  // Rate: the film grain is near-incompressible. Measured on the grainiest shot (S08):
  //   CRF 18 grain 62 Mb/s · VBV-capped 12 Mb/s → SSIM 0.901 · CRF 22 film 12.7 Mb/s → SSIM 0.902.
  // VBV (-maxrate) makes multi-threaded x264 non-deterministic (measured), CRF does not —
  // so we use CRF 22 and get a bit-reproducible delivery file at ~10 Mb/s average.
  '-crf',
  '22',
  '-profile:v',
  'high',
  '-level:v',
  '4.2',
  '-pix_fmt',
  'yuv420p',
  '-tune',
  'film',
  '-movflags',
  '+faststart',
  ...BT709_TAGS,
];
/**
 * The frame rates a film may have (spec.format.fps, whole frames per second; the validator refuses any other). 24 is
 * the lowest of the common delivery rates (24, 25, 30, 48, 50, 60); 60 is the highest of them that the delivery
 * encode's H.264 level 4.2 holds at the final size: 1080x1920 is 8160 macroblocks a frame and level 4.2 allows 522,240
 * a second, 64 frames.
 */
export const DELIVERY_FPS = Object.freeze({ min: 24, max: 60 });

/** Macroblocks (16x16) in a frame of this size, as H.264 counts them (partial ones whole). */
export const frameMacroblocks = (width: number, height: number): number => Math.ceil(width / 16) * Math.ceil(height / 16);

/**
 * The limits of the H.264 levels the presets declare or a player may meet (Table A-1 of the standard): macroblocks a
 * frame (MaxFS) and a second (MaxMBPS). ffprobe reports a level as ten times its number (4.2 → 42).
 */
export const H264_LEVELS: Readonly<Record<number, { maxFrameMacroblocks: number; maxMacroblocksPerSecond: number }>> = Object.freeze({
  30: { maxFrameMacroblocks: 1620, maxMacroblocksPerSecond: 40_500 },
  31: { maxFrameMacroblocks: 3600, maxMacroblocksPerSecond: 108_000 },
  32: { maxFrameMacroblocks: 5120, maxMacroblocksPerSecond: 216_000 },
  40: { maxFrameMacroblocks: 8192, maxMacroblocksPerSecond: 245_760 },
  41: { maxFrameMacroblocks: 8192, maxMacroblocksPerSecond: 245_760 },
  42: { maxFrameMacroblocks: 8704, maxMacroblocksPerSecond: 522_240 },
  50: { maxFrameMacroblocks: 22_080, maxMacroblocksPerSecond: 589_824 },
  51: { maxFrameMacroblocks: 36_864, maxMacroblocksPerSecond: 983_040 },
  52: { maxFrameMacroblocks: 36_864, maxMacroblocksPerSecond: 2_073_600 },
});

/**
 * What the H.264 level the delivery encode declares (`-level:v` in DELIVERY_VIDEO_ARGS) allows, from Table A-1 of the
 * standard: macroblocks (16x16) a frame and a second. libx264 encodes a larger frame or rate anyway, with only a warning
 * ("frame MB size > level limit"), into a stream labelled with the level it breaks, so the validator refuses such a
 * format. 8,704 a frame at DELIVERY_FPS.max is exactly the rate limit, so a frame inside the level is inside it at every
 * frame rate a film may have. The limits are the level's row of H264_LEVELS (one table, one source).
 */
export const DELIVERY_LEVEL = Object.freeze({ level: '4.2', ...H264_LEVELS[42] });

/**
 * The filter that turns the composed (BT.601) YUV into the delivery matrix (src/core/delivery.ts); '' for legacy
 * (nothing is added). bt709@1.0.0: limited range in and out, matrix only (sRGB and BT.709 share primaries; the
 * transfer tag stays bt709 as in legacy), with accurate rounding and full chroma interpolation: without them the
 * YUV → YUV conversion of swscale (ffmpeg 6.1) costs about 4 code values on a saturated green (measured).
 */
export function deliveryColorFilter(color: DeliveryColor = 'legacy'): string {
  if (color === 'legacy') return '';
  return 'scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=tv:out_range=tv:flags=accurate_rnd+full_chroma_int';
}

export const DELIVERY_AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'];

/**
 * Review encode for draft and preview films: the delivery settings with a fast preset. Measured on 10 s of
 * ARCHIVE 001: 3.5 s instead of 13.8 s (4×), SSIM 0.965 instead of 0.978 against the source. CRF without VBV
 * stays deterministic. Never used for final quality.
 */
export const REVIEW_VIDEO_ARGS = DELIVERY_VIDEO_ARGS.map((a, i, all) => (all[i - 1] === '-preset' ? 'veryfast' : all[i - 1] === '-crf' ? '23' : a));

/**
 * The derived review copy of a registered film: half the size in each direction (540x960 for 1080x1920), a small
 * H.264 file every phone plays (High@3.1 holds 540x960 up to 52 fps; a faster film breaks the level, which
 * validateVideo reports). Its audio: AAC-LC 128 kb/s, 48 kHz stereo.
 */
export const PREVIEW_SCALE = 'scale=trunc(iw/4)*2:trunc(ih/4)*2:flags=lanczos';
export const PREVIEW_VIDEO_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-profile:v', 'high', '-level:v', '3.1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...BT709_TAGS];
export const PREVIEW_AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2'];

/** The poster: one full-resolution RGB PNG of the frame at `delivery.poster.at` seconds, else at 40 % of the film. */
export const POSTER_ARGS = ['-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgb24', '-update', '1'];
export const POSTER_DEFAULT_AT = 0.4;

/**
 * The editing master (opt-in): ProRes 422 HQ (profile 3, `apch`) 10-bit 4:2:2 in MOV with 24-bit PCM. Its source is
 * the 8-bit composed picture, so it is a container for editing, not more picture than the film has.
 */
export const MASTER_PRORES_VIDEO_ARGS = ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le', ...BT709_TAGS];
export const MASTER_PRORES_AUDIO_ARGS = ['-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2'];

/** HEVC (libx265, `hvc1` so Apple players accept it): refused until the owner decides on GPL encoders (P6-O1). */
export const HEVC_VIDEO_ARGS = ['-c:v', 'libx265', '-crf', '24', '-tag:v', 'hvc1', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...BT709_TAGS];

/** How a preset may be used: by default, derived from every registered version, only when a spec opts in, or never. */
export type PresetUse = 'default' | 'derived' | 'opt-in' | 'refused';

export interface EncodePreset {
  /** `<name>@<semver>`: the arguments never change under one id */
  id: string;
  /** what it makes */
  kind: 'video' | 'audio' | 'image';
  /** the file it writes (none for an audio argument set, which goes into a video file) */
  container: 'mp4' | 'mov' | 'png' | null;
  /** the ffmpeg output arguments, in order */
  args: readonly string[];
  /** audio arguments that go with a video preset's file (null: the file has no audio of this preset's own) */
  audioArgs?: readonly string[] | null;
  /** a filter the preset applies before encoding (the preview's downscale) */
  filter?: string;
  use: PresetUse;
  /** what it is for */
  purpose: string;
  /** why a refused preset is refused, or what an opt-in needs */
  note?: string;
}

const preset = (p: EncodePreset): Readonly<EncodePreset> => Object.freeze({ ...p, args: Object.freeze([...p.args]), ...(p.audioArgs ? { audioArgs: Object.freeze([...p.audioArgs]) } : {}) });

/**
 * Every encode preset by id. The argument arrays of the presets in use are the same arrays (and bytes) the engine
 * encoded with before presets were named: intermediate, delivery, review and audio.
 */
export const ENCODE_PRESETS = Object.freeze({
  'intermediate@1.0.0': preset({
    id: 'intermediate@1.0.0',
    kind: 'video',
    container: 'mp4',
    args: INTERMEDIATE_ARGS,
    audioArgs: null,
    use: 'default',
    purpose: 'shot intermediates: x264 medium CRF 12, yuv420p, tune grain, untagged, no audio',
  }),
  'delivery-h264@1.0.0': preset({
    id: 'delivery-h264@1.0.0',
    kind: 'video',
    container: 'mp4',
    args: DELIVERY_VIDEO_ARGS,
    audioArgs: DELIVERY_AUDIO_ARGS,
    use: 'default',
    purpose: 'the final film: x264 slow CRF 22, High@4.2, tune film, faststart, BT.709 tags, limited range',
  }),
  'review-h264@1.0.0': preset({
    id: 'review-h264@1.0.0',
    kind: 'video',
    container: 'mp4',
    args: REVIEW_VIDEO_ARGS,
    audioArgs: DELIVERY_AUDIO_ARGS,
    use: 'default',
    purpose: 'draft, preview and high films: the delivery settings with x264 veryfast CRF 23',
  }),
  'audio-aac@1.0.0': preset({
    id: 'audio-aac@1.0.0',
    kind: 'audio',
    container: null,
    args: DELIVERY_AUDIO_ARGS,
    use: 'default',
    purpose: "the soundtrack of every MP4: ffmpeg's native AAC-LC, 256 kb/s, 48 kHz, stereo",
  }),
  'preview-h264@1.0.0': preset({
    id: 'preview-h264@1.0.0',
    kind: 'video',
    container: 'mp4',
    args: PREVIEW_VIDEO_ARGS,
    audioArgs: PREVIEW_AUDIO_ARGS,
    filter: PREVIEW_SCALE,
    use: 'derived',
    purpose: 'the review copy of every registered version: half size, x264 medium CRF 28, High@3.1, faststart; AAC 128 kb/s',
  }),
  'poster@1.0.0': preset({
    id: 'poster@1.0.0',
    kind: 'image',
    container: 'png',
    args: POSTER_ARGS,
    use: 'derived',
    purpose: 'the poster of every registered version: one RGB PNG at full resolution',
  }),
  'master-prores@1.0.0': preset({
    id: 'master-prores@1.0.0',
    kind: 'video',
    container: 'mov',
    args: MASTER_PRORES_VIDEO_ARGS,
    audioArgs: MASTER_PRORES_AUDIO_ARGS,
    use: 'opt-in',
    purpose: 'an editing master: ProRes 422 HQ 10-bit 4:2:2, MOV, 24-bit PCM',
    note: 'only when the spec asks for it; refused for the protected productions',
  }),
  'hevc@1.0.0': preset({
    id: 'hevc@1.0.0',
    kind: 'video',
    container: 'mp4',
    args: HEVC_VIDEO_ARGS,
    audioArgs: DELIVERY_AUDIO_ARGS,
    use: 'refused',
    purpose: 'a smaller film: x265 CRF 24, Main, hvc1, faststart',
    note: 'refused until owner decision P6-O1 (GPL encoders used as separate executables)',
  }),
} satisfies Record<string, Readonly<EncodePreset>>);

export type EncodePresetId = keyof typeof ENCODE_PRESETS;

/** The preset a film is encoded with: delivery for a final film, review for every other quality. */
export function filmPresetId(encode: 'delivery' | 'review'): 'delivery-h264@1.0.0' | 'review-h264@1.0.0' {
  return encode === 'delivery' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0';
}

/** A preset by id; refuses an unknown id and, unless `allowRefused`, a preset that may not be used. */
export function encodePreset(id: string, opts: { allowRefused?: boolean } = {}): Readonly<EncodePreset> {
  const p = (ENCODE_PRESETS as Record<string, Readonly<EncodePreset>>)[id];
  if (!p) throw new Error(`unknown encode preset "${id}" (known: ${Object.keys(ENCODE_PRESETS).join(', ')})`);
  if (p.use === 'refused' && !opts.allowRefused) throw new Error(`encode preset ${id} is refused: ${p.note}`);
  return p;
}

/**
 * Which ffmpeg encoded a film, and how: kept with the film (the run's journal, HistoryEntry.output.encoding, the
 * catalogue and the delivery manifests). Every field is free of local paths, so a committed record may hold it.
 */
export interface EncodingRecord {
  /** the first line of `ffmpeg -version` */
  ffmpeg: string;
  /** first 16 hex digits of the SHA-256 of its `-buildconf` */
  buildconfHash: string;
  /** the licence its build configuration gives the binary (GPL-2.0-or-later with --enable-gpl, …) */
  license: string;
  /** the binary as configured (FAE_FFMPEG or `ffmpeg`), local directories written as committed records write them */
  path: string;
  /** the video encode preset */
  video: string;
  /** the encoder arguments of the film, in order (the inputs, filter graph and output file are not part of them) */
  args: string[];
  /** the audio encode preset; null for a film without audio */
  audio: string | null;
  /** the delivery colour pipeline */
  color: DeliveryColor;
  /** whether metadata tags beyond the comment were embedded */
  metadataTags: boolean;
  /** the distinct encoders of the shot intermediates, where a shot recorded one (absent: none recorded) */
  intermediates?: EncoderInfo[];
}

/** The same encoder (path, version and build) once, in first-seen order. */
export function distinctEncoders(encoders: Iterable<EncoderInfo | undefined>): EncoderInfo[] {
  const seen = new Map<string, EncoderInfo>();
  for (const e of encoders) {
    const key = e && `${e.path}\n${e.version}\n${e.buildconfHash}`;
    if (e && key && !seen.has(key)) seen.set(key, e);
  }
  return [...seen.values()];
}

/** The encoding record of a film encoded by `encoder` with these presets and arguments. */
export function encodingRecord(
  encoder: EncoderInfo,
  o: { video: EncodePresetId; audio: EncodePresetId | null; args: readonly string[]; color?: DeliveryColor; metadataTags?: boolean; intermediates?: Iterable<EncoderInfo | undefined> },
): EncodingRecord {
  const intermediates = distinctEncoders(o.intermediates ?? []);
  return {
    ffmpeg: encoder.version,
    buildconfHash: encoder.buildconfHash,
    license: encoder.license,
    path: encoder.path,
    video: o.video,
    args: [...o.args],
    audio: o.audio,
    color: o.color ?? 'legacy',
    metadataTags: o.metadataTags ?? false,
    ...(intermediates.length ? { intermediates } : {}),
  };
}
