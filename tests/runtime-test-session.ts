/**
 * A runtime session of one test's own (every Chromium-gated test that renders on one; first written for
 * tests/continuity-runtime.test.ts), closed when the test ends and as soon as vitest aborts the test's `signal` (it
 * does so when the test times out). A vitest timeout fails the test but does not stop it: its async work carries on. On
 * a session shared with the next tests, that work kept loading shots into the page they read (CI of pull request 18:
 * the rig test sampled testbed-production-film's S03 and S04 cameras). On a session of its own, closed at the abort,
 * its next runtime call fails and no other test's page is touched.
 */
export async function withOwnSession<S extends { close(): Promise<void> }, T>(signal: AbortSignal, open: () => Promise<S>, use: (session: S) => Promise<T>): Promise<T> {
  const session = await open();
  const close = () => void session.close().catch(() => undefined);
  signal.addEventListener('abort', close, { once: true });
  try {
    // aborted while the browser opened: nothing runs on it
    signal.throwIfAborted();
    return await use(session);
  } finally {
    signal.removeEventListener('abort', close);
    await session.close();
  }
}
