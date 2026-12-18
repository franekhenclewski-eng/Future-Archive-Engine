/**
 * Visual evidence register (src/pipeline/visual-evidence.ts, src/cli/visual-evidence.ts): a valid register passes; a
 * changed file is stale; a missing file, an empty finding and a missing kind are each refused with a message that names
 * the entry; a committed register names no local path; an entry cannot be added without a finding.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EVIDENCE_KINDS,
  EvidenceRefused,
  VISUAL_EVIDENCE_SCHEMA,
  addEntry,
  emptyRegister,
  isTrackedPlace,
  nextEvidenceId,
  validateEvidence,
  type EvidenceEntry,
  type EvidenceRegister,
} from '../src/pipeline/visual-evidence.js';
import type { LocalPlaces } from '../src/core/paths.js';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
let root = '';
let places: LocalPlaces;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** a small file under the fake checkout, its recorded path and hash */
function file(rel: string, content = `image ${rel}`): { file: string; sha256: string } {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return { file: rel, sha256: sha(Buffer.from(content)) };
}

const entry = (id: string, kind: EvidenceEntry['kind'], over: Partial<EvidenceEntry> = {}): EvidenceEntry => ({
  id,
  kind,
  ...file(`evidence/${id}.jpg`),
  configuration: { project: 'testbed-production-film', shot: 'S02', frames: '0-71', quality: 'draft', backend: 'threejs', runId: '20261218-1010-ab12', commit: '204d120' },
  inspectedBy: 'agent',
  inspectedAt: '2026-12-18T10:10:00Z',
  finding: 'the researcher walks to the console and stops; both feet stay on the floor, no pop at the stop',
  verdict: 'acceptable',
  ...over,
});

