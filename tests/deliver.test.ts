/** Delivery package: limitations are stated from the record, never invented; the audio report lists layers. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioReport, deliveryDirectoryName, limitationsOf } from '../src/pipeline/deliver.js';
import type { FilmStates, HistoryEntry } from '../src/pipeline/production.js';

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  runId: 'r1',
  startedAt: '',
  status: 'awaiting-approval',
  quality: 'final',
  stages: {},
  scriptApproved: true,
  specHash: 'h',
  ...over,
});
const states = (over: Partial<FilmStates> = {}): FilmStates => ({
  scriptApproved: 'approved',
  technical: 'pass',
  production: { state: 'ready-for-review', blockers: [] },
  creative: { state: 'accepted' },
  approval: { state: 'approved' },
  ...over,
});

describe('delivery', () => {
  it('rejects traversal components in delivery quality and runId', () => {
    expect(deliveryDirectoryName('final', '2026-12-15T19-54-40-347Z')).toBe('final-2026-12-15T19-54-40-347Z');
    expect(() => deliveryDirectoryName('../final', 'r1')).toThrow(/invalid delivery quality/);
    expect(() => deliveryDirectoryName('final', '../../project.json')).toThrow(/invalid delivery runId/);
    expect(() => deliveryDirectoryName('final', '..')).toThrow(/invalid delivery runId/);
  });

  it('a final, approved, clean film has no limitations', () => {
    expect(limitationsOf(entry(), [{ id: 'loudness', title: '', status: 'pass', detail: '' }], states(), true)).toEqual([]);
  });

  it('states every limitation the record shows', () => {
    const l = limitationsOf(
      entry({ quality: 'draft', scriptApproved: false, narration: { provider: 'flite', override: true, tiers: ['scratch'], production: false } }),
      [{ id: 'exposure', title: '', status: 'warn', detail: 'S07 dark' }],
      states({ scriptApproved: 'stale', creative: { state: 'pending' }, approval: { state: 'not-approved' } }),
      false,
    ).join('\n');
    for (const re of [
      /draft quality/,
      /UNAPPROVED/,
      /stale/,
      /spec has changed/,
      /flite.*not production narration.*override/,
      /QC WARN exposure/,
      /Creative review: pending/,
      /Only the user approves/,
    ])
      expect(l).toMatch(re);
  });

  it('does not claim the spec changed when the run did not record it', () => {
    const l = limitationsOf(entry({ specHash: undefined }), [], states(), null).join('\n');
    expect(l).toMatch(/Cannot verify/);
    expect(l).not.toMatch(/spec has changed/);
  });

  it('audio report summarises layers and audio checks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deliver-'));
    const cues = path.join(dir, 'cues.json');
    fs.writeFileSync(
      cues,
      JSON.stringify([
        { kind: 'sfx', id: 'alarm' },
        { kind: 'sfx', id: 'alarm' },
        { kind: 'music', id: 'archive-tension' },
      ]),
    );
    const r = audioReport(
      [
        { id: 'loudness', title: '', status: 'pass', detail: '-14 LUFS' },
        { id: 'exposure', title: '', status: 'warn', detail: 'not audio' },
      ],
      cues,
    );
    fs.rmSync(dir, { recursive: true, force: true });
    expect(r).toMatch(/\| sfx \| 2 \| alarm \|/);
    expect(r).toMatch(/loudness \| PASS/);
    expect(r).not.toMatch(/exposure/);
  });
});
