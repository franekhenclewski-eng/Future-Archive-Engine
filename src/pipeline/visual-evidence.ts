/**
 * Visual evidence register (docs/production/VISUAL_QC.md): which images and sequences a person or an agent actually
 * looked at, what made them (configuration), and what was seen. A render command that succeeded is not visual
 * acceptance; an entry here is the record that someone looked, and its verdict says what they concluded.
 *
 * Schema `fae.visual-evidence/1`: a title, entries and, for a kind of evidence the register has no entry of, the reason
 * (`absent`). `validateEvidence` checks a register against the files it names: every file is there and has the hash it
 * had when it was inspected (a changed file makes its entry stale), every finding says something (at least
 * MIN_FINDING characters), every one of the seven kinds of evidence is present or carries a reason, and a register
 * that is committed names no local path (repository-relative files outside the git-ignored output/, no other file git
 * ignores, nothing under the home directory, no absolute path). `addEntry` hashes the file and appends an entry; it
 * refuses one without a finding.
 *
 * An entry is evidence of inspection, never the owner's acceptance: `inspectedBy: agent` is an agent's inspection,
 * `needs-owner-review` asks the owner.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { localPlaces, recordedPath, resolveRecordedPath, withoutLocalPaths, type LocalPlaces } from '../core/paths.js';

export const VISUAL_EVIDENCE_SCHEMA = 'fae.visual-evidence/1';

/** The seven kinds of visual evidence of the brief (§10.4), in its order. */
export const EVIDENCE_KINDS = ['contact-sheet', 'shot-preview', 'before-after', 'renderer-comparison', 'character-closeup', 'lighting-comparison', 'sequence-frames'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const EVIDENCE_KIND_TITLES: Readonly<Record<EvidenceKind, string>> = Object.freeze({
  'contact-sheet': 'Contact sheets',
  'shot-preview': 'Shot previews',
  'before-after': 'Before-and-after comparisons',
  'renderer-comparison': 'Renderer comparison images',
  'character-closeup': 'Character close-ups',
  'lighting-comparison': 'Lighting comparisons',
  'sequence-frames': 'Representative sequence frames',
});

export const INSPECTORS = ['agent', 'owner'] as const;
export const VERDICTS = ['acceptable', 'defect', 'needs-owner-review'] as const;

/** A finding (and an absence reason) shorter than this says nothing a reader can check. */
export const MIN_FINDING = 20;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export const EvidenceConfiguration = z
  .object({
    /** the project or testbed id */
    project: z.string().min(1),
    shot: z.string().min(1).optional(),
    /** the frames shown: "0-59", "12, 30, 48", or a list of frame numbers */
    frames: z.union([z.string().min(1), z.array(z.number().int().min(0)).min(1)]).optional(),
    quality: z.string().min(1).optional(),
    /** threejs, cycles, or both for a comparison */
    backend: z.string().min(1).optional(),
    /** look id and version (`low-key-mystery@1.1.0`), or the production look */
    look: z.string().min(1).optional(),
    runId: z.string().min(1).optional(),
    /** the commit of the code that made the file */
    commit: z.string().regex(/^[0-9a-f]{7,40}$/, 'a commit SHA (7 to 40 hex digits)'),
  })
  .strict();
export type EvidenceConfiguration = z.infer<typeof EvidenceConfiguration>;

export const EvidenceEntry = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'letters, digits, dot, dash, underscore'),
    kind: z.enum(EVIDENCE_KINDS),
    /** repository-relative, or (in a register that is not committed) `$FAE_OUTPUT_DIR/…` / `~/…` as recordedPath writes it */
    file: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, '64 lowercase hex digits'),
    configuration: EvidenceConfiguration,
    inspectedBy: z.enum(INSPECTORS),
    inspectedAt: z.string().regex(ISO_DATE, 'an ISO date or date-time'),
    /** what was seen, in words a reader can check against the image */
    finding: z.string(),
    verdict: z.enum(VERDICTS),
  })
  .strict();
export type EvidenceEntry = z.infer<typeof EvidenceEntry>;

export const EvidenceAbsence = z.object({ kind: z.enum(EVIDENCE_KINDS), reason: z.string() }).strict();

export const EvidenceRegister = z
  .object({
    schema: z.literal(VISUAL_EVIDENCE_SCHEMA),
    title: z.string().min(1),
    entries: z.array(EvidenceEntry),
    /** kinds of evidence the register has no entry of, each with the reason */
    absent: z.array(EvidenceAbsence).default([]),
  })
  .strict();
export type EvidenceRegister = z.infer<typeof EvidenceRegister>;

