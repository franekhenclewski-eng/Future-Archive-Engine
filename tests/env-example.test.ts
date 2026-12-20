/**
 * .env.example agrees with the registry (Stage III Part VI (global stage 4), WP11, H2): every name in `ENV_VARS`
 * (src/core/config.ts) has a commented entry `# FAE_X=…` in .env.example, and the file names no `FAE_*` variable that
 * `ENV_VARS` does not have. tests/env-registry.test.ts checks the other side: that every name the code reads is in
 * `ENV_VARS`.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ENV_VARS } from '../src/core/config.js';

const ENTRY = /^#?[ \t]*(FAE_[A-Z0-9_]+)=/gm;
const MENTION = /\bFAE_[A-Z0-9_]+\b/g;

/** Why `text` (an .env.example) and the registered names do not agree: empty when they do. */
export function envExampleProblems(text: string, registered: readonly string[]): string[] {
  const reg = new Set(registered);
  const entries = new Set([...text.matchAll(ENTRY)].map((m) => m[1]));
  const mentioned = new Set(text.match(MENTION) ?? []);
  const out: string[] = [];
  for (const name of registered) if (!entries.has(name)) out.push(`${name} is in ENV_VARS but has no entry "# ${name}=" in .env.example`);
  for (const name of [...mentioned].sort()) if (!reg.has(name)) out.push(`${name} is in .env.example but not in ENV_VARS (src/core/config.ts)`);
  return out;
}

describe('.env.example: one commented entry per ENV_VARS name, and no other FAE_* name', () => {
  it('the committed .env.example agrees with ENV_VARS', () => {
    expect(envExampleProblems(fs.readFileSync('.env.example', 'utf8'), Object.keys(ENV_VARS))).toEqual([]);
  });
});

describe('.env.example: negative controls', () => {
  const registered = ['FAE_ONE', 'FAE_TWO'];
  const ok = ['# What FAE_ONE does.', '# FAE_ONE=1', '', '# What FAE_TWO does.', '# FAE_TWO=/path'].join('\n');

  it('accepts a file with an entry for every registered name', () => {
    expect(envExampleProblems(ok, registered)).toEqual([]);
  });

  it('a registered name without an entry fails, also when the prose mentions it', () => {
    expect(envExampleProblems('# FAE_ONE=1\n', registered)).toEqual(['FAE_TWO is in ENV_VARS but has no entry "# FAE_TWO=" in .env.example']);
    expect(envExampleProblems('# FAE_ONE=1\n# FAE_TWO is described but has no entry\n', registered)).toEqual(['FAE_TWO is in ENV_VARS but has no entry "# FAE_TWO=" in .env.example']);
  });

  it('an unknown FAE_* name fails, in an entry or in the prose', () => {
    expect(envExampleProblems(`${ok}\n# FAE_THREE=on\n`, registered)).toEqual(['FAE_THREE is in .env.example but not in ENV_VARS (src/core/config.ts)']);
    expect(envExampleProblems(`${ok}\n# needs FAE_OLD as well\n`, registered)).toEqual(['FAE_OLD is in .env.example but not in ENV_VARS (src/core/config.ts)']);
  });
});
