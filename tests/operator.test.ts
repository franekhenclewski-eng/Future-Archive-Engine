// Who approvals and creative reviews are recorded as. The value is written into the committed
// projects/<id>/production.json, so it must never default to the OS user name (often a personal name).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { operatorName } from '../src/core/config.js';

const SRC = path.join(import.meta.dirname, '..', 'src');

describe('operator recorded with approvals', () => {
  it('defaults to the neutral "operator", whatever the OS user is', () => {
    expect(operatorName({})).toBe('operator');
    expect(operatorName({ USER: 'someone', LOGNAME: 'someone', USERNAME: 'someone' })).toBe('operator');
  });

  it('FAE_OPERATOR wins', () => {
    expect(operatorName({ FAE_OPERATOR: 'archive-desk' })).toBe('archive-desk');
  });

  it('the CLI records approvals and reviews through it, and no source reads the OS user name', () => {
    // the CLI's one operator helper (src/cli/command.ts), used by main.ts and by the command modules that record approvals
    expect(fs.readFileSync(path.join(SRC, 'cli', 'command.ts'), 'utf8')).toMatch(/export const operator = \(\) => operatorName\(\);/);
    for (const f of ['main.ts', path.join('commands', 'approve.ts'), path.join('commands', '_run.ts')])
      expect(fs.readFileSync(path.join(SRC, 'cli', f), 'utf8')).toMatch(/import \{[^}]*\boperator\b[^}]*\} from '\.{1,2}\/command\.js';/);
    // os.userInfo().homedir is no user name: src/core/paths.ts reads it to write the home directory as ~ in records
    const readsUser = /\buserInfo\s*\((?!\)\.homedir\b)|process\.env\.(USER|LOGNAME|USERNAME)\b/;
    for (const s of ['os.userInfo().username', 'const { username } = os.userInfo();', 'os.userInfo({ encoding: "utf8" })']) expect(readsUser.test(s), s).toBe(true);
    expect(readsUser.test('os.userInfo().homedir')).toBe(false);
    const readers = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.(ts|mjs|js)$/.test(f)).filter((f) => readsUser.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
    expect(readers).toEqual([]);
  });
});

describe('operator name edge cases', () => {
  it('an empty or blank FAE_OPERATOR records "operator", not an empty name; surrounding spaces are dropped', () => {
    expect(operatorName({ FAE_OPERATOR: '' })).toBe('operator');
    expect(operatorName({ FAE_OPERATOR: '  \t' })).toBe('operator');
    expect(operatorName({ FAE_OPERATOR: ' archive-desk ' })).toBe('archive-desk');
  });
});
