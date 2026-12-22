/**
 * The locomotion plan is pure (design §1.1): `src/engines/character/gait/**` loads only itself, core/math.ts,
 * character/body-geometry.ts, character/posture.ts (the seated legs that every backend shares) and
 * character/system/anthropometry.ts (type-only imports are erased); no package (three, node:*), no clock, no randomness,
 * no catalog. The metrics module and the controller's pose sources it shares
 * (runtime/clips.ts, runtime/acting-pelvis.ts) load no three either, so the validator and the Blender exporter can run
 * them in Node.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chainTo, closure, sourceGraph } from './helpers/source-graph.js';

const graph = sourceGraph('src');
const GAIT = path.normalize('src/engines/character/gait');
const ALLOWED = new Set(['src/core/math.ts', 'src/engines/character/body-geometry.ts', 'src/engines/character/posture.ts', 'src/engines/character/system/anthropometry.ts'].map(path.normalize));

/** Non-relative module specifiers a file imports at run time (type-only imports excluded). */
function packageImports(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'".][^'"]*)['"]|import\(\s*['"]([^'".][^'"]*)['"]\s*\)|^\s*import\s+['"]([^'".][^'"]*)['"]/gm))
    if (!m[1]) out.push(m[2] ?? m[3] ?? m[4]);
  return out;
}

function loaded(entry: string) {
  return closure(graph, [path.normalize(entry)], { followDynamic: true });
}

describe('gait purity', () => {
  const gaitFiles = Object.keys(graph).filter((f) => f.startsWith(GAIT + path.sep));

  it('the gait directory exists and index.ts reaches every gait file', () => {
    const c = loaded('src/engines/character/gait/index.ts');
    expect(gaitFiles.length).toBeGreaterThanOrEqual(10);
    for (const f of gaitFiles) expect(c.files.has(f), f).toBe(true);
  });

  it('gait/** loads only gait/**, core/math.ts, body-geometry.ts, posture.ts and anthropometry.ts', () => {
    const c = loaded('src/engines/character/gait/index.ts');
    const outside = [...c.files].filter((f) => !f.startsWith(GAIT + path.sep) && !ALLOWED.has(f));
    expect(outside.map((f) => chainTo(c, f))).toEqual([]);
  });

  it('no package import (three, node:*) and no clock or randomness in the plan', () => {
    const c = loaded('src/engines/character/gait/index.ts');
    for (const f of c.files) {
      expect(packageImports(f), f).toEqual([]);
      if (f.startsWith(GAIT + path.sep)) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/Math\.random|Date\.now|new Date|performance\.now|process\./);
    }
  });

  it.each(['src/engines/character/contact-metrics.ts', 'src/engines/character/runtime/clips.ts', 'src/engines/character/runtime/acting-pelvis.ts'])('%s loads no package', (entry) => {
    const c = loaded(entry);
    for (const f of c.files) expect(packageImports(f), chainTo(c, f)).toEqual([]);
  });
});
