/** Where recorded narration lives in a project, and which file types count as recordings. */
import fs from 'node:fs';
import path from 'node:path';

export const VOICE_FILE_EXT = ['wav', 'flac', 'mp3', 'm4a', 'ogg'];
export const voiceDir = (projectDir: string) => path.join(projectDir, 'voice');

/** A file named like a narration line (S03-0.wav, any letter case): a line's recording, never a continuous take. */
const LINE_NAME = /^S\d{2}-\d+\.[a-z0-9]+$/i;
const extOf = (f: string) => path.extname(f).slice(1).toLowerCase();
/** What a path is, following links; undefined when it is missing or its stat fails (a broken link, a loop of links). */
export const kindOf = (p: string) => {
  try {
    return fs.statSync(p, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};

export interface VoiceRecordings {
  /** The file name of one line's recording in voice/ (S03-0.wav, any letter case), or undefined when the line has none. */
  lineFile(lineId: string): string | undefined;
  /** The continuous takes in voice/ (every other recording), as file names in sorted order; a run aligns the first. */
  takes: string[];
}

/**
 * The recordings in a project's voice/ folder, or undefined when the project has no voice/ folder (a `voice` that is a
 * file is none). A folder without recordings gives no line file and no takes. A recording is a file, or a link to one,
 * whose extension, in any letter case, is one of VOICE_FILE_EXT: a folder named like one (voice/S03-0.wav/) is not.
 * A file named like a line, the line id and the extension in any letter case, is that line's recording: voice/S03-0.WAV
 * and voice/s03-0.wav are line S03-0's, as voice/S03-0.wav is. A line with several files uses the first extension in
 * the order of VOICE_FILE_EXT and, among names with that extension, its exact name (S03-0.wav) first, then the others
 * in sorted order. The recorded provider and the preflight both read the folder through this function, so they agree
 * on what it holds. A voice/ folder that exists but cannot be listed (a permission error) throws that error: the
 * preflight then says its narration check could not run and the audio stage fails naming the folder, and the folder
 * is never read as one without recordings.
 */
export function voiceRecordings(projectDir: string): VoiceRecordings | undefined {
  const dir = voiceDir(projectDir);
  if (!kindOf(dir)?.isDirectory()) return undefined;
  const files = fs.readdirSync(dir).filter((f) => VOICE_FILE_EXT.includes(extOf(f)) && kindOf(path.join(dir, f))?.isFile());
  return {
    lineFile: (lineId) => {
      // the same letter-case rule as LINE_NAME, which keeps every such file out of the takes
      const id = lineId.toLowerCase();
      const own = files.filter((f) => path.basename(f, path.extname(f)).toLowerCase() === id);
      for (const ext of VOICE_FILE_EXT) {
        const named = own.filter((f) => extOf(f) === ext).sort();
        if (named.length) return named.includes(`${lineId}.${ext}`) ? `${lineId}.${ext}` : named[0];
      }
      return undefined;
    },
    takes: files.filter((f) => !LINE_NAME.test(f)).sort(),
  };
}
