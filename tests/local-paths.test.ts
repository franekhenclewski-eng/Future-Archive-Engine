// Committed records name no local directory (docs/security/PUBLIC_REPOSITORY_SECURITY.md, finding 19): the checkout is
// written as `.`, an output directory outside it as `$FAE_OUTPUT_DIR`, the home directory as `~` (src/core/paths.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ELISION, headAndTail, localPlaces, outputTail, paths, recordedPath, resolveRecordedPath, withoutLocalPaths, type LocalPlaces } from '../src/core/paths.js';
import { run } from '../src/lib/media/ffmpeg.js';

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
    // whitespace on either side is a boundary: BEFORE and AFTER are String.raw, so `\s` reaches the RegExp as `\s`
    expect(withoutLocalPaths('cwd /srv/fae then\t/home/user exited', plain)).toBe('cwd . then\t~ exited');
    // so are a backtick and a bracket: `\x60`, `\[` and `\]` are escapes inside the class, and `\]` does not close it
    expect(withoutLocalPaths('ran `/srv/fae/bin/x` in [/home/user] and ]/home/user/y', plain)).toBe('ran `./bin/x` in [~] and ]~/y');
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

  it('rewrites a directory before the punctuation that ends a sentence: `.)`, `!`, `?`, an ellipsis, a full stop and a quote', () => {
    expect(withoutLocalPaths('(it ran in /srv/fae.) Then /home/user!', plain)).toBe('(it ran in ..) Then ~!');
    expect(withoutLocalPaths('in /home/user? or /srv/fae... or /home/user... next', plain)).toBe('in ~? or .... or ~... next');
    expect(withoutLocalPaths(`said "in /srv/fae." and 'in /home/user.' and \`/home/user!\``, plain)).toBe(`said "in .." and 'in ~.' and \`~!\``);
    expect(withoutLocalPaths('[/home/user.] {/srv/fae?} </home/user!>\n/srv/fae!?\n', plain)).toBe('[~.] {.?} <~!>\n.!?\n');
    // punctuation followed by more of a name is part of another directory's name
    for (const s of ['/srv/fae!x', '/srv/fae?x/y', '/home/user..x', '/home/user.bak.', '/srv/fae.d!']) expect(withoutLocalPaths(s, plain), s).toBe(s);
  });

  it('rewrites a directory before sentence punctuation that `,`, `;`, `:` or `|` follows (messages joined with `; `)', () => {
    // errors joined without a space before the separator, as `errors.join('; ')` does with messages that end a sentence
    expect(withoutLocalPaths(['cannot write /srv/fae.', 'no space left in /home/user!', 'done'].join('; '), plain)).toBe('cannot write ..; no space left in ~!; done');
    expect(withoutLocalPaths('/home/user., /srv/fae!: /home/user?| /srv/fae...;', plain)).toBe('~., .!: ~?| ....;');
    // still other names: a letter, digit or another extension after the punctuation
    for (const s of ['/srv/fae.bak', '/srv/fae!x', '/home/user2', '/srv/fae.tar.gz', '/home/user.d,', '/srv/fae.x;']) expect(withoutLocalPaths(s, plain), s).toBe(s);
  });

  it('rewrites a directory next to a colour code (ESC): Playwright colours the lines of a call log', () => {
    // a browser launch failure as Playwright reports it with colours on (TERM names a colour terminal, also piped, or
    // FORCE_COLOR): the browser's own error lines appear plain under "Browser logs" and dimmed under "Call log"
    const launch = [
      'browserType.launch: Target page, context or browser has been closed',
      'Browser logs:',
      '[pid=7908][err] cannot write /home/user',
      'Call log:',
      '\x1b[2m  - [pid=7908][err] cannot write /home/user\x1b[22m',
      '\x1b[2m  - [pid=7908][err] /srv/fae.\x1b[22m',
      '',
    ].join('\n');
    expect(withoutLocalPaths(launch, plain)).toBe(
      [
        'browserType.launch: Target page, context or browser has been closed',
        'Browser logs:',
        '[pid=7908][err] cannot write ~',
        'Call log:',
        '\x1b[2m  - [pid=7908][err] cannot write ~\x1b[22m',
        '\x1b[2m  - [pid=7908][err] ..\x1b[22m',
        '',
      ].join('\n'),
    );
    // a path right after a colour code, as a coloured `<path>: <error>` line starts
    expect(withoutLocalPaths('\x1b[1;31m/home/user/x.mp4: No such file or directory\x1b[0m', plain)).toBe('\x1b[1;31m~/x.mp4: No such file or directory\x1b[0m');
    expect(withoutLocalPaths('\x1b[0;33m/srv/fae\x1b[0m', plain)).toBe('\x1b[0;33m.\x1b[0m');
    // other names stay
    for (const s of ['\x1b[1m/srv/fae2\x1b[0m', '\x1b[1m/srv/fae.bak\x1b[0m', '\x1b[1mx/srv/fae\x1b[0m']) expect(withoutLocalPaths(s, plain), JSON.stringify(s)).toBe(s);
  });

  // FU-2 (c): BEFORE allowed only digits, `;` and `?` in a colour code, so one with colon sub-parameters (256-colour and
  // true-colour codes in their ITU T.416 form) left the home directory after it in a committed record
  it('rewrites a directory next to a colour code with colon sub-parameters (ESC[38:5:196m, ESC[38:2::255:0:0m)', () => {
    for (const sgr of ['\x1b[38:5:196m', '\x1b[38:2::255:0:0m', '\x1b[1;38:2:0:255:0:0m', '\x1b[4:3m']) {
      expect(withoutLocalPaths(`${sgr}/home/user/x.mp4: No such file or directory\x1b[39m`, plain), JSON.stringify(sgr)).toBe(`${sgr}~/x.mp4: No such file or directory\x1b[39m`);
      expect(withoutLocalPaths(`cannot write ${sgr}/home/user${sgr} in ${sgr}/srv/fae.${sgr}`, plain), JSON.stringify(sgr)).toBe(`cannot write ${sgr}~${sgr} in ${sgr}..${sgr}`);
      // other names stay
      for (const s of [`${sgr}/srv/fae2`, `${sgr}/home/user.bak`, `${sgr}x/home/user`, `${sgr}/mnt/home/user`]) expect(withoutLocalPaths(s, plain), JSON.stringify(s)).toBe(s);
    }
    // what is not a whole colour code before the path is no boundary: no final letter, text after it, no ESC
    for (const s of ['\x1b[38:5:196/home/user', '\x1b[38:5:196m-/home/user', 'x[38:5:196m/home/user']) expect(withoutLocalPaths(s, plain), JSON.stringify(s)).toBe(s);
  });

  it('leaves Windows-style paths, other absolute paths and text without paths untouched', () => {
    for (const s of ['D:\\work\\fae\\assets\\fonts\\Inter-Medium.otf', '/usr/bin/ffmpeg exited 234', '/tmp/fae-run-x/S01.mp4', 'quality control failed', ''])
      expect(withoutLocalPaths(s, plain), s).toBe(s);
  });

  it('ignores a home directory that is the filesystem root, and a missing one', () => {
    expect(withoutLocalPaths('/var/log/x and /srv/fae/y', { root: '/srv/fae', home: '/' })).toBe('/var/log/x and ./y');
    expect(withoutLocalPaths('/var/log/x and /srv/fae/y', { root: '/srv/fae', home: '' })).toBe('/var/log/x and ./y');
  });

  it('never rewrites the filesystem root alone, however the home directory names it (`/.`, `/tmp/..`, a link to `/`)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-local-paths-'));
    const link = path.join(dir, 'root-link');
    try {
      fs.symlinkSync(path.parse(dir).root, link);
      for (const home of ['/.', '//.', '/tmp/..', link]) expect(withoutLocalPaths('a / b, /: c and /var/log/x in /srv/fae', { root: '/srv/fae', home }), home).toBe('a / b, /: c and /var/log/x in .');
      // the link itself is the home directory as HOME names it
      expect(withoutLocalPaths(`${link}/x`, { root: '/srv/fae', home: link })).toBe('~/x');
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
    // HOME and the user database name one home directory here, whatever this machine's HOME is: the test below covers
    // HOME empty, `/` or naming another directory
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue('/home/user');
    const userInfo = vi.spyOn(os, 'userInfo').mockImplementation(() => ({ uid: 1000, gid: 1000, username: 'user', homedir: '/home/user', shell: '/bin/sh' }));
    try {
      expect(localPlaces()).toEqual({ root: paths.root, output: paths.output, home: '/home/user' });
      expect(withoutLocalPaths(`Loading font file '${path.join(paths.root, 'assets', 'fonts', 'Inter-Medium.otf')}'`)).toBe(
        `Loading font file '.${path.sep}${path.join('assets', 'fonts', 'Inter-Medium.otf')}'`,
      );
      expect(withoutLocalPaths(`error in ${paths.root}`)).not.toContain(paths.root);
    } finally {
      homedir.mockRestore();
      userInfo.mockRestore();
    }
  });

  it('works where the system knows no home directory (os.homedir() throws: HOME unset, a user with no passwd entry)', () => {
    const homedir = vi.spyOn(os, 'homedir').mockImplementation(() => {
      throw new Error('A system error occurred: uv_os_homedir returned ENOENT (no such file or directory)');
    });
    // no passwd entry: the user database knows no home directory either
    const userInfo = vi.spyOn(os, 'userInfo').mockImplementation(() => {
      throw new Error('A system error occurred: uv_os_get_passwd returned ENOENT (no such file or directory)');
    });
    try {
      expect(localPlaces()).toEqual({ root: paths.root, output: paths.output, home: undefined });
      expect(withoutLocalPaths(`open '${path.join(paths.root, 'x.ass')}'`)).toBe(`open '.${path.sep}x.ass'`);
      expect(recordedPath(path.join(paths.root, 'output', 'x.mp4'))).toBe(path.join('output', 'x.mp4'));
    } finally {
      homedir.mockRestore();
      userInfo.mockRestore();
    }
  });

  it("writes the user database's home directory as ~ when HOME is empty, the filesystem root or another directory", () => {
    // HOME as os.homedir() returns it, and the home directory of the user database (os.userInfo().homedir)
    const withHome = (home: string, user: string | Error, check: () => void) => {
      const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home);
      const userInfo = vi.spyOn(os, 'userInfo').mockImplementation(() => {
        if (user instanceof Error) throw user;
        return { uid: 1000, gid: 1000, username: 'user', homedir: user, shell: '/bin/sh' };
      });
      try {
        check();
      } finally {
        homedir.mockRestore();
        userInfo.mockRestore();
      }
    };
    for (const home of ['', '/', '//', '/.', '/tmp/..', 'relative/dir'])
      withHome(home, '/home/user', () => {
        expect(localPlaces().home, JSON.stringify(home)).toBe('/home/user');
        expect(withoutLocalPaths('cannot open /home/user/x.onnx')).toBe('cannot open ~/x.onnx');
        // ~/… in a record is read back from the home directory the record was written with
        expect(recordedPath('/home/user/films/x.mp4')).toBe('~/films/x.mp4');
        expect(resolveRecordedPath('~/films/x.mp4')).toBe('/home/user/films/x.mp4');
      });
    // HOME names another directory: both are written ~, and ~/… is still read back from HOME
    withHome('/home/runner', '/home/user', () => {
      expect(localPlaces()).toMatchObject({ home: '/home/runner', userHome: '/home/user' });
      expect(withoutLocalPaths('cannot open /home/user/x.onnx or /home/runner/y.onnx')).toBe('cannot open ~/x.onnx or ~/y.onnx');
      expect(resolveRecordedPath('~/films/x.mp4')).toBe('/home/runner/films/x.mp4');
    });
    // the same directory twice is one home directory
    withHome('/home/user', '/home/user', () => expect(localPlaces()).toEqual({ root: paths.root, output: paths.output, home: '/home/user' }));
    // no passwd entry: HOME alone
    withHome('/home/user', new Error('uv_os_get_passwd returned ENOENT'), () => {
      expect(localPlaces()).toEqual({ root: paths.root, output: paths.output, home: '/home/user' });
      expect(withoutLocalPaths('cannot open /home/user/x.onnx')).toBe('cannot open ~/x.onnx');
    });
    // neither is usable: no home directory, and nothing is written ~
    withHome('/', '/', () => {
      expect(localPlaces().home).toBeUndefined();
      expect(withoutLocalPaths('cannot open /var/x.onnx')).toBe('cannot open /var/x.onnx');
    });
  });
});

