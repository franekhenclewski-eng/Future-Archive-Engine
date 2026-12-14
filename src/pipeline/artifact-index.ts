/**
 * The persistent artefact index file (docs/ARTIFACT_INDEX.md): read, record, write. One file per project; for the
 * character development set it is config/characters/artifacts.json (committed, like a production's production.json),
 * so the next session knows what was generated even though output/ does not survive the container.
 *
 * Writes are atomic (temp file + rename) and a file that does not parse is never overwritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths, recordedPath } from '../core/paths.js';
import { emptyIndex, indexIssues, recordArtifact, type ArtifactIndex, type IndexEvent } from '../core/generation/artifact-index.js';
import type { ArtifactRecord } from '../core/generation/artifact.js';

export const CHARACTER_INDEX = path.join(paths.root, 'config', 'characters', 'artifacts.json');

export function readIndex(file: string): ArtifactIndex {
  if (!fs.existsSync(file)) return emptyIndex();
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  const issues = indexIssues(v);
  if (issues.length) throw new Error(`${path.relative(paths.root, file)} is not a valid artefact index: ${issues.join('; ')}`);
  return v as ArtifactIndex;
}

export function writeIndex(file: string, index: ArtifactIndex) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(index, null, 1)}\n`);
  fs.renameSync(tmp, file);
}

/** Record artefacts (in order: dependencies first) in an index file; returns the events. */
export function recordInIndexFile(file: string, records: Array<{ record: ArtifactRecord; report?: string }>, at = new Date().toISOString()): IndexEvent[] {
  let index = readIndex(file);
  const events: IndexEvent[] = [];
  for (const { record, report } of records) {
    // the index is committed: the report by its repository path, or through $FAE_OUTPUT_DIR / ~, never a local directory
    const r = recordArtifact(index, record, at, report ? recordedPath(report) : undefined);
    index = r.index;
    events.push(r.event);
  }
  writeIndex(file, index);
  return events;
}
