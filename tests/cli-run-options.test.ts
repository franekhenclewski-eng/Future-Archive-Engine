// What `fae produce` and `fae render` hand the pipeline, and the summary they print (src/cli/commands/_run.ts,
// produce.ts, render.ts), with runPipeline replaced: no run is made.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { command as produce } from '../src/cli/commands/produce.js';
import { command as render } from '../src/cli/commands/render.js';
import type { RunOptions, RunResult } from '../src/pipeline/runner.js';

const h = vi.hoisted(() => ({ opts: [] as RunOptions[], result: undefined as RunResult | undefined }));
vi.mock('../src/pipeline/runner.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/runner.js')>();
  return {
    ...orig,
    runPipeline: async (_id: string, o: RunOptions) => {
      h.opts.push(o);
      return h.result ?? { status: 'stopped', runId: 'r', logFile: 'x.jsonl' };
    },
  };
});

/** run a command line; the options runPipeline got and the lines it printed */
const run = async (argv: string[]) => {
  h.opts.length = 0;
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  try {
    await (argv[0] === 'render' ? render : produce).run(parseArgs(argv));
  } finally {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  }
  return { opts: h.opts[0]!, lines };
};
afterEach(() => {
  h.result = undefined;
});

describe('produce and render: run options', () => {
  it('forces the shots --force lists, for render as for produce; --shot forces its own shots', async () => {
    expect((await run(['produce', 'X', '--force=S01,S02', '--quality', 'draft'])).opts.force).toEqual(['S01', 'S02']);
    expect((await run(['render', 'X', '--force=S01,S02', '--quality', 'draft'])).opts.force).toEqual(['S01', 'S02']);
    expect((await run(['render', 'X', '--force', '--quality', 'draft'])).opts.force).toBe(true);
    expect((await run(['render', 'X', '--quality', 'draft'])).opts.force).toBe(false);
    expect((await run(['render', 'X', '--shot', 'S03', '--quality', 'draft'])).opts).toMatchObject({ force: ['S03'], only: ['S03'], stopAfter: 'render' });
  });
});

describe('produce: the run summary', () => {
  const finished = (quality: string, production: { state: 'ready-for-review' | 'blocked'; blockers: string[] } = { state: 'ready-for-review', blockers: [] }) =>
    ({
      status: quality === 'final' ? 'awaiting-approval' : 'succeeded',
      runId: 'r',
      logFile: 'x.jsonl',
      finalFile: `out/my-film.${quality}.mp4`,
      report: { status: 'pass', production, checks: [] },
    }) as unknown as RunResult;

  it('tells how to approve only a final film, with its id; a draft, preview or high film is for review only', async () => {
    for (const quality of ['draft', 'preview', 'high']) {
      h.result = finished(quality);
      const ready = (await run(['produce', 'my-film', '--quality', quality])).lines.find((l) => l.startsWith('ready:'));
      expect(ready).toBe(`ready:  for review only (a ${quality} film cannot be approved)`);
    }
    h.result = finished('final');
    const ready = (await run(['produce', 'my-film', '--quality', 'final'])).lines.find((l) => l.startsWith('ready:'));
    expect(ready).toBe('ready:  ready for review (NOT approved — after watching it, run: npm run fae -- approve my-film film)');
    h.result = finished('final', { state: 'blocked', blockers: ['scratch narration'] });
    expect((await run(['produce', 'my-film', '--quality', 'final'])).lines).toContain('ready:  BLOCKED — scratch narration');
  });
});
