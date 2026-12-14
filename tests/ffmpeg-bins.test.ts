// Which ffmpeg runs (src/lib/media/ffmpeg.ts): FAE_FFMPEG / FAE_FFPROBE, read on every call, switch every use; no code
// starts `ffmpeg` or `ffprobe` by name; the encoder's build (version, configuration hash, licence) is recorded.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encoderInfo, ffmpegBin, ffmpegLicense, ffprobeBin, parseEncoderInfo, run, toolBin } from '../src/lib/media/ffmpeg.js';

const REPO = path.join(import.meta.dirname, '..');
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
afterEach(() => vi.unstubAllEnvs());

/** every .ts file under src/ */
const sources = (dir = path.join(REPO, 'src')): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? sources(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));

// what `ffmpeg -buildconf` prints for the Ubuntu 24.04 package (abridged)
const UBUNTU = `  configuration:
    --prefix=/usr
    --enable-gpl
    --enable-libx264
    --enable-libx265
    --enable-shared`;

describe('ffmpeg binaries', () => {
  it('uses FAE_FFMPEG / FAE_FFPROBE when set (read on every call), else the names on PATH', () => {
    vi.stubEnv('FAE_FFMPEG', '');
    vi.stubEnv('FAE_FFPROBE', '  ');
    expect([ffmpegBin(), ffprobeBin()]).toEqual(['ffmpeg', 'ffprobe']);
    vi.stubEnv('FAE_FFMPEG', '/opt/ffmpeg/bin/ffmpeg');
    vi.stubEnv('FAE_FFPROBE', '/opt/ffmpeg/bin/ffprobe');
    expect([ffmpegBin(), ffprobeBin()]).toEqual(['/opt/ffmpeg/bin/ffmpeg', '/opt/ffmpeg/bin/ffprobe']);
    expect([toolBin('ffmpeg'), toolBin('ffprobe'), toolBin('blender')]).toEqual(['/opt/ffmpeg/bin/ffmpeg', '/opt/ffmpeg/bin/ffprobe', 'blender']);
  });

  it.skipIf(process.platform === 'win32')('starts the configured binary for run("ffmpeg")', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-ffmpeg-bin-'));
    try {
      const fake = path.join(dir, 'fake-ffmpeg');
      fs.writeFileSync(fake, '#!/bin/sh\necho "fake ffmpeg $*"\n', { mode: 0o755 });
      vi.stubEnv('FAE_FFMPEG', fake);
      expect((await run('ffmpeg', ['-version'])).stdout.trim()).toBe('fake ffmpeg -version');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is started by name nowhere outside lib/media/ffmpeg.ts (every call site resolves the binary)', () => {
    const direct = /\b(spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`](ffmpeg|ffprobe)\b/;
    const offenders = sources()
      .filter((f) => !f.endsWith(path.join('lib', 'media', 'ffmpeg.ts')))
      .filter((f) => direct.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(REPO, f));
    expect(offenders).toEqual([]);
  });
});

describe('encoder provenance', () => {
  it('reads the licence from the build configuration', () => {
    expect(ffmpegLicense(UBUNTU)).toBe('GPL-2.0-or-later');
    expect(ffmpegLicense(`${UBUNTU}\n    --enable-version3`)).toBe('GPL-3.0-or-later');
    expect(ffmpegLicense(`${UBUNTU}\n    --enable-nonfree`)).toBe('nonfree (unredistributable)');
    expect(ffmpegLicense('  configuration:\n    --enable-shared')).toBe('LGPL-2.1-or-later');
    expect(ffmpegLicense('  configuration:\n    --enable-gpl-not-really')).toBe('LGPL-2.1-or-later');
  });

  it('records version line, configuration hash and flags, and no local directory', () => {
    const bin = path.join(os.homedir(), 'tools', 'ffmpeg');
    const info = parseEncoderInfo(bin, 'ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers\nbuilt with gcc 13', UBUNTU);
    expect(info).toMatchObject({ version: 'ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers', gpl: true, nonfree: false, license: 'GPL-2.0-or-later' });
    expect(info.buildconfHash).toMatch(/^[0-9a-f]{16}$/);
    expect(parseEncoderInfo(bin, 'x', `${UBUNTU}\n    --enable-libfdk-aac`).buildconfHash).not.toBe(info.buildconfHash);
    expect(info.path).not.toContain(os.homedir());
  });

  it.skipIf(!HAS_FFMPEG)('describes the ffmpeg of this machine (once per binary)', async () => {
    const info = await encoderInfo();
    expect(info.version).toMatch(/^ffmpeg version /);
    expect(info.license).toEqual(info.nonfree ? 'nonfree (unredistributable)' : info.gpl ? expect.stringMatching(/^GPL-/) : expect.stringMatching(/^LGPL-/));
    expect(await encoderInfo()).toBe(info);
  });
});
