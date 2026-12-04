/**
 * Project identity: the id (directory, output, history), the archive number and the title must tell one story.
 * Archive numbers that disagree are errors (a film filed under the wrong number). A title that no longer matches the
 * id's slug is a warning: it is a decision for the user — keep the id and record the old title as `workingTitle`, or
 * rename the project with `fae retitle <id> --title "…" --rename`. Never resolved silently.
 */
import type { ProductionSpec } from '../../core/schema.js';
import { formatArchive, slugify, type SeriesConfig } from '../../core/config.js';
import type { Issue } from './text.js';

export interface IdentityParts {
  /** archive number in the id, or undefined when the id does not follow the pattern */
  number?: number;
  slug?: string;
}

/** Split an id by the series pattern ("archive-{nnn}-{slug}"). */
export function parseProjectId(id: string, pattern: string): IdentityParts {
  // escape regex metacharacters except the {nnn}/{slug} placeholders, then turn those into groups
  const esc = pattern.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const re = new RegExp('^' + esc.replace('{nnn}', '(\\d{3,})').replace('{slug}', '([a-z0-9-]+)') + '$');
  const m = re.exec(id);
  if (!m) return {};
  const iN = pattern.indexOf('{nnn}');
  const iS = pattern.indexOf('{slug}');
  const groups = [iN, iS].filter((x) => x >= 0).sort((a, b) => a - b);
  const at = (idx: number) => m[groups.indexOf(idx) + 1];
  return { number: iN >= 0 ? Number(at(iN)) : undefined, slug: iS >= 0 ? at(iS) : undefined };
}

/** The end-card text a film must carry: "<archive label> — <TITLE>". */
export function endCardText(spec: Pick<ProductionSpec, 'archiveNumber' | 'title'>, series: SeriesConfig): string {
  return `${formatArchive(series.archiveLabel, spec.archiveNumber)} — ${spec.title.toUpperCase()}`;
}

export function identityIssues(spec: ProductionSpec, series: SeriesConfig): Issue[] {
  const out: Issue[] = [];
  const err = (message: string, shot?: string) => out.push({ severity: 'error', shot, message });
  const warn = (message: string, shot?: string) => out.push({ severity: 'warning', shot, message });
  const nnn = String(spec.archiveNumber).padStart(3, '0');

  const parts = parseProjectId(spec.id, series.projectIdPattern);
  if (parts.number === undefined) warn(`project id "${spec.id}" does not follow the series pattern "${series.projectIdPattern}"`);
  else if (parts.number !== spec.archiveNumber) err(`project id "${spec.id}" carries archive number ${parts.number}, the spec says ${spec.archiveNumber}`);
  if (parts.slug !== undefined) {
    const titles = [spec.title, spec.workingTitle].filter((t): t is string => !!t);
    if (!titles.some((t) => slugify(t) === parts.slug))
      warn(
        `project id slug "${parts.slug}" does not match the title "${spec.title}" (slug "${slugify(spec.title)}"). Decide: keep the id and set ` +
          `"workingTitle", or rename with \`fae retitle ${spec.id} --title "${spec.title}" --rename\``,
      );
  }
  if (spec.concept && spec.concept.title !== spec.title) warn(`concept.title "${spec.concept.title}" differs from the title "${spec.title}"`);

  const expected = endCardText(spec, series);
  let endCards = 0;
  for (const shot of spec.shots)
    for (const o of shot.overlays) {
      if (o.kind === 'end-card') {
        endCards++;
        if (o.text.trim().toUpperCase() !== expected.toUpperCase()) err(`end card reads "${o.text}", expected "${expected}"`, shot.id);
      }
      // any archive/file number printed on screen must be this film's
      for (const t of [o.text, o.sub ?? '']) for (const m of t.matchAll(/\b(?:ARCHIVE|FILE)\s+(\d{3,})\b/gi)) if (m[1] !== nnn) err(`overlay "${t}" shows number ${m[1]}, this is ${nnn}`, shot.id);
    }
  if (!endCards) warn(`no end card: the film should close on "${expected}"`);
  return out;
}
