/** Where recorded narration lives in a project, and which file types count as recordings. */
import path from 'node:path';

export const VOICE_FILE_EXT = ['wav', 'flac', 'mp3', 'm4a', 'ogg'];
export const voiceDir = (projectDir: string) => path.join(projectDir, 'voice');
