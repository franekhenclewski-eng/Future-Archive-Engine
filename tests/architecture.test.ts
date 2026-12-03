/**
 * Architecture guard: import boundaries between the source areas and no runtime import cycles.
 * A new dependency between areas must be added to ALLOWED on purpose (and to docs/ARCHITECTURE.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface Edge { to: string; typeOnly: boolean; dynamic: boolean }

function sourceGraph(root = 'src'): Record<string, Edge[]> {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.ts')) files.push(p);
    }
  };
  walk(root);
  const g: Record<string, Edge[]> = {};
  // 1: `import/export [type] … from './x.js'`  2: `import('./x.js')`  3: side-effect `import './x.js'`
  const re = /(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|^\s*import\s+['"](\.[^'"]+)['"]/gm;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    g[f] = [...src.matchAll(re)].map((m) => ({
      to: path.normalize(path.join(path.dirname(f), (m[2] ?? m[3] ?? m[4]).replace(/\.js$/, '.ts'))),
      typeOnly: Boolean(m[1]),
      dynamic: Boolean(m[3]),
    }));
  }
  return g;
}

/** src/core, src/pipeline, src/cli, or engines/<name>, integrations/<name>, lib/<name>. */
export function areaOf(file: string): string {
  const p = file.split(path.sep);
  return ['engines', 'integrations', 'lib'].includes(p[1]) ? `${p[1]}/${p[2]}` : p[1];
}

/** Which areas each area may import. Everything not listed is a boundary violation. */
const ALLOWED: Record<string, string[]> = {
  core: [],
  'lib/media': ['core'],
  'integrations/models': ['core', 'lib/media'],
  // render ⇄ character: the character runtime is part of the one browser bundle (see docs/ARCHITECTURE.md).
  'engines/render': ['core', 'lib/media', 'engines/character'],
  'engines/character': ['core', 'engines/render'],
  'engines/audio': ['core', 'lib/media', 'integrations/models', 'engines/render', 'engines/character'],
  'engines/editing': ['core', 'lib/media', 'engines/audio'],
  'engines/story': ['core', 'engines/render', 'engines/character', 'engines/audio'],
  'engines/qc': ['core', 'lib/media', 'integrations/models', 'engines/audio', 'engines/editing', 'engines/story', 'engines/render', 'engines/character'],
  pipeline: ['core', 'lib/media', 'integrations/models', 'engines/render', 'engines/character', 'engines/audio', 'engines/editing', 'engines/story', 'engines/qc'],
  cli: ['*'],
};

describe('architecture', () => {
  const g = sourceGraph();

  it('every import resolves to a source file', () => {
    const missing = Object.entries(g).flatMap(([f, es]) => es.filter((e) => !(e.to in g)).map((e) => `${f} → ${e.to}`));
    expect(missing).toEqual([]);
  });

  it('areas only import what ALLOWED permits', () => {
    const violations: string[] = [];
    for (const [f, es] of Object.entries(g)) {
      const a = areaOf(f);
      const ok = ALLOWED[a];
      if (!ok) {
        violations.push(`${f}: area "${a}" is not declared in ALLOWED`);
        continue;
      }
      for (const e of es) {
        const b = areaOf(e.to);
        if (b !== a && !ok.includes('*') && !ok.includes(b)) violations.push(`${f} (${a}) → ${e.to} (${b})`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('has no runtime import cycles between files', () => {
    // Tarjan SCC over value imports (type-only and dynamic imports cannot create load-order problems).
    let i = 0;
    const idx: Record<string, number> = {};
    const low: Record<string, number> = {};
    const stack: string[] = [];
    const on = new Set<string>();
    const cycles: string[][] = [];
    const visit = (v: string) => {
      idx[v] = low[v] = i++;
      stack.push(v);
      on.add(v);
      for (const e of g[v]) {
        if (e.typeOnly || e.dynamic || !(e.to in g)) continue;
        if (!(e.to in idx)) {
          visit(e.to);
          low[v] = Math.min(low[v], low[e.to]);
        } else if (on.has(e.to)) low[v] = Math.min(low[v], idx[e.to]);
      }
      if (low[v] === idx[v]) {
        const c: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          on.delete(w);
          c.push(w);
        } while (w !== v);
        if (c.length > 1) cycles.push(c);
      }
    };
    for (const f of Object.keys(g)) if (!(f in idx)) visit(f);
    expect(cycles).toEqual([]);
  });
});
