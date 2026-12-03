import { describe, expect, it } from 'vitest';
import { decideRun } from '../src/pipeline/policy.js';
import { filmStates, type ProductionRecord } from '../src/pipeline/production.js';
import { contextBlockers } from '../src/engines/qc/report.js';

const narration = { finalProviders: ['kokoro', 'file'], draftProviders: ['kokoro', 'file', 'flite', 'silent'] };

describe('run policy', () => {
  it('final quality needs an approved script', () => {
    const d = decideRun({ quality: 'final', scriptApproved: false, specProvider: 'kokoro', narration });
    expect(d.allowed).toBe(false);
    expect(d.reason).toMatch(/approve the script/);
  });

  it('final quality refuses a scratch voice even when asked for explicitly', () => {
    expect(decideRun({ quality: 'final', scriptApproved: true, specProvider: 'flite', narration }).allowed).toBe(false);
    expect(decideRun({ quality: 'final', scriptApproved: true, specProvider: 'kokoro', override: 'flite', narration }).allowed).toBe(false);
    expect(decideRun({ quality: 'final', scriptApproved: true, specProvider: 'kokoro', narration })).toMatchObject({ allowed: true, provider: 'kokoro', override: false });
  });

  it('draft runs may use an unapproved script, labelled, and an explicit scratch voice', () => {
    const d = decideRun({ quality: 'draft', scriptApproved: false, specProvider: 'kokoro', override: 'flite', narration });
    expect(d).toMatchObject({ allowed: true, provider: 'flite', override: true });
    expect(d.warnings.join(' ')).toMatch(/UNAPPROVED/);
    expect(d.warnings.join(' ')).toMatch(/overridden/);
  });

  it('unknown providers are refused for drafts too', () => {
    expect(decideRun({ quality: 'preview', scriptApproved: true, specProvider: 'paid-cloud', narration }).allowed).toBe(false);
  });
});

describe('film states stay separate', () => {
  const rec = (over: Partial<ProductionRecord> = {}): ProductionRecord => ({
    project: 'p',
    approvals: { script: { hash: 'h1', by: 'u', at: 't' } },
    history: [
      {
        runId: 'r',
        startedAt: 't',
        status: 'awaiting-approval',
        quality: 'final',
        stages: {},
        qc: 'pass',
        production: { state: 'ready-for-review', blockers: [] },
        output: { file: 'f.mp4', sha256: 'abc', bytes: 1, duration: 1 },
      },
    ],
    ...over,
  });

  it('technical pass and readiness never imply review or approval', () => {
    const s = filmStates(rec(), 'h1');
    expect(s).toMatchObject({ scriptApproved: 'approved', technical: 'pass', production: { state: 'ready-for-review' }, creative: { state: 'pending' }, approval: { state: 'not-approved' } });
  });

  it('a script edit makes the approval stale; review and approval bind to the file hash', () => {
    const s = filmStates(
      rec({ reviews: [{ hash: 'other', file: 'x', state: 'accepted', by: 'u', at: 't' }], approvals: { script: { hash: 'h1', by: 'u', at: 't' }, film: { hash: 'other', by: 'u', at: 't' } } }),
      'h2',
    );
    expect(s.scriptApproved).toBe('stale');
    expect(s.creative.state).toBe('pending');
    expect(s.approval.state).toBe('not-approved');
  });

  it('draft and unapproved runs are blocked from readiness', () => {
    expect(contextBlockers({ quality: 'draft', scriptApproved: false, narrationProvider: 'flite', narrationOverride: true })).toHaveLength(3);
    expect(contextBlockers({ quality: 'final', scriptApproved: true, narrationProvider: 'kokoro', narrationOverride: false })).toEqual([]);
  });
});