export interface ValidateEvidenceOptions {
  /**
   * The register is committed (the default): files must be repository-relative and outside output/, and no text may
   * name a local directory. A register under output/ (a run's own) may name `$FAE_OUTPUT_DIR/…` and `~/…` files.
   */
  tracked?: boolean;
  /** every kind present or carrying a reason (default true; `add` checks a register in progress without it) */
  requireAllKinds?: boolean;
  /** the checkout, output and home directories (default: this checkout's; `root` overrides the checkout) */
  places?: LocalPlaces;
}

export const emptyRegister = (title: string): EvidenceRegister => ({ schema: VISUAL_EVIDENCE_SCHEMA, title, entries: [], absent: [] });

export const sha256File = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const within = (dir: string, parent: string) => {
  const r = path.relative(parent, dir);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};

/** Is a register at this place one that is committed (inside the checkout, outside its output directories)? */
export function isTrackedPlace(registerFile: string, places: LocalPlaces = localPlaces()): boolean {
  const abs = path.resolve(registerFile);
  if (!within(abs, places.root)) return false;
  if (within(abs, path.join(places.root, 'output'))) return false;
  return !(places.output && within(abs, places.output));
}

/** Why a recorded file name cannot appear in a committed register, or null. */
function trackedFileProblem(file: string): string | null {
  if (/^(?:\$FAE_OUTPUT_DIR|~)(?:[\\/]|$)/.test(file)) return `names a local file (${file}): a committed register names files in the repository`;
  if (path.isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file)) return `names an absolute path: a committed register names repository-relative files`;
  const norm = path.posix.normalize(file.split(path.sep).join('/'));
  if (norm === '..' || norm.startsWith('../')) return `names a file outside the repository (${file})`;
  if (norm === 'output' || norm.startsWith('output/')) return `names ${file} under output/, which git ignores: commit a small JPEG under docs/ and record that`;
  return null;
}

/**
 * The recorded files git ignores in the checkout `root` (a heavy-media pattern such as `*.mp4`, `assets/cache/`,
 * `dist/`; a file that is committed although a pattern matches it is not ignored). Committed, a register naming one
 * would name a file no other checkout has. null when git cannot answer (no git, or `root` is not the top of a git work
 * tree, so an enclosing repository's rules are never applied to it): the rule is then not applied.
 */
export function gitIgnoredFiles(root: string, files: readonly string[]): Set<string> | null {
  const names = files.filter((f) => f && !f.includes('\0'));
  if (!names.length) return new Set();
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const r = spawnSync('git', ['check-ignore', '--stdin', '-z'], { cwd: root, input: names.map((f) => `${f}\0`).join(''), encoding: 'utf8' });
  if (r.error || (r.status !== 0 && r.status !== 1)) return null;
  return new Set(r.stdout.split('\0').filter(Boolean));
}

/** Every string value of a JSON value with its path ("entries[2].finding"). */
function strings(v: unknown, at = ''): Array<[string, string]> {
  if (typeof v === 'string') return [[at, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, `${at}[${i}]`));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => strings(x, at ? `${at}.${k}` : k));
  return [];
}

/**
 * Problems of a register, each a sentence that starts with the entry it concerns (its id, or its position when it has
 * none). Empty = the register is valid. `root` is the checkout the files are relative to.
 */
