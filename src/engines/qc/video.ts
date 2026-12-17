/**
 * Encoding validation (docs/production/adr/ADR-039-encode-validate-audio.md): `validateVideo` checks an encoded file
 * against the expectation of the preset that made it (VIDEO_EXPECTATIONS) and the film it must be (size, frame rate,
 * length, frames, soundtrack, colour pipeline). It runs right after compose (a failure gives one re-encode, then the run
 * fails) and in QC, whose `shots`, `format`, `duration`, `decode` and `av-container` checks read its facts and keep
 * their own rules; a derived or delivered file is checked with it again.
 *
 * Fourteen checks, each `pass`, `fail` or `skipped`. A skipped check was not run (nothing to compare with, or not
 * asked for): it never counts as a pass of what it would have checked, and `ok` only says that no check failed.
 * Real playback on a phone is not automated: the `playback` check covers the rules a player depends on (brand,
 * faststart, profile and level, pixel format) and a full decode, and a person confirms the rest.
 *
 * What a validation keeps names no local directory: ffprobe's own `filename` is dropped, and a tool's message names the
 * file by its base name (the records that keep a validation are shared, and some are committed).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DeliveryColor } from '../../core/delivery.js';
import { withoutLocalPaths } from '../../core/paths.js';
import { frameMacroblocks, H264_LEVELS, type EncodePresetId } from '../../lib/media/encoding.js';
import { parseRate, probe, run, type ProbeResult, type ProbeStream } from '../../lib/media/ffmpeg.js';

/** The version of the checks: a change of a rule is a new version (recorded with every validation). */
export const VIDEO_VALIDATION_VERSION = 'video-validation@1.0.0';

/** A stream as `ffprobe -show_streams` reports it: the fields the checks read (the rest of its JSON is kept as it is). */
export interface VideoProbeStream extends ProbeStream {
  /** H.264: ten times the level (4.2 → 42); HEVC: thirty times */
  level?: number;
  codec_tag_string?: string;
  color_range?: string;
  color_space?: string;
  color_transfer?: string;
  color_primaries?: string;
  tags?: Record<string, string>;
}

/** The container as `ffprobe -show_format` reports it. */
export type VideoProbeFormat = ProbeResult['format'] & { tags?: Record<string, string> };

// ------------------------------------------------------------------------------------------------- MP4 atoms

/** One top-level atom (box) of an MP4 or MOV file. */
export interface Mp4Atom {
  type: string;
  offset: number;
  /** the whole atom, header included */
  size: number;
  /** 8, or 16 with a 64-bit size */
  header: number;
}

export interface Mp4AtomScan {
  atoms: Mp4Atom[];
  /** the file's size */
  bytes: number;
  /** every atom parsed and the last one ends exactly at the end of the file */
  complete: boolean;
  /** why the scan stopped early */
  error?: string;
  /** the major brand of a leading `ftyp` (`isom` for MP4, `qt  ` for MOV) */
  brand?: string;
}

/**
 * The top-level atoms of an MP4/MOV file, read from their headers alone: a 32-bit size and a type, a 64-bit size after
 * them when the 32-bit size is 1, and a size of 0 for an atom that runs to the end of the file. A file whose last atom
 * claims more bytes than remain (a cut-off copy or download) is reported incomplete.
 */
export function mp4Atoms(file: string): Mp4AtomScan {
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    const atoms: Mp4Atom[] = [];
    const head = Buffer.alloc(16);
    const done = (complete: boolean, error?: string): Mp4AtomScan => {
      let brand: string | undefined;
      const ftyp = atoms[0]?.type === 'ftyp' ? atoms[0] : undefined;
      if (ftyp && ftyp.size >= ftyp.header + 4 && ftyp.offset + ftyp.header + 4 <= bytes) {
        fs.readSync(fd, head, 0, 4, ftyp.offset + ftyp.header);
        brand = head.toString('latin1', 0, 4);
      }
      return { atoms, bytes, complete, ...(error ? { error } : {}), ...(brand !== undefined ? { brand } : {}) };
    };
    let offset = 0;
    while (offset < bytes) {
      if (bytes - offset < 8) return done(false, `${bytes - offset} byte(s) at ${offset} are too few for an atom header: the file is truncated`);
      fs.readSync(fd, head, 0, 8, offset);
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (!/^[\x20-\x7e\xa9]{4}$/.test(type)) return done(false, `no atom type at ${offset} (bytes ${JSON.stringify(type)}): not an MP4/MOV file, or a damaged one`);
      let header = 8;
      if (size === 1) {
        if (bytes - offset < 16) return done(false, `atom "${type}" at ${offset}: its 64-bit size is cut off: the file is truncated`);
        fs.readSync(fd, head, 8, 8, offset + 8);
        const big = head.readBigUInt64BE(8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return done(false, `atom "${type}" at ${offset}: size ${big} is not a size this file can have`);
        size = Number(big);
        header = 16;
      } else if (size === 0) size = bytes - offset; // the atom runs to the end of the file
      if (size < header) return done(false, `atom "${type}" at ${offset}: size ${size} is smaller than its own header`);
      if (offset + size > bytes) {
        atoms.push({ type, offset, size, header });
        return done(false, `atom "${type}" at ${offset} declares ${size} bytes but ${bytes - offset} remain: the file is truncated`);
      }
      atoms.push({ type, offset, size, header });
      offset += size;
    }
    return done(true);
  } finally {
    fs.closeSync(fd);
  }
}

