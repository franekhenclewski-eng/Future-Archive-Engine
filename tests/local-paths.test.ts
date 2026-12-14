// Committed records name no local directory (docs/security/PUBLIC_REPOSITORY_SECURITY.md, finding 19): the checkout is
// written as `.`, an output directory outside it as `$FAE_OUTPUT_DIR`, the home directory as `~` (src/core/paths.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { localPlaces, paths, recordedPath, resolveRecordedPath, withoutLocalPaths, type LocalPlaces } from '../src/core/paths.js';

// The home directory is the generic container user's: tests/repo-hygiene.test.ts refuses any other home path in git.
/** a checkout outside the home directory, its output inside it */
const plain: LocalPlaces = { root: '/srv/fae', output: '/srv/fae/output', home: '/home/user' };
/** a checkout inside the home directory, the output on another disk */
const nested: LocalPlaces = { root: '/home/user/code/fae', output: '/mnt/renders/fae-out', home: '/home/user' };

describe('withoutLocalPaths', () => {
  it('writes the checkout as `.`, wherever it appears in a tool message', () => {
    const ffmpeg = [
      "[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file '/srv/fae/assets/fonts/Inter-Medium.otf'",
      "[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file '/srv/fae/assets/fonts/JetBrainsMono-Regular.ttf'",
    ].join('\n');
    expect(withoutLocalPaths(ffmpeg, plain)).toBe(
      [
        "[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file './assets/fonts/Inter-Medium.otf'",
        "[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file './assets/fonts/JetBrainsMono-Regular.ttf'",
      ].join('\n'),
    );
    expect(withoutLocalPaths("ENOENT: no such file or directory, open '/srv/fae/output/x/edit/film.ass'", plain)).toBe("ENOENT: no such file or directory, open './output/x/edit/film.ass'");
    expect(withoutLocalPaths('/srv/fae/output/x/S01.mp4: Invalid data found', plain)).toBe('./output/x/S01.mp4: Invalid data found');
    expect(withoutLocalPaths('cwd /srv/fae', plain)).toBe('cwd .');
    expect(withoutLocalPaths('/srv/fae', plain)).toBe('.');
    expect(withoutLocalPaths('ran in /srv/fae.', plain)).toBe('ran in ..');
    expect(withoutLocalPaths('at render (file:///srv/fae/src/x.ts:3:1)', plain)).toBe('at render (file://./src/x.ts:3:1)');
    expect(withoutLocalPaths('blender --python=/srv/fae/src/engines/cycles/blender/x.py', plain)).toBe('blender --python=./src/engines/cycles/blender/x.py');
  });

  it('writes an output directory outside the checkout as $FAE_OUTPUT_DIR, one inside it as part of the checkout', () => {
    expect(withoutLocalPaths("Error opening input file '/mnt/renders/fae-out/x/final/x.mp4'", nested)).toBe("Error opening input file '$FAE_OUTPUT_DIR/x/final/x.mp4'");
    expect(withoutLocalPaths('/srv/fae/output/x/final/x.mp4', plain)).toBe('./output/x/final/x.mp4');
  });

  it('writes the home directory as ~', () => {
    expect(withoutLocalPaths('cannot read /home/user/.cache/fae/model.onnx', plain)).toBe('cannot read ~/.cache/fae/model.onnx');
    expect(withoutLocalPaths('HOME=/home/user', plain)).toBe('HOME=~');
  });

  it('prefers the longest match: a path in a checkout inside the home directory is ./..., never ~/...', () => {
    expect(withoutLocalPaths("'/home/user/code/fae/assets/fonts/Inter-Medium.otf' and /home/user/Downloads/x.otf", nested)).toBe("'./assets/fonts/Inter-Medium.otf' and ~/Downloads/x.otf");
    // the checkout's sibling is no part of it: under the home directory, so ~/...
    expect(withoutLocalPaths('/home/user/code/fae-other/x', nested)).toBe('~/code/fae-other/x');
  });

  it('never matches a partial name: <root>-other, <root>2 or <root>.bak are other directories', () => {
    for (const s of ['/srv/fae-other/x', '/srv/fae2/x', '/srv/fae.bak/x', '/srv/faeX', '/home/user2', '/mnt/srv/fae/x', 'x/srv/fae/y']) expect(withoutLocalPaths(s, plain), s).toBe(s);
  });

  it('leaves Windows-style paths, other absolute paths and text without paths untouched', () => {
    for (const s of ['D:\\work\\fae\\assets\\fonts\\Inter-Medium.otf', '/usr/bin/ffmpeg exited 234', '/tmp/fae-run-x/S01.mp4', 'quality control failed', ''])
      expect(withoutLocalPaths(s, plain), s).toBe(s);
  });

  it('ignores a home directory that is the filesystem root, and a missing one', () => {
    expect(withoutLocalPaths('/var/log/x and /srv/fae/y', { root: '/srv/fae', home: '/' })).toBe('/var/log/x and ./y');
    expect(withoutLocalPaths('/var/log/x and /srv/fae/y', { root: '/srv/fae', home: '' })).toBe('/var/log/x and ./y');
  });

  it('writes the checkout as `.` when it is also the home directory', () => {
    expect(withoutLocalPaths('/home/user/assets/x.otf', { root: '/home/user', home: '/home/user/' })).toBe('./assets/x.otf');
  });

  it('knows a directory by both spellings when it is reached through a link (a tool may print the resolved one)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-local-paths-'));
    try {
      const real = path.join(dir, 'checkout');
      const link = path.join(dir, 'link');
      fs.mkdirSync(real);
      fs.symlinkSync(real, link);
      const places = { root: link, home: '/home/user' };
      expect(withoutLocalPaths(`'${link}/a.otf' '${fs.realpathSync.native(real)}/b.otf'`, places)).toBe("'./a.otf' './b.otf'");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses this checkout, its output directory and this home directory by default', () => {
    expect(localPlaces()).toEqual({ root: paths.root, output: paths.output, home: os.homedir() });
    expect(withoutLocalPaths(`Loading font file '${path.join(paths.root, 'assets', 'fonts', 'Inter-Medium.otf')}'`)).toBe(
      `Loading font file '.${path.sep}${path.join('assets', 'fonts', 'Inter-Medium.otf')}'`,
    );
    expect(withoutLocalPaths(`error in ${paths.root}`)).not.toContain(paths.root);
  });
});

