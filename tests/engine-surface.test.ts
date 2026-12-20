/**
 * An engine's `contract` (src/core/engine.ts: "Bump MAJOR on any breaking change of the public interface") tied to the
 * public interface itself (Stage III Part VI (global stage 4), package X18; docs/architecture/CROSS_STAGE_WEAKNESSES.md
 * W7). For every manifest, the names its public entries export (type exports included, `export *` followed) are read
 * with the TypeScript parser (syntax only, no program) and compared with tests/fixtures/engine-surface.json:
 *
 * - the same contract as the fixture → the same names;
 * - a name removed → the contract's major grew; a name added → its minor (or major) grew;
 * - a contract that differs from the fixture's → the fixture is updated in the same change, so the next change is
 *   compared with this one (otherwise a bump would hide every later change of the surface).
 *
 * The public entries of an engine are its manifest's `entry` and any other `index.ts` of the engine that another area
 * imports (today src/engines/render/host/index.ts, the browser driver), read from the source graph.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { compareSemVer, parseSemVer, type EngineManifest } from '../src/core/engine.js';
import { ENGINES } from '../src/pipeline/engines.js';
import { areaOf, sourceGraph } from './helpers/source-graph.js';

const FIXTURE = path.join('tests', 'fixtures', 'engine-surface.json');

/** A module specifier of an export, resolved like the compiler (`./x.js` → `./x.ts`, a folder → its index.ts). */
function resolveModule(from: string, spec: string, exists: (f: string) => boolean): string {
  const base = path.normalize(path.join(path.dirname(from), spec));
  for (const f of [base.replace(/\.js$/, '.ts'), `${base}.ts`, path.join(base, 'index.ts')]) if (exists(f)) return f;
  throw new Error(`${from}: cannot resolve "${spec}"`);
}

const hasModifier = (n: ts.Node, kind: ts.SyntaxKind) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []).some((m) => m.kind === kind) : false);

function bindingNames(b: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(b)) out.add(b.text);
  else for (const e of b.elements) if (!ts.isOmittedExpression(e)) bindingNames(e.name, out);
}

/**
 * The names a module exports: declarations with `export`, `export { … }`, `export … from`, `export * as ns from`, the
 * names of every module behind `export * from` (without their `default`) and `default`. Types and values alike.
 */
export function exportedNames(file: string, read: (f: string) => string = (f) => fs.readFileSync(f, 'utf8'), exists: (f: string) => boolean = fs.existsSync, seen = new Set<string>()): Set<string> {
  const names = new Set<string>();
  if (seen.has(file)) return names;
  seen.add(file);
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s)) {
      const from = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : undefined;
      if (!s.exportClause) {
        if (!from) continue;
        for (const n of exportedNames(resolveModule(file, from, exists), read, exists, seen)) if (n !== 'default') names.add(n);
      } else if (ts.isNamespaceExport(s.exportClause)) names.add(s.exportClause.name.text);
      else for (const e of s.exportClause.elements) names.add(e.name.text);
    } else if (ts.isExportAssignment(s)) names.add('default');
    else if (hasModifier(s, ts.SyntaxKind.ExportKeyword)) {
      if (hasModifier(s, ts.SyntaxKind.DefaultKeyword)) names.add('default');
      else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) bindingNames(d.name, names);
      else if (
        (ts.isFunctionDeclaration(s) ||
          ts.isClassDeclaration(s) ||
          ts.isInterfaceDeclaration(s) ||
          ts.isTypeAliasDeclaration(s) ||
          ts.isEnumDeclaration(s) ||
          ts.isModuleDeclaration(s) ||
          ts.isImportEqualsDeclaration(s)) &&
        s.name &&
        ts.isIdentifier(s.name)
      )
        names.add(s.name.text);
    }
  }
  return names;
}

const engineArea = (m: Pick<EngineManifest, 'id' | 'kind'>) => `${m.kind === 'integration' ? 'integrations' : 'engines'}/${m.id}`;

/** An engine's public entries: its manifest's entry and every other index.ts of the engine that another area imports. */
function publicEntries(m: EngineManifest, graph: ReturnType<typeof sourceGraph>): string[] {
  const area = engineArea(m);
  const imported = new Set<string>();
  for (const [f, es] of Object.entries(graph)) if (areaOf(f) !== area) for (const e of es) if (areaOf(e.to) === area && path.basename(e.to) === 'index.ts') imported.add(e.to);
  return [...new Set([path.normalize(m.entry), ...imported])].sort();
}

export interface Surface {
  contract: string;
  /** public entry → sorted exported names */
  entries: Record<string, string[]>;
}

/**
 * Why a surface does not agree with its fixture entry: empty when it agrees. The message names what was added and
 * removed and what the change needs.
 */
export function surfaceProblems(id: string, now: Surface, fixed: Surface | undefined): string[] {
  const entry = JSON.stringify({ [id]: now });
  if (!fixed) return [`${id}: not in ${FIXTURE}; add ${entry}`];
  const all = (s: Surface) => new Set(Object.entries(s.entries).flatMap(([f, ns]) => ns.map((n) => `${f}#${n}`)));
  const a = all(now);
  const b = all(fixed);
  const added = [...a].filter((n) => !b.has(n)).sort();
  const removed = [...b].filter((n) => !a.has(n)).sort();
  const diff = `${added.length ? ` added ${added.join(', ')};` : ''}${removed.length ? ` removed ${removed.join(', ')};` : ''}`;
  if (now.contract === fixed.contract)
    return added.length || removed.length
      ? [
          `${id}: contract ${now.contract} is unchanged but the public surface changed:${diff} ${removed.length ? 'a removed name needs a major contract bump' : 'an added name needs a minor contract bump'} in its manifest, then update ${FIXTURE} to ${entry}`,
        ]
      : [];
  if (compareSemVer(now.contract, fixed.contract) < 0) return [`${id}: contract ${now.contract} is older than the fixture's ${fixed.contract}`];
  const v = parseSemVer(now.contract);
  const w = parseSemVer(fixed.contract);
  if (removed.length && v.major === w.major) return [`${id}: contract ${fixed.contract} → ${now.contract} removes names without a major bump:${diff}`];
  if (added.length && v.major === w.major && v.minor === w.minor) return [`${id}: contract ${fixed.contract} → ${now.contract} adds names without a minor bump:${diff}`];
  return [`${id}: contract ${fixed.contract} → ${now.contract} (surface${diff || ' unchanged'}): update ${FIXTURE} to ${entry} in the same change`];
}

