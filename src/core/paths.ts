/** Canonical filesystem layout. Code (git) vs. heavy output (gitignored). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const paths = {
  root: ROOT,
  projects: path.join(ROOT, 'projects'),
  /** Technical test scenes (not films of the series): same spec format, resolved by id after `projects/`. */
  testbeds: path.join(ROOT, 'testbeds'),
  output: process.env.FAE_OUTPUT_DIR ? path.resolve(process.env.FAE_OUTPUT_DIR) : path.join(ROOT, 'output'),
  runtimeDist: path.join(ROOT, 'dist/runtime'),
  runtimeSrc: path.join(ROOT, 'src/engines/render/runtime'),
  fonts: path.join(ROOT, 'assets/fonts'),
};

/** A project's spec directory: `projects/<id>`, or `testbeds/<id>` when only a testbed has that id. */
export function projectDir(id: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) throw new Error(`Invalid project id "${id}"`);
  const film = path.join(paths.projects, id);
  if (fs.existsSync(film)) return film;
  const testbed = path.join(paths.testbeds, id);
  return fs.existsSync(testbed) ? testbed : film;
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