describe('recordedPath and resolveRecordedPath', () => {
  it('keeps a file in the checkout repository-relative, as records always had it', () => {
    expect(recordedPath('/srv/fae/output/x/final/x.draft.mp4', plain)).toBe('output/x/final/x.draft.mp4');
    expect(resolveRecordedPath('output/x/final/x.draft.mp4', plain)).toBe('/srv/fae/output/x/final/x.draft.mp4');
  });

  it('names a file in an output directory outside the checkout through $FAE_OUTPUT_DIR, and resolves it back', () => {
    const file = '/mnt/renders/fae-out/x/final/x.draft.mp4';
    expect(recordedPath(file, nested)).toBe('$FAE_OUTPUT_DIR/x/final/x.draft.mp4');
    expect(resolveRecordedPath(recordedPath(file, nested), nested)).toBe(file);
    // the same record read where the output directory is elsewhere: found there
    expect(resolveRecordedPath('$FAE_OUTPUT_DIR/x/final/x.draft.mp4', { ...nested, output: '/data/out' })).toBe('/data/out/x/final/x.draft.mp4');
  });

  it('names a file elsewhere in the home directory through ~, and resolves it back', () => {
    const file = '/home/user/films/x.mp4';
    expect(recordedPath(file, plain)).toBe('~/films/x.mp4');
    expect(resolveRecordedPath('~/films/x.mp4', plain)).toBe(file);
  });

  it('resolves `./` and absolute paths of older records as they are', () => {
    expect(resolveRecordedPath('./output/x.mp4', plain)).toBe('/srv/fae/output/x.mp4');
    expect(resolveRecordedPath('/tmp/x.mp4', plain)).toBe('/tmp/x.mp4');
  });
});