export function validateEvidence(register: unknown, root: string, opts: ValidateEvidenceOptions = {}): string[] {
  const tracked = opts.tracked ?? true;
  const places: LocalPlaces = { ...(opts.places ?? localPlaces()), root };
  const problems: string[] = [];
  const raw = (register ?? {}) as { entries?: unknown };
  const label = (i: number) => {
    const id = Array.isArray(raw.entries) ? (raw.entries[i] as { id?: unknown } | undefined)?.id : undefined;
    return typeof id === 'string' && id ? id : `entry ${i + 1}`;
  };
  const parsed = EvidenceRegister.safeParse(register);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [top, index, ...rest] = issue.path;
      const where = top === 'entries' && typeof index === 'number' ? `${label(index)}: ${rest.join('.') || 'entry'}` : issue.path.join('.') || 'register';
      problems.push(`${where}: ${issue.message}`);
    }
    return problems;
  }
  const reg = parsed.data;
  // a committed register names committed files: the ones git ignores (null when git cannot tell) are refused
  const ignored = tracked
    ? gitIgnoredFiles(
        root,
        reg.entries.map((e) => e.file).filter((f) => !trackedFileProblem(f)),
      )
    : null;
  const seen = new Set<string>();
  for (const e of reg.entries) {
    if (seen.has(e.id)) problems.push(`${e.id}: the id is used twice`);
    seen.add(e.id);
    const finding = e.finding.trim();
    if (!finding) problems.push(`${e.id}: the finding is empty: say what was seen`);
    else if (finding.length < MIN_FINDING) problems.push(`${e.id}: the finding "${finding}" is shorter than ${MIN_FINDING} characters: say what was seen`);
    const local = tracked ? trackedFileProblem(e.file) : null;
    if (local) {
      problems.push(`${e.id}: ${local}`);
      continue;
    }
    if (ignored?.has(e.file)) {
      problems.push(`${e.id}: names ${e.file}, which git ignores: a committed register names committed files (a small JPEG under docs/)`);
      continue;
    }
    const abs = resolveRecordedPath(e.file, places);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      problems.push(`${e.id}: the file ${e.file} is missing`);
      continue;
    }
    const now = sha256File(abs);
    if (now !== e.sha256)
      problems.push(
        `${e.id}: the file ${e.file} changed since it was inspected (sha256 ${now.slice(0, 12)}…, recorded ${e.sha256.slice(0, 12)}…): stale; inspect it again, record a new entry and remove this one`,
      );
  }
  const absentKinds = new Set<EvidenceKind>();
  for (const a of reg.absent) {
    if (absentKinds.has(a.kind)) problems.push(`absent ${a.kind}: listed twice`);
    absentKinds.add(a.kind);
    if (a.reason.trim().length < MIN_FINDING) problems.push(`absent ${a.kind}: the reason is shorter than ${MIN_FINDING} characters: say why there is no such evidence`);
    if (reg.entries.some((e) => e.kind === a.kind)) problems.push(`absent ${a.kind}: the register has entries of this kind and a reason for having none`);
  }
  if (opts.requireAllKinds ?? true)
    for (const k of EVIDENCE_KINDS) if (!absentKinds.has(k) && !reg.entries.some((e) => e.kind === k)) problems.push(`kind ${k} (${EVIDENCE_KIND_TITLES[k]}): no entry and no reason in "absent"`);
  if (tracked)
    for (const [at, s] of strings(reg)) {
      if (withoutLocalPaths(s, places) !== s) problems.push(`${at}: names a local directory (the checkout, the output directory or the home directory)`);
      else if (/(?:^|[\s'"(=])(?:\/(?:home|Users|root)\/|[A-Za-z]:\\Users\\)/.test(s)) problems.push(`${at}: names a home directory`);
    }
  return problems;
}

/** What `addEntry` needs; the file is hashed and recorded as recordedPath writes it. */
export interface NewEvidence {
  id?: string;
  kind: EvidenceKind;
  /** the image or sequence, as a path on this machine */
  file: string;
  configuration: EvidenceConfiguration;
  inspectedBy: (typeof INSPECTORS)[number];
  /** default: now */
  inspectedAt?: string;
  finding: string;
  verdict: (typeof VERDICTS)[number];
}

export class EvidenceRefused extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

/** The next free id V001, V002, … */
export function nextEvidenceId(reg: EvidenceRegister): string {
  const used = new Set(reg.entries.map((e) => e.id));
  for (let n = reg.entries.length + 1; ; n++) {
    const id = `V${String(n).padStart(3, '0')}`;
    if (!used.has(id)) return id;
  }
}

/**
 * The register with one more entry. Refused (EvidenceRefused, nothing returned) when the finding says nothing, the
 * file is missing, or the entry makes the register invalid (every rule but "every kind present", which a register in
 * progress cannot meet yet). Problems the register already had (a stale entry this one re-records) do not refuse it.
 */
export function addEntry(reg: EvidenceRegister, add: NewEvidence, root: string, opts: Omit<ValidateEvidenceOptions, 'requireAllKinds'> = {}): EvidenceRegister {
  const places: LocalPlaces = { ...(opts.places ?? localPlaces()), root };
  if (add.finding.trim().length < MIN_FINDING) throw new EvidenceRefused([`${add.id ?? 'new entry'}: a finding of at least ${MIN_FINDING} characters is required: say what was seen`]);
  if (!fs.existsSync(add.file) || !fs.statSync(add.file).isFile()) throw new EvidenceRefused([`${add.id ?? 'new entry'}: the file ${add.file} is missing`]);
  const entry: EvidenceEntry = {
    id: add.id ?? nextEvidenceId(reg),
    kind: add.kind,
    file: recordedPath(add.file, places).split(path.sep).join('/'),
    sha256: sha256File(add.file),
    configuration: add.configuration,
    inspectedBy: add.inspectedBy,
    inspectedAt: add.inspectedAt ?? new Date().toISOString(),
    finding: add.finding.trim(),
    verdict: add.verdict,
  };
  const next: EvidenceRegister = { ...reg, entries: [...reg.entries, entry] };
  // only the problems the new entry brings: a stale entry it re-records (and any other problem already there) is for
  // `check` to report, not a reason to refuse the re-inspection
  const before = new Set(validateEvidence(reg, root, { ...opts, places, requireAllKinds: false }));
  const problems = validateEvidence(next, root, { ...opts, places, requireAllKinds: false }).filter((p) => !before.has(p));
  if (problems.length) throw new EvidenceRefused(problems);
  return next;
}