/** a register with an entry of five kinds and a reason for the other two */
function validRegister(): EvidenceRegister {
  return {
    schema: VISUAL_EVIDENCE_SCHEMA,
    title: 'test register',
    entries: [
      entry('V001', 'contact-sheet'),
      entry('V002', 'shot-preview'),
      entry('V003', 'sequence-frames'),
      entry('V004', 'character-closeup', { verdict: 'needs-owner-review' }),
      entry('V005', 'lighting-comparison', { inspectedBy: 'owner', inspectedAt: '2026-12-18' }),
    ],
    absent: [
      { kind: 'before-after', reason: 'no look was changed in this register, so there is no before and after' },
      { kind: 'renderer-comparison', reason: 'the Cycles shots of this run were not rendered: Blender was busy' },
    ],
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-evidence-'));
  places = { root, output: path.join(root, 'output'), home: path.join(os.tmpdir(), 'fae-evidence-home-that-is-not-root') };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('validateEvidence', () => {
  it('a valid register has no problem', () => {
    expect(validateEvidence(validRegister(), root, { places })).toEqual([]);
  });

  it('a file changed since it was inspected makes its entry stale, named', () => {
    const reg = validRegister();
    fs.writeFileSync(path.join(root, reg.entries[2].file), 'a different picture');
    const p = validateEvidence(reg, root, { places });
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^V003: the file evidence\/V003\.jpg changed since it was inspected .*stale/);
  });

  it('a missing file, an empty finding and a missing kind are each refused with the entry or kind named', () => {
    const missing = validRegister();
    fs.rmSync(path.join(root, missing.entries[1].file));
    expect(validateEvidence(missing, root, { places })).toEqual(['V002: the file evidence/V002.jpg is missing']);

    const empty = validRegister();
    empty.entries[3].finding = '   ';
    expect(validateEvidence(empty, root, { places })).toEqual(['V004: the finding is empty: say what was seen']);
    const short = validRegister();
    short.entries[0].finding = 'looks fine';
    expect(validateEvidence(short, root, { places })).toEqual(['V001: the finding "looks fine" is shorter than 20 characters: say what was seen']);

    const noKind = validRegister();
    noKind.absent = noKind.absent.filter((a) => a.kind !== 'before-after');
    expect(validateEvidence(noKind, root, { places })).toEqual(['kind before-after (Before-and-after comparisons): no entry and no reason in "absent"']);
    // a register in progress (add) does not need every kind yet
    expect(validateEvidence(noKind, root, { places, requireAllKinds: false })).toEqual([]);
  });

  it('schema problems name the entry and the field', () => {
    const reg = validRegister() as unknown as { entries: Array<Record<string, unknown>> };
    reg.entries[1].verdict = 'fine';
    delete (reg.entries[4].configuration as Record<string, unknown>).commit;
    const p = validateEvidence(reg, root, { places });
    expect(p.some((x) => x.startsWith('V002: verdict:'))).toBe(true);
    expect(p.some((x) => x.startsWith('V005: configuration.commit:'))).toBe(true);
    expect(validateEvidence({ schema: 'fae.visual-evidence/0', title: 'x', entries: [] }, root, { places })[0]).toMatch(/^schema:/);
  });

  it('duplicate ids, a short or contradicted absence reason are refused', () => {
    const reg = validRegister();
    reg.entries.push({ ...reg.entries[0] });
    reg.absent.push({ kind: 'contact-sheet', reason: 'none' });
    const p = validateEvidence(reg, root, { places });
    expect(p).toContain('V001: the id is used twice');
    expect(p).toContain('absent contact-sheet: the reason is shorter than 20 characters: say why there is no such evidence');
    expect(p).toContain('absent contact-sheet: the register has entries of this kind and a reason for having none');
  });

  it('a committed register names only repository files outside output/, and no local directory', () => {
    const out = validRegister();
    const f = file('output/testbed/qc/contact-sheet.jpg');
    out.entries[0] = { ...out.entries[0], ...f };
    expect(validateEvidence(out, root, { places })).toEqual(['V001: names output/testbed/qc/contact-sheet.jpg under output/, which git ignores: commit a small JPEG under docs/ and record that']);
    // the same register as a run's own (not committed) may name it
    expect(validateEvidence(out, root, { places, tracked: false })).toEqual([]);

    const local = validRegister();
    local.entries[0] = { ...local.entries[0], file: '$FAE_OUTPUT_DIR/x/qc/contact-sheet.jpg' };
    expect(validateEvidence(local, root, { places })[0]).toMatch(/^V001: names a local file/);
    const abs = validRegister();
    abs.entries[0] = { ...abs.entries[0], file: path.join(root, abs.entries[0].file) };
    expect(validateEvidence(abs, root, { places })[0]).toMatch(/^V001: names an absolute path/);
    const up = validRegister();
    up.entries[0] = { ...up.entries[0], file: '../elsewhere.jpg' };
    expect(validateEvidence(up, root, { places })[0]).toMatch(/^V001: names a file outside the repository/);

    const text = validRegister();
    text.entries[2].finding = `rendered from ${path.join(root, 'output')} and looked at: feet stay on the floor`;
    expect(validateEvidence(text, root, { places })).toEqual(['entries[2].finding: names a local directory (the checkout, the output directory or the home directory)']);
    const home = validRegister();
    home.entries[2].finding = 'copied from /home/runner/frames and looked at: feet stay on the floor';
    expect(validateEvidence(home, root, { places })).toEqual(['entries[2].finding: names a home directory']);
  });

  it('a committed register names no file git ignores (a heavy-media pattern, a cache directory); a run register may', () => {
    // committed, such a register would name a file that no other checkout has: `check` passed it as "no local path"
    expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
    fs.writeFileSync(path.join(root, '.gitignore'), '*.mp4\nassets/cache/\n');
    const reg = validRegister();
    reg.entries[1] = { ...reg.entries[1], ...file('evidence/S02-preview.mp4') };
    reg.entries[2] = { ...reg.entries[2], ...file('assets/cache/frames/S02-0030.jpg') };
    expect(validateEvidence(reg, root, { places })).toEqual([
      'V002: names evidence/S02-preview.mp4, which git ignores: a committed register names committed files (a small JPEG under docs/)',
      'V003: names assets/cache/frames/S02-0030.jpg, which git ignores: a committed register names committed files (a small JPEG under docs/)',
    ]);
    expect(validateEvidence(reg, root, { places, tracked: false })).toEqual([]);
    // a file that is committed although a pattern matches it is not ignored
    expect(spawnSync('git', ['add', '-f', 'evidence/S02-preview.mp4'], { cwd: root }).status).toBe(0);
    expect(validateEvidence(reg, root, { places }).map((p) => p.slice(0, 5))).toEqual(['V003:']);
    // and add refuses such a file for a committed register
    expect(() =>
      addEntry(
        emptyRegister('t'),
        {
          kind: 'shot-preview',
          file: path.join(root, file('evidence/S03-preview.mp4').file),
          configuration: { project: 'testbed-production-film', commit: '204d120' },
          inspectedBy: 'agent',
          finding: 'the walk start reads, no pop in the first frames',
          verdict: 'acceptable',
        },
        root,
        { places },
      ),
    ).toThrow(/evidence\/S03-preview\.mp4, which git ignores/);
  });

  it('a register is committed when it is inside the checkout and outside output/', () => {
    expect(isTrackedPlace(path.join(root, 'evidence/r.json'), places)).toBe(true);
    expect(isTrackedPlace(path.join(root, 'output/_scratch/r.json'), places)).toBe(false);
    expect(isTrackedPlace(path.join(os.tmpdir(), 'elsewhere/r.json'), places)).toBe(false);
    expect(isTrackedPlace(path.join(root, 'out/r.json'), { ...places, output: path.join(root, 'out') })).toBe(false);
  });
});

describe('addEntry', () => {
  const add = (reg: EvidenceRegister, over: Partial<Parameters<typeof addEntry>[1]> = {}) =>
    addEntry(
      reg,
      {
        kind: 'contact-sheet',
        file: path.join(root, file('evidence/sheet.jpg').file),
        configuration: { project: 'testbed-production-film', quality: 'draft', commit: '204d120' },
        inspectedBy: 'agent',
        finding: 'five shots, every one readable; S04 is darker than the rest by intent (low-key look)',
        verdict: 'acceptable',
        ...over,
      },
      root,
      { places },
    );

  it('hashes the file, records it repository-relative and gives the next id', () => {
    const reg = add(emptyRegister('t'));
    expect(reg.entries).toHaveLength(1);
    const e = reg.entries[0];
    expect(e).toMatchObject({ id: 'V001', file: 'evidence/sheet.jpg', kind: 'contact-sheet', inspectedBy: 'agent', verdict: 'acceptable' });
    expect(e.sha256).toBe(sha(fs.readFileSync(path.join(root, e.file))));
    expect(Number.isNaN(Date.parse(e.inspectedAt))).toBe(false);
    expect(nextEvidenceId(reg)).toBe('V002');
    expect(add(reg, { id: 'S02-walk' }).entries.map((x) => x.id)).toEqual(['V001', 'S02-walk']);
  });

  it('refuses an entry without a finding, with a short one, or for a missing file', () => {
    expect(() => add(emptyRegister('t'), { finding: '' })).toThrow(EvidenceRefused);
    expect(() => add(emptyRegister('t'), { finding: 'ok' })).toThrow(/a finding of at least 20 characters is required/);
    expect(() => add(emptyRegister('t'), { file: path.join(root, 'nope.jpg') })).toThrow(/is missing/);
    expect(() => add(add(emptyRegister('t')), { id: 'V001' })).toThrow(/V001: the id is used twice/);
  });

  it('records the re-inspection of a changed image although the register still holds the stale entry', () => {
    // the stale message says "inspect it again and record a new entry": recording it must not be refused because of
    // the stale entry it replaces (a problem the new entry did not bring)
    const reg = add(emptyRegister('t'));
    const sheet = path.join(root, reg.entries[0].file);
    fs.writeFileSync(sheet, 'the sheet, rendered again');
    expect(validateEvidence(reg, root, { places, requireAllKinds: false })).toEqual([expect.stringMatching(/^V001: .* stale/)]);
    const again = {
      kind: 'contact-sheet' as const,
      file: sheet,
      configuration: { project: 'testbed-production-film', quality: 'draft', commit: '204d121' },
      inspectedBy: 'agent' as const,
      finding: 'rendered again: the five shots read as before, S04 still darker by intent',
      verdict: 'acceptable' as const,
    };
    const next = addEntry(reg, again, root, { places });
    expect(next.entries.map((e) => [e.id, e.sha256 === sha(Buffer.from('the sheet, rendered again'))])).toEqual([
      ['V001', false],
      ['V002', true],
    ]);
    // a problem the new entry brings is still refused
    expect(() => addEntry(reg, { ...again, id: 'V001' }, root, { places })).toThrow(/V001: the id is used twice/);
  });

  it('refuses a file under output/ for a committed register', () => {
    const f = path.join(root, file('output/x/qc/contact-sheet.jpg').file);
    expect(() => add(emptyRegister('t'), { file: f })).toThrow(/under output\/, which git ignores/);
  });
});

describe('visual-evidence CLI', () => {
  const tsx = path.join(REPO, 'node_modules', '.bin', 'tsx');
  const cli = (...args: string[]) => spawnSync(tsx, [path.join(REPO, 'src', 'cli', 'visual-evidence.ts'), ...args], { encoding: 'utf8' });

  it('add refuses an entry without a finding; add then check passes only once every kind is covered', () => {
    // a register outside the checkout is a run's own: it may name files by their place on this machine
    const reg = path.join(root, 'register.json');
    const img = path.join(root, 'sheet.jpg');
    fs.writeFileSync(img, 'jpeg bytes');
    const base = ['add', reg, '--kind', 'contact-sheet', '--file', img, '--project', 'testbed-production-film', '--verdict', 'acceptable', '--commit', '204d120', '--title', 'cli test'];
    const noFinding = cli(...base);
    expect(noFinding.status).toBe(1);
    expect(noFinding.stderr).toMatch(/--finding .* is required/);
    expect(fs.existsSync(reg)).toBe(false);

    const ok = cli(...base, '--finding', 'all five shots readable, nothing missing or black');
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);
    const saved = JSON.parse(fs.readFileSync(reg, 'utf8')) as EvidenceRegister;
    expect(saved.entries.map((e) => [e.id, e.kind, e.sha256 === sha(fs.readFileSync(img))])).toEqual([['V001', 'contact-sheet', true]]);

    const partial = cli('check', reg);
    expect(partial.status).toBe(1);
    expect(partial.stdout).toMatch(/kind shot-preview \(Shot previews\): no entry and no reason/);

    saved.absent = EVIDENCE_KINDS.filter((k) => k !== 'contact-sheet').map((kind) => ({ kind, reason: 'not part of this small command-line test register' }));
    fs.writeFileSync(reg, JSON.stringify(saved));
    const full = cli('check', reg);
    expect(full.stdout).toMatch(/1 entry, every file present and unchanged, every kind covered/);
    expect(full.status).toBe(0);

    fs.writeFileSync(img, 'another picture');
    const stale = cli('check', reg);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toMatch(/V001: the file .* changed since it was inspected/);
  });
});
