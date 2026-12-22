/**
 * Delivery package: limitations are stated from the record, never invented; the audio report lists layers; a
 * delivered package never changes after delivery, and `deliver --verify` re-hashes it against its manifest.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, paths, recordedPath } from '../src/core/paths.js';
import { buildTimeline, type Timeline } from '../src/core/timeline.js';
import { composeFilm } from '../src/engines/editing/compose.js';
import type { CheckResult } from '../src/engines/qc/index.js';
import { makePreviews, summarize, writeReport } from '../src/engines/qc/report.js';
import { ffmpeg } from '../src/lib/media/ffmpeg.js';
import { audioReport, deliver, deliveryDirectoryName, limitationsOf, verifyDelivery, writePackagedQcReport } from '../src/pipeline/deliver.js';
import { fileSha256, loadSpec, narrationSummary, type FilmStates, type HistoryEntry } from '../src/pipeline/production.js';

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

  // Regression (scenario H, 2026-12-21): a kokoro film of a spec with no narration line was delivered with the limitation
  // 'Narration provider "kokoro" is not production narration; scratch voices are never narration-ready', although no
  // voice was made. It now says the film has no narration (QC's narration check blocks it), and calls nothing scratch.
  it('a film with no narration line says it has none, never that its provider is a scratch voice', () => {
    const noLine = { provider: 'kokoro', override: false, tiers: [], production: false };
    const qc = [{ id: 'narration', title: 'Narration source (voice tier)', status: 'warn', detail: 'film has no narration', blocksProduction: true }];
    const l = limitationsOf(entry({ narration: noLine }), qc, states(), true);
    expect(l).toEqual(['The film has no narration: the spec has no narration line (voice provider "kokoro" made no voice).', 'QC WARN narration (blocks production): film has no narration']);
    // a film without a soundtrack (--audio none) has no narration either
    expect(limitationsOf(entry({ narration: { provider: 'none', override: false, tiers: [], production: false } }), [], states(), true)).toEqual([
      'The film has no narration: no soundtrack (--audio none).',
    ]);
    // the README line says the same; a scratch narration is still never narration-ready
    expect(narrationSummary(noLine)).toBe('none: the spec has no narration line (voice provider "kokoro" made no voice)');
    expect(narrationSummary({ provider: 'flite', tiers: ['scratch'], production: false })).toBe('flite (not production narration)');
    expect(narrationSummary({ provider: 'kokoro', tiers: ['neural'], production: true })).toBe('kokoro');
    expect(limitationsOf(entry({ narration: { provider: 'flite', override: false, tiers: ['scratch'], production: false } }), [], states(), true)).toEqual([
      'Narration provider "flite" is not production narration; scratch voices are never narration-ready.',
    ]);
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

const REPO = path.resolve(import.meta.dirname, '..');
const ID = 'testbed-generated-body';
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** Files of a package whose bytes no longer match its manifest.json (hashed here, independently of verifyDelivery). */
function mismatches(dir: string): string[] {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { files: Array<{ path: string; sha256: string }> };
  return m.files.filter((f) => !fs.existsSync(path.join(dir, f.path)) || sha(path.join(dir, f.path)) !== f.sha256).map((f) => f.path);
}

