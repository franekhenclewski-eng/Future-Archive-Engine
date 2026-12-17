// ffmpeg capabilities (src/lib/media/capabilities.ts): the encoders, filters and muxers of real ffmpeg 6.1.1 listings
// (tests/fixtures/ffmpeg-6.1.1, captured from the Ubuntu 24.04 package), legends never taken for names, and
// ffmpegCapabilities() run against a stand-in executable that prints those listings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegCapabilities, hasCapability, parseCapabilities, parseEncoders, parseFilters, parseMuxers } from '../src/lib/media/capabilities.js';
import { ffmpegNeeds } from '../src/pipeline/preflight.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'ffmpeg-6.1.1');
const listing = (what: 'encoders' | 'filters' | 'muxers') => fs.readFileSync(path.join(FIXTURES, `${what}.txt`), 'utf8');

describe('ffmpeg 6.1.1 listings', () => {
  it('reads every encoder row and no legend row', () => {
    const names = parseEncoders(listing('encoders'));
    // 233 lines: "Encoders:", 8 legend lines, the dashes, 223 encoders
    expect(names).toHaveLength(223);
    for (const n of ['libx264', 'libx265', 'png', 'prores_ks', 'aac', 'pcm_s16le', 'mjpeg']) expect(names).toContain(n);
    for (const legend of ['=', 'Video', 'Audio', 'Encoders:']) expect(names).not.toContain(legend);
    expect(new Set(names).size).toBe(names.length);
  });

  it('reads every filter row (including sources and sinks) and no legend row', () => {
    const names = parseFilters(listing('filters'));
    // 563 lines: "Filters:", 7 legend lines, 555 filters
    expect(names).toHaveLength(555);
    for (const n of ['ebur128', 'astats', 'rubberband', 'flite', 'ass', 'subtitles', 'blackdetect', 'signalstats', 'xfade', 'showwavespic', 'atempo']) expect(names).toContain(n);
    for (const legend of ['=', 'A', 'V', 'N', '|']) expect(names).not.toContain(legend);
  });

  it('reads every muxer and no legend row', () => {
    const names = parseMuxers(listing('muxers'));
    // 190 lines: "File formats:", 2 legend lines, the dashes, 186 muxer rows; three rows name two (sdl,sdl2 …)
    expect(names).toHaveLength(189);
    for (const n of ['mp4', 'mov', 'image2', 'null', 'matroska', 'wav', 'sdl2', 'ssegment', 'v4l2']) expect(names).toContain(n);
    expect(names).not.toContain('=');
  });

  it('has everything a run of this pipeline needs, with every provider and every opt-in output', () => {
    const caps = parseCapabilities({ encoders: listing('encoders'), filters: listing('filters'), muxers: listing('muxers') });
    const needs = ['flite', 'kokoro', 'file'].flatMap((provider) => ffmpegNeeds({ provider, audio: 'mix', pitch: true, outputs: { master: true, hevc: true } }));
    for (const n of ['libx264', 'mp4', 'flite', 'rubberband', 'atempo', 'ebur128', 'aac', 'prores_ks', 'mov', 'libx265', 'mjpeg', 'image2', 'png']) expect(needs.map((x) => x.name)).toContain(n);
    for (const n of needs) expect(hasCapability(caps, n.kind, n.name), `${n.kind} ${n.name}`).toBe(true);
    // a kind is a kind: libx264 is no filter, xfade no encoder
    expect(hasCapability(caps, 'filter', 'libx264')).toBe(false);
    expect(hasCapability(caps, 'encoder', 'xfade')).toBe(false);
  });
});

describe('listing rows', () => {
  it('keeps only muxing rows of a -formats listing and splits comma-separated names', () => {
    const formats = [
      'File formats:',
      ' D. = Demuxing supported',
      ' .E = Muxing supported',
      ' --',
      ' D  aa              Audible AA format files',
      ' DE mov,mp4,m4a     QuickTime / MOV',
      '  E ipod            iPod H.264 MP4',
    ].join('\n');
    expect(parseMuxers(formats)).toEqual(['mov', 'mp4', 'm4a', 'ipod']);
  });

  it('reads nothing from empty or foreign text', () => {
    expect(parseEncoders('')).toEqual([]);
    expect(parseFilters('Unrecognized option -filters')).toEqual([]);
    expect(parseMuxers('')).toEqual([]);
  });
});

describe('ffmpegCapabilities', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-caps-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('runs the given ffmpeg once per binary and parses its listings', async () => {
    const count = path.join(dir, 'count');
    const bin = path.join(dir, 'ffmpeg-stub');
    fs.writeFileSync(
      bin,
      `#!/bin/sh\necho x >> '${count}'\ncase "$2" in\n  -encoders) cat '${path.join(FIXTURES, 'encoders.txt')}' ;;\n  -filters) cat '${path.join(FIXTURES, 'filters.txt')}' ;;\n  -muxers) cat '${path.join(FIXTURES, 'muxers.txt')}' ;;\nesac\n`,
      { mode: 0o755 },
    );
    const caps = await ffmpegCapabilities(bin);
    expect(caps.encoders.has('libx264')).toBe(true);
    expect(caps.filters.has('ebur128')).toBe(true);
    expect(caps.muxers.has('mp4')).toBe(true);
    expect(await ffmpegCapabilities(bin)).toBe(caps);
    expect(fs.readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('fails when ffmpeg cannot be started, and tries again next time', async () => {
    const missing = path.join(dir, 'no-such-ffmpeg');
    await expect(ffmpegCapabilities(missing)).rejects.toThrow(/ENOENT/);
    fs.writeFileSync(missing, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const caps = await ffmpegCapabilities(missing);
    expect(caps.encoders.size + caps.filters.size + caps.muxers.size).toBe(0);
  });
});
