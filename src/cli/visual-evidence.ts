/**
 * Visual evidence register (docs/production/VISUAL_QC.md, src/pipeline/visual-evidence.ts).
 *
 *   npx tsx src/cli/visual-evidence.ts check <register.json>
 *        every file present with its recorded hash, every finding says something, every kind present or with a
 *        reason, no local path in a committed register; exit 1 on any problem
 *   npx tsx src/cli/visual-evidence.ts add <register.json> --kind <kind> --file <image> --project <id>
 *        --finding "<what was seen>" --verdict acceptable|defect|needs-owner-review
 *        [--by agent|owner] [--shot S02] [--frames 0-59] [--quality draft] [--backend threejs] [--look <id@version>]
 *        [--run <runId>] [--commit <sha>] [--id <id>] [--at <ISO date>] [--title "<register title>"]
 *        hashes the file and appends an entry (creates the register with --title); an entry without a finding is refused
 *
 * A register inside the checkout and outside output/ is one that is committed: it may name only repository files
 * outside output/. Kinds: contact-sheet, shot-preview, before-after, renderer-comparison, character-closeup,
 * lighting-comparison, sequence-frames. A kind without evidence is listed in the register's "absent" with its reason.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { localPlaces, paths } from '../core/paths.js';
import { writeFileAtomic } from '../core/atomic-write.js';
import { EVIDENCE_KINDS, INSPECTORS, VERDICTS, EvidenceRefused, EvidenceRegister, addEntry, emptyRegister, isTrackedPlace, validateEvidence, type EvidenceKind } from '../pipeline/visual-evidence.js';

const USAGE = 'usage: visual-evidence check <register.json> | add <register.json> --kind <kind> --file <image> --project <id> --finding "…" --verdict <verdict>';

function headCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: paths.root, encoding: 'utf8' }).trim();
  } catch {
    throw new Error('no git commit here: pass --commit <sha> (the commit of the code that made the file)');
  }
}

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback?: T): T {
  const v = value ?? fallback;
  if (v === undefined) throw new Error(`--${name} is required (${allowed.join(' | ')})`);
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`--${name} ${v}: one of ${allowed.join(', ')}`);
  return v as T;
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      kind: { type: 'string' },
      file: { type: 'string' },
      project: { type: 'string' },
      finding: { type: 'string' },
      verdict: { type: 'string' },
      by: { type: 'string' },
      shot: { type: 'string' },
      frames: { type: 'string' },
      quality: { type: 'string' },
      backend: { type: 'string' },
      look: { type: 'string' },
      run: { type: 'string' },
      commit: { type: 'string' },
      id: { type: 'string' },
      at: { type: 'string' },
      title: { type: 'string' },
    },
  });
  const [cmd, registerArg] = positionals;
  if (!registerArg || (cmd !== 'check' && cmd !== 'add')) throw new Error(USAGE);
  const registerFile = path.resolve(registerArg);
  const places = localPlaces();
  const tracked = isTrackedPlace(registerFile, places);

  if (cmd === 'check') {
    if (!fs.existsSync(registerFile)) throw new Error(`no register at ${registerArg}`);
    const problems = validateEvidence(JSON.parse(fs.readFileSync(registerFile, 'utf8')), paths.root, { tracked, places });
    const reg = EvidenceRegister.safeParse(JSON.parse(fs.readFileSync(registerFile, 'utf8')));
    const n = reg.success ? reg.data.entries.length : 0;
    if (problems.length) {
      console.log(`${registerArg}: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
      return 1;
    }
    console.log(`${registerArg}: ${n} entr${n === 1 ? 'y' : 'ies'}, every file present and unchanged, every kind covered${tracked ? ', no local path' : ''}`);
    return 0;
  }

  // add
  const finding = values.finding;
  if (finding === undefined) throw new Error('--finding "<what was seen>" is required: an entry records what someone saw');
  if (!values.file) throw new Error('--file <image> is required');
  if (!values.project) throw new Error('--project <id> is required');
  let reg: EvidenceRegister;
  if (fs.existsSync(registerFile)) {
    const parsed = EvidenceRegister.safeParse(JSON.parse(fs.readFileSync(registerFile, 'utf8')));
    if (!parsed.success) throw new Error(`${registerArg} is not a valid register: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    reg = parsed.data;
  } else {
    if (!values.title) throw new Error(`no register at ${registerArg}: pass --title "<what it records>" to create one`);
    reg = emptyRegister(values.title);
  }
  const frames = values.frames;
  const next = addEntry(
    reg,
    {
      ...(values.id ? { id: values.id } : {}),
      kind: oneOf<EvidenceKind>('kind', values.kind, EVIDENCE_KINDS),
      file: path.resolve(values.file),
      configuration: {
        project: values.project,
        ...(values.shot ? { shot: values.shot } : {}),
        ...(frames ? { frames } : {}),
        ...(values.quality ? { quality: values.quality } : {}),
        ...(values.backend ? { backend: values.backend } : {}),
        ...(values.look ? { look: values.look } : {}),
        ...(values.run ? { runId: values.run } : {}),
        commit: values.commit ?? headCommit(),
      },
      inspectedBy: oneOf('by', values.by, INSPECTORS, 'agent'),
      ...(values.at ? { inspectedAt: values.at } : {}),
      finding,
      verdict: oneOf('verdict', values.verdict, VERDICTS),
    },
    paths.root,
    { tracked, places },
  );
  fs.mkdirSync(path.dirname(registerFile), { recursive: true });
  writeFileAtomic(registerFile, JSON.stringify(next, null, 2) + '\n');
  const added = next.entries[next.entries.length - 1];
  console.log(`${registerArg}: added ${added.id} (${added.kind}, ${added.file}, ${added.verdict})`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof EvidenceRefused) console.error(`refused:\n  ${e.problems.join('\n  ')}`);
  else console.error((e as Error).message);
  process.exitCode = 1;
}
