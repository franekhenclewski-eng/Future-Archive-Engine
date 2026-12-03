import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';

export const ARCHIVE_001 = 'archive-001-the-last-signal';

export function loadArchive001(): ProductionSpec {
  return parseProductionSpec(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'projects', ARCHIVE_001, 'project.json'), 'utf8')));
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
