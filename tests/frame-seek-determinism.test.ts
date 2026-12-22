/**
 * The seek-determinism gate of Three.js frame-level resume (ADR-037; FRAME_RESUME_CAPABLE in src/lib/media/frames.ts):
 * rendering frame k right after a fresh load must give the frame k of an uninterrupted render. Session A renders frames
 * 0…k+1 in order; a new session B (a new browser) loads the shot and renders k and k+1 directly; the PNG bytes must be
 * equal. Two testbed shots (never an archive spec) with time-dependent content, at every quality tier (AO, DOF,
 * environment map, particles, grain at the upper ones). Needs Chromium (skipped without it, as in static-and-unit; it
 * runs in integration-render). Each browser session is the test's own and closes when vitest aborts the test
 * (tests/runtime-test-session.ts), so a timed-out draft test does not go on rendering beside the final one. `it.for`,
 * not `it.each`: vitest's it.each calls the test without its context (`signal`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { HAS_CHROMIUM } from './frame-helpers.js';
import { withOwnSession } from './runtime-test-session.js';

const ID = 'testbed-cinematic-reference';
// S05: emergency-alert look (time-driven alarm lights), a researcher; S11: industrial-dust look (particles), security
const SHOTS = ['S05', 'S11'];
const K = 7;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

describe.skipIf(!HAS_CHROMIUM)('seek determinism of the Three.js runtime (Chromium)', () => {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', ID, 'project.json'), 'utf8')));
  beforeAll(async () => {
    const { ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
    await ensureRuntimeBuilt();
  }, 300_000);

  it.for(['draft', 'preview', 'high', 'final'] as const)('%s: frames k and k+1 rendered after a fresh load equal those of an uninterrupted render', { timeout: 900_000 }, async (q, { signal }) => {
    const { RuntimeSession, buildPayload } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    const open = () => RuntimeSession.open(QUALITY[q]);
    for (const id of SHOTS) {
      const shot = spec.shots.find((s) => s.id === id)!;
      const payload = buildPayload(spec, shot, QUALITY[q]);
      const sequential = await withOwnSession(signal, open, async (a) => {
        await a.load(payload);
        const out: string[] = [];
        for (let f = 0; f <= K + 1; f++) out.push(sha(await a.renderPng(f)));
        return out;
      });
      const { seeked, fingerprint } = await withOwnSession(signal, open, async (b) => {
        const fp = await b.fingerprint();
        await b.load(payload);
        const out: string[] = [];
        for (const f of [K, K + 1]) out.push(sha(await b.renderPng(f)));
        return { seeked: out, fingerprint: fp };
      });
      console.log(
        `frame-seek-determinism ${q} ${ID} ${id}: f${K} ${sequential[K].slice(0, 12)} / ${seeked[0].slice(0, 12)}, f${K + 1} ${sequential[K + 1].slice(0, 12)} / ${seeked[1].slice(0, 12)} (${fingerprint.chromium}; ${fingerprint.gl})`,
      );
      // frames that differ from each other: the shot moves, so equal hashes are not a still picture
      expect(new Set(sequential).size).toBeGreaterThan(1);
      expect(seeked).toEqual([sequential[K], sequential[K + 1]]);
    }
  });
});
