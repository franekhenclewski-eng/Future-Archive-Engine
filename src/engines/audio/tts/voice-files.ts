/** Where recorded narration lives in a project, and which file types count as recordings. */
import fs from 'node:fs';
import path from 'node:path';

export const VOICE_FILE_EXT = ['wav', 'flac', 'mp3', 'm4a', 'ogg'];
export const voiceDir = (projectDir: string) => path.join(projectDir, 'voice');

/** A file named like a narration line (S03-0.wav, any letter case): a line's recording, never a continuous take. */
const LINE_NAME = /^S\d{2}-\d+\.[a-z0-9]+$/i;
const extOf = (f: string) => path.extname(f).slice(1).toLowerCase();

export interface VoiceRecordings {
  /** The file name of one line's recording in voice/ (S03-0.wav), or undefined when the line has none. */
  lineFile(lineId: string): string | undefined;
  /** The continuous takes in voice/ (every other recording), as file names in sorted order; a run aligns the first. */
  takes: string[];
}

/**
 * The recordings in a project's voice/ folder, or undefined when it has none. A file is a recording when its extension,
 * in any letter case, is one of VOICE_FILE_EXT: voice/S03-0.WAV is line S03-0's recording, as voice/S03-0.wav is. A line
 * with several takes uses the first extension in the order of VOICE_FILE_EXT, and the lower-case name first. The
 * recorded provider and the preflight both read the folder through this function, so they agree on what it holds.
 */
export function voiceRecordings(projectDir: string): VoiceRecordings | undefined {
  const dir = voiceDir(projectDir);
  if (!fs.existsSync(dir)) return undefined;
  const files = fs.readdirSync(dir).filter((f) => VOICE_FILE_EXT.includes(extOf(f)));
  return {
    lineFile: (lineId) => {
      const own = files.filter((f) => path.basename(f, path.extname(f)) === lineId);
      for (const ext of VOICE_FILE_EXT) {
        const named = own.filter((f) => extOf(f) === ext).sort();
        if (named.length) return named.includes(`${lineId}.${ext}`) ? `${lineId}.${ext}` : named[0];
      }
      return undefined;
    },
    takes: files.filter((f) => !LINE_NAME.test(f)).sort(),
  };
}