// ------------------------------------------------------------------------------------------- expectations

/** The soundtrack a preset writes. */
export interface AudioExpectation {
  codec: string;
  profile?: string;
  sampleRate: number;
  channels: number;
}

/** What a file made with a preset must be (§8.3 of the Part VI design; the rules of `validateVideo`). */
export interface VideoExpectation {
  preset: VideoPresetId;
  kind: 'video' | 'image';
  /** ffprobe's format_name */
  formatName: string;
  /** the major brand of the `ftyp` atom: `isom` (MP4), `qt  ` (MOV); absent for an image */
  brand?: string;
  /** `moov` must come before `mdat`, so a player can start before the whole file has arrived */
  faststart: boolean;
  video: { codec: string; profile?: string; level?: { equals?: number; atMost?: number }; pixFmt: string; tag?: string };
  /** the preset's soundtrack; null: the preset writes none (a file of it must have no audio stream) */
  audio: AudioExpectation | null;
  /** the colour tags the preset writes (range null: the container does not keep it); null: it writes none */
  colour: { space: string; primaries: string; transfer: string; range: string | null } | null;
  /** the frame size against the film's: the same, or half of it (the preview: trunc(W/4)*2 x trunc(H/4)*2) */
  size: 'film' | 'half';
  /** a `comment` tag must be present */
  comment: boolean;
}

/** The presets that make a file (`audio-aac@1.0.0` is the soundtrack of the MP4 presets, AAC_AUDIO). */
export type VideoPresetId = Exclude<EncodePresetId, 'audio-aac@1.0.0'>;

/** `audio-aac@1.0.0`: ffmpeg's native AAC-LC, 48 kHz, stereo. */
export const AAC_AUDIO: Readonly<AudioExpectation> = Object.freeze({ codec: 'aac', profile: 'LC', sampleRate: 48000, channels: 2 });

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const BT709_TV = Object.freeze({ space: 'bt709', primaries: 'bt709', transfer: 'bt709', range: 'tv' });

/** Freeze `value` and every object inside it. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * The expectation of every preset that makes a file. Frozen to the last field: an expectation is a rule, and a changed
 * rule is a new VIDEO_VALIDATION_VERSION, never an edit at run time.
 */