describe('outputTail: the end of a tool output, never starting inside a line (a path cut in two is not recognised)', () => {
  it('keeps text within the limit whole', () => {
    expect(outputTail('a\nb', 3)).toBe('a\nb');
    expect(outputTail('', 3)).toBe('');
  });

  it('starts at the first whole line of the tail', () => {
    expect(outputTail("open '/srv/fae/a.otf'\nopen '/srv/fae/b.otf'\ndone", 30)).toBe("open '/srv/fae/b.otf'\ndone");
    // the cut falls right after a line break: the tail is whole lines already
    expect(outputTail('line one\nline two', 8)).toBe('line two');
  });

  it('with the separator the lines were joined with', () => {
    expect(outputTail("Error: cannot read '/srv/fae/a.blend' | Traceback | exit", 20, ' | ')).toBe('Traceback | exit');
  });

  it('one line longer than the limit: from its next word; no word boundary at all: nothing', () => {
    expect(outputTail("x '/srv/fae/a.otf' failed", 15)).toBe('failed');
    expect(outputTail('/srv/fae/assets/fonts/a.otf', 10)).toBe('');
  });

  it('a long ffmpeg stderr: a path where the cut falls is dropped, the whole lines after it are written `.`', async () => {
    const prefix = "[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file '";
    const font = `${prefix}${path.join(paths.root, 'assets', 'fonts', 'Inter-Medium.otf')}'\n`;
    // ffmpeg's tail (3000 characters) would start 6 characters into the checkout path of the second line
    const cut = prefix.length + 6;
    const filler = `${'x'.repeat(3000 + cut - 2 * font.length - 1)}\n`;
    const stderr = font + font + font + filler;
    expect(stderr.length - 3000).toBe(font.length + cut);
    const e = await run('sh', ['-c', 'cat >&2; exit 3'], { input: stderr }).then(
      () => undefined,
      (err: Error) => err,
    );
    expect(e?.message.startsWith('sh exited 3\n')).toBe(true);
    const recorded = withoutLocalPaths(e!.message);
    expect(recorded).not.toContain(paths.root.slice(6));
    expect(recorded).toBe(`sh exited 3\n${prefix}.${path.sep}${path.join('assets', 'fonts', 'Inter-Medium.otf')}'\n${filler}`);
  });
});

