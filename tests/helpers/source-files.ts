/**
 * Source files as the architecture guards read them (tests/architecture-production.test.ts, tests/data-formats.test.ts,
 * tests/env-registry.test.ts; Stage III Part VI (global stage 4), X18).
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Source {
  /** repository-relative, `/`-separated */
  file: string;
  text: string;
}

/** Every file under `root` whose name ends in one of `extensions`, sorted, with its text. */
export function sourceFiles(root: string, extensions: string[]): Source[] {
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => extensions.some((e) => f.endsWith(e)))
    .map((f) => path.join(root, f))
    .filter((f) => fs.statSync(f).isFile())
    .sort()
    .map((f) => ({ file: f.split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));
}

/** Line number (1-based) of a character offset. */
export const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/** Python source with comments and triple-quoted strings blanked (line numbers kept); other string literals stay. */
export function pythonCode(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const triple = text.slice(i, i + 3);
    if (triple === '"""' || triple === "'''") {
      const end = text.indexOf(triple, i + 3);
      const stop = end < 0 ? text.length : end + 3;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '#') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