function surfaces(): Record<string, Surface> {
  const g = sourceGraph();
  return Object.fromEntries(
    ENGINES.map((m) => [
      m.id,
      {
        contract: m.contract,
        entries: Object.fromEntries(publicEntries(m, g).map((f) => [f.split(path.sep).join('/'), [...exportedNames(f)].sort()])),
      },
    ]),
  );
}

describe('engine surfaces: the contract version follows the public interface (W7)', () => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { engines: Record<string, Surface> };
  const now = surfaces();

  it('every engine has a fixture entry, and every fixture entry an engine', () => {
    expect(Object.keys(fixture.engines).sort()).toEqual(ENGINES.map((m) => m.id).sort());
  });

  it("every engine's exported names agree with its contract version and the fixture", () => {
    const problems = ENGINES.flatMap((m) => surfaceProblems(m.id, now[m.id], fixture.engines[m.id]));
    expect(problems).toEqual([]);
  });

  it('the public entries are read from the manifests and the source graph', () => {
    expect(Object.keys(now.render.entries)).toEqual(['src/engines/render/host/index.ts', 'src/engines/render/index.ts']);
    for (const m of ENGINES) expect(Object.keys(now[m.id].entries)).toContain(m.entry);
    // the large `export *` surfaces are followed, not cut at the first level
    expect(now['character-detail'].entries['src/engines/character-detail/index.ts'].length).toBeGreaterThan(300);
  });
});

describe('engine surfaces: negative controls', () => {
  const files: Record<string, string> = {
    'e/index.ts': [
      "export * from './a.js';",
      "export * as ns from './b.js';",
      "export { c, d as dee } from './c.js';",
      "export type { T } from './c.js';",
      'export const x = 1, { y, z: [w] } = o;',
      'export function f() {}',
      'export function f(a?: number) {}',
      'export interface I {}',
      'export type U = 1;',
      'export enum E {}',
      'export class K {}',
      'const hidden = 2;',
      'export { hidden as shown };',
      '// export const commented = 1;',
    ].join('\n'),
    'e/a.ts': "export const fromA = 1;\nexport default 3;\nexport * from './index.js';",
    'e/b.ts': 'export const fromB = 1;',
    'e/c.ts': 'export const c = 1, d = 2;\nexport type T = 1;',
  };
  const read = (f: string) => files[f.split(path.sep).join('/')];
  const exists = (f: string) => f.split(path.sep).join('/') in files;

  it('reads every export form, follows export * (cycles included, default excluded) and ignores comments', () => {
    expect([...exportedNames(path.normalize('e/index.ts'), read, exists)].sort()).toEqual(['E', 'I', 'K', 'T', 'U', 'c', 'dee', 'f', 'fromA', 'ns', 'shown', 'w', 'x', 'y'].sort());
  });

  const s = (contract: string, names: string[]): Surface => ({ contract, entries: { 'e/index.ts': names } });

  it('a removed or added name without a bump fails; with the right bump it fails only until the fixture is updated', () => {
    expect(surfaceProblems('e', s('1.2.0', ['a', 'b']), s('1.2.0', ['a', 'b']))).toEqual([]);
    expect(surfaceProblems('e', s('1.2.0', ['a']), s('1.2.0', ['a', 'b']))[0]).toMatch(
      /^e: contract 1\.2\.0 is unchanged but the public surface changed: removed e\/index\.ts#b; a removed name needs a major contract bump/,
    );
    expect(surfaceProblems('e', s('1.2.0', ['a', 'b', 'c']), s('1.2.0', ['a', 'b']))[0]).toMatch(/added e\/index\.ts#c; an added name needs a minor contract bump/);
    expect(surfaceProblems('e', s('1.3.0', ['a']), s('1.2.0', ['a', 'b']))[0]).toMatch(/removes names without a major bump/);
    expect(surfaceProblems('e', s('1.2.1', ['a', 'b', 'c']), s('1.2.0', ['a', 'b']))[0]).toMatch(/adds names without a minor bump/);
    expect(surfaceProblems('e', s('1.1.0', ['a', 'b']), s('1.2.0', ['a', 'b']))[0]).toMatch(/is older than/);
    expect(surfaceProblems('e', s('2.0.0', ['a']), s('1.2.0', ['a', 'b']))[0]).toMatch(
      /^e: contract 1\.2\.0 → 2\.0\.0 \(surface removed e\/index\.ts#b;\): update tests\/fixtures\/engine-surface\.json to/,
    );
    expect(surfaceProblems('e', s('1.3.0', ['a', 'b', 'c']), s('1.2.0', ['a', 'b']))[0]).toMatch(/update tests\/fixtures\/engine-surface\.json/);
    expect(surfaceProblems('e', s('1.2.0', ['a']), undefined)[0]).toMatch(/not in tests\/fixtures\/engine-surface\.json; add/);
  });
});
