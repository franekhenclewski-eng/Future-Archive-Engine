/**
 * Architecture guard: import boundaries between the source areas and no runtime import cycles.
 * A new dependency between areas must be added to ALLOWED on purpose (and to docs/ARCHITECTURE.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENGINES } from '../src/pipeline/engines.js';

interface Edge {
  to: string;
  typeOnly: boolean;
  dynamic: boolean;
}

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

const engineArea = (id: string) => (ENGINES.find((m) => m.id === id)?.kind === 'integration' ? `integrations/${id}` : `engines/${id}`);

/**
 * Which areas each area may import. Engines and integrations: core, lib and exactly the engines their manifest
 * declares in `dependsOn` — so a manifest cannot silently drift from the code. Everything else is a violation.
 */
const ALLOWED: Record<string, string[]> = {
  core: [],
  'lib/media': ['core'],
  ...Object.fromEntries(ENGINES.map((m) => [engineArea(m.id), ['core', 'lib/media', ...Object.keys(m.dependsOn).map(engineArea)]])),
  pipeline: ['core', 'lib/media', ...ENGINES.map((m) => engineArea(m.id))],
  cli: ['*'],
};

/** Browser-bundle code (render runtime + character rig + catalog) imports render/character files directly. */
const BUNDLE_DIRS = ['src/engines/render/runtime/', 'src/engines/render/library/', 'src/engines/character/'].map((d) => d.split('/').join(path.sep));
// public entries: index.ts, render/host/index.ts (browser driver) and manifest.ts (read by the registry without loading the engine)
const ENTRIES = new Set([...ENGINES.flatMap((m) => [path.normalize(m.entry), path.join(path.dirname(m.entry), 'manifest.ts')]), path.normalize('src/engines/render/host/index.ts')]);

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

  it('other areas reach an engine only through its public entry (index.ts)', () => {
    const violations: string[] = [];
    for (const [f, es] of Object.entries(g)) {
      const a = areaOf(f);
      for (const e of es) {
        const b = areaOf(e.to);
        if (b === a || !/^(engines|integrations)\//.test(b) || ENTRIES.has(e.to)) continue;
        if (BUNDLE_DIRS.some((d) => f.startsWith(d)) && (b === 'engines/render' || b === 'engines/character')) continue;
        violations.push(`${f} → ${e.to} (use ${[...ENTRIES].find((x) => x.startsWith(path.join('src', b))) ?? 'its index.ts'})`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('every engine has a manifest, an entry point and maintenance docs', () => {
    const missing: string[] = [];
    for (const m of ENGINES) {
      for (const f of [m.entry, m.docs, path.join(path.dirname(m.entry), 'manifest.ts')]) if (!fs.existsSync(f)) missing.push(`${m.id}: ${f}`);
    }
    const dirs = [...fs.readdirSync('src/engines').map((d) => `engines/${d}`), ...fs.readdirSync('src/integrations').map((d) => `integrations/${d}`)];
    for (const d of dirs) if (!ENGINES.some((m) => engineArea(m.id) === d)) missing.push(`${d}: not registered in src/pipeline/engines.ts`);
    expect(missing).toEqual([]);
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

  it("tools read the repository's trees from the checkout, not through the working directory (review of PR #1)", () => {
    // `path.resolve('testbeds/…')` names the working directory's testbeds: a tool started anywhere else found no file
    const tree = '(?:testbeds|projects|config|assets|docs|scripts|src)';
    const viaCwd = [
      // a literal relative path into a tree: path.resolve('testbeds/…'), readFileSync('config/…'), writeFileSync('src/…')
      new RegExp(
        String.raw`(?:path\.resolve|readFileSync|existsSync|readdirSync|statSync|writeFileSync|appendFileSync|mkdirSync|rmSync|copyFileSync|createReadStream|createWriteStream)\(\s*['"\x60](?:\./)?${tree}/`,
        'g',
      ),
      // a tree name as the first segment of a path: path.join('config', 'characters', …)
      new RegExp(String.raw`path\.(?:join|resolve)\(\s*['"\x60](?:\./)?${tree}['"\x60/]`, 'g'),
      // a path built on the working directory: path.join(process.cwd(), IDENTITIES_FILE)
      /path\.(?:join|resolve)\(\s*process\.cwd\(\)/g,
    ];
    /** the lines (1-based) with a path through the working directory */
    const sites = (src: string) => [...new Set(viaCwd.flatMap((re) => [...src.matchAll(re)].map((m) => src.slice(0, m.index).split('\n').length)))].sort((x, y) => x - y);
    // each form is caught, and the checkout's own paths and paths printed relative to the working directory are not
    for (const bad of [
      "path.resolve('testbeds/foot-contact')",
      "fs.readFileSync('./config/x.json')",
      "fs.writeFileSync('src/engines/cycles/blender/identities.json', json)",
      "fs.appendFileSync('docs/benchmarks/history.jsonl', line)",
      "path.join('config', 'characters')",
      'path.join(`src/engines`, f)',
      'path.join(process.cwd(), IDENTITIES_FILE)',
    ])
      expect(sites(bad), bad).toHaveLength(1);
    for (const good of ["path.join(paths.root, 'config', 'characters')", 'path.relative(process.cwd(), file)', "path.join(dir, 'src', 'x.ts')", "path.join('configs', f)"])
      expect(sites(good), good).toEqual([]);
    const tools = ['src/cli', 'src/cli/commands'].flatMap((d) =>
      fs
        .readdirSync(d)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => path.join(d, f)),
    );
    expect(tools.length).toBeGreaterThan(10);
    expect(tools).toContain(path.join('src/cli/commands', 'render.ts'));
    expect(tools.flatMap((f) => sites(fs.readFileSync(f, 'utf8')).map((line) => `${f}:${line}`))).toEqual([]);
  });
});
