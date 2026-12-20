/**
 * The source graph of `src/`, read from the files at run time: every relative `import`/`export … from`, dynamic
 * `import('…')` and side-effect `import '…'` of every `.ts` file, with its kind (type-only, dynamic). Shared by the
 * architecture guards (tests/architecture.test.ts, tests/architecture-production.test.ts). Package imports (`vite`,
 * `node:fs`) are not edges: only relative specifiers are.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Edge {
  to: string;
  typeOnly: boolean;
  dynamic: boolean;
}

export function sourceGraph(root = 'src'): Record<string, Edge[]> {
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

export interface ClosureOptions {
  /** follow literal dynamic `import('…')` edges as well as static value imports */
  followDynamic: boolean;
  /** follow type-only imports too (the program the compiler sees, not what a process loads) */
  followTypes?: boolean;
  /** an edge `from → to` that is not followed (a declared exception); the closure records it in `skipped` */
  skip?: (from: string, to: string, edge: Edge) => boolean;
}

export interface Closure {
  /** every file reached from the entries, the entries included */
  files: Set<string>;
  /** for each reached file but the entries, the file that first imported it (a path back to an entry) */
  via: Map<string, string>;
  /** the edges `skip` declined, as `from → to` */
  skipped: string[];
}

/**
 * The files a process loads when it starts at `entries`: value imports (and, with `followDynamic`, literal dynamic
 * imports) followed breadth-first. Type-only imports are erased by the compiler and followed only with `followTypes`.
 * An import of a file the graph does not hold (a package, a missing file) is not followed.
 */
export function closure(graph: Record<string, Edge[]>, entries: string[], o: ClosureOptions): Closure {
  const files = new Set<string>();
  const via = new Map<string, string>();
  const skipped: string[] = [];
  const queue: string[] = [];
  for (const e of entries) {
    if (!(e in graph)) throw new Error(`closure: entry ${e} is not a source file of the graph`);
    if (!files.has(e)) {
      files.add(e);
      queue.push(e);
    }
  }
  while (queue.length) {
    const f = queue.shift()!;
    for (const e of graph[f]) {
      if ((e.typeOnly && !o.followTypes) || (e.dynamic && !o.followDynamic) || !(e.to in graph)) continue;
      if (o.skip?.(f, e.to, e)) {
        skipped.push(`${f} → ${e.to}`);
        continue;
      }
      if (files.has(e.to)) continue;
      files.add(e.to);
      via.set(e.to, f);
      queue.push(e.to);
    }
  }
  return { files, via, skipped: [...new Set(skipped)] };
}

/** The import chain from an entry to `file` in a closure, as `entry → … → file`. */
export function chainTo(c: Closure, file: string): string {
  const chain = [file];
  for (let f = c.via.get(file); f; f = c.via.get(f)) chain.unshift(f);
  return chain.join(' → ');
}
