// RuntimeSession.open (src/engines/render/host/render-shot.ts) closes the browser it launched when a later step fails.
//
// Regression (verifier of Graphify finding G7-40, pull request 7): open() launched Chromium and then set up the page; a
// step after the launch that threw (an invalid quality profile, a failed page set-up or page load) left the browser
// open. No caller got a session to close, and the open browser kept the process alive: `fae` reports an error by
// setting process.exitCode, so `fae stills --quality=bogus` printed the error and was still running 5 minutes later.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSession } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';

const REPO = path.join(import.meta.dirname, '..');
const HAS_CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe('RuntimeSession.open', () => {
  afterEach(() => vi.restoreAllMocks());

  it('closes the browser it launched when a step after the launch fails, and rethrows that error', async () => {
    const failure = new Error('newPage failed');
    const browser = { newPage: vi.fn().mockRejectedValue(failure), close: vi.fn().mockResolvedValue(undefined) };
    vi.spyOn(chromium, 'launch').mockResolvedValue(browser as unknown as Browser);
    await expect(RuntimeSession.open(QUALITY.draft)).rejects.toBe(failure);
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it('closes it when the runtime page fails to load, and a failing close does not hide the cause', async () => {
    const failure = new Error('page.goto: net::ERR_FAILED');
    const page = { on: vi.fn(), route: vi.fn().mockResolvedValue(undefined), goto: vi.fn().mockRejectedValue(failure), waitForFunction: vi.fn() };
    const browser = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockRejectedValue(new Error('browser has been closed')) };
    vi.spyOn(chromium, 'launch').mockResolvedValue(browser as unknown as Browser);
    await expect(RuntimeSession.open(QUALITY.draft)).rejects.toBe(failure);
    expect(browser.close).toHaveBeenCalledOnce();
    expect(page.waitForFunction).not.toHaveBeenCalled();
  });

  it('keeps the browser open when every step succeeds: the session owns it', async () => {
    const page = { on: vi.fn(), route: vi.fn().mockResolvedValue(undefined), goto: vi.fn().mockResolvedValue(null), waitForFunction: vi.fn().mockResolvedValue(undefined) };
    const browser = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) };
    vi.spyOn(chromium, 'launch').mockResolvedValue(browser as unknown as Browser);
    const session = await RuntimeSession.open(QUALITY.draft);
    expect(browser.newPage).toHaveBeenCalledWith({ viewport: { width: QUALITY.draft.width, height: QUALITY.draft.height } });
    expect(session.browser).toBe(browser);
    expect(browser.close).not.toHaveBeenCalled();
    await session.close();
    expect(browser.close).toHaveBeenCalledOnce();
  });

  // With a real Chromium (skipped where none is installed, as in CI's unit job): a process that fails in open() after the
  // launch and reports the error the way `fae` does (process.exitCode, no process.exit) ends on its own. On the old code
  // it was still running when the timeout stopped it.
  it.skipIf(!HAS_CHROMIUM)(
    'a process whose open() fails after the launch exits on its own, with the error',
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-runtime-open-'));
      try {
        const script = path.join(dir, 'open-fails.ts');
        const module = pathToFileURL(path.join(REPO, 'src', 'engines', 'render', 'host', 'render-shot.ts')).href;
        fs.writeFileSync(
          script,
          [
            `import { RuntimeSession } from ${JSON.stringify(module)};`,
            // no quality profile: open() fails reading its width, after Chromium has started (an unknown --quality did this)
            `RuntimeSession.open(undefined as never).catch((e: Error) => {`,
            `  console.error('open failed: ' + e.message);`,
            `  process.exitCode = 1;`,
            `});`,
          ].join('\n'),
        );
        const tsx = path.join(REPO, 'node_modules', '.bin', 'tsx');
        const r = spawnSync(tsx, [script], { encoding: 'utf8', timeout: 20_000 });
        // at the timeout spawnSync stops tsx, which ends its child and exits (status 1 here): only `error` tells
        expect((r.error as NodeJS.ErrnoException | undefined)?.code, 'still running at the timeout: the browser it launched kept it alive').toBeUndefined();
        expect(r.signal).toBeNull();
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("open failed: Cannot read properties of undefined (reading 'width')");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    40_000,
  );
});

// The render stage closes a worker's session in its retry handler and at the worker's end (src/pipeline/stages/render.ts)
// and relies on close() never rejecting: a rejection there would end the shot's retries and hide the attempt's error
// (Graphify findings G7-17 and R12-5 on pull request 7, both classified FALSE_POSITIVE on this property).
describe('RuntimeSession.close', () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves when the browser's close rejects (a browser that has crashed or is already closed)", async () => {
    const page = { on: vi.fn(), route: vi.fn().mockResolvedValue(undefined), goto: vi.fn().mockResolvedValue(null), waitForFunction: vi.fn().mockResolvedValue(undefined) };
    const browser = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockRejectedValue(new Error('Target page, context or browser has been closed')) };
    vi.spyOn(chromium, 'launch').mockResolvedValue(browser as unknown as Browser);
    const session = await RuntimeSession.open(QUALITY.draft);
    await expect(session.close()).resolves.toBeUndefined();
    expect(browser.close).toHaveBeenCalledOnce();
  });
});
