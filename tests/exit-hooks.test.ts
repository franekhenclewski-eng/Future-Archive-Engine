// Synchronous exit hooks (src/core/exit-hooks.ts): what must reach the disk before a signal handler ends the process.
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerSyncExitHook, runSyncExitHooks } from '../src/core/exit-hooks.js';

afterEach(() => {
  runSyncExitHooks();
  vi.restoreAllMocks();
});

describe('synchronous exit hooks', () => {
  it('runs every hook once, in the order registered, then none until registered again', () => {
    const calls: string[] = [];
    registerSyncExitHook(() => calls.push('frames'));
    registerSyncExitHook(() => calls.push('record'));
    expect(runSyncExitHooks()).toBe(2);
    expect(calls).toEqual(['frames', 'record']);
    expect(runSyncExitHooks()).toBe(0);
    expect(calls).toEqual(['frames', 'record']);
  });

  it('skips an unregistered hook', () => {
    const calls: string[] = [];
    const off = registerSyncExitHook(() => calls.push('gone'));
    registerSyncExitHook(() => calls.push('kept'));
    off();
    runSyncExitHooks();
    expect(calls).toEqual(['kept']);
  });

  it('reports a hook that throws on stderr and still runs the others', () => {
    const written: string[] = [];
    vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, s: string) => (written.push(`${fd}:${s}`), s.length)) as never);
    const calls: string[] = [];
    registerSyncExitHook(() => {
      throw new Error('ENOSPC');
    });
    registerSyncExitHook(() => calls.push('after'));
    expect(runSyncExitHooks()).toBe(2);
    expect(calls).toEqual(['after']);
    expect(written).toEqual(['2:exit hook failed: ENOSPC\n']);
  });
});