export const VIDEO_EXPECTATIONS: Readonly<Record<VideoPresetId, Readonly<VideoExpectation>>> = deepFreeze({
  'intermediate@1.0.0': {
    preset: 'intermediate@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'isom',
    faststart: false,
    video: { codec: 'h264', profile: 'High', pixFmt: 'yuv420p', tag: 'avc1' },
    audio: null,
    colour: null,
    size: 'film',
    comment: false,
  },
  'delivery-h264@1.0.0': {
    preset: 'delivery-h264@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'isom',
    faststart: true,
    video: { codec: 'h264', profile: 'High', level: { equals: 42 }, pixFmt: 'yuv420p', tag: 'avc1' },
    audio: AAC_AUDIO,
    colour: BT709_TV,
    size: 'film',
    comment: true,
  },
  'review-h264@1.0.0': {
    preset: 'review-h264@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'isom',
    faststart: true,
    video: { codec: 'h264', profile: 'High', level: { equals: 42 }, pixFmt: 'yuv420p', tag: 'avc1' },
    audio: AAC_AUDIO,
    colour: BT709_TV,
    size: 'film',
    comment: true,
  },
  'preview-h264@1.0.0': {
    preset: 'preview-h264@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'isom',
    faststart: true,
    video: { codec: 'h264', profile: 'High', level: { atMost: 31 }, pixFmt: 'yuv420p', tag: 'avc1' },
    audio: AAC_AUDIO,
    colour: BT709_TV,
    size: 'half',
    comment: false,
  },
  'poster@1.0.0': {
    preset: 'poster@1.0.0',
    kind: 'image',
    formatName: 'png_pipe',
    faststart: false,
    video: { codec: 'png', pixFmt: 'rgb24' },
    audio: null,
    colour: null,
    size: 'film',
    comment: false,
  },
  'master-prores@1.0.0': {
    preset: 'master-prores@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'qt  ',
    faststart: false,
    video: { codec: 'prores', profile: 'HQ', pixFmt: 'yuv422p10le', tag: 'apch' },
    audio: { codec: 'pcm_s24le', sampleRate: 48000, channels: 2 },
    // MOV keeps no range for ProRes: ffprobe reports `unknown` although the encode passes -color_range tv (measured)
    colour: { ...BT709_TV, range: null },
    size: 'film',
    comment: false,
  },
  'hevc@1.0.0': {
    preset: 'hevc@1.0.0',
    kind: 'video',
    formatName: MP4,
    brand: 'isom',
    faststart: true,
    video: { codec: 'hevc', profile: 'Main', pixFmt: 'yuv420p', tag: 'hvc1' },
    audio: AAC_AUDIO,
    colour: BT709_TV,
    size: 'film',
    comment: true,
  },
} satisfies Record<VideoPresetId, VideoExpectation>);

// ---------------------------------------------------------------------------------------------- validation

/** The file a validation expects: its preset, and the film it must be (every field but `preset` optional). */
export interface VideoExpect {
  preset: VideoPresetId;
  /** the film's frame size (a half-size preset is checked against half of it); absent: the size is not checked */
  width?: number;
  height?: number;
  /** frames per second */
  fps?: number;
  /** the timeline's length in seconds; the file may differ by one frame */
  duration?: number;
  /** the length the spec allows */
  durationRange?: { min: number; max: number };
  /** the timeline's frame count */
  frames?: number;
  /** the soundtrack the file must have: the preset's (`mix`, the default) or none (`--audio none`) */
  audio?: 'mix' | 'none';
  /** the declared delivery colour pipeline (default legacy): the tags of both pipelines are the same */
  color?: DeliveryColor;
  /** metadata tags the file must carry, with these values (opted-in tags) */
  tags?: Record<string, string>;
  /** the SHA-256 the file must have */
  sha256?: string;
}

export interface ValidateOptions {
  /**
   * strict (default): `ffmpeg -v error -xerror -i <file> -map 0 -f null -` must exit 0 with nothing on stderr, and every
   * stream must decode; qc: the decode QC has always run and its verdict rule (frames counted on the first video
   * stream must equal the timeline's); none: no decode (the frame count is the container's).
   */
  decode?: 'strict' | 'qc' | 'none';
  /** compute the file's SHA-256 also without an expected value */
  hash?: boolean;
}

export type VideoCheckId = 'container' | 'faststart' | 'codec' | 'resolution' | 'fps' | 'duration' | 'frames' | 'decode' | 'audio' | 'sync' | 'colour' | 'metadata' | 'playback' | 'integrity';

/** The fourteen checks, in order, with what each one checks. */
export const VIDEO_CHECKS: Readonly<Record<VideoCheckId, string>> = Object.freeze({
  container: 'Container integrity (format, atoms to the end of the file, brand)',
  faststart: 'Faststart (moov before mdat)',
  codec: 'Video codec, profile, level, pixel format',
  resolution: 'Resolution and aspect (SAR 1:1)',
  fps: 'Frame rate',
  duration: 'Duration',
  frames: 'Frame count',
  decode: 'Full decode without errors',
  audio: 'Audio stream as expected',
  sync: 'Audio/video stream alignment',
  colour: 'Colour tags',
  metadata: 'Metadata tags',
  playback: 'Playback compatibility (automated part)',
  integrity: 'File integrity (SHA-256)',
});

export type VideoCheckStatus = 'pass' | 'fail' | 'skipped';

export interface VideoCheck {
  id: VideoCheckId;
  status: VideoCheckStatus;
  detail: string;
}

