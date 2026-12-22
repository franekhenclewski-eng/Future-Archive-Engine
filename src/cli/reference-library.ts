/**
 * Master reference library (docs/REFERENCE_LIBRARY.md).
 *
 *   npx tsx src/cli/reference-library.ts status                       consistency and coverage
 *   npx tsx src/cli/reference-library.ts check <lookref run dir>      compare a run with the recorded references:
 *        CHANGED, or "not measured" when the run lacks a region of the reference, exits 1
 *   npx tsx src/cli/reference-library.ts record <lookref run dir> --change "why" [--ids a,b] [--image docs/…jpg]
 *        record a run as the new reference of the lookref entries it rendered: bumps each changed entry's version
 *        (minor when only the measurements change, major when the scene's configuration changed) with a history entry
 */
import fs from 'node:fs';
import path from 'node:path';
import { compareToReference, libraryIssues, LIBRARY_FILE, loadLibrary, loadTestbed, metricsFromLookref, shotConfigHash, type LookrefReport } from '../pipeline/reference-library.js';

const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0
    ? argv[i + 1]
    : argv
        .find((a) => a.startsWith(`--${k}=`))
        ?.split('=')
        .slice(1)
        .join('=');
};
const [cmd, runDir] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));

function readRun(dir: string): LookrefReport {
  const f = path.join(dir, 'report.json');
  if (!fs.existsSync(f)) throw new Error(`no report.json in ${dir}`);
  return JSON.parse(fs.readFileSync(f, 'utf8')) as LookrefReport;
}

const bump = (v: string, major: boolean) => {
  const [a, b] = v.split('.').map(Number);
  return major ? `${a + 1}.0.0` : `${a}.${b + 1}.0`;
};

function main() {
  const lib = loadLibrary();
  if (cmd === 'status') {
    const issues = libraryIssues(lib);
    console.log(`reference library ${lib.version}: ${lib.entries.length} scenes`);
    for (const e of lib.entries) console.log(`  ${e.id.padEnd(22)} ${e.version.padEnd(6)} ${e.testbed} ${e.shot}  [${e.covers.join(', ')}]  ref: ${e.reference?.run ?? '—'}`);
    console.log(issues.length ? `\n${issues.length} issue(s):\n  ${issues.join('\n  ')}` : '\nconsistent; every category covered');
    process.exitCode = issues.length ? 1 : 0;
    return;
  }
  if (!runDir) throw new Error('usage: reference-library status | check <run dir> | record <run dir> --change "…"');
  const report = readRun(runDir);
  const project = path.basename(path.dirname(path.dirname(path.resolve(runDir))));
  const entries = lib.entries.filter((e) => e.kind === 'lookref' && e.testbed === project && report.shots[e.shot] && (!opt('ids') || opt('ids')!.split(',').includes(e.id)));
  if (!entries.length) throw new Error(`no reference scene of ${project} is in ${runDir}${opt('ids') ? ` (--ids ${opt('ids')})` : ''}`);
  if (cmd === 'check') {
    let bad = 0;
    for (const e of entries) {
      const dev = compareToReference(e.reference?.metrics, metricsFromLookref(report, e.shot));
      const fails = dev.filter((d) => !d.ok);
      bad += fails.length;
      const state = fails.some((d) => d.now !== null) ? 'CHANGED' : fails.length ? 'not measured' : dev.length ? 'matches' : 'no reference';
      console.log(`${e.id.padEnd(22)} ${state}${fails.map((d) => `\n   ${d.renderer} ${d.region} ${d.metric}: ${d.reference} → ${d.now ?? 'not measured'} (limit ${d.limit})`).join('')}`);
    }
    process.exitCode = bad ? 1 : 0;
    return;
  }
  if (cmd === 'record') {
    const change = opt('change');
    if (!change) throw new Error('record needs --change "<why this run becomes the reference>"');
    const date = new Date().toISOString().slice(0, 10);
    for (const e of entries) {
      const config = shotConfigHash(loadTestbed(e.testbed), e.shot);
      const configChanged = config !== e.configHash;
      if (e.reference) {
        e.version = bump(e.version, configChanged);
        e.history.push({ version: e.version, date, change });
      }
      e.configHash = config;
      e.reference = {
        run: report.runId ?? path.basename(runDir),
        quality: report.quality ?? 'preview',
        ...(report.commit ? { commit: report.commit } : {}),
        ...(opt('image') ? { image: opt('image') } : e.reference?.image ? { image: e.reference.image } : {}),
        metrics: metricsFromLookref(report, e.shot),
      };
      console.log(`${e.id}: ${e.version} ← ${e.reference.run}`);
    }
    fs.writeFileSync(LIBRARY_FILE, JSON.stringify(lib, null, 2) + '\n');
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main();
