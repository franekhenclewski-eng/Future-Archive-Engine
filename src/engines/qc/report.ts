/** QC report: JSON + Markdown, plus visual previews (contact sheet, thumbnail, waveform). */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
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
  file: string;
  checks: CheckResult[];
  previews: { contactSheet?: string; thumbnail?: string; waveform?: string };
}

export async function makePreviews(finalFile: string, timeline: Timeline, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const frames = timeline.shots.map((s) => s.startFrame + Math.floor(s.frames / 2));
  const cols = Math.min(6, frames.length);
  const rows = Math.ceil(frames.length / cols);
  const select = frames.map((f) => `eq(n\\,${f})`).join('+');
  const contactSheet = path.join(dir, 'contact-sheet.jpg');
  await ffmpeg(['-i', finalFile, '-vf', `select='${select}',scale=270:480,tile=${cols}x${rows}:padding=6:margin=6:color=0x111111`, '-frames:v', '1', '-q:v', '3', '-update', '1', contactSheet]);
  const thumbnail = path.join(dir, 'thumbnail.jpg');
  const thumbFrame = timeline.shots[Math.min(5, timeline.shots.length - 1)].startFrame + 30;
  await ffmpeg(['-i', finalFile, '-vf', `select='eq(n\\,${thumbFrame})'`, '-frames:v', '1', '-q:v', '2', '-update', '1', thumbnail]);
  const waveform = path.join(dir, 'waveform.png');
  await ffmpeg(['-i', finalFile, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x240:colors=0x9dffb0', '-frames:v', '1', '-update', '1', waveform]);
  return { contactSheet, thumbnail, waveform };
}

export function writeReport(report: QcReport, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const icon = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' } as const;
  const md = [
    `# QC report — ${report.title}`,
    '',
    `- Project: \`${report.project}\``,
    `- File: \`${report.file}\``,
    `- Generated: ${report.generatedAt}`,
    `- **Technical QC: ${icon[report.status]}**`,
    `- **Production readiness: ${report.production.state === 'blocked' ? 'BLOCKED' : 'READY FOR REVIEW (not approved — manual approval required)'}**`,
    ...report.production.blockers.map((b) => `  - blocker: ${b}`),
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...report.checks.map((c) => `| ${c.title} | ${icon[c.status]}${c.blocksProduction && c.status === 'warn' ? ' (blocking)' : ''} | ${c.detail.replace(/\|/g, '\\|')} |`),
    '',
    report.previews.contactSheet ? `![contact sheet](${path.basename(report.previews.contactSheet)})` : '',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'report.md'), md);
}

export function summarize(spec: ProductionSpec, file: string, checks: CheckResult[], previews: QcReport['previews']): QcReport {
  return {
    project: spec.id,
    title: `ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`,
    generatedAt: new Date().toISOString(),
    status: overallStatus(checks),
    production: { state: productionBlockers(checks).length ? 'blocked' : 'ready-for-review', blockers: productionBlockers(checks) },
    file,
    checks,
    previews,
  };
}