/** What the checks measured. */
export interface VideoFacts {
  bytes: number;
  format?: VideoProbeFormat;
  /** the first video stream (ffprobe's JSON as it is) */
  video?: VideoProbeStream;
  /** how many video streams the file has */
  videoStreams: number;
  audio: VideoProbeStream[];
  probeError?: string;
  atoms?: Mp4AtomScan;
  /** what the decode found (frames decoded per stream; QC's count is the first video stream's alone) */
  decode?: { mode: 'strict' | 'qc'; code: number; stderr: string; videoFrames: number; audioFrames: number[] };
  sha256?: string;
}

export interface VideoValidation {
  version: string;
  at: string;
  file: string;
  preset: VideoPresetId;
  /** no check failed */
  ok: boolean;
  /** the checks that failed */
  failed: VideoCheckId[];
  checks: VideoCheck[];
  facts: VideoFacts;
}

/** The size a half-size preset makes from a film of this size (`trunc(iw/4)*2`, PREVIEW_SCALE). */
export const halfSize = (width: number, height: number) => ({ width: Math.trunc(width / 4) * 2, height: Math.trunc(height / 4) * 2 });

const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
const ratio = (w: number, h: number) => {
  const g = gcd(w, h) || 1;
  return `${w / g}:${h / g}`;
};

/**
 * A tool's message about `file` with the file named by its base name and every other local directory written as the
 * committed records write it (withoutLocalPaths): ffmpeg and ffprobe name their input in their errors.
 */
function aboutFile(file: string, text: string): string {
  let t = text;
  for (const spelling of new Set([path.resolve(file), file])) if (spelling) t = t.split(spelling).join(path.basename(file));
  return withoutLocalPaths(t);
}

async function sha256Of(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** The decode QC has always run (its command, its count and its rule are kept: ARCHIVE verdicts do not move). */
async function qcDecode(file: string): Promise<NonNullable<VideoFacts['decode']>> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-f', 'null', '-'], { allowFail: true });
  const cnt = await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file], { allowFail: true });
  return { mode: 'qc', code: r.code, stderr: aboutFile(file, r.stderr.trim()).slice(0, 4000), videoFrames: Number(cnt.stdout.trim()), audioFrames: [] };
}

/** Every stream decoded, stopping at the first error, and the frames each stream decoded to. */
async function strictDecode(file: string): Promise<NonNullable<VideoFacts['decode']>> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-nostats', '-v', 'error', '-xerror', '-i', file, '-map', '0', '-f', 'null', '-'], { allowFail: true });
  const cnt = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=index,codec_type,nb_read_frames', '-of', 'json', file], { allowFail: true });
  let streams: Array<{ codec_type?: string; nb_read_frames?: string }> = [];
  try {
    streams = (JSON.parse(cnt.stdout || '{}') as { streams?: typeof streams }).streams ?? [];
  } catch {
    // no count: the frame checks report 0
  }
  const frames = (type: string) => streams.filter((s) => s.codec_type === type).map((s) => Number(s.nb_read_frames ?? 0));
  const stderr = [r.stderr.trim(), cnt.code !== 0 ? cnt.stderr.trim() : ''].filter(Boolean).join('\n');
  return { mode: 'strict', code: r.code, stderr: aboutFile(file, stderr).slice(0, 4000), videoFrames: frames('video')[0] ?? 0, audioFrames: frames('audio') };
}

/**
 * Validate an encoded file: the fourteen checks of §8.3 against its preset's expectation and the film it must be.
 * Never throws for a bad or missing file (every finding is a check); throws only for an unknown preset.
 */
