// Labels drawn with FFmpeg's drawtext (src/lib/media/ffmpeg.ts: escapeFilterValue, drawtextFromFile, withLabelFiles;
// used by src/cli/lookdev-story.ts for free text from a spec, story.intent).
//
// Regression: lookdev-story put each label into the filtergraph as `text='…'` through an escaper that could not keep
// it there. A quote ended the value (`it's` failed the sheet), `%` and `\` were drawn wrong or failed, and a label such
// as  a'\:textfile=<path>\:'  made FFmpeg parse a textfile option of the label's choosing (refused then only because
// `text` and `textfile` clash). A label now reaches FFmpeg only as the content of a private temporary file, read
// with textfile=…:expansion=none, so it is drawn exactly as written.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { drawtextFromFile, escapeFilterValue, ffmpegBin, run, withLabelFiles } from '../src/lib/media/ffmpeg.js';
import { writeStorySheet } from '../src/cli/lookdev-story-sheet.js';

const POSIX = process.platform !== 'win32';
const HAS_DRAWTEXT = /^ \S+ drawtext /m.test(spawnSync(ffmpegBin(), ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? '');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-drawtext-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const FONT = path.join(paths.fonts, 'JetBrainsMono-Bold.ttf');
const STYLE = 'x=4:y=8:fontsize=16:fontcolor=white';
const injected = path.join(dir, 'injected.txt');
fs.writeFileSync(injected, 'INJECTED');
/** labels a spec may hold: quotes, expansion and escape sequences, every filtergraph separator, option injection */
const LABELS: Array<[string, string]> = [
  ['a quote', "S03 it's"],
  ['percent signs and an expansion sequence', 'S04 50% %{pts} %%'],
  ['backslashes', 'S05 a\\b \\n \\\\'],
  ['every filtergraph separator', 'S02 a:b, c;d [e] =f'],
  ['a textfile option for /etc/hostname', "a'\\:textfile=/etc/hostname\\:'"],
  ['a textfile option for a file with known text', `a'\\:textfile=${injected}\\:'`],
  ['an unescaped textfile option', `x':textfile=${injected}:'`],
];

/**
 * FFmpeg's av_get_token (libavutil/avstring.c): one level of unescaping (`\x` is x, '…' is literal) up to an
 * unescaped character of `term`; whitespace is dropped at the start and after the last escaped or quoted character.
 */
function avGetToken(buf: string, term: string): { token: string; rest: string } {
  const WS = ' \n\t\r';
  let p = 0;
  while (p < buf.length && WS.includes(buf[p])) p++;
  let out = '';
  let end = 0;
  while (p < buf.length && !term.includes(buf[p])) {
    const c = buf[p++];
    if (c === '\\' && p < buf.length) {
      out += buf[p++];
      end = out.length;
    } else if (c === "'") {
      while (p < buf.length && buf[p] !== "'") out += buf[p++];
      if (p < buf.length) {
        p++;
        end = out.length;
      }
    } else out += c;
  }
  let n = out.length;
  while (n > end && WS.includes(out[n - 1])) n--;
  return { token: out.slice(0, n), rest: buf.slice(p) };
}

/** The options one filter of a filtergraph sets, parsed as FFmpeg does: the graph level, then the option list. */
function filterOptions(filter: string): { name: string; options: Array<[string, string]>; rest: string } {
  const eq = filter.indexOf('=');
  const { token: args, rest } = avGetToken(filter.slice(eq + 1), '[],;');
  const options: Array<[string, string]> = [];
  let s = args;
  while (s) {
    const key = /^\s*([A-Za-z0-9_./-]+)\s*=/.exec(s);
    if (!key) throw new Error(`no option key at ${JSON.stringify(s)}`);
    const value = avGetToken(s.slice(key[0].length), ':');
    options.push([key[1], value.token]);
    s = value.rest.startsWith(':') ? value.rest.slice(1) : value.rest;
  }
  return { name: filter.slice(0, eq), options, rest };
}

describe('the drawtext filter for a label file (pure)', () => {
  const HOSTILE = ['/tmp/plain/label-0.txt', "/tmp/fae p'a:t,h;[x]\\y /label-0.txt", 'D:\\Temp\\a b\\fae-labels-x\\label-1.txt', ' /lead and trail \t', "/a'\\:textfile=/etc/hostname\\:'/b"];

  it('escapes a value so that FFmpeg reads it back unchanged through both levels of filtergraph parsing', () => {
    for (const value of [...HOSTILE, '', "this is a 'string': may contain one, or more, special characters", "\\\\''::,,;;[[]]"]) {
      const graphLevel = avGetToken(escapeFilterValue(value), '[],;');
      expect(graphLevel.rest).toBe('');
      const optionLevel = avGetToken(graphLevel.token, ':');
      expect({ value, read: optionLevel.token, rest: optionLevel.rest }).toEqual({ value, read: value, rest: '' });
    }
  });

  it('sets exactly fontfile, textfile and expansion=none from the paths, then the caller style, and never a text option', () => {
    for (const file of HOSTILE) {
      const filter = drawtextFromFile(FONT, file, 'x=8:y=8:fontsize=16:box=1:boxcolor=black@0.5');
      expect(filterOptions(filter)).toEqual({
        name: 'drawtext',
        options: [
          ['fontfile', FONT],
          ['textfile', file],
          ['expansion', 'none'],
          ['x', '8'],
          ['y', '8'],
          ['fontsize', '16'],
          ['box', '1'],
          ['boxcolor', 'black@0.5'],
        ],
        rest: '',
      });
    }
    expect(filterOptions(drawtextFromFile('/f.ttf', '/l.txt', '')).options).toEqual([
      ['fontfile', '/f.ttf'],
      ['textfile', '/l.txt'],
      ['expansion', 'none'],
    ]);
  });

  it('writes each label to its own private file and removes them all afterwards, also when the caller fails', async () => {
    let seen: string[] = [];
    const result = await withLabelFiles(['S01 one', 'S02 two\nlines\r\n'], async (files) => {
      seen = files;
      expect(files.map((f) => fs.readFileSync(f, 'utf8'))).toEqual(['S01 one', 'S02 two lines  ']);
      expect(new Set(files.map((f) => path.dirname(f))).size).toBe(1);
      if (POSIX) {
        expect(fs.statSync(path.dirname(files[0])).mode & 0o777).toBe(0o700);
        for (const f of files) expect(fs.statSync(f).mode & 0o777).toBe(0o600);
      }
      return 'drawn';
    });
    expect(result).toBe('drawn');
    expect(seen).toHaveLength(2);
    expect(fs.existsSync(path.dirname(seen[0]))).toBe(false);

    await expect(
      withLabelFiles(['S01 one'], async (files) => {
        seen = files;
        throw new Error('the sheet failed');
      }),
    ).rejects.toThrow('the sheet failed');
    expect(fs.existsSync(path.dirname(seen[0]))).toBe(false);
  });

  it('writes a label as one line: each character drawtext breaks a line at (\\n \\r \\f \\v), and NUL, becomes a space', async () => {
    // drawtext starts a new line at \f and \v as at \n, and a NUL ends the text it reads from a file
    const written = await withLabelFiles(['S06 a\vb\fc\0d\re\nf'], async (files) => fs.readFileSync(files[0], 'utf8'));
    expect(written).toBe('S06 a b c d e f');
  });

  // Graphify review of pull request 15 (a8e926d): this only grepped lookdev-story's source, so it passed with the label
  // path in dead code. The sheet is now built by writeStorySheet, which the FFmpeg-backed test below runs; the CLI is
  // only required to call it and to build no drawtext of its own.
  it('lookdev-story builds its sheet with writeStorySheet and no drawtext of its own', () => {
    const src = fs.readFileSync(path.join(paths.root, 'src/cli/lookdev-story.ts'), 'utf8');
    expect(src).toMatch(/^await writeStorySheet\(files, labels, sheet, /m);
    expect(src).not.toMatch(/drawtext|withLabelFiles|filter_complex|\btext=/);
  });
});

/**
 * Frame width: the longest label and one more character (16 px JetBrains Mono advances 9.6 px), so a frame shows a
 * whole label and the `${label}_` comparison below sees its last character, however long os.tmpdir() makes a label.
 */
const WIDTH = 2 * Math.ceil((16 + 10 * (Math.max(...LABELS.map(([, label]) => label.length)) + 1)) / 2);

/** One grey frame with `drawtext` on it, as 8-bit luma, and the values FFmpeg set for the text options (debug log). */
async function frame(drawtext: string): Promise<{ pixels: Buffer; text: string[]; textfile: string[] }> {
  const r = await run(
    'ffmpeg',
    ['-hide_banner', '-nostdin', '-v', 'debug', '-filter_complex', `color=c=gray:s=${WIDTH}x32:d=1,${drawtext}[out]`, '-map', '[out]', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { binary: true },
  );
  // FFmpeg may parse the graph more than once: each distinct value counts once
  const set = (key: string) => [...new Set([...r.stderr.matchAll(new RegExp(`Setting '${key}' to value '(.*)'$`, 'gm'))].map((m) => m[1]))];
  return { pixels: r.stdoutBuffer!, text: set('text'), textfile: set('textfile') };
}

/** The reference: drawtext reading a file of the test's own that holds exactly `literal`, with no expansion. */
let refs = 0;
async function reference(literal: string): Promise<Buffer> {
  const file = path.join(dir, `ref-${refs++}.txt`);
  fs.writeFileSync(file, literal);
  return (await frame(`drawtext=fontfile=${escapeFilterValue(FONT)}:textfile=${escapeFilterValue(file)}:expansion=none:${STYLE}`)).pixels;
}

describe.skipIf(!HAS_DRAWTEXT)('labels drawn by FFmpeg', () => {
  it.each(LABELS)('draws a label with %s exactly as written, from its own file only', async (_what, label) => {
    let files: string[] = [];
    const drawn = await withLabelFiles([label], async (f) => {
      files = f;
      return frame(drawtextFromFile(FONT, f[0], STYLE));
    });
    // FFmpeg set one textfile, the label's own file, and no text: nothing in the label was read as an option
    expect({ text: drawn.text, textfile: drawn.textfile }).toEqual({ text: [], textfile: files });
    // the same picture as drawing the literal from a file; the comparison sees a difference (INJECTED, another label)
    expect(drawn.pixels.equals(await reference(label))).toBe(true);
    expect(drawn.pixels.equals(await reference('INJECTED'))).toBe(false);
    expect(drawn.pixels.equals(await reference(`${label}_`))).toBe(false);
    expect(fs.existsSync(path.dirname(files[0]))).toBe(false);
  });

  it('draws a label on one line and in full: a vertical tab, a form feed or a NUL in it is drawn as a space', async () => {
    const drawn = await withLabelFiles(['S06 a\vb\fc\0d'], (f) => frame(drawtextFromFile(FONT, f[0], STYLE)));
    expect(drawn.pixels.equals(await reference('S06 a b c d'))).toBe(true);
  });

  it.skipIf(!POSIX)('reads a label file from a directory whose path holds every filtergraph special character', async () => {
    const odd = fs.mkdtempSync(path.join(dir, "p'a:t,h;[x]\\y z "));
    const file = path.join(odd, 'label.txt');
    fs.writeFileSync(file, 'S01 hook');
    const drawn = await frame(drawtextFromFile(FONT, file, STYLE));
    expect(drawn.textfile).toEqual([file]);
    expect(drawn.pixels.equals(await reference('S01 hook'))).toBe(true);
  });

  it('writes the lookdev-story sheet with each label read from its own file, and no text option', async () => {
    const frames = [0, 1].map((i) => path.join(dir, `still-${i}.png`));
    for (const f of frames) await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x96:d=1', '-frames:v', '1', f]);
    const labels = [LABELS[0][1], LABELS[5][1]];
    const sheet = path.join(dir, 'story-sheet.jpg');
    let seen: { text: string[]; textfile: string[]; contents: string[] } | undefined;
    await writeStorySheet(frames, labels, sheet, { width: 64, height: 96, cols: 2, font: FONT }, async (args) => {
      // the real FFmpeg run, with its debug log: the values it set for the drawtext text options
      const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'debug', ...args]);
      const set = (key: string) => [...new Set([...r.stderr.matchAll(new RegExp(`Setting '${key}' to value '(.*)'$`, 'gm'))].map((m) => m[1]))];
      seen = { text: set('text'), textfile: set('textfile'), contents: set('textfile').map((f) => fs.readFileSync(f, 'utf8')) };
    });
    expect(seen!.text).toEqual([]);
    expect(seen!.contents).toEqual(labels);
    expect(fs.statSync(sheet).size).toBeGreaterThan(0);
    // the label files are gone once the sheet is written
    expect(seen!.textfile.some((f) => fs.existsSync(f))).toBe(false);
    await expect(writeStorySheet(frames, labels.slice(1), sheet, { width: 64, height: 96, cols: 2, font: FONT })).rejects.toThrow(/one label per frame/);
    await expect(writeStorySheet([], [], sheet, { width: 64, height: 96, cols: 2, font: FONT })).rejects.toThrow(/at least one frame/);
    // a spec with one shot: FFmpeg's xstack needs two inputs, so the one tile is the sheet
    const one = path.join(dir, 'story-sheet-one.jpg');
    await writeStorySheet(frames.slice(0, 1), labels.slice(0, 1), one, { width: 64, height: 96, cols: 6, font: FONT });
    const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', one]);
    expect(probe.stdout.trim()).toBe('64,96');
  });

  it('removes the label files when FFmpeg fails', async () => {
    let files: string[] = [];
    await expect(
      withLabelFiles(["S01 it's"], (f) => {
        files = f;
        return frame(drawtextFromFile(FONT, f[0], 'no_such_option=1'));
      }),
    ).rejects.toThrow(/ffmpeg exited/);
    expect(files).toHaveLength(1);
    expect(fs.existsSync(path.dirname(files[0]))).toBe(false);
  });
});