describe('delivery package integrity', () => {
  const saved = { ...paths };
  let root: string;
  beforeEach(() => {
    // a throwaway tree: a testbed's spec, its record and output/ all under a temporary root
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deliver-pkg-'));
    Object.assign(paths, { root, projects: path.join(root, 'projects'), testbeds: path.join(root, 'testbeds'), output: path.join(root, 'output') });
    fs.mkdirSync(path.join(paths.projects, ID), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'testbeds', ID, 'project.json'), path.join(paths.projects, ID, 'project.json'));
  });
  afterEach(() => {
    Object.assign(paths, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** One draft run's outputs in final/ and qc/, written by the same calls and in the same way as the runner. */
  async function run(label: string, color: string, volume: number): Promise<string> {
    const spec = loadSpec(ID);
    const tl = buildTimeline(spec);
    const o = outDir(ID);
    for (const d of [o.final, o.qc, o.edit]) fs.mkdirSync(d, { recursive: true });
    const film = path.join(o.final, `${ID}.draft.mp4`);
    // compose (compose.ts): a new .partial.mp4, renamed over the film
    const tmp = film.replace(/\.mp4$/, '.partial.mp4');
    const src = [`color=c=${color}:size=90x160:rate=${tl.fps}:duration=${tl.duration}`, `sine=frequency=440:duration=${tl.duration}`];
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      src[0],
      '-f',
      'lavfi',
      '-i',
      src[1],
      '-af',
      `volume=${volume}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      tmp,
    ]);
    fs.renameSync(tmp, film);
    // compose stage (runner.ts): the captions are copied over final/<id>.<q>.srt
    fs.writeFileSync(path.join(o.edit, 'captions.srt'), `1\n00:00:00,000 --> 00:00:01,000\n${label}\n`);
    fs.copyFileSync(path.join(o.edit, 'captions.srt'), film.replace(/\.mp4$/, '.srt'));
    // QC stage (runner.ts): previews and the report into qc/
    const previews = await makePreviews(film, tl, o.qc);
    const ctx = { quality: 'draft' as const, scriptApproved: false, narrationProvider: 'flite', narrationOverride: true };
    writeReport(summarize(spec, film, [{ id: 'loudness', title: 'Loudness', status: 'pass', detail: label }], previews, ctx), o.qc);
    return film;
  }

  function record(runId: string, film: string, over: Partial<HistoryEntry> = {}) {
    const entry: HistoryEntry = {
      runId,
      startedAt: '',
      status: 'succeeded',
      quality: 'draft',
      stages: {},
      scriptApproved: false,
      output: { file: recordedPath(film), sha256: fileSha256(film), bytes: fs.statSync(film).size, duration: 6 }, // as the register stage records it
      ...over,
    };
    fs.writeFileSync(path.join(paths.projects, ID, 'production.json'), JSON.stringify({ project: ID, approvals: {}, history: [entry] }));
  }

  // files that come from output/<id>/{final,qc}/: the ones a later run replaces
  const fromRun = (o: ReturnType<typeof outDir>): Record<string, string> => ({
    'qc-report.json': path.join(o.qc, 'report.json'),
    'qc-report.md': path.join(o.qc, 'report.md'),
    'contact-sheet.jpg': path.join(o.qc, 'contact-sheet.jpg'),
    'thumbnail.jpg': path.join(o.qc, 'thumbnail.jpg'),
    'waveform.png': path.join(o.qc, 'waveform.png'),
    [`${ID}.draft.srt`]: path.join(o.final, `${ID}.draft.srt`),
    [`${ID}.draft.mp4`]: path.join(o.final, `${ID}.draft.mp4`),
  });

  // Regression (scenario H, 2026-12-21): the README of a film with no narration line said "Narration: kokoro (not
  // production narration)" and its limitations called kokoro a scratch voice, although no voice was made
  it('the package of a film with no narration line says it has none, in its README and its limitations', async () => {
    record('run-a', await run('run A', 'red', 1), { narration: { provider: 'kokoro', override: false, tiers: [], production: false } });
    const { dir, limitations } = deliver(ID);
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    expect(readme).toContain('Narration: none: the spec has no narration line (voice provider "kokoro" made no voice)');
    expect(limitations).toContain('The film has no narration: the spec has no narration line (voice provider "kokoro" made no voice).');
    expect(readme).not.toMatch(/scratch voice|not production narration/);
    expect(verifyDelivery(dir).problems).toEqual([]);
  });

  it('a delivered package still matches its manifest after the next run rewrites final/ and qc/', async () => {
    record('run-a', await run('run A', 'red', 1));
    const { dir, files } = deliver(ID);
    const from = fromRun(outDir(ID));
    expect(files.map((f) => f.path)).toEqual(expect.arrayContaining(Object.keys(from)));
    expect(mismatches(dir)).toEqual([]);

    await run('run B', 'blue', 0.25);
    // run B really replaced every one of those sources …
    for (const [name, src] of Object.entries(from)) expect(sha(src), name).not.toBe(files.find((f) => f.path === name)!.sha256);
    // … and the package still holds run A
    expect(mismatches(dir)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'qc-report.json'), 'utf8')).checks[0].detail).toBe('run A');
    expect(fs.readFileSync(path.join(dir, `${ID}.draft.srt`), 'utf8')).toMatch(/run A/);
    expect(verifyDelivery(dir).problems).toEqual([]);
  });

  // Regression (X19 O4, scenario evidence): a package's qc-report.json named the film and the previews by their absolute
  // local paths (3 times) and qc-report.md the film (once): copies of qc/report.json and report.md as QC wrote them.
  it("names the film and the previews in the package's QC report as the package holds them, never by a local path", async () => {
    const film = await run('run A', 'red', 1);
    record('run-a', film);
    // a report written before 2026-12-22: a check's data and detail name a file by its absolute path (the continuity check
    // names its resolution file so)
    const qcJson = path.join(outDir(ID).qc, 'report.json');
    const resolution = { merged: true, file: path.join(outDir(ID).qc, 'continuity.json'), shots: 1 };
    const written = JSON.parse(fs.readFileSync(qcJson, 'utf8'));
    written.checks.push({ id: 'continuity', title: 'Continuity', status: 'warn', detail: `merged ${resolution.file}`, data: { resolution } });
    fs.writeFileSync(qcJson, JSON.stringify(written, null, 2));
    const qc = JSON.parse(fs.readFileSync(qcJson, 'utf8'));
    expect(qc.file).toBe(recordedPath(film)); // qc/ keeps the report as QC wrote it: deliver checks the film it names
    const { dir } = deliver(ID);
    const json = fs.readFileSync(path.join(dir, 'qc-report.json'), 'utf8');
    const md = fs.readFileSync(path.join(dir, 'qc-report.md'), 'utf8');
    // Regression (review of W27): the README and the manifest quote what the checks say (the film's limitations)
    const quoting = ['README.md', 'manifest.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const text of [json, md, ...quoting]) expect(text).not.toContain(root);
    for (const text of quoting) expect(text).toContain(`QC WARN continuity: merged ./output/${ID}/qc/continuity.json`);
    const rep = JSON.parse(json);
    expect(rep.file).toBe(`${ID}.draft.mp4`);
    expect(fs.existsSync(path.join(dir, rep.file))).toBe(true);
    expect(rep.previews).toEqual({ contactSheet: 'contact-sheet.jpg', thumbnail: 'thumbnail.jpg', waveform: 'waveform.png' });
    for (const p of Object.values(rep.previews) as string[]) expect(fs.existsSync(path.join(dir, p)), p).toBe(true);
    // Regression (review of X19 O4): a check's data kept its local paths; the checkout is written `.`
    expect(rep.checks[1].data.resolution).toEqual({ ...resolution, file: `./output/${ID}/qc/continuity.json` });
    rep.checks[1].data.resolution.file = resolution.file;
    rep.checks[1].detail = `merged ${resolution.file}`;
    expect({ ...rep, file: qc.file, previews: qc.previews }).toEqual(qc); // nothing else changed
    expect(md).toContain(`- File: \`${ID}.draft.mp4\``);
    expect(fs.readFileSync(path.join(outDir(ID).qc, 'report.md'), 'utf8').replace(recordedPath(film), `${ID}.draft.mp4`)).toBe(md);
    expect(verifyDelivery(dir).problems).toEqual([]);
  });

  // Regression (review of the X19 follow-up repair): a check's data keyed by a local path kept it (only the values were
  // relocated), and the film's path was replaced as a substring, so a file beside it whose name starts with the film's
  // (`<film>.partial`, `<film>2`) was named as if it were the packaged film
  it("relocates a check's data keys too, and names the packaged film only where the whole path is the film's", () => {
    const o = outDir(ID);
    fs.mkdirSync(o.qc, { recursive: true });
    const film = path.join(o.final, `${ID}.draft.mp4`);
    const shot = path.join(o.shots, 'S01.png');
    const detail = `${film}.partial and ${film}2 and ${film}.`;
    const dir = path.join(root, 'package');
    fs.mkdirSync(dir);
    // the film as the report names it: as records do, and by its absolute path (a report written before 2026-12-22)
    for (const file of [recordedPath(film), film]) {
      fs.writeFileSync(path.join(o.qc, 'report.json'), JSON.stringify({ file, checks: [{ id: 'x', detail, data: { [shot]: 1, [film]: 2 } }] }));
      expect(writePackagedQcReport(o.qc, dir, 'film.mp4')).toEqual(['qc-report.json']);
      const json = fs.readFileSync(path.join(dir, 'qc-report.json'), 'utf8');
      expect(json).not.toContain(root);
      const rel = `./output/${ID}/final/${ID}.draft.mp4`;
      expect(JSON.parse(json)).toEqual({
        file: 'film.mp4',
        checks: [{ id: 'x', detail: `${rel}.partial and ${rel}2 and film.mp4.`, data: { [`./output/${ID}/shots/S01.png`]: 1, 'film.mp4': 2 } }],
      });
    }
  });

  // Regression (W27): qc/report.json named its film by the absolute path of the run, so a production moved with its
  // output directory (another checkout, another machine) was refused: "the QC report is for /the/old/place/…"
  it('delivers a film whose checkout and output directory moved after its run', async () => {
    const film = await run('run A', 'red', 1);
    record('run-a', film);
    // Regression (review of W27): QC also names files in a check's detail (a limitation of the package when it warns) and
    // in its data (the continuity resolution): the package named them by the path of the checkout the film was made in
    const resolution = { merged: true, file: path.join(outDir(ID).qc, 'continuity.json'), shots: 1 };
    const checks: CheckResult[] = [
      { id: 'loudness', title: 'Loudness', status: 'warn', detail: `${film}: too quiet` },
      { id: 'continuity', title: 'Continuity', status: 'warn', detail: `read ${resolution.file}`, data: { resolution, films: { [film]: 1 } } },
    ];
    const previews = { contactSheet: path.join(outDir(ID).qc, 'contact-sheet.jpg') };
    writeReport(summarize(loadSpec(ID), film, checks, previews, { quality: 'draft', scriptApproved: false, narrationProvider: 'flite', narrationOverride: true }), outDir(ID).qc);
    const moved = `${root}-moved`;
    fs.renameSync(root, moved);
    try {
      Object.assign(paths, { root: moved, projects: path.join(moved, 'projects'), testbeds: path.join(moved, 'testbeds'), output: path.join(moved, 'output') });
      const { dir } = deliver(ID);
      expect(dir.startsWith(moved)).toBe(true);
      expect(verifyDelivery(dir).problems).toEqual([]);
      // neither the old place nor the new one (it starts with the old one's name) is in any text of the package
      const texts = fs.readdirSync(dir).filter((f) => /\.(?:json|md|srt)$/.test(f));
      expect(texts).toEqual(expect.arrayContaining(['README.md', 'audio-report.md', 'manifest.json', 'qc-report.json', 'qc-report.md']));
      for (const f of texts) expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toContain(root);
      const qc = JSON.parse(fs.readFileSync(path.join(dir, 'qc-report.json'), 'utf8'));
      expect(qc.checks[0].detail).toBe(`${ID}.draft.mp4: too quiet`);
      expect(qc.checks[1].data).toEqual({ resolution: { ...resolution, file: `./output/${ID}/qc/continuity.json` }, films: { [`${ID}.draft.mp4`]: 1 } });
      expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toContain(`- QC WARN continuity: read ./output/${ID}/qc/continuity.json`);
      // the report of another film is still refused
      const qcJson = path.join(outDir(ID).qc, 'report.json');
      fs.writeFileSync(qcJson, JSON.stringify({ ...JSON.parse(fs.readFileSync(qcJson, 'utf8')), file: recordedPath(path.join(outDir(ID).final, `${ID}.mp4`)) }));
      expect(() => deliver(ID)).toThrow(/the QC report is for .*: re-run QC for this film/);
    } finally {
      fs.rmSync(moved, { recursive: true, force: true });
    }
  });

  /** Deliver while run B's compose (a new .partial.mp4 renamed over the film) lands right after deliver checked the film's hash. */
  const deliverWhileComposed = (film: string) => {
    const partial = film.replace(/\.mp4$/, '.partial.mp4');
    fs.writeFileSync(partial, 'the film of run B, never checked by QC');
    const qcJson = path.join(outDir(ID).qc, 'report.json');
    const existsSync = fs.existsSync;
    let swapped = false;
    vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      if (!swapped && p === qcJson) {
        swapped = true;
        fs.renameSync(partial, film);
      }
      return existsSync(p);
    });
    try {
      expect(() => deliver(ID)).toThrow(/film on disk differs from the recorded one/);
    } finally {
      vi.restoreAllMocks();
    }
    expect(swapped).toBe(true);
  };

  it('refuses a film another run composes over the recorded one while the package is made, and packages none', async () => {
    const film = await run('run A', 'red', 1);
    record('run-a', film);
    deliverWhileComposed(film);
    const dir = path.join(outDir(ID).base, 'delivery', deliveryDirectoryName('draft', 'run-a'));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('keeps an earlier package of the run whole when another run composes over the film while it is delivered again', async () => {
    const film = await run('run A', 'red', 1);
    const sha = fileSha256(film);
    record('run-a', film);
    const { dir } = deliver(ID);
    deliverWhileComposed(film);
    expect(verifyDelivery(dir).problems).toEqual([]);
    expect(fileSha256(path.join(dir, `${ID}.draft.mp4`))).toBe(sha);
  });

  it('re-delivering into a package an older version hard-linked replaces the links with copies', async () => {
    record('run-a', await run('run A', 'red', 1));
    const dir = path.join(outDir(ID).base, 'delivery', 'draft-run-a');
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, src] of Object.entries(fromRun(outDir(ID)))) fs.linkSync(src, path.join(dir, name));
    deliver(ID);
    for (const name of Object.keys(fromRun(outDir(ID))).filter((n) => !n.endsWith('.mp4'))) expect(fs.statSync(path.join(dir, name)).nlink, name).toBe(1);
    await run('run B', 'blue', 0.25);
    expect(mismatches(dir)).toEqual([]);
  });

  it('deliver --verify passes an intact package and reports a changed, missing or extra file (exit 1)', async () => {
    record('run-a', await run('run A', 'red', 1));
    const { dir, files } = deliver(ID);
    const cli = () =>
      spawnSync(path.join(REPO, 'node_modules', '.bin', 'tsx'), [path.join(REPO, 'src/cli/main.ts'), 'deliver', '--verify', dir], {
        encoding: 'utf8',
        cwd: REPO,
        env: { ...process.env, NODE_NO_WARNINGS: '1' },
      });
    expect(verifyDelivery(dir)).toEqual({ dir, files: files.length, problems: [] });
    const ok = cli();
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`${files.length} file(s) match manifest.json`);

    fs.appendFileSync(path.join(dir, 'qc-report.md'), '\ntampered\n');
    fs.rmSync(path.join(dir, 'thumbnail.jpg'));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not delivered');
    expect(verifyDelivery(dir).problems.map((p) => `${p.issue} ${p.path}`)).toEqual(['changed qc-report.md', 'missing thumbnail.jpg', 'extra notes.txt']);
    const bad = cli();
    expect(bad.status).toBe(1);
    for (const line of ['CHANGED qc-report.md', 'MISSING thumbnail.jpg', 'EXTRA notes.txt', '3 problem(s)']) expect(bad.stdout).toContain(line);
  }, 120_000);

  it('verify refuses a folder without a manifest and a manifest path outside the package', () => {
    const dir = path.join(root, 'pkg');
    fs.mkdirSync(dir);
    expect(() => verifyDelivery(dir)).toThrow(/not a delivery package/);
    fs.writeFileSync(path.join(root, 'secret'), 'outside');
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ files: [{ path: '../secret', sha256: sha(path.join(root, 'secret')), bytes: 7 }] }));
    expect(verifyDelivery(dir).problems).toEqual([{ path: '../secret', issue: 'invalid-path', detail: 'not a file name inside the package' }]);
  });
});

