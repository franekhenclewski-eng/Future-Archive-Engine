// `fae engines`: the state it prints for an engine that config/engines.json names in "disabled". Only an engine whose
// activation is `engines-config` is switched there (ADR-048); the command printed DISABLED for any name in the list, so
// a required engine, or Cycles (switched by config/render.json), read as off while it ran (docs/architecture W2).
import { afterEach, expect, it, vi } from 'vitest';

const disabled = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock('../src/core/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/config.js')>()),
  loadEnginesConfig: () => ({ disabled: disabled.list }),
}));

const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.resetModules();
});

/** The lines `fae engines` prints with this "disabled" list. */
async function engines(list: string[]): Promise<string[]> {
  disabled.list = list;
  process.argv = [argv[0], 'main.ts', 'engines'];
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((s: unknown) => void lines.push(...String(s).split('\n')));
  await import('../src/cli/main.js');
  await vi.waitFor(() => expect(lines.some((l) => l === 'compatibility: OK' || l === 'INCOMPATIBLE:')).toBe(true), { timeout: 90_000 });
  return lines;
}
const row = (lines: string[], id: string) => lines.find((l) => l.startsWith(`${id} `));

it('prints DISABLED for the engine config/engines.json switches off', async () => {
  const lines = await engines(['models']);
  expect(row(lines, 'models')).toMatch(/^models +v\S+ +contract \S+ +DISABLED/);
}, 120_000);

it('does not print DISABLED for an engine it cannot switch: the state stays, and the name is a problem', async () => {
  const lines = await engines(['cycles', 'story']);
  expect(row(lines, 'cycles')).toMatch(/^cycles +v\S+ +contract \S+ +optional/);
  expect(row(lines, 'story')).toMatch(/^story +v\S+ +contract \S+ +required/);
  const problems = lines.slice(lines.indexOf('INCOMPATIBLE:') + 1).join('\n');
  expect(problems).toContain('cycles: "disabled" in config/engines.json does not switch this engine');
  expect(problems).toContain('story: required engine cannot be disabled');
}, 120_000);
