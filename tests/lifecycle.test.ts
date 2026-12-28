// The production lifecycle (src/pipeline/lifecycle.ts, ADR-035): every cell of the run and queue transition tables,
// the completion evidence, every rule of the derived production phase, every phase × command pair, the version guard
// of approve film / deliver, the options a resume replays, and when `fae cancel` sends SIGTERM.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CatalogueEntry, CatalogueFile } from '../src/pipeline/catalogue.js';
import type { DirLockOwner } from '../src/pipeline/dir-lock.js';
import { REQUIRED_EVIDENCE } from '../src/pipeline/evidence.js';
import {
  COMPLETION_STATUSES,
  CommandNotAllowedError,
  EvidenceMissingError,
  FORCE_AFTER_MS,
  IllegalTransitionError,
  PHASE_COMMANDS,
  PRODUCTION_PHASES,
  QUEUE_TRANSITIONS,
  RUN_STATUSES,
  assertCommandAllowed,
  assertCompletionEvidence,
  assertVersionCommandAllowed,
  canTransitionRun,
  cancelSignalDecision,
  commandAllowed,
  noteReconciled,
  productionPhase,
  replayRunOptions,
  resumePlan,
  runOptionsRecord,
  startRunEntry,
  transitionQueueJob,
  transitionRun,
  type PhaseCommand,
  type ProductionPhase,
  type QueueStatus,
} from '../src/pipeline/lifecycle.js';
import { interruptionEnd, readCancelRequest } from '../src/pipeline/run-signals.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { scriptHash, type HistoryEntry, type ProductionRecord, type RunEvidence, type RunStatus } from '../src/pipeline/production.js';