/**
 * X19 O6: a failed attempt's message is kept in bounded records (the attempt's log line, events.jsonl, the failed-frame
 * record, the render report). They kept its first 500 characters; a Blender failure ends with its exception, after a
 * traceback, so the exception was lost. The X19 R2g message, with the checkout at /srv/fae.
 */
describe('headAndTail: the start and the end of a long message, never cut inside a word', () => {
  const script = '/srv/build/future-archive-engine/.claude/worktrees/part6-x19/src/engines/cycles/blender/render_contract.py';
  const r2g = [
    'blender failed for S01 (exit 1): Blender 5.0.1 (hash a3db93c5b259 built 2025-12-16 01:30:59)',
    'Traceback (most recent call last):',
    `  File "${script}", line 702, in <module>`,
    '    main()',
    `  File "${script}", line 669, in main`,
    '    for f in (only if only is not None else range(n)):',
    '                                            ^^^^^^^^',
    "TypeError: 'str' object cannot be interpreted as an integer",
    '',
    `Error: script failed, file: '${script}', exiting.`,
    '',
    'Blender quit',
  ].join(' | ');

  it('keeps text within the limit whole', () => {
    expect(headAndTail('short', 500)).toBe('short');
    expect(headAndTail(r2g, r2g.length)).toBe(r2g);
  });

  it('a Blender failure: what failed and its exception line, within the limit', () => {
    expect(r2g.length).toBeGreaterThan(700);
    expect(r2g.length - r2g.indexOf('TypeError')).toBe(229); // as in X19's jobs.json
    expect(r2g.slice(0, 500), 'the first 500 characters lose the exception').not.toContain('TypeError');
    const kept = headAndTail(r2g, 500);
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(kept.startsWith('blender failed for S01 (exit 1): Blender 5.0.1')).toBe(true);
    expect(kept).toContain("TypeError: 'str' object cannot be interpreted as an integer");
    expect(kept.endsWith('Blender quit')).toBe(true);
    expect(kept.split(ELISION)).toHaveLength(2);
  });

  /** a cut between `a` and `b` falls between words: at whitespace or a delimiter around a path (or an end) */
  const between = (a: string, b: string) => /[\s'"\x60=;,()[\]{}<>|]$|^$/.test(a) || /^[\s'"\x60=;,()[\]{}<>|]|^$/.test(b);

  it('never cuts a word (a path) in two: each part starts and ends between words of the message', () => {
    for (const max of [80, 120, 200, 333, 499, 500, 640, r2g.length - 1]) {
      const kept = headAndTail(r2g, max);
      expect(kept.length, `max ${max}`).toBeLessThanOrEqual(max);
      const [head, tail] = kept.split(ELISION);
      expect(r2g.startsWith(head!), `max ${max}`).toBe(true);
      expect(r2g.endsWith(tail!), `max ${max}`).toBe(true);
      // the cuts fall between words: the word after the head and the word before the tail are whole
      expect(between(head!, r2g.slice(head!.length)), `max ${max}: head ends inside a word`).toBe(true);
      const before = r2g.slice(0, r2g.length - tail!.length);
      expect(between(before, tail!), `max ${max}: tail starts inside a word`).toBe(true);
      // a path is kept whole or not at all, so withoutLocalPaths rewrites what is left
      for (const p of kept.match(/\/srv[^\s'"]*/g) ?? []) expect(p, `max ${max}`).toBe(script);
    }
  });

  // Regression (review of X19 O6): a cut inside a run with no whitespace moved the tail to the end of the message and
  // cut the head back to its last whitespace, so a message with none kept nothing but the elision (' … '), and a Blender
  // or JSON error with none after its prefix kept only the prefix ('blender failed for S01 (exit 1): … ').
  it('a message with no whitespace (a long token, JSON) keeps its start and its end', () => {
    const token = Array.from({ length: 60 }, (_, i) => `t${String(i).padStart(2, '0')}abcdef`).join(''); // 600, no delimiter
    for (const text of [token, `Error: ${token}`]) {
      const kept = headAndTail(text, 500);
      expect(kept.length, text.slice(0, 10)).toBe(500);
      const [head, tail] = kept.split(ELISION);
      expect(text.startsWith(head!) && head!.length, text.slice(0, 10)).toBeGreaterThan(150);
      expect(text.endsWith(tail!) && tail!.length, text.slice(0, 10)).toBeGreaterThan(300);
      expect(tail!.endsWith('t59abcdef')).toBe(true);
    }
    const file = '/srv/fae/output/x/qc/continuity.json';
    const json = JSON.stringify({ shot: 'S01', file, frames: Array.from({ length: 90 }, (_, i) => `f${i}`), error: 'TypeError:object' });
    const message = `blender failed for S01 (exit 1): ${json}`;
    const kept = headAndTail(message, 500);
    expect(message.length).toBeGreaterThan(600);
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(kept.length, 'nearly all of the room is used').toBeGreaterThan(480);
    const [head, tail] = kept.split(ELISION);
    expect(head!.startsWith(`blender failed for S01 (exit 1): {"shot":"S01","file":"${file}"`)).toBe(true);
    expect(tail!.endsWith('"error":"TypeError:object"}')).toBe(true);
    // cut between JSON's words: at its delimiters, never inside the path
    expect(between(head!, message.slice(head!.length))).toBe(true);
    expect(between(message.slice(0, message.length - tail!.length), tail!)).toBe(true);
  });

  it('cuts a long word with no path in it, never one with a path: that is left out whole', () => {
    const blob = 'A1b2C3d4'.repeat(80); // 640 characters: no whitespace, no delimiter, no path separator
    const kept = headAndTail(`frame 12: ${blob} rejected`, 500);
    expect(kept.length).toBe(500);
    expect(kept.startsWith(`frame 12: ${blob.slice(0, 100)}`)).toBe(true);
    expect(kept.endsWith(`${blob.slice(-300)} rejected`)).toBe(true);
    const long = `/srv/fae/${'deep/'.repeat(80)}scene.blend`; // 420 characters: longer than a part
    const paths = headAndTail(`cannot open ${long} for S01: ${'x '.repeat(200)}${long} missing`, 500);
    expect(paths.length).toBeLessThanOrEqual(500);
    for (const p of paths.match(/\/srv\S*/g) ?? []) expect(p).toBe(long);
    expect(paths.startsWith('cannot open')).toBe(true);
    expect(paths.endsWith('missing')).toBe(true);
  });

  // Regression (review of the X19 follow-up repair): a long word with a `/` anywhere in it was taken for one holding a
  // path and left out whole, so a base64 token kept only ' … ', an error with one only its prefix, and a URL only the
  // text before it. withoutLocalPaths finds a path only where a separator starts one (BEFORE), and that is still kept
  // whole: at a word's start, after `:` or `=`, `file://`, a drive letter.
  it('a long token with a slash where no path starts (base64, a URL) keeps its start and its end', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const b64 = Array.from({ length: 688 }, (_, i) => alphabet[(i * 37) % 64]).join('');
    expect(b64.split('/').length).toBeGreaterThan(5);
    const url = `https://registry.example.org/${'a1b2c3d4/'.repeat(70)}pkg.tgz`;
    // a scheme that ends in a digit (`s3://`) is a scheme too: its `//` starts no path (review of 411111f)
    const s3 = `s3://bucket/${'k1k2k3/'.repeat(100)}obj`;
    for (const text of [b64, `Error: invalid payload ${b64}`, `fetch failed: ${url}`, `upload failed: ${s3}`]) {
      const kept = headAndTail(text, 500);
      expect(kept.length, text.slice(0, 20)).toBe(500);
      const [head, tail] = kept.split(ELISION);
      expect(text.startsWith(head!) && head!.length, text.slice(0, 20)).toBeGreaterThan(150);
      expect(text.endsWith(tail!) && tail!.length, text.slice(0, 20)).toBeGreaterThan(300);
    }
    const long = `/srv/fae/${'deep/'.repeat(80)}scene.blend`;
    for (const word of [long, `path:${long}`, `file=${long}`, `file://${long}`, `C:${long.replaceAll('/', '\\')}`]) {
      const kept = headAndTail(`cannot open ${word} for S01: ${'x '.repeat(200)}${word} missing`, 500);
      expect(kept.length, word.slice(0, 12)).toBeLessThanOrEqual(500);
      for (const p of kept.match(/[\\/]srv\S*/g) ?? []) expect(p, word.slice(0, 12)).toBe(long.replaceAll('/', p[0]!));
      expect(kept.endsWith('missing')).toBe(true);
    }
  });

  // Regression (same review): a cut inside a long word could fall between the two halves of a surrogate pair (an emoji),
  // and each half alone is written as U+FFFD in a UTF-8 log line or record
  it('never splits a character in two (a surrogate pair)', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const emoji = '\u{1F600}';
    for (const text of [emoji.repeat(400), `x${emoji.repeat(400)}`, `x${emoji.repeat(50)}`])
      for (const max of [...Array.from({ length: 37 }, (_, i) => i + 4), 499, 500, 501]) {
        const kept = headAndTail(text, max);
        expect(kept.length, `${text.length} chars at ${max}`).toBeLessThanOrEqual(max);
        expect(lone.test(kept), `${text.length} chars at ${max}: ${JSON.stringify(kept)}`).toBe(false);
      }
    const kept = headAndTail(emoji.repeat(400), 500);
    const [head, tail] = kept.split(ELISION);
    expect(head!.length).toBeGreaterThan(150);
    expect(tail!.length).toBeGreaterThan(300);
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