describe('the delivered film may stay a hard link', () => {
  it('composeFilm replaces the film by renaming a new file over it, so a link to the old film keeps its bytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-compose-rename-'));
    const tl: Timeline = {
      fps: 30,
      duration: 0.5,
      totalFrames: 15,
      shots: [{ id: 'S01', index: 0, start: 0, duration: 0.5, end: 0.5, handle: 0, frames: 15, renderFrames: 15, startFrame: 0, transitionOut: { type: 'cut', duration: 0 } }],
    };
    const audio = path.join(dir, 'mix.wav');
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', audio]);
    const out = path.join(dir, 'final', 'p.draft.mp4');
    const compose = async (color: string) => {
      const shot = path.join(dir, `${color}.mp4`);
      await ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:size=64x112:rate=30:duration=0.5`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', shot]);
      await composeFilm({ timeline: tl, shotFiles: [shot], audioFile: audio, outFile: out, size: { width: 64, height: 112 }, encode: 'review', log: new Logger('test', { quiet: true }) });
    };
    await compose('red');
    const delivered = path.join(dir, 'delivered.mp4');
    fs.linkSync(out, delivered);
    const before = sha(delivered);
    await compose('blue');
    expect(sha(out)).not.toBe(before);
    expect(sha(delivered)).toBe(before);
    expect(fs.statSync(delivered).nlink).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
