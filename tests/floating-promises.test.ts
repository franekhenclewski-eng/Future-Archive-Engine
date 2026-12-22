// No statement of what the typecheck reads (tsconfig.json: src, tests, the config files) drops a promise: one that is
// neither awaited nor given a rejection handler ends the process with Node's own unhandled-rejection dump instead of the
// command's one-line error (the `e2e-failures` command of src/cli/character.ts did). The check asks the TypeScript
// checker for the type of every value a statement leaves unused, also behind `&&`, `? :`, `?.()` and the comma, and of
// arrays of promises: `void p` says that dropping it is meant, `p.catch(…)` and `p.then(…, …)` handle it. It does not
// follow a promise that is stored or given to a function (a variable nobody awaits, `forEach(async …)`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, expect, it } from 'vitest';

const REPO = path.join(import.meta.dirname, '..');
const CONTROL = `
declare const p: Promise<number>;
declare const work: () => Promise<number>;
declare const maybe: (() => Promise<number>) | undefined;
declare const either: () => Promise<number> | undefined;
declare const log: (e: unknown) => void;
declare let ok: boolean, kept: Promise<number> | undefined;
p.then((n) => n); // floating
work(); // floating
new Promise<void>((r) => r()); // floating
p.catch(() => 0).then((n) => n); // floating
p.finally(() => {}); // floating
p; // floating
(work()); // floating
work()!; // floating
maybe?.(); // floating
either(); // floating
ok && work(); // floating
work() || ok; // floating
ok ? work() : 0; // floating
ok ? work().catch(log) : work(); // floating
(work(), ok); // floating
for (work(); ok; ok = false) { /* floating */ }
for (; ok; work()) { /* floating */ }
[1].map(async (n) => n); // floating
p.catch(); // floating
p.then((n) => n, undefined); // floating
(p.then((n) => n)).finally(() => {}); // floating
p.catch(() => 0);
p.then((n) => n, () => 0);
p.catch(() => 0).finally(() => {});
void work();
(p.catch(log));
(p.catch(log)).finally(() => {});
maybe?.().catch(log);
ok && work().catch(log);
ok ? work().catch(log) : void work();
await work();
ok && (await work());
kept = work();
kept ??= work();
[1].map((n) => n);
declare const json: () => Json;
type Json = number | Json[];
json();
export {};
`;

/** `e` without the parentheses, `!`, `as` and `satisfies` around it. */
function bare(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

/** Whether a value of `type` is or may be a promise, or an array of them. */
function promising(checker: ts.TypeChecker, type: ts.Type, array = true): boolean {
  if (type.isUnion()) return type.types.some((t) => promising(checker, t, array));
  if (checker.getPropertyOfType(type, 'then')) return true;
  const element = array ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : undefined;
  return !!element && promising(checker, element, false);
}

/** Whether `e`, whose value nobody uses, leaves a promise without a rejection handler (kept by a `finally` after it). */
function drops(checker: ts.TypeChecker, value: ts.Expression): boolean {
  const e = bare(value);
  if (ts.isConditionalExpression(e)) return drops(checker, e.whenTrue) || drops(checker, e.whenFalse);
  if (ts.isBinaryExpression(e)) {
    // an assignment keeps the promise; `&&`, `||`, `??` and the comma drop the value of either side
    const op = e.operatorToken.kind;
    return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment ? false : drops(checker, e.left) || drops(checker, e.right);
  }
  if (!promising(checker, checker.getTypeAtLocation(e))) return false;
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return true;
  const handler = { catch: 0, then: 1 }[e.expression.name.text];
  if (handler !== undefined) return !(e.arguments[handler] && checker.getTypeAtLocation(e.arguments[handler]).getCallSignatures().length);
  return e.expression.name.text !== 'finally' || drops(checker, e.expression.expression);
}

/** `<line>: <text>` of every expression of `file` whose value is not used and that drops a promise. */
function floating(checker: ts.TypeChecker, file: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    const unused = ts.isExpressionStatement(node) ? [node.expression] : ts.isForStatement(node) ? [node.initializer, node.incrementor] : [];
    for (const e of unused) if (e && !ts.isVariableDeclarationList(e) && drops(checker, e)) out.push(`${file.getLineAndCharacterOfPosition(e.getStart()).line + 1}: ${e.getText().split('\n')[0]}`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-floating-'));
const control = path.join(dir, 'control.ts');
let program: ts.Program;
beforeAll(() => {
  fs.writeFileSync(control, CONTROL);
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  };
  const cfg = ts.getParsedCommandLineOfConfigFile(path.join(REPO, 'tsconfig.json'), {}, host)!;
  program = ts.createProgram([...cfg.fileNames, control], { ...cfg.options, noEmit: true });
}, 300_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it('finds the statements of the control that drop a promise, and only those', () => {
  const found = floating(program.getTypeChecker(), program.getSourceFile(control)!);
  const marked = CONTROL.split('\n').flatMap((l, i) => (/\/[/*] floating/.test(l) ? [`${i + 1}`] : []));
  expect(found.map((f) => f.split(':')[0])).toEqual(marked);
}, 300_000);

it('no statement of the repository drops a promise', () => {
  const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && f.fileName.startsWith(`${REPO}/`) && !f.fileName.includes('/node_modules/'));
  expect(files.length).toBeGreaterThan(500);
  const checker = program.getTypeChecker();
  expect(files.flatMap((f) => floating(checker, f).map((l) => `${path.relative(REPO, f.fileName)}:${l}`))).toEqual([]);
}, 300_000);
