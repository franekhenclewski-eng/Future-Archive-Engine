/** Canonical filesystem layout. Code (git) vs. heavy output (gitignored). */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const paths = {
  root: ROOT,
  projects: path.join(ROOT, 'projects'),
  output: process.env.FAE_OUTPUT_DIR ? path.resolve(process.env.FAE_OUTPUT_DIR) : path.join(ROOT, 'output'),
  runtimeDist: path.join(ROOT, 'dist/runtime'),
  runtimeSrc: path.join(ROOT, 'src/engines/render/runtime'),
  fonts: path.join(ROOT, 'assets/fonts'),
};

export function projectDir(id: string) {
  return path.join(paths.projects, id);
}

/** Per-project output tree. Everything here can be regenerated from the spec. */
export function outDir(id: string) {
  const base = path.join(paths.output, id);
  return {
    base,
    state: path.join(base, 'state.json'),
    logs: path.join(base, 'logs'),
    shots: path.join(base, 'shots'),
    audio: path.join(base, 'audio'),
    narration: path.join(base, 'audio/narration'),
    edit: path.join(base, 'edit'),
    qc: path.join(base, 'qc'),
    final: path.join(base, 'final'),
  };
}
