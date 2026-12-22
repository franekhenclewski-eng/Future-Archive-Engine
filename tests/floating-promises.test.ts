// No statement of what the typecheck reads (tsconfig.json: src, tests, the config files) drops a promise: one that is
// neither awaited nor given a rejection handler ends the process with Node's own unhandled-rejection dump instead of the
// command's one-line error (the `e2e-failures` command of src/cli/character.ts did). The check asks the TypeScript
// checker for the type of every statement that is a call: `void p` says that dropping it is meant, `p.catch(…)` and
// `p.then(…, …)` handle it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, expect, it } from 'vitest';

const REPO = path.join(import.meta.dirname, '..');
const CONTROL = `
declare const p: Promise<number>;
declare const work: () => Promise<number>;
p.then((n) => n); // floating
work(); // floating
new Promise<void>((r) => r()); // floating
p.catch(() => 0).then((n) => n); // floating
p.finally(() => {}); // floating
p.catch(() => 0);
p.then((n) => n, () => 0);
p.catch(() => 0).finally(() => {});
void work();
[1].map((n) => n);
export {};
`;

/** Whether the promise of `e` has a rejection handler (kept by a `finally` after it). */
function handled(e: ts.Expression): boolean {
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
  const name = e.expression.name.text;
  if (name === 'catch') return true;
  if (name === 'then') return e.arguments.length > 1;
  return name === 'finally' && handled(e.expression.expression);
}

/** `<line>: <text>` of every statement of `file` that drops a promise. */
function floating(checker: ts.TypeChecker, file: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isExpressionStatement(node) && (ts.isCallExpression(node.expression) || ts.isNewExpression(node.expression))) {
      const type = checker.getTypeAtLocation(node.expression);
      if (checker.getPropertyOfType(type, 'then') && !handled(node.expression)) out.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().split('\n')[0]}`);
    }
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
  const marked = CONTROL.split('\n').flatMap((l, i) => (l.includes('// floating') ? [`${i + 1}`] : []));
  expect(found.map((f) => f.split(':')[0])).toEqual(marked);
}, 300_000);

it('no statement of the repository drops a promise', () => {
  const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && f.fileName.startsWith(`${REPO}/`) && !f.fileName.includes('/node_modules/'));
  expect(files.length).toBeGreaterThan(500);
  const checker = program.getTypeChecker();
  expect(files.flatMap((f) => floating(checker, f).map((l) => `${path.relative(REPO, f.fileName)}:${l}`))).toEqual([]);
}, 300_000);
