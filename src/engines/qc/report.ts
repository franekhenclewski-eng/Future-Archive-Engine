/**
 * QC report: JSON + Markdown, plus visual previews (contact sheet, thumbnail, waveform).
 *
 * Every file here is replaced, never rewritten in place: the report through a temporary file and a rename, the previews
 * rendered into a temporary directory beside them and renamed over the old ones. A copy of an earlier report that shares
 * its inode (a hard link in a delivery package or a registered version) therefore keeps its bytes when the next run
 * writes its QC.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import { TEMP_SUFFIX, writeFileAtomic } from '../../core/atomic-write.js';
import { recordedPath, withoutLocalPathsIn } from '../../core/paths.js';
import { ffmpeg } from '../../lib/media/ffmpeg.js';
import { type CheckResult, overallStatus, productionBlockers } from './checks.js';

export interface QcReport {
  project: string;
  title: string;
  generatedAt: string;
  /** Technical QC result. */
  status: 'pass' | 'warn' | 'fail';
  /** Production readiness: "blocked" or "ready-for-review". Never "approved" — only a human approval does that. */
  production: { state: 'blocked' | 'ready-for-review'; blockers: string[] };
  /** How the film was made: quality profile, script approval, narration provider. */
  context?: RunContext;
  /** the film, as records write it (recordedPath; resolveRecordedPath reads it back): the report holds when `output/` moves */
  file: string;
  checks: CheckResult[];
  previews: { contactSheet?: string; thumbnail?: string; waveform?: string };
}

export interface RunContext {
  quality: 'final' | 'high' | 'preview' | 'draft';
  scriptApproved: boolean;
  narrationProvider: string;
  narrationOverride: boolean;
  /** set for a film without a soundtrack (`--audio none`): such a film is never ready for review (its audio checks block) */
  audio?: { present: boolean; reason?: string };
}

/** Readiness blockers that come from how the run was made, not from measuring the file. */
export function contextBlockers(c: RunContext): string[] {
  const b: string[] = [];
  if (c.quality !== 'final') b.push(`${c.quality} quality — not a delivery render`);
  if (!c.scriptApproved) b.push('script not approved by the user (unapproved draft run)');
  if (c.narrationOverride) b.push(`narration provider overridden to "${c.narrationProvider}" for this run`);
  return b;
}

/**
 * The frame the thumbnail shows: 30 frames into the sixth shot (the last, in a shorter film), and never past that shot's
 * last frame. A shot of 30 frames or fewer would otherwise put it in a later shot or, for the last shot, past the film's
 * end, where ffmpeg selects nothing and writes no file (tests/qc-thumbnail.test.ts).
 */
export function thumbnailFrame(timeline: Pick<Timeline, 'shots'>): number {
  const shot = timeline.shots[Math.min(5, timeline.shots.length - 1)];
  return shot.startFrame + Math.max(0, Math.min(30, shot.frames - 1));
}

/**
 * The contact sheet, the thumbnail and (with a soundtrack) the waveform of the film, in `dir`. Each is rendered into a
 * temporary directory beside them, with the same ffmpeg arguments as ever, and renamed over the old file. A film without
 * audio (`audio: false`) has no waveform: an earlier one is removed, so no stale picture of another soundtrack stays.
 */