export async function validateVideo(file: string, expect: VideoExpect, opts: ValidateOptions = {}): Promise<VideoValidation> {
  const e = VIDEO_EXPECTATIONS[expect.preset];
  if (!e) throw new Error(`validateVideo: no expectation for preset "${expect.preset}" (known: ${Object.keys(VIDEO_EXPECTATIONS).join(', ')})`);
  const at = new Date().toISOString();
  const checks = new Map<VideoCheckId, VideoCheck>();
  const set = (id: VideoCheckId, problems: string[], okDetail: string) =>
    checks.set(id, problems.length ? { id, status: 'fail', detail: problems.join('; ') } : { id, status: 'pass', detail: okDetail });
  const skip = (id: VideoCheckId, why: string) => checks.set(id, { id, status: 'skipped', detail: why });
  const facts: VideoFacts = { bytes: 0, videoStreams: 0, audio: [] };
  const finish = (): VideoValidation => {
    const list = (Object.keys(VIDEO_CHECKS) as VideoCheckId[]).map((id) => checks.get(id) ?? { id, status: 'skipped' as const, detail: 'not run' });
    const failed = list.filter((c) => c.status === 'fail').map((c) => c.id);
    return { version: VIDEO_VALIDATION_VERSION, at, file, preset: e.preset, ok: !failed.length, failed, checks: list, facts };
  };

  // 1. container: the file, ffprobe's format, the atoms to the end of the file, the brand
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(file);
  } catch {
    // reported below
  }
  if (!stat?.isFile() || stat.size === 0) {
    set('container', [stat ? (stat.isFile() ? 'the file is empty' : 'not a regular file') : 'the file does not exist'], '');
    for (const id of Object.keys(VIDEO_CHECKS) as VideoCheckId[]) if (id !== 'container') skip(id, 'no file');
    return finish();
  }
  facts.bytes = stat.size;
  let p: ProbeResult | undefined;
  try {
    p = await probe(file);
  } catch (err) {
    facts.probeError = aboutFile(file, (err as Error).message).slice(0, 1000);
  }
  const streams = (p?.streams ?? []) as VideoProbeStream[];
  const videos = streams.filter((s) => s.codec_type === 'video');
  const v = videos[0];
  const audios = streams.filter((s) => s.codec_type === 'audio');
  // ffprobe names the file in its format block: the facts keep what was measured, not where the file was
  if (p) {
    const { filename: _where, ...format } = p.format as VideoProbeFormat & { filename?: string };
    facts.format = format;
  }
  facts.video = v;
  facts.videoStreams = videos.length;
  facts.audio = audios;
  {
    const problems: string[] = [];
    if (!p) problems.push(`ffprobe cannot read it: ${facts.probeError ?? 'no result'}`);
    else if (p.format.format_name !== e.formatName) problems.push(`format ${p.format.format_name}, expected ${e.formatName}`);
    if (e.brand !== undefined) {
      try {
        facts.atoms = mp4Atoms(file);
        if (!facts.atoms.complete) problems.push(`atoms: ${facts.atoms.error}`);
        if (facts.atoms.atoms[0]?.type !== 'ftyp') problems.push(`the first atom is "${facts.atoms.atoms[0]?.type ?? 'none'}", not ftyp`);
        else if (facts.atoms.brand !== e.brand) problems.push(`brand "${facts.atoms.brand}", expected "${e.brand}"`);
      } catch (err) {
        problems.push(`atoms cannot be read: ${aboutFile(file, (err as Error).message).slice(0, 200)}`);
      }
    }
    const atomList = facts.atoms?.atoms.map((a) => a.type).join(', ');
    set('container', problems, `${p?.format.format_name}${e.brand !== undefined ? `, brand "${facts.atoms?.brand}", atoms ${atomList} to the end of the file (${facts.bytes} bytes)` : ''}`);
  }

  // 2. faststart
  if (e.brand === undefined) skip('faststart', 'not an MP4/MOV container');
  else if (!facts.atoms) skip('faststart', 'atoms not read');
  else {
    const order = facts.atoms.atoms.map((a) => a.type);
    const moov = order.indexOf('moov');
    const mdat = order.indexOf('mdat');
    if (!e.faststart) skip('faststart', `not required for ${e.preset} (atoms: ${order.join(', ')})`);
    else if (moov < 0 || mdat < 0) set('faststart', [`no ${moov < 0 ? 'moov' : 'mdat'} atom (atoms: ${order.join(', ')})`], '');
    else
      set(
        'faststart',
        moov < mdat ? [] : [`mdat comes before moov (atoms: ${order.join(', ')}): a player must have the whole file before it can start`],
        `moov before mdat (atoms: ${order.join(', ')})`,
      );
  }

  // 3. video codec, profile, level, pixel format, tag
  if (!v) set('codec', [p ? 'no video stream' : 'not probed'], '');
  else {
    const problems: string[] = [];
    if (videos.length !== 1) problems.push(`${videos.length} video streams, expected 1`);
    if (v.codec_name !== e.video.codec) problems.push(`codec ${v.codec_name}, expected ${e.video.codec}`);
    if (e.video.profile !== undefined && v.profile !== e.video.profile) problems.push(`profile ${v.profile ?? 'none'}, expected ${e.video.profile}`);
    const level = v.level;
    if (e.video.level?.equals !== undefined && level !== e.video.level.equals) problems.push(`level ${level ?? 'none'}, expected ${e.video.level.equals}`);
    if (e.video.level?.atMost !== undefined && !(level !== undefined && level > 0 && level <= e.video.level.atMost))
      problems.push(`level ${level ?? 'none'}, expected at most ${e.video.level.atMost}`);
    // H.264: the stream must fit the level it declares (libx264 encodes beyond it with only a warning)
    if (e.video.codec === 'h264' && level !== undefined && H264_LEVELS[level] && v.width && v.height) {
      const mbs = frameMacroblocks(v.width, v.height);
      const lim = H264_LEVELS[level];
      const rate = parseRate(v.r_frame_rate);
      if (mbs > lim.maxFrameMacroblocks) problems.push(`${v.width}x${v.height} is ${mbs} macroblocks a frame; level ${level / 10} allows ${lim.maxFrameMacroblocks}`);
      else if (mbs * rate > lim.maxMacroblocksPerSecond) problems.push(`${mbs} macroblocks x ${rate} fps exceeds the ${lim.maxMacroblocksPerSecond} a second of level ${level / 10}`);
    }
    if (v.pix_fmt !== e.video.pixFmt) problems.push(`pix_fmt ${v.pix_fmt}, expected ${e.video.pixFmt}`);
    if (e.video.tag !== undefined && v.codec_tag_string !== e.video.tag) problems.push(`tag ${v.codec_tag_string}, expected ${e.video.tag}`);
    set(
      'codec',
      problems,
      `${v.codec_name} ${v.profile ?? ''}${level !== undefined && level > 0 ? ` level ${level}` : ''} ${v.pix_fmt}${v.codec_tag_string ? ` (${v.codec_tag_string})` : ''}`.replace(/\s+/g, ' '),
    );
  }

  // 4. resolution, SAR, DAR
  if (!v) skip('resolution', 'no video stream');
  else {
    const problems: string[] = [];
    const want = expect.width && expect.height ? (e.size === 'half' ? halfSize(expect.width, expect.height) : { width: expect.width, height: expect.height }) : undefined;
    if (want && (v.width !== want.width || v.height !== want.height)) problems.push(`${v.width}x${v.height}, expected ${want.width}x${want.height}`);
    if (v.sample_aspect_ratio && v.sample_aspect_ratio !== '1:1') problems.push(`SAR ${v.sample_aspect_ratio}, expected 1:1`);
    const dar = want ? ratio(want.width, want.height) : v.width && v.height ? ratio(v.width, v.height) : undefined;
    if (dar && v.display_aspect_ratio && v.display_aspect_ratio !== dar) problems.push(`DAR ${v.display_aspect_ratio}, expected ${dar}`);
    set('resolution', problems, `${v.width}x${v.height} SAR ${v.sample_aspect_ratio ?? '1:1'} DAR ${v.display_aspect_ratio ?? dar}${want ? '' : ' (size not given: aspect only)'}`);
  }

  // 5. frame rate
  if (e.kind === 'image') skip('fps', 'an image');
  else if (!v) skip('fps', 'no video stream');
  else if (expect.fps === undefined) skip('fps', 'no frame rate given');
  else {
    const r = parseRate(v.r_frame_rate);
    const avg = parseRate(v.avg_frame_rate);
    set(
      'fps',
      Math.abs(r - expect.fps) > 0.01 || Math.abs(avg - expect.fps) > 0.01 ? [`frame rate ${v.r_frame_rate}/${v.avg_frame_rate}, expected ${expect.fps}`] : [],
      `${v.r_frame_rate} (average ${v.avg_frame_rate})`,
    );
  }

  // 6. duration
  const vDur = Number(v?.duration ?? p?.format.duration ?? 0);
  if (e.kind === 'image') skip('duration', 'an image');
  else if (expect.duration === undefined && !expect.durationRange) skip('duration', 'no length given');
  else {
    const problems: string[] = [];
    const tolerance = (expect.fps ? 1 / expect.fps : 0) + 1e-3;
    if (expect.duration !== undefined && Math.abs(vDur - expect.duration) > tolerance) problems.push(`${vDur.toFixed(3)} s, timeline ${expect.duration.toFixed(3)} s`);
    if (expect.durationRange && (vDur < expect.durationRange.min || vDur > expect.durationRange.max))
      problems.push(`${vDur.toFixed(3)} s outside ${expect.durationRange.min}–${expect.durationRange.max} s`);
    set('duration', problems, `${vDur.toFixed(3)} s${expect.duration !== undefined ? ` (timeline ${expect.duration.toFixed(3)} s)` : ''}`);
  }

  // 8. decode (7. the frame count reads its count)
  const mode = opts.decode ?? 'strict';
  const decodable = !!p && !!v;
  if (mode !== 'none' && decodable) facts.decode = mode === 'qc' ? await qcDecode(file) : await strictDecode(file);
  if (mode === 'none') skip('decode', 'not requested');
  else if (!decodable) skip('decode', 'nothing to decode (no readable video stream)');
  else {
    const d = facts.decode!;
    const problems: string[] = [];
    if (d.code !== 0) problems.push(`exit ${d.code}`);
    if (d.stderr) problems.push(d.stderr.slice(0, 400));
    if (mode === 'qc') {
      if (expect.frames !== undefined && d.videoFrames !== expect.frames) problems.push(`decoded ${d.videoFrames}/${expect.frames}`);
    } else {
      if (!(d.videoFrames > 0)) problems.push('no video frame decoded');
      const silent = d.audioFrames.findIndex((n) => !(n > 0));
      if (silent >= 0) problems.push(`audio stream ${silent + 1} decoded no frame`);
    }
    set('decode', problems, `${d.videoFrames} video frame(s)${d.audioFrames.length ? `, ${d.audioFrames.map((n) => `${n} audio frame(s)`).join(', ')}` : ''} decoded, no errors`);
  }

  // 7. frame count
  if (e.kind === 'image') skip('frames', 'an image');
  else if (!v) skip('frames', 'no video stream');
  else if (expect.frames === undefined) skip('frames', 'no frame count given');
  else {
    const counted = facts.decode ? facts.decode.videoFrames : Number(v.nb_frames ?? 0);
    const how = facts.decode ? 'decoded' : 'in the container header (not decoded)';
    set('frames', counted === expect.frames ? [] : [`${counted} frames ${how}, expected ${expect.frames}`], `${counted} frames ${how}`);
  }

  // 9. audio presence
  const wantAudio = e.audio && (expect.audio ?? 'mix') === 'mix' ? e.audio : null;
  {
    const problems: string[] = [];
    if (!wantAudio) {
      if (audios.length) problems.push(`${audios.length} audio stream(s), expected none${e.audio ? ' (audio: none)' : ` (${e.preset} has no audio)`}`);
    } else if (audios.length !== 1) problems.push(`${audios.length} audio streams, expected 1`);
    else {
      const a = audios[0];
      if (a.codec_name !== wantAudio.codec) problems.push(`audio codec ${a.codec_name}, expected ${wantAudio.codec}`);
      if (wantAudio.profile !== undefined && a.profile !== wantAudio.profile) problems.push(`audio profile ${a.profile ?? 'none'}, expected ${wantAudio.profile}`);
      if (Number(a.sample_rate) !== wantAudio.sampleRate) problems.push(`audio rate ${a.sample_rate}, expected ${wantAudio.sampleRate}`);
      if (a.channels !== wantAudio.channels) problems.push(`channels ${a.channels}, expected ${wantAudio.channels}`);
    }
    if (p)
      set(
        'audio',
        problems,
        wantAudio ? `${audios[0]?.codec_name} ${audios[0]?.profile ?? ''} ${audios[0]?.sample_rate} Hz ${audios[0]?.channels} ch`.replace(/\s+/g, ' ') : 'no audio stream, as expected',
      );
    else skip('audio', 'not probed');
  }

  // 10. stream alignment (the measured sync of a light onset and its sound stays in QC av-measured)
  if (e.kind === 'image') skip('sync', 'an image');
  else if (!v) skip('sync', 'no video stream');
  else {
    const vs = Number(v.start_time ?? 0);
    if (wantAudio && audios.length === 1) {
      const a = audios[0];
      const as = Number(a.start_time ?? 0);
      const diff = Math.abs(vDur - Number(a.duration ?? 0));
      set(
        'sync',
        Math.abs(vs) < 0.001 && Math.abs(as) < 0.03 && diff <= 0.05 ? [] : [`start v=${vs} a=${as}; durations v=${vDur} a=${a.duration}`],
        `start video ${vs.toFixed(3)} s / audio ${as.toFixed(3)} s; durations differ by ${(diff * 1000).toFixed(0)} ms`,
      );
    } else if (wantAudio) skip('sync', 'no single audio stream to align');
    else set('sync', Math.abs(vs) < 0.001 ? [] : [`video starts at ${vs} s`], `video starts at ${vs.toFixed(3)} s; no audio`);
  }

  // 11. colour tags (the matrix itself is not in the tags: legacy and bt709@1.0.0 carry the same ones)
  const pipeline = expect.color ?? 'legacy';
  if (!e.colour) skip('colour', `${e.preset} writes no colour tags`);
  else if (!v) skip('colour', 'no video stream');
  else {
    const c = e.colour;
    const problems: string[] = [];
    if (v.color_space !== c.space) problems.push(`matrix tag ${v.color_space ?? 'none'}, expected ${c.space}`);
    if (v.color_primaries !== c.primaries) problems.push(`primaries ${v.color_primaries ?? 'none'}, expected ${c.primaries}`);
    if (v.color_transfer !== c.transfer) problems.push(`transfer ${v.color_transfer ?? 'none'}, expected ${c.transfer}`);
    if (c.range !== null && v.color_range !== c.range) problems.push(`range ${v.color_range ?? 'none'}, expected ${c.range}`);
    const note = pipeline === 'legacy' ? 'legacy pipeline; matrix not verifiable from tags' : `${pipeline} pipeline; pixel matrix not verifiable from the file`;
    set('colour', problems.length ? [...problems, note] : [], `tags ${v.color_space}/${v.color_primaries}/${v.color_transfer}, range ${v.color_range}; ${note}`);
  }

  // 12. metadata tags
  if (!p) skip('metadata', 'not probed');
  else if (!e.comment && !expect.tags) skip('metadata', `${e.preset} needs no metadata`);
  else {
    const tags = facts.format?.tags ?? {};
    const problems: string[] = [];
    if (e.comment && !tags.comment) problems.push('no comment tag');
    for (const [k, want] of Object.entries(expect.tags ?? {}))
      if (tags[k] !== want) problems.push(`tag ${k} is ${tags[k] === undefined ? 'missing' : JSON.stringify(tags[k])}, expected ${JSON.stringify(want)}`);
    const opted = Object.keys(expect.tags ?? {});
    set('metadata', problems, `${e.comment ? `comment "${tags.comment}"` : 'no comment needed'}; ${opted.length ? `${opted.length} opted-in tag(s) as recorded` : 'no opted-in tags (sidecar only)'}`);
  }

  // 13. playback: the rules a player depends on and a full decode; a person confirms real playback
  {
    const rules: VideoCheckId[] = ['container', 'faststart', 'codec', 'resolution', 'decode'];
    const bad = rules.filter((id) => checks.get(id)?.status === 'fail');
    if (bad.length) set('playback', [`fails ${bad.join(', ')}`], '');
    else if (checks.get('decode')?.status !== 'pass') skip('playback', 'needs a full decode');
    else set('playback', [], 'automated part only: brand, faststart, profile and level, pixel format and a full decode; real playback on a device is confirmed by a person');
  }

  // 14. integrity: a pass needs a recorded value; a hash computed with nothing to compare it with is a fact, not a pass
  if (expect.sha256 !== undefined || opts.hash) {
    facts.sha256 = await sha256Of(file);
    if (expect.sha256 !== undefined) set('integrity', facts.sha256 === expect.sha256 ? [] : [`sha256 ${facts.sha256}, expected ${expect.sha256}`], `sha256 ${facts.sha256} as recorded`);
    else skip('integrity', `sha256 ${facts.sha256} computed; no recorded value to compare it with`);
  } else skip('integrity', 'no recorded SHA-256 given');

  return finish();
}

/** The one-line summary a run record keeps (HistoryEntry.output.validation). */
export function validationSummary(v: VideoValidation): { ok: boolean; at: string; version: string; failed: string[] } {
  return { ok: v.ok, at: v.at, version: v.version, failed: [...v.failed] };
}

/** The failed checks with their details, for an error message. */
export function validationProblems(v: VideoValidation): string {
  return v.checks
    .filter((c) => c.status === 'fail')
    .map((c) => `${c.id}: ${c.detail}`)
    .join('; ');
}
