/**
 * The QC verdict gate of ADR-039: re-basing the shots, format, duration, decode and av-container checks on validateVideo
 * and adding the faststart, colour and metadata checks must not move a verdict. A two-shot film composed by the
 * production compose (legacy colour, no embedded tags) is checked in three contexts: a draft with the narration
 * overridden to the scratch voice, an approved draft, and a final film. Every check that existed before keeps the status
 * recorded on the code before the change (9a29626, the same scenario run there), the overall verdict and the production
 * blockers stay the same, and the new checks pass because the file is what it declares; the run's `downgrades` check
 * (ADR-042) moves neither the verdict nor the blockers in any of the three contexts. A film made with `--audio none`
 * is checked as one and can never be ready for review.
 *
 * Speech recognition is skipped the same way in every context (FAE_OFFLINE=1, an empty model cache): its check is the
 * blocking WARN "speech model not cached" before and after.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { composeFilm } from '../src/engines/editing/index.js';
import { critiqueSpec } from '../src/engines/story/index.js';
import { runChecks, summarize, type CheckStatus } from '../src/engines/qc/index.js';
import { buildTimeline } from '../src/core/timeline.js';
import { buildSubtitles } from '../src/engines/editing/index.js';
import { loadRenderConfig, loadSeriesConfig } from '../src/core/config.js';
import { downgradesCheck } from '../src/engines/qc/checks.js';
import { downgradesOf, resolveRenderConfig } from '../src/pipeline/render-config.js';
import { VERDICT_CONTEXTS, encodeShot, twoShotSpec, verdictScenario, type VerdictContext } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verdict-'));
const models = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-no-models-'));
beforeAll(() => {
  vi.stubEnv('FAE_OFFLINE', '1');
  vi.stubEnv('FAE_MODEL_CACHE', models);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(models, { recursive: true, force: true });
});

// the statuses the scenario gets on the code before the change (captured there with this file's scenario)
const BEFORE: Record<string, CheckStatus> = {
  shots: 'pass',
  format: 'pass',
  duration: 'pass',
  decode: 'pass',
  'av-container': 'pass',
  'blank-frames': 'pass',
  loudness: 'pass',
  'av-structural': 'pass',
  'av-measured': 'warn',
  'caption-sync': 'pass',
  'safe-area': 'pass',
  logs: 'pass',
  narration: 'warn',
  intelligibility: 'warn',
  exposure: 'pass',
  scene: 'pass',
  framing: 'warn',
  story: 'warn',
  'audio-dead-air': 'pass',
};
const GOLDEN: Record<VerdictContext, { statuses: Record<string, CheckStatus>; blockers: string[] }> = {
  'draft-flite-override': {
    statuses: BEFORE,
    blockers: [
      'WARN Narration source (voice tier)',
      'WARN Narration intelligible in the mix (ASR)',
      'draft quality — not a delivery render',
      'script not approved by the user (unapproved draft run)',
      'narration provider overridden to "flite" for this run',
    ],
  },
  'draft-approved': { statuses: BEFORE, blockers: ['WARN Narration source (voice tier)', 'WARN Narration intelligible in the mix (ASR)', 'draft quality — not a delivery render'] },
  final: { statuses: { ...BEFORE, narration: 'pass' }, blockers: ['WARN Narration intelligible in the mix (ASR)'] },
};

describe('QC verdict stability', () => {
  it('keeps every earlier check, the overall verdict and the production blockers in the draft, flite-override and final contexts', async () => {
    const results = await verdictScenario(tmp);
    for (const [name, golden] of Object.entries(GOLDEN) as Array<[VerdictContext, (typeof GOLDEN)[VerdictContext]]>) {
      const { checks, report } = results[name];
      const statuses = Object.fromEntries(checks.map((c) => [c.id, c.status]));
      for (const [id, status] of Object.entries(golden.statuses)) expect(statuses[id], `${name}: ${id}`).toBe(status);
      expect(report.status, name).toBe('warn');
      expect(report.production.blockers, name).toEqual(golden.blockers);
      // the new checks pass: the file is what its preset and spec declare (legacy colour, no opted-in tags)
      for (const id of ['faststart', 'colour', 'metadata']) expect(statuses[id], `${name}: ${id}`).toBe('pass');
      expect(checks.find((c) => c.id === 'colour')!.detail).toContain('legacy pipeline; matrix not verifiable from tags');
      expect(checks.find((c) => c.id === 'metadata')!.detail).toContain('sidecar only');
      expect(checks.filter((c) => !(c.id in golden.statuses) && !['faststart', 'colour', 'metadata'].includes(c.id)).map((c) => c.id)).toEqual([]);

      // the downgrades check (ADR-042), as the QC stage adds it from the run's downgrades: every shot drawn as asked,
      // the context's narration. It moves neither the verdict nor the blockers: a draft's tier alone passes, and the
      // flite override (a downgrade) warns without blocking at draft, where the narration check already warns and blocks
      const c = VERDICT_CONTEXTS[name];
      const spec = twoShotSpec();
      const config = resolveRenderConfig(
        spec,
        { quality: c.context.quality, ...(c.context.narrationOverride ? { narration: c.context.narrationProvider } : {}) },
        { render: loadRenderConfig(), env: {} },
      );
      const list = downgradesOf(config, {
        shots: Object.fromEntries(Object.entries(config.backends.shots).map(([id, s]) => [id, { backend: s.value }])),
        narration: { provider: c.provider, override: c.context.narrationOverride, tiers: [c.tier], production: c.tier === 'neural' },
        finalProviders: loadSeriesConfig().narration.finalProviders,
      });
      const check = downgradesCheck(c.context.quality, list);
      expect([check.status, list.map((d) => d.kind)], name).toEqual(
        name === 'draft-flite-override' ? ['warn', ['quality-tier', 'narration-scratch']] : name === 'final' ? ['pass', []] : ['pass', ['quality-tier']],
      );
      const again = summarize(spec, report.file, [...checks, check], {}, c.context);
      expect(again.status, `${name} with the downgrades check`).toBe(report.status);
      expect(again.production.blockers, `${name} with the downgrades check`).toEqual(golden.blockers);
    }
  });

  it('checks a film made with --audio none as one: no audio expected, every sound check a blocking WARN', async () => {
    const spec = twoShotSpec();
    const timeline = buildTimeline(spec);
    const dir = path.join(tmp, 'silent');
    fs.mkdirSync(dir, { recursive: true });
    const shotFiles = timeline.shots.map((s) => encodeShot(path.join(dir, `${s.id}.mp4`), { width: 72, height: 128, fps: 30, frames: s.renderFrames }));
    const subs = buildSubtitles(spec, timeline, []);
    const film = path.join(dir, 'film.mp4');
    const reason = 'requested with --audio none';
    await composeFilm({ timeline, shotFiles, audio: { kind: 'none', reason }, outFile: film, size: { width: 72, height: 128 }, encode: 'review', log: new Logger('test', { quiet: true }) });
    const checks = await runChecks({
      spec,
      timeline,
      finalFile: film,
      shotFiles,
      layout: subs.boxes,
      cueSheet: { duration: timeline.duration, lines: [], cues: [] },
      logFiles: [],
      critique: critiqueSpec(spec),
      preset: 'review-h264@1.0.0',
      audio: { present: false, reason },
    });
    const by = Object.fromEntries(checks.map((c) => [c.id, c]));
    expect(by.format).toMatchObject({ status: 'pass', title: 'Delivery format (H.264, no audio, 72x128, 30 fps, 9:16)' });
    expect(by.format.detail).toMatch(/; no audio \(requested with --audio none\)$/);
    // Review fix: av-structural (sound events anchored to shots) passed on the empty cue sheet of a film without sound
    for (const id of ['av-container', 'loudness', 'av-structural', 'av-measured', 'caption-sync', 'narration', 'intelligibility', 'audio-dead-air'])
      expect(by[id], id).toMatchObject({ status: 'warn', blocksProduction: true, detail: `not applicable: no audio (${reason})` });
    for (const id of ['shots', 'duration', 'decode', 'faststart', 'colour', 'metadata']) expect(by[id].status, id).toBe('pass');
    const report = summarize(spec, film, checks, {}, { quality: 'final', scriptApproved: true, narrationProvider: 'none', narrationOverride: false, audio: { present: false, reason } });
    expect(report.production.state).toBe('blocked');
    expect(report.production.blockers).toEqual(expect.arrayContaining(['WARN Loudness (EBU R128, target −14 LUFS)', 'WARN Narration source (voice tier)']));
    // a film with the mix checked as silent (or the other way round) fails its format
    const mixed = await runChecks({ spec, timeline, finalFile: film, shotFiles, layout: subs.boxes, cueSheet: { duration: timeline.duration, lines: [], cues: [] }, logFiles: [] });
    expect(mixed.find((c) => c.id === 'format')).toMatchObject({ status: 'fail', detail: 'no audio stream' });
  });
});