const entry = (status: RunStatus, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({ runId: `r-${status}`, startedAt: 't0', status, quality: 'draft', stages: {}, ...extra });
/** Evidence that satisfies every item a completion can need (REQUIRED_EVIDENCE grows as the pipeline gains the steps). */
const COMPLETE: RunEvidence = { qc: 'pass', video: { ok: true, at: 't1' }, registered: 1 };

describe('run transitions', () => {
  // the table of the design (§2.2), written out here independently of RUN_TRANSITIONS: ✓ = allowed
  const ALLOWED: Record<string, RunStatus[]> = {
    '(new)': ['running'],
    running: ['stopped', 'succeeded', 'awaiting-approval', 'failed', 'interrupted', 'cancelled'],
    stopped: [],
    succeeded: [],
    'awaiting-approval': [],
    failed: [],
    interrupted: [],
    cancelled: [],
  };

  it('has exactly the cells of the table: a new run only starts running, a running run ends, an ended run is final', () => {
    expect([...RUN_STATUSES].sort()).toEqual(['awaiting-approval', 'cancelled', 'failed', 'interrupted', 'running', 'stopped', 'succeeded']);
    for (const from of [null, ...RUN_STATUSES]) for (const to of RUN_STATUSES) expect(canTransitionRun(from, to), `${from ?? '(new)'} → ${to}`).toBe(ALLOWED[from ?? '(new)'].includes(to));
  });

  it('applies every allowed cell through transitionRun (recording it) and refuses every other one, changing nothing', () => {
    for (const from of RUN_STATUSES)
      for (const to of RUN_STATUSES) {
        const e = entry(from, { evidence: COMPLETE });
        if (ALLOWED[from].includes(to)) {
          const t = transitionRun(e, to, 'why', { at: 'now' });
          expect(t).toEqual({ from, to, at: 'now', reason: 'why' });
          expect(e.status).toBe(to);
          expect(e.transitions).toEqual([t]);
        } else {
          expect(() => transitionRun(e, to, 'why'), `${from} → ${to}`).toThrow(IllegalTransitionError);
          expect(e.status).toBe(from);
          expect(e.transitions).toBeUndefined();
        }
      }
  });

  // Review fix: transitionRun merged the evidence it was given into the entry before it checked the transition, so a
  // refused transition (it "changes nothing") still replaced the entry's evidence
  it('leaves the evidence of an entry as it was when it refuses a transition that carries evidence', () => {
    const e = entry('succeeded', { evidence: { qc: 'pass' } });
    expect(() => transitionRun(e, 'failed', 'x', { evidence: { qc: 'fail' } })).toThrow(IllegalTransitionError);
    expect(e).toEqual(entry('succeeded', { evidence: { qc: 'pass' } }));
    // an applied transition records the evidence it carries, also when the completion it asks for ends failed
    const r = entry('running');
    expect(transitionRun(r, 'succeeded', 'done', { evidence: { qc: 'fail' } }).to).toBe('failed');
    expect(r.evidence).toEqual({ qc: 'fail' });
  });

  it('starts a run as the transition from no entry to running, status first in the record', () => {
    const e = startRunEntry({ runId: 'r1', startedAt: 't0', quality: 'draft', stages: {} });
    expect(e.status).toBe('running');
    expect(e.transitions).toEqual([{ from: null, to: 'running', at: 't0', reason: 'run started' }]);
    expect(Object.keys(e).slice(0, 4)).toEqual(['runId', 'startedAt', 'status', 'transitions']);
  });

  it('turns a completion without its evidence into failed, naming what is missing or failed', () => {
    for (const to of COMPLETION_STATUSES) {
      // without any evidence: every item the pipeline requires today is named
      const missing = entry('running');
      expect(transitionRun(missing, to, 'done')).toMatchObject({ from: 'running', to: 'failed', reason: `evidence missing: ${REQUIRED_EVIDENCE.join(', ')}` });
      expect(missing.status).toBe('failed');
      // with the QC verdict only, the validation of the encoded film and the catalogue version are still missing
      const qcOnly = entry('running', { evidence: { qc: 'pass' } });
      expect(transitionRun(qcOnly, to, 'done')).toMatchObject({ to: 'failed', reason: 'evidence missing: video, registered' });
      // a film that passed QC and validation but was never registered in the catalogue is not a finished run
      const unregistered = entry('running', { evidence: { qc: 'pass', video: { ok: true, at: 't1' } } });
      expect(transitionRun(unregistered, to, 'done')).toMatchObject({ to: 'failed', reason: 'evidence missing: registered' });
      const failing = entry('running', { evidence: { ...COMPLETE, qc: 'fail' } });
      expect(transitionRun(failing, to, 'done').reason).toBe('evidence failed: qc (fail)');
      const invalid = entry('running', { evidence: { ...COMPLETE, video: { ok: false, at: 't1' } } });
      expect(transitionRun(invalid, to, 'done').reason).toBe('evidence failed: video (validation failed)');
      const ok = entry('running');
      expect(transitionRun(ok, to, 'done', { evidence: { ...COMPLETE, qc: 'warn' } })).toMatchObject({ to, reason: 'done' });
      expect(ok.evidence).toEqual({ ...COMPLETE, qc: 'warn' });
    }
    // the QC verdict, the validated video and the registered catalogue version
    expect(REQUIRED_EVIDENCE).toEqual(['qc', 'video', 'registered']);
    // what is missing and what failed are both named
    const both = entry('running', { evidence: { qc: 'pass', video: { ok: false, at: 'x' } } });
    expect(transitionRun(both, 'succeeded', 'done').reason).toBe('evidence missing: registered; evidence failed: video (validation failed)');
    // a caller may still name a shorter list (a stage test that stops before register)
    expect(transitionRun(entry('running', { evidence: { qc: 'pass' } }), 'succeeded', 'done', { required: ['qc'] }).to).toBe('succeeded');
    // stopped, failed, interrupted and cancelled need no evidence
    for (const to of ['stopped', 'failed', 'interrupted', 'cancelled'] as const) expect(transitionRun(entry('running'), to, 'x').to).toBe(to);
    expect(() => assertCompletionEvidence(entry('running'))).toThrow(EvidenceMissingError);
    expect(() => assertCompletionEvidence(entry('running', { evidence: { qc: 'pass' } }))).toThrow(EvidenceMissingError);
    expect(() => assertCompletionEvidence(entry('running', { evidence: { qc: 'pass' } }), ['qc'])).not.toThrow();
    expect(() => assertCompletionEvidence(entry('running', { evidence: COMPLETE }))).not.toThrow();
  });

  it('records the reconciler’s end of a run as a transition (once)', () => {
    const e = entry('interrupted', { error: 'interrupted: its process ended', transitions: [{ from: null, to: 'running', at: 't0', reason: 'run started' }] });
    noteReconciled(e, 'now');
    noteReconciled(e, 'later');
    expect(e.transitions!.slice(1)).toEqual([{ from: 'running', to: 'interrupted', at: 'now', reason: 'interrupted: its process ended' }]);
  });

  // Review fix: a run whose end reached only its journal (interrupted.json: the record lock stayed held) as cancelled
  // lost who cancelled it and why when the reconciler applied the journal
  it('keeps who cancelled a run the reconciler ends as cancelled, and gives an interrupted run no cancel', () => {
    const started = [{ from: null, to: 'running' as const, at: 't0', reason: 'run started' }];
    const c = entry('cancelled', { error: 'cancelled by tester (wrong take): interrupted by SIGTERM', finishedAt: 'then', transitions: started });
    noteReconciled(c, 'now', { by: 'tester', at: 'then', reason: 'wrong take' });
    expect(c.cancel).toEqual({ by: 'tester', at: 'then', reason: 'wrong take' });
    expect(c.transitions!.at(-1)).toEqual({ from: 'running', to: 'cancelled', at: 'then', reason: 'cancelled by tester (wrong take): interrupted by SIGTERM' });
    const i = entry('interrupted', { error: 'interrupted: its process ended', transitions: started });
    noteReconciled(i, 'now', { by: 'tester', at: 'then' });
    expect(i.cancel).toBeUndefined();
  });

  it('decides the signal handler’s status by the cancel request: cancelled with one, interrupted without', () => {
    expect(interruptionEnd('interrupted by SIGTERM', undefined)).toEqual({ status: 'interrupted', reason: 'interrupted by SIGTERM' });
    const cancel = { by: 'tester', at: 't', reason: 'wrong take' };
    expect(interruptionEnd('interrupted by SIGTERM', cancel)).toEqual({ status: 'cancelled', reason: 'cancelled by tester (wrong take): interrupted by SIGTERM', cancel });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cancel-file-'));
    try {
      const f = path.join(dir, 'cancel.request');
      expect(readCancelRequest(f)).toBeUndefined();
      fs.writeFileSync(f, JSON.stringify(cancel));
      expect(readCancelRequest(f)).toEqual(cancel);
      fs.writeFileSync(f, 'not json'); // a damaged request still counts
      expect(readCancelRequest(f)).toMatchObject({ by: 'unknown' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('queue transitions', () => {
  const STATUSES: QueueStatus[] = ['queued', 'running', 'done', 'failed', 'cancelled'];
  const ALLOWED: Record<QueueStatus, QueueStatus[]> = {
    queued: ['running', 'cancelled'],
    running: ['done', 'failed', 'queued', 'cancelled'],
    failed: ['queued'],
    done: [],
    cancelled: [],
  };

  it('has exactly the cells of the table: done and cancelled are terminal', () => {
    expect(Object.keys(QUEUE_TRANSITIONS).sort()).toEqual([...STATUSES].sort());
    for (const from of STATUSES)
      for (const to of STATUSES) {
        const job = { id: 'j', status: from };
        if (ALLOWED[from].includes(to)) {
          transitionQueueJob(job, to);
          expect(job.status).toBe(to);
        } else {
          expect(() => transitionQueueJob(job, to), `${from} → ${to}`).toThrow(IllegalTransitionError);
          expect(job.status).toBe(from);
        }
      }
  });
});

describe('production phase', () => {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', 'testbed-temporal-reference', 'project.json'), 'utf8')));
  const rec = (o: Partial<ProductionRecord> = {}): ProductionRecord => ({ project: spec.id, approvals: {}, history: [], ...o });
  const approved = { script: { hash: scriptHash(spec), by: 'x', at: 't' } };
  const owner = (): DirLockOwner => ({ pid: 1, host: 'h', token: crypto.randomUUID(), since: 't' });
  const live = { ownerEnded: () => false, specValid: true };
  const sha = (c: string) => c.repeat(64);
  const version = (v: number, status: CatalogueEntry['status'], o: Partial<CatalogueEntry> = {}): CatalogueEntry =>
    ({ id: `${spec.id}@v${v}`, version: v, status, outputs: [{ kind: 'final', path: `v${v}.mp4`, sha256: sha(String(v)), bytes: 1, present: true }], deliveries: [], ...o }) as CatalogueEntry;
  const catalogue = (...entries: CatalogueEntry[]): CatalogueFile => ({ schema: 'fae.catalogue/1', project: spec.id, nextVersion: entries.length + 1, entries });

  it('rule 1: retired wins over everything, even a run in progress', () => {
    expect(productionPhase(rec({ retired: { at: 't', by: 'x' }, approvals: approved }), spec, owner(), undefined, live)).toBe('retired');
  });

  it('rule 2: in-production while an owner that has not ended holds the run lock; an ended owner does not count', () => {
    expect(productionPhase(rec({ history: [entry('failed')] }), spec, owner(), undefined, live)).toBe('in-production');
    expect(productionPhase(rec({ history: [entry('failed')] }), spec, owner(), undefined, { ownerEnded: () => true })).toBe('failed');
    // the default judge: a holder on another host counts as live while it holds the lock (dirLockOwnerEnded)
    expect(productionPhase(rec(), spec, { ...owner(), host: `not-${os.hostname()}` }, undefined)).toBe('in-production');
  });

  it('rule 3: the latest run’s interrupted, failed or cancelled status; a latest run still recorded running without a live lock is interrupted', () => {
    for (const s of ['interrupted', 'failed', 'cancelled'] as const)
      expect(productionPhase(rec({ history: [entry('succeeded'), entry(s)], approvals: approved }), spec, undefined, undefined, live)).toBe(s);
    expect(productionPhase(rec({ history: [entry('running')] }), spec, undefined, undefined, live)).toBe('interrupted');
    // an earlier failure does not count once a later run ended otherwise
    expect(productionPhase(rec({ history: [entry('failed'), entry('stopped')], approvals: approved }), spec, undefined, undefined, live)).toBe('ready');
  });

  it('rules 4–6: delivered, completed, review from the catalogue (with the history fallbacks before the catalogue)', () => {
    const delivered = version(2, 'approved', { deliveries: [{ retrieval: { state: 'user-confirmed' } } as CatalogueEntry['deliveries'][number]] });
    expect(productionPhase(rec({ approvals: { ...approved, film: { hash: sha('2'), by: 'x', at: 't' } } }), spec, undefined, catalogue(version(1, 'superseded'), delivered), live)).toBe('delivered');
    // a delivery not yet retrieved does not count
    const staged = version(2, 'approved', { deliveries: [{ retrieval: { state: 'staged' } } as CatalogueEntry['deliveries'][number]] });
    expect(productionPhase(rec({ approvals: { ...approved, film: { hash: sha('2'), by: 'x', at: 't' } } }), spec, undefined, catalogue(staged), live)).toBe('completed');
    // completed: the approval binds a film that is not a catalogue version's → not completed
    expect(productionPhase(rec({ approvals: { ...approved, film: { hash: sha('9'), by: 'x', at: 't' } } }), spec, undefined, catalogue(version(1, 'review')), live)).toBe('review');
    // before the catalogue: a film approved by its recorded run's sha256
    const output = { file: 'f.mp4', sha256: sha('a'), bytes: 1, duration: 1 };
    expect(productionPhase(rec({ approvals: { ...approved, film: { hash: sha('a'), by: 'x', at: 't' } }, history: [entry('awaiting-approval', { output })] }), spec, undefined, undefined, live)).toBe(
      'completed',
    );
    // review: the newest version awaits review; without a catalogue, the latest run awaits approval
    expect(productionPhase(rec({ approvals: approved }), spec, undefined, catalogue(version(1, 'approved'), version(3, 'review'), version(2, 'superseded')), live)).toBe('review');
    expect(productionPhase(rec({ approvals: approved }), spec, undefined, catalogue(version(1, 'review'), version(2, 'qc-failed')), live)).toBe('ready');
    expect(productionPhase(rec({ history: [entry('awaiting-approval', { output, qc: 'pass' })] }), spec, undefined, undefined, live)).toBe('review');
  });

  // Review fix: without a catalogue, the phase read "review" only while the latest run was awaiting approval. A draft or
  // preview film that passed QC (which the catalogue registers as a version in review) read as ready or draft, and a
  // later `render --shot` run (stopped) hid a final film that awaits approval.
  it('rule 6 without catalogue versions: the latest film a run made awaits review, unless it failed QC', () => {
    const output = { file: 'f.mp4', sha256: sha('b'), bytes: 1, duration: 1 };
    const film = (status: RunStatus, qc: string) => entry(status, { output, qc });
    expect(productionPhase(rec({ history: [film('succeeded', 'warn')] }), spec, undefined, undefined, live)).toBe('review');
    expect(productionPhase(rec({ history: [film('awaiting-approval', 'pass'), entry('stopped')], approvals: approved }), spec, undefined, undefined, live)).toBe('review');
    expect(productionPhase(rec({ history: [film('failed', 'fail'), entry('stopped')], approvals: approved }), spec, undefined, undefined, live)).toBe('ready');
    // a run without a film (a stop; a run from before films were recorded) is nothing to review
    expect(productionPhase(rec({ history: [entry('succeeded')], approvals: approved }), spec, undefined, undefined, live)).toBe('ready');
    // once the catalogue has versions, it decides alone
    expect(productionPhase(rec({ history: [film('succeeded', 'pass')], approvals: approved }), spec, undefined, catalogue(version(1, 'qc-failed')), live)).toBe('ready');
  });

  it('rules 7–8: ready when the spec validates and its script is approved; draft otherwise', () => {
    expect(productionPhase(rec({ approvals: approved }), spec, undefined, undefined)).toBe('ready'); // the real validator
    expect(productionPhase(rec({ approvals: approved }), spec, undefined, undefined, { specValid: false })).toBe('draft');
    expect(productionPhase(rec({ approvals: { script: { hash: 'stale', by: 'x', at: 't' } } }), spec, undefined, undefined, live)).toBe('draft');
    expect(productionPhase(rec(), spec, undefined, undefined, live)).toBe('draft');
    expect(productionPhase(rec({ approvals: approved }), undefined, undefined, undefined, live)).toBe('draft');
  });
});

describe('command guards', () => {
  // every phase × command pair (design §2.3), written out: Y = allowed
  const TABLE: Record<PhaseCommand, string> = {
    //                 draft ready in-prod interr failed cancel review compl deliv retired
    produce: 'Y Y Y Y Y Y Y Y Y N',
    render: 'Y Y Y Y Y Y Y Y Y N',
    resume: 'N N N Y Y Y N N N N',
    cancel: 'N N Y N N N N N N N',
    'approve script': 'Y Y N Y Y Y Y Y Y N',
    'approve film': 'Y Y N Y Y Y Y Y Y N',
    deliver: 'Y Y N Y Y Y Y Y Y N',
    retire: 'Y Y N Y Y Y Y Y Y Y',
  };
  const ORDER: ProductionPhase[] = ['draft', 'ready', 'in-production', 'interrupted', 'failed', 'cancelled', 'review', 'completed', 'delivered', 'retired'];

  it('allows exactly the pairs of the table and refuses the others with the remedy', () => {
    expect([...PRODUCTION_PHASES].sort()).toEqual([...ORDER].sort());
    expect(Object.keys(PHASE_COMMANDS).sort()).toEqual(Object.keys(TABLE).sort());
    for (const [command, row] of Object.entries(TABLE) as Array<[PhaseCommand, string]>) {
      const cells = row.split(' ');
      ORDER.forEach((phase, i) => {
        const allowed = cells[i] === 'Y';
        expect(commandAllowed(phase, command), `${command} in ${phase}`).toBe(allowed);
        if (allowed) expect(() => assertCommandAllowed(phase, command, 'p')).not.toThrow();
        else expect(() => assertCommandAllowed(phase, command, 'p'), `${command} in ${phase}`).toThrow(CommandNotAllowedError);
      });
    }
    expect(() => assertCommandAllowed('retired', 'produce', 'p')).toThrow('p is retired: run "fae retire p --undo" first');
    expect(() => assertCommandAllowed('ready', 'resume', 'p')).toThrow('p is ready: only an interrupted, failed or cancelled run can be resumed');
    expect(() => assertCommandAllowed('failed', 'cancel', 'p')).toThrow('p: no run in progress (the production is failed)');
    expect(() => assertCommandAllowed('in-production', 'deliver', 'p')).toThrow('a run is in progress');
  });

  it('guards approve film and deliver by the version’s status: approved v2, then a failed draft run → deliver --version 2 allowed', () => {
    const phase = productionPhase({ project: 'p', approvals: { film: { hash: 'h', by: 'x', at: 't' } }, history: [entry('awaiting-approval'), entry('failed')] }, undefined, undefined, undefined, {
      specValid: true,
    });
    expect(phase).toBe('failed');
    expect(() => assertCommandAllowed(phase, 'deliver', 'p')).not.toThrow();
    expect(() => assertVersionCommandAllowed('deliver', { version: 2, status: 'approved' }, { present: true })).not.toThrow();
    expect(() => assertVersionCommandAllowed('approve film', { version: 3, status: 'review' })).not.toThrow();
    expect(() => assertVersionCommandAllowed('deliver', { version: 1, status: 'superseded' }, { present: true })).toThrow('version 1 is superseded');
    expect(() => assertVersionCommandAllowed('approve film', { version: 4, status: 'qc-failed' })).toThrow('version 4 is qc-failed');
    expect(() => assertVersionCommandAllowed('deliver', { version: 2, status: 'approved' }, { present: false })).toThrow('is not present');
    expect(() => assertVersionCommandAllowed('deliver', undefined)).toThrow('no such catalogue version');
  });
});

describe('resume options', () => {
  it('records the options a run was started with, never force, and replays them unchanged', () => {
    const opts = { quality: 'draft' as const, only: ['S02'], stopAfter: 'render' as const, narration: 'flite', frameRange: { first: 40, last: 47 }, audio: 'mix' as const, workers: 2, force: true };
    const rec = runOptionsRecord(opts);
    expect(rec).toEqual({ quality: 'draft', only: ['S02'], stopAfter: 'render', narration: 'flite', frames: '40-47', audio: 'mix', workers: 2 });
    expect(rec).not.toHaveProperty('force');
    expect(replayRunOptions(rec)).toEqual({ quality: 'draft', only: ['S02'], stopAfter: 'render', narration: 'flite', frameRange: { first: 40, last: 47 }, audio: 'mix', workers: 2 });
    expect(replayRunOptions(runOptionsRecord({ quality: 'final', frames: 'png' }))).toEqual({ quality: 'final', frames: 'png' });
    expect(() => replayRunOptions({ quality: 'draft', frames: 'jpg' })).toThrow('not png, none or a frame range');
    // Review fix: a recorded stop stage this pipeline does not have was replayed as it was, and a run never meets an
    // unknown stage, so the resume ran the whole pipeline instead of stopping
    expect(() => replayRunOptions({ quality: 'draft', stopAfter: 'no-such-stage' })).toThrow('recorded --stop-after "no-such-stage" is not a stage');
  });

  // Review fix: production.json is committed, so a hand edit or a merge can give a recorded option another type. A
  // recorded shot list that was a string was spread into its letters (`only: "S01"` replayed as S, 0, 1: a resume that
  // renders nothing), and a recorded worker count or narration of another type was replayed as it was.
  it('refuses recorded options of the wrong type instead of replaying them', () => {
    const bad = (o: Record<string, unknown>) => replayRunOptions({ quality: 'draft', ...o } as never);
    expect(() => bad({ only: 'S01' })).toThrow('recorded shots (only) are not a list of shot ids');
    expect(() => bad({ only: ['S01', 2] })).toThrow('recorded shots (only) are not a list of shot ids');
    expect(() => bad({ workers: '3' })).toThrow('recorded workers "3" is not a whole number of at least 1');
    expect(() => bad({ workers: 0 })).toThrow('is not a whole number of at least 1');
    expect(() => bad({ narration: 7 })).toThrow('recorded --narration "7" is not a provider name');
    expect(() => bad({ stopAfter: 7 })).toThrow('recorded --stop-after "7" is not a stage name');
    expect(() => replayRunOptions({ quality: 3 } as never)).toThrow('recorded quality "3" is not a quality name');
    expect(bad({ only: ['S01'], workers: 2, narration: 'flite' })).toEqual({ quality: 'draft', only: ['S01'], workers: 2, narration: 'flite' });
    // `--workers abc` (NaN, written as null) let the run plan its workers itself: recorded as no count, replayed so
    expect(runOptionsRecord({ quality: 'draft', workers: Number('abc') })).toEqual({ quality: 'draft' });
    expect(bad({ workers: null })).toEqual({ quality: 'draft' });
  });

  // Review fix: the runner stops after validate, preflight and render only, and ran on past any other stop stage (at
  // final quality to a registered film awaiting approval); a resume replayed such a stop as it was
  it('refuses to replay a stop stage the runner cannot stop after', () => {
    for (const stopAfter of ['validate', 'preflight', 'render']) expect(replayRunOptions({ quality: 'draft', stopAfter }).stopAfter).toBe(stopAfter);
    for (const stopAfter of ['script-approval', 'bodies', 'runtime', 'framing', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval'])
      expect(() => replayRunOptions({ quality: 'draft', stopAfter }), stopAfter).toThrow(`recorded --stop-after "${stopAfter}" is not a stage a run can stop after (validate, preflight, render)`);
  });

  it('plans a resume of the latest run only when it ended interrupted, failed or cancelled', () => {
    const r = (status: RunStatus, extra: Partial<HistoryEntry> = {}): ProductionRecord => ({ project: 'p', approvals: {}, history: [entry('succeeded'), entry(status, extra)] });
    for (const s of ['interrupted', 'failed', 'cancelled'] as const)
      expect(resumePlan(r(s, { options: { quality: 'preview', narration: 'flite' } }))).toEqual({ runId: `r-${s}`, status: s, recorded: true, options: { quality: 'preview', narration: 'flite' } });
    for (const s of ['running', 'stopped', 'succeeded', 'awaiting-approval'] as const) expect(() => resumePlan(r(s))).toThrow('only an interrupted, failed or cancelled run can be resumed');
    // a run from before recorded options: its quality only
    expect(resumePlan(r('interrupted', { quality: 'high' }))).toMatchObject({ recorded: false, options: { quality: 'high' } });
    expect(() => resumePlan({ project: 'p', approvals: {}, history: [] })).toThrow('no run to resume');
  });
});

describe('cancel signal decision', () => {
  const owner = (role?: 'cli' | 'queue'): DirLockOwner => ({ pid: 42, host: os.hostname(), token: crypto.randomUUID(), since: 't', ...(role ? { role } : {}) });

  it('signals a produce/render process on this host, never a queue runner unless forced after 30 s, never a remote one', () => {
    expect(cancelSignalDecision(owner('cli'), { local: true, requestAgeMs: 0 }).signal).toBe(true);
    expect(cancelSignalDecision(owner(), { local: true, requestAgeMs: 0 }).signal).toBe(true); // a lock from before roles
    expect(cancelSignalDecision(owner('queue'), { local: true, requestAgeMs: 10 * FORCE_AFTER_MS }).signal).toBe(false);
    expect(cancelSignalDecision(owner('queue'), { local: true, force: true, requestAgeMs: FORCE_AFTER_MS - 1 }).signal).toBe(false);
    expect(cancelSignalDecision(owner('queue'), { local: true, force: true, requestAgeMs: FORCE_AFTER_MS })).toMatchObject({ signal: true });
    expect(cancelSignalDecision(owner('cli'), { local: false, force: true, requestAgeMs: FORCE_AFTER_MS }).signal).toBe(false);
  });
});