export async function makePreviews(finalFile: string, timeline: Timeline, dir: string, opts: { audio?: boolean } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const audio = opts.audio ?? true;
  const tmp = path.join(dir, `.previews.${process.pid}-${crypto.randomBytes(4).toString('hex')}${TEMP_SUFFIX}`);
  fs.mkdirSync(tmp);
  try {
    const frames = timeline.shots.map((s) => s.startFrame + Math.floor(s.frames / 2));
    const cols = Math.min(6, frames.length);
    const rows = Math.ceil(frames.length / cols);
    const select = frames.map((f) => `eq(n\\,${f})`).join('+');
    await ffmpeg([
      '-i',
      finalFile,
      '-vf',
      `select='${select}',scale=270:480,tile=${cols}x${rows}:padding=6:margin=6:color=0x111111`,
      '-frames:v',
      '1',
      '-q:v',
      '3',
      '-update',
      '1',
      path.join(tmp, 'contact-sheet.jpg'),
    ]);
    const thumbFrame = thumbnailFrame(timeline);
    await ffmpeg(['-i', finalFile, '-vf', `select='eq(n\\,${thumbFrame})'`, '-frames:v', '1', '-q:v', '2', '-update', '1', path.join(tmp, 'thumbnail.jpg')]);
    if (audio)
      await ffmpeg(['-i', finalFile, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x240:colors=0x9dffb0', '-frames:v', '1', '-update', '1', path.join(tmp, 'waveform.png')]);
    // every preview rendered: only now replace the old ones (a failed render leaves the earlier set whole)
    for (const name of ['contact-sheet.jpg', 'thumbnail.jpg', ...(audio ? ['waveform.png'] : [])]) fs.renameSync(path.join(tmp, name), path.join(dir, name));
    if (!audio) fs.rmSync(path.join(dir, 'waveform.png'), { force: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const contactSheet = path.join(dir, 'contact-sheet.jpg');
  const thumbnail = path.join(dir, 'thumbnail.jpg');
  const waveform = path.join(dir, 'waveform.png');
  return audio ? { contactSheet, thumbnail, waveform } : { contactSheet, thumbnail };
}

/** Write report.json and report.md in `dir`, each atomically (a temporary file renamed over the old one). */
export function writeReport(report: QcReport, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const icon = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' } as const;
  const md = [
    `# QC report — ${report.title}`,
    '',
    `- Project: \`${report.project}\``,
    `- File: \`${report.file}\``,
    `- Generated: ${report.generatedAt}`,
    ...(report.context
      ? [
          `- Quality: ${report.context.quality}${report.context.scriptApproved ? '' : ' — **UNAPPROVED SCRIPT (draft run)**'}`,
          `- Narration: ${report.context.narrationProvider}${report.context.narrationOverride ? ' (explicit override)' : ''}`,
          ...(report.context.audio?.present === false ? [`- Audio: **none** — ${report.context.audio.reason ?? 'no soundtrack'} (a film without sound is never ready for review)`] : []),
        ]
      : []),
    `- **Technical QC: ${icon[report.status]}**`,
    `- **Production readiness: ${report.production.state === 'blocked' ? 'BLOCKED' : 'READY FOR REVIEW (not approved — manual approval required)'}**`,
    `- Creative review and approval: not part of QC — a person runs \`fae review\` / \`fae approve\` after watching the film`,
    ...report.production.blockers.map((b) => `  - blocker: ${b}`),
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...report.checks.map((c) => `| ${c.title} | ${icon[c.status]}${c.blocksProduction && c.status === 'warn' ? ' (blocking)' : ''} | ${c.detail.replace(/\|/g, '\\|')} |`),
    '',
    report.previews.contactSheet ? `![contact sheet](${path.basename(report.previews.contactSheet)})` : '',
    '',
  ].join('\n');
  writeFileAtomic(path.join(dir, 'report.md'), md);
}

/**
 * The report of a film's checks. No text in it names a local directory (withoutLocalPathsIn): it goes into committed
 * records and delivery packages, and what a check says of a file must hold when the checkout and `output/` move.
 */
export function summarize(spec: ProductionSpec, file: string, checks: CheckResult[], previews: QcReport['previews'], context?: RunContext): QcReport {
  const blockers = [...productionBlockers(checks), ...(context ? contextBlockers(context) : [])];
  return withoutLocalPathsIn<QcReport>({
    project: spec.id,
    title: `ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`,
    generatedAt: new Date().toISOString(),
    status: overallStatus(checks),
    production: { state: blockers.length ? 'blocked' : 'ready-for-review', blockers },
    context,
    file: recordedPath(file),
    checks,
    previews,
  });
}
