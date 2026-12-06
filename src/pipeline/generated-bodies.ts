/**
 * Generated bodies used by a production (cast[].body, docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md):
 * make sure each one exists as `body.blend` before the Blender builder (Cycles shots, identity assets) needs it.
 *
 * The body is generated with the `generation` Blender role exactly as `character generate` does, into the same
 * directory (output/_characters/<id>/<requestHash>/), so a body generated and reviewed there is the one a film uses.
 * A body that fails C1 or C4 is refused: a production never draws a body the gates rejected. C10 is reported, not
 * refused (it is relative to the unproportioned reference and documents base-asset limits; DEFORMATION.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import type { Logger } from '../core/logger.js';
import { paths } from '../core/paths.js';
import { generatedBodyRef, type GeneratedBodyRef } from '../engines/character/index.js';
import { generateBody, type GenerationReport } from './body-generation.js';

export async function ensureGeneratedBodies(spec: ProductionSpec, log?: Logger): Promise<GeneratedBodyRef[]> {
  const out: GeneratedBodyRef[] = [];
  for (const m of spec.cast) {
    if (!m.body) continue;
    const ref = generatedBodyRef(m.body);
    const reportFile = path.join(ref.dir, 'report.json');
    let report: GenerationReport | undefined = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : undefined;
    if (!fs.existsSync(ref.blend) || !report) {
      log?.info('generating body for cast member', { cast: m.id, spec: m.body, request: ref.requestHash });
      const json = JSON.parse(fs.readFileSync(path.resolve(paths.root, m.body), 'utf8'));
      // a result of the same request without body.blend (made before the builder needed it) is regenerated
      report = await generateBody(json, { specFile: m.body, outDir: ref.dir, views: false, force: !fs.existsSync(ref.blend), log });
      if (!fs.existsSync(ref.blend)) throw new Error(`cast "${m.id}": generation of ${m.body} wrote no body.blend in ${ref.dir}`);
    }
    const refused = Object.entries({ C1: report.c1, C4: report.c4 })
      .filter(([, c]) => c && !c.pass)
      .map(([k]) => k);
    if (refused.length) throw new Error(`cast "${m.id}": generated body ${m.body} fails ${refused.join(', ')}: a production never draws it`);
    if (report.c10 && !report.c10.pass) log?.warn('generated body: C10 fails against its reference (reported, not refused)', { cast: m.id, spec: m.body });
    out.push(ref);
  }
  return out;
}
